import { type Activation, type ExtensionHost, type Source, verifier } from "./activation";
import { type CadIdentity, type CadInvocation, cadReply, identity } from "./cad-messages";
import { type CadPin, checkPackage, exact, policy } from "./cad-pin";
import { refreshCatalog, type SignedCatalog } from "./catalog";
import { dispatch, type Outcome } from "./dispatch";
import { positive } from "./manifest";
import { MAX_IO_BYTES } from "./messages";

export { refreshCatalog, type CadPin };
export { cadGenerator, type GeneratorPin } from "./cad-generator";

export interface CadHost extends ExtensionHost {
  readonly grant: CadPin | null;
  readonly qualified: CadPin | null;
  readonly limits: {
    readonly inputBytes: number;
    readonly outputBytes: number;
    readonly timeoutMs: number;
  };
}

export interface CadJob extends CadIdentity {
  readonly input: Uint8Array;
  readonly expectedBytes: number;
  readonly timeoutMs: number;
  readonly access: AbortSignal;
  readonly cancel: AbortSignal;
}

export type CadResult =
  | (CadIdentity & { status: "complete"; output: ArrayBuffer })
  | Exclude<Outcome, { status: "complete" }>
  | { status: "blocked"; reason: "unqualified" };

function bounded(value: number, limit: number, maximum: number) {
  return positive(value) && positive(limit) && value <= limit && limit <= maximum;
}

function withinBudget(input: Uint8Array, expectedBytes: number, timeoutMs: number, limits: CadHost["limits"]) {
  return input instanceof Uint8Array && input.buffer instanceof ArrayBuffer &&
    bounded(input.byteLength, limits.inputBytes, MAX_IO_BYTES) &&
    bounded(expectedBytes, limits.outputBytes, MAX_IO_BYTES) &&
    bounded(timeoutMs, limits.timeoutMs, 5000);
}

function snapshot(request: CadJob, lifetime: AbortSignal | null, limits: CadHost["limits"]) {
  const { access, cancel, input, timeoutMs, expectedBytes, id, recipeSha256 } = request;
  if (!lifetime || lifetime.aborted || access.aborted) return { status: "access-lost" } as const;
  if (cancel.aborted) return { status: "cancelled" } as const;
  if (!identity(id, recipeSha256)) return { status: "invalid" } as const;
  if (!withinBudget(input, expectedBytes, timeoutMs, limits)) return { status: "limit" } as const;
  return {
    status: "ready", id, recipeSha256, expectedBytes, timeoutMs, input: new Uint8Array(input).buffer,
    access: AbortSignal.any([lifetime, access]), cancel,
  } as const;
}

type Ready = Extract<ReturnType<typeof snapshot>, { status: "ready" }>;
type Verified = Extract<Activation, { status: "verified" }>;

async function execute(job: Ready, result: Verified): Promise<CadResult> {
  const { id, recipeSha256, expectedBytes, input } = job;
  const invocation: CadInvocation = { id, recipeSha256, expectedBytes, input, module: result.module };
  try {
    const create = () => new Worker(new URL("./cad.worker.ts", import.meta.url), { type: "module" });
    const outcome = await dispatch(invocation, job, result.current, create, (data) => cadReply(data, invocation));
    if (outcome.status !== "complete") return outcome;
    // A withdrawal may have raced the resolved worker promise.
    if (job.access.aborted) return { status: "access-lost" };
    if (job.cancel.aborted) return { status: "cancelled" };
    const reason = result.current();
    return reason ? { status: "blocked", reason } : { id, recipeSha256, ...outcome };
  } catch {
    return { status: "failed" };
  }
}

/** The host projects a negotiated SDK job, not document-supplied authority. */
export function isolatedCad(publicKey: string, catalog: SignedCatalog, host: CadHost) {
  const { lifetime } = host;
  const grant = host.grant && { ...host.grant };
  const qualified = host.qualified && { ...host.qualified };
  const limits = { ...host.limits };
  const signed = { ...catalog };
  const verify = verifier(publicKey, signed, host, (entry) => grant ? checkPackage(entry, grant) : "permission");

  async function authorize(selection: CadPin, source: Source, signal: AbortSignal) {
    const allowed = grant && exact(grant, selection) ? grant : null;
    if (allowed && exact(qualified, allowed)) return verify(allowed, policy, source, signal);
    // Record signed withdrawals even if this invocation cannot be granted.
    const reason = await refreshCatalog(publicKey, signed, signal);
    return { status: "blocked", reason: reason ?? (allowed ? "unqualified" : "permission") } as const;
  }

  return async function run(selection: CadPin, source: Source, request: CadJob): Promise<CadResult> {
    const job = snapshot(request, lifetime, limits);
    if (job.status !== "ready") return job;
    const signal = AbortSignal.any([job.access, job.cancel]);
    const result = await authorize(selection, source, signal);
    if (job.access.aborted) return { status: "access-lost" };
    if (job.cancel.aborted) return { status: "cancelled" };
    return result.status === "blocked" ? result : execute(job, result);
  };
}
