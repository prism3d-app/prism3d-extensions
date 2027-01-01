import { fields, positive } from "./manifest";

interface Charge {
  readonly id: string;
  readonly bytes: number;
}

export interface CadLedger {
  readonly version: 1;
  readonly ceilingBytes: number;
  readonly residentBytes: number;
  readonly active: Charge | null;
  readonly retained: readonly Charge[];
}

const maxRetained = 64;

function charge(value: unknown): value is Charge {
  return fields(value, ["id", "bytes"]) && typeof value["id"] === "string"
    && value["id"].length === 36 && positive(value["bytes"]);
}

function header(value: unknown): value is CadLedger {
  return fields(value, ["version", "ceilingBytes", "residentBytes", "active", "retained"])
    && value["version"] === 1 && positive(value["ceilingBytes"]) && positive(value["residentBytes"])
    && (value["active"] === null || charge(value["active"]))
    && Array.isArray(value["retained"]) && value["retained"].length <= maxRetained;
}

function capacity({ ceilingBytes, residentBytes, retained }: CadLedger) {
  return retained.reduce((left, item) => left - item.bytes, ceilingBytes - residentBytes);
}

export function readCadLedger(value: unknown): CadLedger | null {
  if (!header(value) || !value.retained.every(charge)) return null;
  const ids = new Set(value.retained.map(item => item.id));
  if (ids.size !== value.retained.length || (value.active && ids.has(value.active.id))) return null;
  return capacity(value) >= (value.active?.bytes ?? 0) ? value : null;
}

export function reserve(ledger: CadLedger, id: string, bytes: number) {
  if (ledger.active) return "uncertain";
  if (bytes > capacity(ledger) || ledger.retained.length >= maxRetained) return "limit";
  return { ...ledger, active: { id, bytes } };
}

/** Only a trusted owner that has accounted for disposal and live allocations may settle. */
export function settle(ledger: CadLedger, id: string, retainedBytes: number) {
  const { active } = ledger;
  if (!active || active.id !== id) return "uncertain";
  if (retainedBytes !== 0 && (!positive(retainedBytes) || retainedBytes > active.bytes)) return "uncertain";
  const retained = retainedBytes ? [...ledger.retained, { id, bytes: retainedBytes }] : ledger.retained;
  return { ...ledger, active: null, retained };
}

export function release(ledger: CadLedger, id: string) {
  if (ledger.active) return "uncertain";
  const retained = ledger.retained.filter(item => item.id !== id);
  return retained.length === ledger.retained.length ? "unknown" : { ...ledger, retained };
}
