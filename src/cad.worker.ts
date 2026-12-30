import { cadInvocation, type CadInvocation } from "./cad-messages";
import type { Execution } from "./messages";
import { codeOnly, name, section } from "./wasm";

// No host functions, start, private allocations, data segments or additional exports.
const header = [
  0, 97, 115, 109, 1, 0, 0, 0,
  ...section(1, 1, 0x60, 1, 0x7f, 1, 0x7f),
  ...section(2, 1, ...name("host"), ...name("memory"), 2, 1, 1, 1),
  ...section(3, 1, 0),
  ...section(7, 1, ...name("evaluate"), 0, 0),
  10,
];

async function evaluate({ module, input, expectedBytes }: CadInvocation): Promise<Execution> {
  try {
    const bytes = new Uint8Array(await module.arrayBuffer());
    const compiled = await WebAssembly.compile(bytes);
    if (!codeOnly(bytes, header)) return { status: "refused" };
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
    const instance = await WebAssembly.instantiate(compiled, { host: { memory } });
    const run = instance.exports["evaluate"];
    if (typeof run !== "function") return { status: "refused" };
    new Uint8Array(memory.buffer).set(new Uint8Array(input));
    if (run(input.byteLength) !== expectedBytes) return { status: "limit" };
    return { status: "complete", output: memory.buffer.slice(0, expectedBytes) };
  } catch (error) {
    return { status: error instanceof WebAssembly.RuntimeError ? "trap" : "refused" };
  }
}

self.addEventListener("message", async ({ data }: MessageEvent<unknown>) => {
  if (!cadInvocation(data)) return self.postMessage({ status: "invalid" });
  const { id, recipeSha256 } = data;
  const result = await evaluate(data);
  const transfer = result.status === "complete" ? [result.output] : [];
  self.postMessage({ id, recipeSha256, ...result }, { transfer });
}, { once: true });
