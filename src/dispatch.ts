import type { Failure } from "./activation";
import type { Execution, Invocation } from "./messages";

interface Lifetime {
  readonly access: AbortSignal;
  readonly cancel: AbortSignal;
  readonly timeoutMs: number;
}

export type Outcome =
  | Execution
  | { status: "blocked"; reason: Failure }
  | { status: "access-lost" | "cancelled" | "timeout" | "failed" };

/** One verified invocation. Only the runtime-specific decoder can accept a
 * message. A nonterminal update leaves the original deadline in force. */
export function dispatch(
  request: Invocation,
  job: Lifetime,
  current: () => Failure | null,
  create: () => Worker,
  decode: (data: unknown) => Execution | undefined,
): Promise<Outcome> {
  const { access } = job;
  const deadline = performance.now() + job.timeoutMs;
  const worker = create();
  return new Promise((resolve) => {
    const lost = () => finish({ status: "access-lost" });
    const cancel = () => finish({ status: "cancelled" });
    const failed = () => finish({ status: "failed" });
    const timeout = () => finish({ status: "timeout" });
    const timer = setTimeout(timeout, job.timeoutMs);
    const watch = setInterval(check, 50);
    function finish(result: Outcome) {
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
      try {
        const result = decode(data);
        if (result) finish(result);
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
