// Tiny wasm32 fixtures, with section lengths derived from the byte arrays (all less than 128).
// (module (import "host" "memory" (memory 1 1)) (func (export "run") (param i32) (result i32) ...))
export const programs = {
  echo: [0x20, 0], // local.get 0
  grow: [0x41, 1, 0x40, 0], // memory.grow 1 returns -1 on refusal
  overflow: [0x41, 0x81, 0x80, 2], // i32.const 32769
  trap: [0], // unreachable
};

function section(id: number, ...bytes: number[]) {
  return [id, bytes.length, ...bytes];
}

export function serial(
  code: readonly number[] = programs.echo,
  options: {
    readonly operation?: string;
    readonly exportName?: string;
    readonly pages?: number;
    readonly table?: boolean;
    readonly type?: number;
  } = {},
) {
  const memory = Array.from(new TextEncoder().encode("memory"));
  const operation = Array.from(new TextEncoder().encode(options.operation ?? ""));
  const entry = Array.from(new TextEncoder().encode(options.exportName ?? "run"));
  const host = [4, 104, 111, 115, 116];
  const extra = operation.length ? [...host, operation.length, ...operation, 0, 0] : [];
  const index = extra.length ? 1 : 0;
  const pages = options.pages ?? 1;
  const body = [0, ...code, 0x0b];
  return new Uint8Array([
    0,
    97,
    115,
    109,
    1,
    0,
    0,
    0,
    ...section(1, 1, 0x60, 1, options.type ?? 0x7f, 1, options.type ?? 0x7f),
    ...section(2, 1 + index, ...host, memory.length, ...memory, 2, 1, pages, pages, ...extra),
    ...section(3, 1, 0),
    ...(options.table ? section(4, 1, 0x70, 0, 1) : []),
    ...section(7, 1, entry.length, ...entry, 0, index),
    ...section(10, 1, body.length, ...body),
  ]);
}
