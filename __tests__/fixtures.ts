import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { ExtensionManifest, ExtensionPolicy } from "@prism3d/extensions";

const encoder = new TextEncoder();
const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const slicing: ExtensionPolicy = {
  kind: "slicing-engine",
  runtime: "serial-v1",
  protocol: 2,
  permissions: ["input", "output", "progress"],
};
export const palette: ExtensionPolicy = {
  kind: "palette",
  runtime: "serial-v1",
  protocol: 1,
  permissions: ["input", "output"],
};

export function bundle(
  policy = slicing,
  module = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
  data = { name: "description.json", bytes: encoder.encode(JSON.stringify({ kind: policy.kind })) },
) {
  const files = [
    { role: "module", name: "main.wasm", bytes: module },
    { role: "data", ...data },
    { role: "license", name: "license.txt", bytes: encoder.encode("Test license placeholder") },
    { role: "notices", name: "notices.txt", bytes: encoder.encode("Prism3D test fixture") },
    { role: "source", name: "source.txt", bytes: encoder.encode("(module)") },
  ] as const;
  const manifest: ExtensionManifest = {
    ...policy,
    id: `test.${policy.kind}`,
    publisher: "prism3d",
    version: "1.0.0",
    host: { min: 1, max: 1 },
    protocol: { min: 1, max: policy.protocol },
    artifacts: files.map(({ role, name, bytes }) => ({ role, name, bytes: bytes.length, sha256: hash(bytes) })),
  };
  return { manifest, bytes: new Uint8Array(files.flatMap(({ bytes }) => Array.from(bytes))), pin: pinFor(manifest) };
}

export function pinFor(entry: Pick<ExtensionManifest, "id" | "version">) {
  return { id: entry.id, version: entry.version, sha256: hash(JSON.stringify(entry)) };
}

export function registry() {
  // Ephemeral fixture authority. No signing material is written or passed to the browser.
  const pair = generateKeyPairSync("ed25519");
  const { x } = pair.publicKey.export({ format: "jwk" });
  if (!x) throw new Error("Expected an Ed25519 public key");
  const publicKey = Buffer.from(x, "base64url").toString("hex");
  function signed(approved: readonly unknown[], changes: Record<string, unknown> = {}) {
    const payload = JSON.stringify({
      schema: 1,
      sequence: 1,
      expiresAt: 4102444800000,
      approved,
      revoked: [],
      ...changes,
    });
    return { payload, signature: sign(null, Buffer.from(payload), pair.privateKey).toString("hex") };
  }
  return { publicKey, signed };
}
