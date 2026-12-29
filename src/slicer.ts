import { type ExtensionHost, type Failure, type Source, verifier } from "./activation";
import { refreshCatalog, type SignedCatalog } from "./catalog";
import { positive } from "./manifest";
import type { Execution } from "./messages";
import { limitsValid, type SliceInvocation, type SliceLimits, sliceReply } from "./slice-messages";
import { checkPackage, exact, policy, type SlicePin } from "./slice-pin";

export { refreshCatalog, type SliceLimits, type SlicePin };

export interface SliceHost extends ExtensionHost {
  /** Authorization for exactly this pin, including input, output and progress. */
  readonly grant: SlicePin | null;
  /** Independently qualified combination; never derived from registry approval. */
  readonly qualified: SlicePin | null;
  readonly limits: SliceLimits;
}

export interface SliceJob {
  readonly input: Uint8Array;
  readonly timeoutMs: number;
  readonly access: AbortSignal;
  readonly cancel: AbortSignal;
  readonly progress: (percent: number) => void;
}

export type SliceResult =
  | Execution
  | { status: "blocked"; reason: Failure | "unqualified" }
  | { status: "access-lost" | "cancelled" | "timeout" | "failed" };

function withinBudget(input: Uint8Array, timeoutMs: number, limits: SliceLimits) {
  return (
    limitsValid(limits) &&
    positive(timeoutMs) && timeoutMs <= 5000 &&
    input instanceof Uint8Array && input.buffer instanceof ArrayBuffer &&
    input.byteLength > 0 && input.byteLength <= limits.inputBytes
  );
}

function snapshot(request: SliceJob, lifetime: AbortSignal | null, limits: SliceLimits) {
  const { input, timeoutMs, progress, access, cancel } = request;
  if (!lifetime || lifetime.aborted || access.aborted) return { status: "access-lost" } as const;
  if (cancel.aborted) return { status: "cancelled" } as const;
  if (!withinBudget(input, timeoutMs, limits)) return { status: "limit" } as const;
  if (typeof progress !== "function") return { status: "invalid" } as const;
  return {
    status: "ready",
    timeoutMs,
    access: AbortSignal.any([lifetime, access]),
    cancel,
    progress: progress.bind(request),
    input: new Uint8Array(input),
  } as const;
}

function dispatch(
  request: SliceInvocation,
  job: SliceJob,
  current: () => Failure | null,
): Promise<SliceResult> {
  const { access } = job;
  const deadline = performance.now() + job.timeoutMs;
  const worker = new Worker(new URL("./slice.worker.ts", import.meta.url), { type: "module" });
  return new Promise((resolve) => {
    let last = 0;
    const lost = () => finish({ status: "access-lost" });
    const cancel = () => finish({ status: "cancelled" });
    const failed = () => finish({ status: "failed" });
    const timeout = () => finish({ status: "timeout" });
    const timer = setTimeout(timeout, job.timeoutMs);
    const watch = setInterval(check, 50);
    function finish(result: SliceResult) {
      clearTimeout(timer);
      clearInterval(watch);
      access.removeEventListener("abort", lost);
      job.cancel.removeEventListener("abort", cancel);
      worker.removeEventListener("message", receive);
      worker.removeEventListener("error", failed);
      worker.removeEventListener("messageerror", failed);
      worker.terminate();
      resolve(result);
    }
    // Poll even silent workers. Never rely on the poll or the timer winning
    // a race against a queued result (including after a suspended tab resumes).
    function check() {
      try {
        if (access.aborted) return lost();
        if (job.cancel.aborted) return cancel();
        if (performance.now() >= deadline) return timeout();
        const reason = current();
        if (reason) return finish({ status: "blocked", reason });
        return true;
      } catch {
        return failed();
      }
    }
    function receive({ data }: MessageEvent<unknown>) {
      if (!check()) return;
      const reply = sliceReply(data, request, last);
      if (reply.status !== "progress") return finish(reply);
      last = reply.percent;
      try {
        job.progress(last);
      } catch {
        failed();
      }
    }
    access.addEventListener("abort", lost);
    job.cancel.addEventListener("abort", cancel);
    worker.addEventListener("message", receive);
    worker.addEventListener("error", failed);
    worker.addEventListener("messageerror", failed);
    try {
      if (check()) worker.postMessage(request, [request.input]);
    } catch {
      failed();
    }
  });
}

function eligibility(selection: SlicePin, grant: SlicePin | null, qualified: SlicePin | null) {
  if (!grant || !exact(grant, selection)) return "permission";
  if (!exact(qualified, grant)) return "unqualified";
  const { id, version, sha256 } = grant;
  return { id, version, sha256 };
}

/** Opt-in host adapter. Each invocation re-verifies, then owns a disposable worker. */
export function isolatedSlicer(publicKey: string, catalog: SignedCatalog, host: SliceHost) {
  const { lifetime } = host;
  const grant = host.grant && { ...host.grant };
  const qualified = host.qualified && { ...host.qualified };
  const limits = { ...host.limits };
  const signed = { ...catalog };
  const verify = verifier(publicKey, signed, host, (entry) => grant ? checkPackage(entry, grant) : "permission");

  return async function run(selection: SlicePin, source: Source, request: SliceJob): Promise<SliceResult> {
    const job = snapshot(request, lifetime, limits);
    if (job.status !== "ready") return job;
    const signal = AbortSignal.any([job.access, job.cancel]);
    const pin = eligibility(selection, grant, qualified);
    if (typeof pin === "string") {
      await refreshCatalog(publicKey, signed, signal);
      return { status: "blocked", reason: pin };
    }
    const result = await verify(pin, policy, source, signal);
    if (job.access.aborted) return { status: "access-lost" };
    if (job.cancel.aborted) return { status: "cancelled" };
    if (result.status === "blocked") return result;
    try {
      const invocation = { id: crypto.randomUUID(), input: job.input.buffer, module: result.module, limits };
      return await dispatch(invocation, job, result.current);
    } catch {
      return { status: "failed" };
    }
  };
}
