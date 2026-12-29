import { type Execution, type Invocation, MAX_IO_BYTES } from "./messages";

// Read section framing only after WebAssembly.compile checked ordering, bounds and LEBs.
function sectionLength(bytes: Uint8Array, offset: number) {
  let size = 0;
  let shift = 0;
  let byte: number;
  do {
    byte = bytes[offset++] ?? 0;
    size += (byte & 127) * 2 ** shift;
    shift += 7;
  } while (byte & 128);
  return { size, start: offset };
}

// Module.imports cannot reveal private memories, tables or GC types.
function serialSections(bytes: Uint8Array) {
  let offset = 8;
  while (offset < bytes.length) {
    const section = bytes[offset++];
    const { size, start } = sectionLength(bytes, offset);
    if (section === 1) {
      // Exactly one function type: (i32) -> i32. No reference types or GC allocations.
      const signature = [1, 0x60, 1, 0x7f, 1, 0x7f];
      if (size !== signature.length || !signature.every((value, i) => bytes[start + i] === value)) return false;
    } else if (![0, 2, 3, 7, 10].includes(section ?? -1)) {
      // Only custom, imports, functions, exports and code. In particular, no start function.
      return false;
    }
    offset = start + size;
  }
  return true;
}

function serialInterface(module: WebAssembly.Module) {
  const imports = WebAssembly.Module.imports(module);
  const exports = WebAssembly.Module.exports(module);
  const [memory] = imports;
  const [run] = exports;
  return (
    imports.length === 1 &&
    memory?.module === "host" &&
    memory.name === "memory" &&
    memory.kind === "memory" &&
    exports.length === 1 &&
    run?.name === "run" &&
    run.kind === "function"
  );
}

function output(memory: WebAssembly.Memory, length: unknown): Execution {
  if (typeof length !== "number" || length <= 0 || length > MAX_IO_BYTES) return { status: "limit" };
  return { status: "complete", output: memory.buffer.slice(0, length) };
}

/** Worker only. The guest gets no JS functions, handles or shared memory. */
export async function execute(request: Invocation): Promise<Execution> {
  try {
    const bytes = new Uint8Array(await request.module.arrayBuffer());
    const module = await WebAssembly.compile(bytes);
    if (!serialSections(bytes) || !serialInterface(module)) return { status: "refused" };
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
    const instance = await WebAssembly.instantiate(module, { host: { memory } });
    const run = instance.exports["run"];
    if (typeof run !== "function") return { status: "refused" };
    new Uint8Array(memory.buffer).set(new Uint8Array(request.input));
    return output(memory, run(request.input.byteLength));
  } catch (error) {
    return { status: error instanceof WebAssembly.RuntimeError ? "trap" : "refused" };
  }
}
