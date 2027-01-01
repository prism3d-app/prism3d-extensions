/// <reference lib="webworker" />

import { fields, sameInvocation, type Execute, type Fault, type Field, type Identity, type Loaded, type Request, type Response } from "./protocol";

const worker = self as unknown as DedicatedWorkerGlobalScope;
const diagnoses: Readonly<Record<number, Field[]>> = {
  1: ["columns", "dividers"],
  2: ["rows", "wallMm", "lip"],
  3: ["columns", "wallMm", "lip"],
};

function waitForHost(identity: Identity) {
  return new Promise<void>((resolve, reject) => {
    worker.addEventListener("message", ({ data }: MessageEvent<Execute>) => {
      if (data?.phase === "execute" && sameInvocation(identity, data)) resolve();
      else reject(Error("Wrong organizer invocation"));
    }, { once: true });
    worker.postMessage({ ...identity, phase: "loaded" } satisfies Loaded);
  });
}

async function expand({ wasm, scalars, id, requestSha256 }: Request): Promise<Response> {
  // The test driver checked the exact binary and module shape. The
  // host-owned adapter authorizes the one call after this worker loads.
  const { instance } = await WebAssembly.instantiate(wasm);
  const call = instance.exports["expand"];
  if (typeof call !== "function") throw Error("Missing test export");
  await waitForHost({ id, requestSha256 });
  const tag: number = call(...fields.map(field => scalars[field]));
  if (tag === 0) return { id, requestSha256, result: [{ outputId: "bin", parameters: scalars }] };
  const invalidCombination = diagnoses[tag];
  if (!invalidCombination) throw Error("Unknown test result tag");
  return { id, requestSha256, result: { invalidCombination } };
}

worker.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  void expand(data).then(
    response => worker.postMessage(response),
    error => worker.postMessage({
      id: data.id, requestSha256: data.requestSha256, phase: "fault",
      reason: error instanceof WebAssembly.RuntimeError ? "trap" : "failed",
    } satisfies Fault),
  );
}, { once: true });
