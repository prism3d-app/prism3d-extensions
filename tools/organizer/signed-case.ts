import type { Values } from "@prism3d/cad/generator";
import { organizerDescription } from "@prism3d/cad/organizer";
import { cadAdmissionStorage } from "../../src/cad-admission";
import { refreshCatalog, type SignedCatalog } from "../../src/catalog";
import { expandAdmitted, type Binding } from "./admitted";
import { envelope, type Build } from "./protocol";
import type { LoadedGate } from "./transport";

const provider = organizerDescription({ engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) });

export function provisionTrialLedger() {
  const { name, store, key } = cadAdmissionStorage;
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    let fresh = false;
    request.onupgradeneeded = () => {
      fresh = true;
      request.result.createObjectStore(store).add({
        version: 1, ceilingBytes: envelope.ceilingBytes, residentBytes: envelope.residentBytes, active: null, retained: [],
      }, key);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.close();
      if (fresh) resolve();
      else reject(Error("Expected a fresh disposable partition"));
    };
  });
}

export function waitForOwnerRelease() {
  return navigator.locks.request(cadAdmissionStorage.name, () => {});
}

interface Trial {
  readonly publicKey: string;
  readonly catalog: SignedCatalog;
  readonly withdrawal: SignedCatalog;
  readonly selected: Binding;
  readonly authorized: Binding | null;
  readonly qualified: Binding | null;
  readonly loaded: Build;
  readonly source: "release" | "cache";
  readonly values: Values;
  readonly effect: "ordinary" | "stale" | "withdraw";
  readonly pause?: () => Promise<void>;
  readonly exposeCancel?: (cancel: () => void) => void;
  readonly exposeGrantLoss?: (lose: () => void) => void;
  readonly afterLoaded?: LoadedGate;
}

export async function signedCase(trial: Trial) {
  const { publicKey, catalog, withdrawal, selected, authorized, qualified, loaded, source, values, effect, pause, exposeCancel } = trial;
  const lifetime = new AbortController().signal;
  const cancellation = new AbortController();
  exposeCancel?.(() => cancellation.abort());
  let grant = authorized;
  trial.exposeGrantLoss?.(() => { grant = null; });
  let revision = "bin-1";
  const start = performance.now();
  const result = await expandAdmitted({
    publicKey, catalog, loaded, lifetime, provider,
    current: () => ({ revision, grant, qualified }),
  }, {
    selected, revision, source, values, cancel: cancellation.signal,
    ...(trial.afterLoaded ? { afterLoaded: trial.afterLoaded } : {}),
    async beforePreview() {
      await pause?.();
      if (effect === "withdraw" && await refreshCatalog(publicKey, withdrawal, lifetime)) throw Error("Withdrawal failed");
    },
    async beforeDelivery() {
      if (effect === "stale") revision = "bin-2";
    },
  });
  return { result, elapsedMs: performance.now() - start };
}
