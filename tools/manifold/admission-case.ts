import type { Recipe } from "@prism3d/cad";
import { cadAdmissionStorage } from "../../src/cad-admission";
import { refreshCatalog, type SignedCatalog } from "../../src/catalog";
import { evaluateAdmitted } from "./admitted";
import { envelope } from "./admission-limits";
import type { Inputs } from "./exercise";
import type { Selection } from "./profile";

export function provisionTrialLedger() {
  const { name, store, key } = cadAdmissionStorage;
  return new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    let fresh = false;
    open.onupgradeneeded = () => {
      fresh = true;
      open.result.createObjectStore(store).add({
        version: 1, ceilingBytes: envelope.ceilingBytes, residentBytes: envelope.residentBytes, active: null, retained: [],
      }, key);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      open.result.close();
      if (fresh) resolve();
      else reject(Error("Trial requires a fresh storage partition"));
    };
  });
}

interface Case {
  readonly selection: Selection;
  readonly authorized: Selection;
  readonly qualified: Selection;
  readonly publicKey: string;
  readonly catalog: SignedCatalog;
  readonly withdrawal: SignedCatalog;
  readonly inventorySha256: string;
  readonly recipe: Recipe;
  readonly geometry: Inputs;
  readonly mode: "cancel" | "ordinary" | "stale" | "withdraw";
  readonly source: "cache" | "release";
  readonly pause?: () => Promise<void>;
}

export async function admittedCase(job: Case) {
  const { selection, authorized, qualified, publicKey, catalog, withdrawal, inventorySha256, recipe, geometry, mode, source, pause } = job;
  const lifetime = new AbortController().signal;
  let revision = "stock-1";
  let reads = 0;
  const start = performance.now();
  const result = await evaluateAdmitted({
    publicKey, catalog, inventorySha256, lifetime,
    current: () => ({ revision, grant: authorized, qualified }),
  }, {
    selected: selection, recipe, revision, source, cancel: new AbortController().signal,
    cancelOnStart: mode === "cancel",
    async beforeInputs() {
      await pause?.();
      if (mode === "withdraw" && await refreshCatalog(publicKey, withdrawal, lifetime)) throw Error("Withdrawal failed");
    },
    async read() {
      reads++;
      return [geometry.stock, geometry.tool].map(bytes => new Blob([new Uint8Array(bytes)]));
    },
    async beforeDelivery() {
      if (mode === "stale") revision = "stock-2";
    },
  });
  return { result, reads, elapsedMs: performance.now() - start };
}
