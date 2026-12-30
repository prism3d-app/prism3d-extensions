import { createHash } from "node:crypto";
import type { CadPin, GeneratorPin } from "@prism3d/extensions/cad";
import { bundle, pinFor } from "./fixtures";
import { serial } from "./modules";

const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
export const cadPolicy = {
  kind: "cad-engine", runtime: "cad-v1", protocol: 1, permissions: ["input", "output"],
} as const;
export const cadLimits = { inputBytes: 8, outputBytes: 4, timeoutMs: 5000 };
// Increment the first coordinate. On a leading zero, leave partial work in
// memory and spin until the host terminates this worker.
const shift = [
  0x41, 0, 0x41, 0, 0x2d, 0, 0, 0x41, 1, 0x6a, 0x3a, 0, 0,
  0x41, 0, 0x2d, 0, 0, 0x41, 1, 0x46, 0x04, 0x40,
  0x03, 0x40, 0x0c, 0, 0x0b, 0x0b, 0x20, 0,
];

export function cadModule(code = shift, options: Parameters<typeof serial>[1] = {}) {
  return serial(code, { exportName: "evaluate", ...options });
}

export function cadBundle(id = "test.shift", module = cadModule()) {
  const descriptor = {
    adapterSha256: hash("reviewed shift adapter"), operation: "fixture.shift", operationVersion: 1,
    input: "xyz.u8", output: "xyz.u8", target: "fixture.wasm32",
  };
  const item = bundle(cadPolicy, module, {
    name: "compatibility.json", bytes: new TextEncoder().encode(JSON.stringify(descriptor)),
  });
  const manifest = { ...item.manifest, id };
  const selection: CadPin = {
    ...pinFor(manifest), runtime: "cad-v1", engineSha256: hash(module), ...descriptor,
  };
  return { manifest, selection, bytes: item.bytes };
}

export const command = {
  protocol: 1, command: "fixture.place", version: 2, parameters: [],
  dependencies: [{
    operation: "fixture.shift", version: 1, toleranceMm: 0.01,
    inputs: [{ id: "point", representation: "xyz.u8" }], output: { id: "placed", representation: "xyz.u8" },
  }],
  expansion: [{ outputId: "placed", parameters: {} }],
} as const;

export function generatorBundle(json = JSON.stringify(command), module?: Uint8Array<ArrayBuffer>) {
  const item = bundle({ kind: "cad-generator", runtime: "cad-data-v1", protocol: 1, permissions: [] }, module, {
    name: "declaration.json", bytes: new TextEncoder().encode(json),
  });
  const selection: GeneratorPin = {
    ...item.pin, command: command.command, commandVersion: command.version, declarationSha256: hash(json),
  };
  return { ...item, selection, json };
}
