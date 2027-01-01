import { descriptor, engine, limits, operandBytes, signature, type Selection } from "./profile.ts";

export type AdditionalOperation = "mesh.union" | "mesh.intersection";
export type MeshOperation = "mesh.difference" | AdditionalOperation;

export function signatureFor(operation: MeshOperation) {
  return { ...signature, operation };
}

export function compatibility(selected: Selection & { caller?: string }, operation: MeshOperation) {
  const { adapter, target, caller } = selected;
  if (operation === "mesh.difference") return descriptor(adapter, target);
  return JSON.stringify({
    adapter, caller, engine, target, signature: signatureFor(operation), limits, operandBytes, toleranceMm: 0.001,
  });
}
