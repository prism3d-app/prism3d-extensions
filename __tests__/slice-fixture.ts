import { createHash } from "node:crypto";
import type { SlicePin } from "@prism3d/extensions/slicer";
import { bundle, pinFor } from "./fixtures";

const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const name = (value: string) => [value.length, ...new TextEncoder().encode(value)];
const section = (id: number, ...body: number[]) => [id, body.length, ...body];
const zero = [0x41, 0];
const length = [0x20, 0];
const scratch = [...zero, ...length, 0x10, 0];
const read = [...zero, ...zero, ...length, 0x10, 1];
const write = [...zero, ...length, 0x10, 2];
const progress = [0x41, 25, 0x10, 3];

export const code = {
  // Save input, overwrite its first byte, restore from scratch and export.
  echo: [...scratch, ...zero, ...zero, 0x3a, 0, 0, ...read, ...write, ...progress, ...length],
  // Emit partial output and spin forever on a leading zero, otherwise succeed.
  interruptible: [
    ...write, ...progress, ...zero, 0x2d, 0, 0, 0x45, 0x04, 0x40,
    0x03, 0x40, 0x0c, 0, 0x0b, 0x0b, ...length,
  ],
  scratchOverflow: [...write, ...scratch, ...scratch, ...length],
  outputOverflow: [...write, ...write, ...length],
  badRead: [...read, ...write, ...length],
  badPointer: [0x41, 0x7f, ...length, 0x10, 2, ...length],
  badProgress: [...write, ...progress, ...progress, ...length],
  mismatch: [...write, ...zero],
  grow: [...write, 0x41, 1, 0x40, 0],
  trap: [...write, 0],
};

export function wasm(body = code.echo, operation = "write", pages = 16) {
  const fn = [0, ...body, 0x0b];
  const host = name("host");
  return new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, 4, 96, 2, 127, 127, 0, 96, 3, 127, 127, 127, 0, 96, 1, 127, 0, 96, 1, 127, 1, 127),
    ...section(2, 5,
      ...host, ...name("memory"), 2, 1, pages, pages,
      ...host, ...name("scratch"), 0, 0,
      ...host, ...name("read"), 0, 1,
      ...host, ...name(operation), 0, 0,
      ...host, ...name("progress"), 0, 2,
    ),
    ...section(3, 1, 3),
    ...section(7, 1, ...name("slice"), 0, 4),
    ...section(10, 1, fn.length, ...fn),
  ]);
}

export const slicePolicy = {
  kind: "slicing-engine",
  runtime: "slice-v1",
  protocol: 1,
  permissions: ["input", "output", "progress"],
} as const;
export const limits = { inputBytes: 8, scratchBytes: 3, outputBytes: 3 };

export function synthetic(distributionId = "test.one", module = wasm()) {
  // Normalized protocol-1 fields. The two distributions intentionally share
  // the same release, target and preset names, but not their identities.
  const distribution = {
    id: distributionId, repository: `https://example.invalid/${distributionId}`, release: "1", commit: "a".repeat(40),
  };
  const preset = (id: string) => ({ id, sha256: hash(`${distributionId}:${id}`) });
  const profiles = {
    distributionId, catalogVersion: "1", catalogSha256: hash(`profiles:${distributionId}`),
    machine: preset("machine"), process: preset("process"), filaments: [preset("filament")],
  };
  const target = { printer: "test", nozzleMicrons: 400 };
  const descriptor = {
    distributionId,
    adapterSha256: hash("synthetic adapter"),
    catalogSha256: profiles.catalogSha256,
    combinationSha256: hash(JSON.stringify([distribution, profiles, target, "summary"])),
  };
  const item = bundle(slicePolicy, module, {
    name: "compatibility.json",
    bytes: new TextEncoder().encode(JSON.stringify(descriptor)),
  });
  const manifest = { ...item.manifest, id: `package.${distributionId}` };
  const selection: SlicePin = {
    ...pinFor(manifest), ...descriptor, runtime: "slice-v1", artifactSha256: hash(module),
  };
  return { manifest, bytes: item.bytes, selection };
}
