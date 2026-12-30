export function name(text: string) {
  return [text.length, ...new TextEncoder().encode(text)];
}

export function section(id: number, ...body: number[]) {
  return [id, body.length, ...body];
}

// After Wasm validation checked section framing and LEBs, require the
// exact reviewed prefix through section 10, followed only by its code.
export function codeOnly(bytes: Uint8Array, header: readonly number[]) {
  if (!header.every((byte, offset) => bytes[offset] === byte)) return false;
  let size = 0;
  let offset = header.length;
  for (let shift = 0; shift <= 28; shift += 7) {
    const byte = bytes[offset++]!;
    size += (byte & 127) * 2 ** shift;
    if (byte < 128) return offset + size === bytes.length;
  }
  return false;
}
