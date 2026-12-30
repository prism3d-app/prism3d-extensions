import { fields } from "./manifest";

// The serial and synthetic CAD adapters each use one 64 KiB page. Keep replies and requests
// below half a page, leaving room for private calculations. Larger engines need their own adapter.
export const MAX_IO_BYTES = 32 * 1024;
export const MAX_MODULE_BYTES = 1024 * 1024;

export interface Invocation {
  readonly id: string;
  readonly module: Blob;
  readonly input: ArrayBuffer;
}

export type Execution =
  | { readonly status: "complete"; readonly output: ArrayBuffer }
  | { readonly status: "refused" | "limit" | "trap" | "invalid" };

function buffer(value: unknown): value is ArrayBuffer {
  if (!(value instanceof ArrayBuffer) || ("resizable" in value && value.resizable)) return false;
  return value.byteLength > 0 && value.byteLength <= MAX_IO_BYTES;
}

export function invocation(value: unknown): value is Invocation {
  if (!fields(value, ["id", "module", "input"])) return false;
  const { id, module, input } = value;
  return (
    typeof id === "string" &&
    /^[a-f0-9-]{36}$/.test(id) &&
    module instanceof Blob &&
    module.size <= MAX_MODULE_BYTES &&
    buffer(input)
  );
}

export function reply(value: unknown, id: string): Execution {
  if (fields(value, ["id", "status", "output"]) && value["id"] === id && value["status"] === "complete") {
    const output = value["output"];
    if (buffer(output)) return { status: "complete", output };
  }
  if (fields(value, ["id", "status"]) && value["id"] === id) {
    const status = value["status"];
    if (failure(status)) return { status };
  }
  return { status: "invalid" };
}

function failure(value: unknown): value is "trap" | "limit" | "refused" {
  return value === "trap" || value === "limit" || value === "refused";
}
