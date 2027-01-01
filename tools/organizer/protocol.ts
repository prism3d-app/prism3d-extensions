export const fields = ["columns", "rows", "heightUnits", "wallMm", "dividers", "lip", "magnets"] as const;
export type Field = (typeof fields)[number];
type Scalars = Record<Field, number>;
export type Identity = { id: string; requestSha256: string };
export type Request = Identity & { wasm: Uint8Array<ArrayBuffer>; scalars: Scalars };
export type Response = Identity & {
  result: [{ outputId: "bin"; parameters: Scalars }] | { invalidCombination: Field[] };
};
export type Loaded = Identity & { phase: "loaded" };
export type Execute = Identity & { phase: "execute" };
export type Fault = Identity & { phase: "fault"; reason: "trap" | "failed" };

export function sameInvocation(a: Identity, b: Identity) {
  return a.id === b.id && a.requestSha256 === b.requestSha256;
}

export const buildSha256 = "30dd6e66fb1ac3215dc297bc96ab01ff1bca0dc9b37c9ffba50ed304f7fa001d";
export const declarationSha256 = "32a9ce3d20d50d6da80327b4f4109c980f2bd0dd7c6cbc6a1442d1dc81f2f91f";
export const policy = {
  kind: "cad-generator", runtime: "organizer-expand-v1", protocol: 1, permissions: ["input", "output"],
} as const;
export const limits = { maxSteps: 1, maxOutputBytes: 2048, timeoutMs: 1000 } as const;
const MiB = 1024 ** 2;
// Test credits only; retired charges stay booked until the partition closes.
export const envelope = { maxPackageBytes: 128 * 1024, ceilingBytes: 1024 * MiB, residentBytes: 256 * MiB, jobBytes: 128 * MiB };

export interface Build {
  readonly adapter: string;
  readonly worker: string;
  readonly target: string;
}

export function compatibility({ adapter, worker, target }: Build) {
  return JSON.stringify({
    command: "organizer", version: 1, abi: "scalar-tag-v1", declarationSha256, buildSha256,
    adapter, worker, target, limits, envelope,
  });
}
