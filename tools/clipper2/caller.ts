import type { Recipe } from "@prism3d/cad";
import { refreshCatalog, type SignedCatalog } from "../../src/catalog";
import type { MeshOperation } from "../manifold/operation-profile";
import type { Selection } from "../manifold/profile";
import { admittedClipper } from "./admitted";

export { placeFixture, provisionTrialLedger } from "../manifold/admission-case";

interface Case {
  readonly publicKey: string;
  readonly catalog: SignedCatalog;
  readonly withdrawal: SignedCatalog;
  readonly operation: MeshOperation;
  readonly selection: Selection;
  readonly authorized: Selection;
  readonly qualified: Selection;
  readonly inventorySha256: string;
  readonly recipe: Recipe;
  readonly geometry: { stock: number[]; tool: number[] };
  readonly source: "release" | "cache";
  readonly mode: "ordinary" | "cancel" | "stale" | "withdraw";
}

export async function admittedCase(job: Case) {
  const { publicKey, catalog, withdrawal, operation, selection, authorized, qualified, inventorySha256, recipe,
    geometry, source, mode } = job;
  const lifetime = new AbortController().signal;
  let reads = 0;
  let current = true;
  const start = performance.now();
  const result = await admittedClipper({
    publicKey, catalog, operation, inventorySha256, grant: authorized, qualified, lifetime, current: () => current,
  }, {
    selected: selection, source, recipe, cancelOnStart: mode === "cancel",
    async beforeRead() {
      if (mode === "withdraw" && await refreshCatalog(publicKey, withdrawal, lifetime)) throw Error("Withdrawal failed");
    },
    beforeDelivery() {
      if (mode === "stale") current = false;
    },
    read() {
      reads++;
      return [geometry.stock, geometry.tool].map(bytes => new Blob([new Uint8Array(bytes)]));
    },
  });
  return { result, reads, elapsedMs: performance.now() - start };
}
