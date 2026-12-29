import { fields, positive } from "./manifest";
import type { Execution, Invocation } from "./messages";

export interface SliceLimits {
  readonly inputBytes: number;
  readonly scratchBytes: number;
  readonly outputBytes: number;
}

export const MEMORY_PAGES = 16;
export const MAX_MODULE = 1024 * 1024;
export const MAX_BUFFER = MEMORY_PAGES * 65536;

export interface SliceInvocation extends Invocation {
  readonly limits: SliceLimits;
}

export function limitsValid(limits: unknown): limits is SliceLimits {
  return fields(limits, ["inputBytes", "scratchBytes", "outputBytes"]) &&
    Object.values(limits).every((bytes) => positive(bytes) && bytes <= MAX_BUFFER);
}

function buffer(value: unknown, max: number): value is ArrayBuffer {
  return value instanceof ArrayBuffer && !value.resizable && positive(value.byteLength) && value.byteLength <= max;
}

export function sliceInvocation(value: unknown): value is SliceInvocation {
  if (!fields(value, ["id", "module", "input", "limits"])) return false;
  const { id, module, input, limits } = value;
  return typeof id === "string" && /^[a-f0-9-]{36}$/.test(id) &&
    module instanceof Blob && module.size <= MAX_MODULE && limitsValid(limits) && buffer(input, limits.inputBytes);
}

export function sliceReply(
  value: unknown,
  { id, limits }: SliceInvocation,
  last: number,
): Execution | { status: "progress"; percent: number } {
  if (fields(value, ["id", "status", "percent"]) && value["id"] === id && value["status"] === "progress") {
    const percent = value["percent"];
    if (positive(percent) && percent > last && percent < 100) return { status: "progress", percent };
  }
  if (fields(value, ["id", "status", "output"]) && value["id"] === id && value["status"] === "complete") {
    const output = value["output"];
    if (buffer(output, limits.outputBytes)) return { status: "complete", output };
  }
  if (fields(value, ["id", "status"]) && value["id"] === id) {
    const status = value["status"];
    if (status === "trap" || status === "limit" || status === "refused") return { status };
  }
  return { status: "invalid" };
}
