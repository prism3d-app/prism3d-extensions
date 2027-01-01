import { readCadLedger, release, reserve, settle, type CadLedger } from "./cad-ledger";
import { positive } from "./manifest";

// Fixed across cooperating tabs and releases using this ledger format.
// Missing storage is not a new ledger. Provisioning and crash recovery are
// separate host decisions, not admission operations.
export const cadAdmissionStorage = Object.freeze({
  name: "prism3d.extensions.cad-admission.v1", store: "ledger", key: "state",
});

type Failure = "busy" | "unavailable" | "uncertain" | "limit" | "unknown";
type Denied = { readonly status: Failure };
const refusal = (status: Failure): Denied => ({ status });

function openLedger(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(cadAdmissionStorage.name);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(Error("CAD ledger blocked"));
    };
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) return db.close();
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

type Change = (ledger: CadLedger) => CadLedger | Failure;

// Resolve on transaction commit, not get/put success. If a write aborts
// between reserve and settle, the previously committed charge stays active.
function update(db: IDBDatabase, change: Change): Promise<Failure | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(cadAdmissionStorage.store, "readwrite", { durability: "strict" });
    tx.onabort = () => reject(tx.error);
    if (tx.durability !== "strict") return tx.abort();
    const store = tx.objectStore(cadAdmissionStorage.store);
    const request = store.get(cadAdmissionStorage.key);
    let failure: Failure | null = "unavailable";
    request.onsuccess = () => {
      const ledger = readCadLedger(request.result);
      if (!ledger) return;
      const changed = change(ledger);
      if (typeof changed === "string") {
        failure = changed;
      } else {
        store.put(changed, cadAdmissionStorage.key);
        failure = null;
      }
    };
    tx.oncomplete = () => resolve(failure);
  });
}

async function exclusive<T>(use: (db: IDBDatabase) => Promise<T | Denied>): Promise<T | Denied> {
  try {
    return await navigator.locks.request(cadAdmissionStorage.name, { ifAvailable: true }, async lock => {
      if (!lock) return refusal("busy");
      const db = await openLedger();
      try { return await use(db); }
      finally { db.close(); }
    });
  } catch {
    return refusal("unavailable");
  }
}

type Accounted<T> = {
  readonly value: T;
  /** All bytes still live after this invocation, including any retirement allowance. */
  readonly retainedBytes: number;
};
type Settled<T> = { readonly status: "settled"; readonly value: T; readonly retained: string | null };

async function accounted<T>(work: () => Promise<Accounted<T> | undefined>) {
  try { return await work(); }
  catch { return undefined; }
}

/** Host-only accounting primitive. Does not grant authority or run an engine. */
export async function withCadReservation<T>(
  bytes: number, work: () => Promise<Accounted<T> | undefined>,
): Promise<Settled<T> | Denied> {
  if (!positive(bytes)) return refusal("limit");
  return exclusive<Settled<T>>(async db => {
    const id = crypto.randomUUID();
    const denied = await update(db, ledger => reserve(ledger, id, bytes));
    if (denied) return refusal(denied);
    const result = await accounted(work);
    if (!result) return refusal("uncertain");
    const { value, retainedBytes } = result;
    const unsettled = await update(db, ledger => settle(ledger, id, retainedBytes));
    if (unsettled) return refusal(unsettled);
    return { status: "settled" as const, value, retained: retainedBytes === 0 ? null : id };
  });
}

/** Call only after the charged owner's allocation has been accounted for. */
export function releaseCadRetention(id: string) {
  return exclusive<{ status: "released" }>(async db => {
    const denied = await update(db, ledger => release(ledger, id));
    return denied ? refusal(denied) : { status: "released" as const };
  });
}
