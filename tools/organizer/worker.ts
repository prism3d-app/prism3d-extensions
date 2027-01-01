/// <reference lib="webworker" />

import { fields, type Field, type Request, type Response } from "./protocol";

const worker = self as unknown as DedicatedWorkerGlobalScope;
const diagnoses: Readonly<Record<number, Field[]>> = {
  1: ["columns", "dividers"],
  2: ["rows", "wallMm", "lip"],
  3: ["columns", "wallMm", "lip"],
};

async function expand({ wasm, scalars, id, requestSha256 }: Request): Promise<Response> {
  // The test driver has already checked the exact binary and module shape.
  // No runtime or package-supplied adapter is exercised here.
  const { instance } = await WebAssembly.instantiate(wasm);
  const call = instance.exports["expand"];
  if (typeof call !== "function") throw Error("Missing test export");
  const tag: number = call(...fields.map(field => scalars[field]));
  if (tag === 0) return { id, requestSha256, result: [{ outputId: "bin", parameters: scalars }] };
  const invalidCombination = diagnoses[tag];
  if (!invalidCombination) throw Error("Unknown test result tag");
  return { id, requestSha256, result: { invalidCombination } };
}

worker.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  void expand(data).then(
    response => worker.postMessage(response),
    () => worker.postMessage(null),
  );
}, { once: true });
