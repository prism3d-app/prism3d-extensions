import type { Output } from "@prism3d/cad";
import { meshFormat, runManifold } from "@prism3d/cad/manifold";
import { engine, limits, operandBytes, type Request, signature } from "./profile";

function accepts({ recipe, input, tool, module }: Request) {
  return recipe.pins.engine === engine && module.size === 303186 &&
    recipe.operation === signature.operation && recipe.version === signature.version &&
    input.byteLength <= operandBytes && tool.size <= operandBytes;
}

async function output(ports: readonly Output[]) {
  const [port] = ports;
  if (ports.length !== 1 || port?.id !== "part" || port.representation !== meshFormat) {
    return { status: "invalid" } as const;
  }
  if (!port.data.size || port.data.size > limits.maxOutputBytes) return { status: "limit" } as const;
  return { status: "complete", output: await port.data.arrayBuffer() } as const;
}

// Never load glue from the package. runManifold checks the module digest
// and rejects imports before instantiation. The test launcher additionally
// inspects the exact binary's memory and section list before packaging it.
async function cut(request: Request) {
  if (!accepts(request)) return { status: "refused" } as const;
  const { id, recipeSha256, recipe, input, tool } = request;
  self.postMessage({ id, recipeSha256, status: "started" });
  const reply = await runManifold({ id, recipeSha256, recipe, sources: [new Blob([input]), tool] }, request.module);
  if (reply.id !== id || reply.recipeSha256 !== recipeSha256) return { status: "invalid" } as const;
  if (!reply.ok) return { status: "refused", reason: reply.reason } as const;
  return output(reply.outputs);
}

self.addEventListener("message", async ({ data }: MessageEvent<Request>) => {
  const result = await cut(data);
  const transfer = result.status === "complete" ? [result.output] : [];
  self.postMessage({ id: data.id, recipeSha256: data.recipeSha256, ...result }, { transfer });
}, { once: true });
