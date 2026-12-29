import type { Execution } from "./messages";
import { MEMORY_PAGES, type SliceInvocation } from "./slice-messages";

function name(text: string) {
  return [text.length, ...new TextEncoder().encode(text)];
}

function section(id: number, ...body: number[]) {
  return [id, body.length, ...body];
}

// Canonical wasm32 prefix, not just Module.imports (which omits signatures
// and private allocations). One defined function. Only code may follow.
const i32 = 0x7f;
const header = [
  0, 97, 115, 109, 1, 0, 0, 0,
  ...section(1, 4,
    0x60, 2, i32, i32, 0,      // append(offset, length)
    0x60, 3, i32, i32, i32, 0, // read(dest, offset, length)
    0x60, 1, i32, 0,           // progress(percent)
    0x60, 1, i32, 1, i32,      // slice(inputLength) -> outputLength
  ),
  ...section(2, 5,
    ...name("host"), ...name("memory"), 2, 1, MEMORY_PAGES, MEMORY_PAGES,
    ...name("host"), ...name("scratch"), 0, 0,
    ...name("host"), ...name("read"), 0, 1,
    ...name("host"), ...name("write"), 0, 0,
    ...name("host"), ...name("progress"), 0, 2,
  ),
  ...section(3, 1, 3),
  ...section(7, 1, ...name("slice"), 0, 4),
  10,
];

// Called only after Wasm validation checked section framing and LEBs.
function reviewedInterface(bytes: Uint8Array) {
  if (!header.every((byte, offset) => bytes[offset] === byte)) return false;
  let size = 0;
  let offset = header.length;
  for (let shift = 0; shift <= 28; shift += 7) {
    const byte = bytes[offset++]!;
    size += (byte & 127) * 2 ** shift;
    if (byte < 128) return offset + size === bytes.length;
  }
  return false;
}

class Limit extends Error {}

function span(buffer: Uint8Array, offset: number, length: number) {
  if (offset < 0 || length <= 0 || length > buffer.length - offset) throw new Limit();
  return buffer.subarray(offset, offset + length);
}

function writer(capacity: number) {
  const bytes = new Uint8Array(capacity);
  let used = 0;
  return {
    append(source: Uint8Array) {
      span(bytes, used, source.length).set(source);
      used += source.length;
    },
    contents: () => bytes.subarray(0, used),
  };
}

function glue({ limits, input }: SliceInvocation, report: (percent: number) => void) {
  const memory = new WebAssembly.Memory({ initial: MEMORY_PAGES, maximum: MEMORY_PAGES });
  new Uint8Array(memory.buffer).set(new Uint8Array(input));
  // memory.grow(0) may detach an earlier view even on fixed-size memory.
  const view = (offset: number, length: number) => span(new Uint8Array(memory.buffer), offset, length);
  const scratch = writer(limits.scratchBytes);
  const output = writer(limits.outputBytes);
  let last = 0;
  // A Wasm catch must not turn a denied import into success.
  let denied = false;
  function checked(operation: (...args: number[]) => void) {
    return (...args: number[]) => {
      if (denied) throw new Limit();
      denied = true;
      operation(...args);
      denied = false;
    };
  }
  const host = {
    memory,
    scratch: checked((offset, length) => scratch.append(view(offset, length))),
    read: checked((dest, offset, length) => view(dest, length).set(span(scratch.contents(), offset, length))),
    write: checked((offset, length) => output.append(view(offset, length))),
    progress: checked((percent) => {
      if (percent <= last || percent >= 100) throw new Limit();
      last = percent;
      report(percent);
    }),
  };
  function finish(length: unknown): Execution {
    const bytes = output.contents();
    if (denied || !bytes.length || length !== bytes.length) return { status: "limit" };
    return { status: "complete", output: bytes.slice().buffer };
  }
  return { host, finish };
}

/** Worker only. No package code runs before the full interface check. */
export async function executeSlice(request: SliceInvocation, report: (percent: number) => void): Promise<Execution> {
  try {
    const bytes = new Uint8Array(await request.module.arrayBuffer());
    const module = await WebAssembly.compile(bytes);
    if (!reviewedInterface(bytes)) return { status: "refused" };
    const { host, finish } = glue(request, report);
    const instance = await WebAssembly.instantiate(module, { host });
    const slice = instance.exports["slice"];
    if (typeof slice !== "function") return { status: "refused" };
    return finish(slice(request.input.byteLength));
  } catch (error) {
    if (error instanceof Limit) return { status: "limit" };
    return { status: error instanceof WebAssembly.RuntimeError ? "trap" : "refused" };
  }
}
