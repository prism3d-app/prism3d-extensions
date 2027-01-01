import type { BooleanRequest } from "@prism3d/cad/manifold";
import type { ExtensionPin } from "../../src/manifest";
import type { Invocation } from "../../src/messages";

// Test-only. One exact kernel, no selection of another ABI or larger budgets.
export const engine = "04b8df3987beaca6aa88bd543045fed6567e700c53f9861af0de233046a0e116";
export const policy = {
  kind: "cad-engine", runtime: "trial-manifold", protocol: 1, permissions: ["input", "output"],
} as const;
export const operandBytes = 65536;
export const limits = {
  maxInputBytes: 2 * operandBytes, maxOutputBytes: 262144, maxWorkingBytes: 32 * 1024 ** 2, timeoutMs: 10000,
};
const mesh = "mesh.xyz32.tri32.v1";
export const signature = { operation: "mesh.difference", version: 1, inputs: [mesh, mesh], outputs: [mesh] };

export function descriptor(adapter: string, target: string) {
  return JSON.stringify({ adapter, engine, target, signature, limits, operandBytes, toleranceMm: 0.001 });
}

export interface Selection extends ExtensionPin {
  readonly adapter: string;
  readonly target: string;
  readonly caller?: string;
}

export interface Request extends Invocation {
  readonly recipeSha256: string;
  readonly recipe: BooleanRequest["recipe"];
  readonly tool: Blob;
}
