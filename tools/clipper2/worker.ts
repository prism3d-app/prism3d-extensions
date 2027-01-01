import type { Output } from "@prism3d/cad";
import { meshFormat, runClipper2 } from "@prism3d/cad/clipper2";
import { limits, operandBytes, type Request } from "../manifold/profile";
import { engine, moduleBytes } from "./profile";

const operations = ["mesh.union", "mesh.difference", "mesh.intersection"];

function accepts({ recipe, input, tool, module }: Request) {
  return recipe.pins.engine === engine && module.size === moduleBytes && operations.includes(recipe.operation)
    && recipe.version === 1 && input.byteLength <= operandBytes && tool.size <= operandBytes;
}

async function output(ports: readonly Output[]) {
  const [port] = ports;
  if (ports.length !== 1 || port?.id !== "part" || port.representation !== meshFormat) throw Error("Unexpected output");
  if (!port.data.size || port.data.size > limits.maxOutputBytes) throw Error("Unexpected output size");
  return { status: "complete", output: await port.data.arrayBuffer() } as const;
}

async function cut(data: Request) {
  const { id, recipeSha256, recipe, input, tool } = data;
  const identity = { id, recipeSha256 };
  if (!accepts(data)) return { status: "refused", reason: "unsupported" } as const;
  self.postMessage({ ...identity, status: "started" });
  const reply = await runClipper2({ ...identity, recipe, sources: [new Blob([input]), tool] }, data.module);
  if (reply.id !== id || reply.recipeSha256 !== recipeSha256) throw Error("Unexpected invocation");
  if (!reply.ok) return { status: "refused", reason: reply.reason } as const;
  return output(reply.outputs);
}

self.addEventListener("message", async ({ data }: MessageEvent<Request>) => {
  const identity = { id: data.id, recipeSha256: data.recipeSha256 };
  try {
    const result = await cut(data);
    self.postMessage({ ...identity, ...result }, { transfer: result.status === "complete" ? [result.output] : [] });
  } catch {
    self.postMessage({ ...identity, status: "invalid" });
  }
}, { once: true });
