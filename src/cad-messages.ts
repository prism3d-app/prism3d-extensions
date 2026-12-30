import { fields, positive, record } from "./manifest";
import { type Execution, type Invocation, invocation, MAX_IO_BYTES, reply } from "./messages";

export interface CadIdentity {
  readonly id: string;
  readonly recipeSha256: string;
}

export interface CadInvocation extends Invocation, CadIdentity {
  readonly expectedBytes: number;
}

export function digest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function identity(id: unknown, recipeSha256: unknown) {
  return typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) && digest(recipeSha256);
}

export function cadInvocation(value: unknown): value is CadInvocation {
  if (!fields(value, ["id", "recipeSha256", "module", "input", "expectedBytes"])) return false;
  const { recipeSha256, expectedBytes, ...job } = value;
  return invocation(job) && identity(job.id, recipeSha256) && positive(expectedBytes) && expectedBytes <= MAX_IO_BYTES;
}

export function cadReply(value: unknown, request: CadInvocation): Execution {
  if (!record(value) || value["recipeSha256"] !== request.recipeSha256) return { status: "invalid" };
  const { recipeSha256: _, ...message } = value;
  const result = reply(message, request.id);
  if (result.status === "complete" && result.output.byteLength !== request.expectedBytes) return { status: "invalid" };
  return result;
}
