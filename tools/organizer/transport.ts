import type { Job, Reply } from "@prism3d/cad/generator";
import { fields, limits, sameInvocation, type Execute, type Fault, type Identity, type Loaded, type Request, type Response } from "./protocol";

type Notice = Loaded | Response | Fault;
type Phase = "loading" | "loaded" | "running" | "closed";
export type LoadedGate = (identity: Identity) => Promise<void>;

function workerReply(request: Request, reply: Response, check: () => void) {
  check();
  if (!sameInvocation(request, reply)) throw Error("Wrong worker identity");
  const json = JSON.stringify(reply.result);
  if (new TextEncoder().encode(json).length > limits.maxOutputBytes) throw Error("Worker reply exceeded limit");
  return { id: reply.id, requestSha256: reply.requestSha256, json };
}

function exchange(worker: Worker, identity: Identity, check: () => void, afterLoaded?: LoadedGate) {
  const pending = Promise.withResolvers<Response>();
  let phase: Phase = "loading";
  const reject = pending.reject;

  async function allowCall() {
    phase = "loaded";
    await afterLoaded?.({ ...identity });
    if (phase !== "loaded") return;
    check();
    phase = "running";
    worker.postMessage({ ...identity, phase: "execute" } satisfies Execute);
  }

  function receive({ data }: MessageEvent<Notice>) {
    check();
    if (!data || !sameInvocation(identity, data)) throw Error("Wrong worker identity");
    if ("phase" in data) {
      if (data.phase === "fault") throw Error(`Organizer worker ${data.reason}`);
      if (data.phase !== "loaded" || phase !== "loading") throw Error("Unexpected organizer worker phase");
      void allowCall().catch(reject);
      return;
    }
    if (phase !== "running") throw Error("Organizer replied before execution");
    pending.resolve(data);
  }

  worker.onmessage = event => {
    try { receive(event); } catch (error) { reject(error); }
  };
  worker.onerror = () => reject(Error("Fixture worker failed"));
  worker.onmessageerror = () => reject(Error("Fixture reply was not cloned"));
  return { promise: pending.promise, reject, close: () => { phase = "closed"; } };
}

export async function executeFixture(
  wasm: Request["wasm"], { id, requestSha256, values, signal }: Job,
  check = () => {}, afterLoaded?: LoadedGate,
): Promise<Reply> {
  const fence = () => { signal.throwIfAborted(); check(); };
  fence();
  // Generator.preview checks the pinned declaration and exact value set.
  const scalars = Object.fromEntries(fields.map(field => [field, Number(values[field])])) as Request["scalars"];
  const identity = { id, requestSha256 };
  const request: Request = { ...identity, scalars, wasm };
  const worker = new Worker("/worker.js", { type: "module" });
  const mailbox = exchange(worker, identity, fence, afterLoaded);
  const cancel = () => mailbox.reject(signal.reason);
  const watch = setInterval(() => {
    try { fence(); } catch (error) { mailbox.reject(error); }
  }, 25);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    worker.postMessage(request);
    return workerReply(request, await mailbox.promise, fence);
  } finally {
    mailbox.close();
    clearInterval(watch);
    worker.terminate();
    signal.removeEventListener("abort", cancel);
  }
}
