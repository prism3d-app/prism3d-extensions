import { limits, operandBytes, type Selection } from "../manifold/profile.ts";
import { signatureFor, type MeshOperation } from "../manifold/operation-profile.ts";

export const engine = "4eb29f586bb24dcb3fb58c6055fbcc958e5813e6b67b4947a5bbd843bc01fe93";
export const moduleBytes = 105836;
export const policy = {
  kind: "cad-engine", runtime: "trial-clipper2", protocol: 1, permissions: ["input", "output"],
} as const;
export const domain = Object.freeze({
  gridPerMm: 4096, coordinateMm: 256, operandVertices: 128, operandFaces: 252, resultFaces: 1024, toleranceMm: 0.001,
});

export function compatibility({ adapter, caller, target }: Selection, operation: MeshOperation) {
  return JSON.stringify({
    adapter, caller, engine, target, signature: signatureFor(operation), limits, operandBytes, domain,
  });
}
