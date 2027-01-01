import type { Invocation, Output } from "@prism3d/cad";
import { meshFormat, runManifold } from "@prism3d/cad/manifold";
import { engine, limits, operandBytes, type Request } from "./profile";
import type { AdditionalOperation } from "./operation-profile";

function accepts({ recipe, input, tool, module }: Request, operation: AdditionalOperation) {
  return recipe.pins.engine === engine && module.size === 303186
    && recipe.operation === operation && recipe.version === 1
    && input.byteLength <= operandBytes && tool.size <= operandBytes;
}

async function sendOutput(identity: Invocation, outputs: readonly Output[]) {
  const [port] = outputs;
  if (outputs.length !== 1 || port?.id !== "part" || port.representation !== meshFormat) throw Error("Unexpected output");
  if (!port.data.size || port.data.size > limits.maxOutputBytes) throw Error("Unexpected output size");
  const output = await port.data.arrayBuffer();
  self.postMessage({ ...identity, status: "complete", output }, { transfer: [output] });
}

export function serve(operation: AdditionalOperation) {
  self.addEventListener("message", async ({ data }: MessageEvent<Request>) => {
    const { id, recipeSha256, recipe, input, tool } = data;
    const identity = { id, recipeSha256 };
    if (!accepts(data, operation)) {
      self.postMessage({ ...identity, status: "refused", reason: "unsupported" });
      return;
    }
    self.postMessage({ ...identity, status: "started" });
    try {
      const reply = await runManifold({ ...identity, recipe, sources: [new Blob([input]), tool] }, data.module);
      if (reply.id !== id || reply.recipeSha256 !== recipeSha256) throw Error("Unexpected invocation");
      if (!reply.ok) {
        self.postMessage({ ...identity, status: "refused", reason: reply.reason });
        return;
      }
      await sendOutput(identity, reply.outputs);
    } catch {
      self.postMessage({ ...identity, status: "invalid" });
    }
  }, { once: true });
}
