import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { type ExtensionManifest, type ExtensionPin, fields, identifier, manifest, positive, record } from "./manifest";

export interface SignedCatalog {
  readonly payload: string;
  readonly signature: string;
}

interface Identity {
  readonly id: string;
  readonly version: string;
}

interface Catalog {
  readonly schema: 1;
  readonly sequence: number;
  readonly expiresAt: number;
  readonly approved: readonly (Identity & Record<string, unknown>)[];
  readonly revoked: readonly Identity[];
}

const utf8 = new TextEncoder();
const registryKey = "prism3d.extensions.registry.v1";
const versionKey = ({ id, version }: Identity) => `prism3d.extensions.pin:${id}:${version}`;

function identity(value: unknown): value is Identity & Record<string, unknown> {
  return record(value) && identifier(value["id"]) && identifier(value["version"]);
}

function revocation(value: unknown): value is Identity {
  return fields(value, ["id", "version"]) && identity(value);
}

function catalog(value: unknown): value is Catalog {
  return (
    fields(value, ["schema", "sequence", "expiresAt", "approved", "revoked"]) &&
    value["schema"] === 1 &&
    positive(value["sequence"]) &&
    positive(value["expiresAt"]) &&
    Array.isArray(value["approved"]) &&
    value["approved"].every(identity) &&
    Array.isArray(value["revoked"]) &&
    value["revoked"].every(revocation)
  );
}

async function authenticate(publicKey: string, { payload, signature }: SignedCatalog) {
  try {
    const key = await crypto.subtle.importKey("raw", hexToBytes(publicKey), "Ed25519", false, ["verify"]);
    const bytes = utf8.encode(payload);
    if (!(await crypto.subtle.verify("Ed25519", key, hexToBytes(signature), bytes))) return null;
    const parsed: unknown = JSON.parse(payload);
    // Reject duplicate keys and ambiguous encodings before deriving any manifest pins.
    if (!catalog(parsed) || JSON.stringify(parsed) !== payload) return null;
    return { catalog: parsed, digest: bytesToHex(sha256(bytes)) };
  } catch {
    return null;
  }
}

/** Called under the origin lock. Record withdrawals even when the requested package cannot load. */
function remember(current: Catalog, digest: string) {
  const previous = localStorage.getItem(registryKey);
  const stamp = `${current.sequence}:${digest}`;
  if (previous !== null && previous !== stamp) {
    const sequence = Number(previous.split(":")[0]);
    if (!positive(sequence) || current.sequence <= sequence) return false;
  }
  // Advance first: even a quota failure writing tombstones must fence off older tabs.
  localStorage.setItem(registryKey, stamp);
  for (const item of current.revoked) localStorage.setItem(versionKey(item), "revoked");
  return true;
}

type Refusal = "missing" | "revoked" | "manifest" | "pin";

function matchesPin(entry: ExtensionManifest, pin: ExtensionPin, known: string | null) {
  const digest = bytesToHex(sha256(utf8.encode(JSON.stringify(entry))));
  return pin.sha256 === digest && (known === null || known === digest);
}

function select(current: Catalog, pin: ExtensionPin): ExtensionManifest | Refusal {
  if (!identity(pin)) return "missing";
  const known = localStorage.getItem(versionKey(pin));
  if (known === "revoked") return "revoked";
  const matches = current.approved.filter(({ id, version }) => id === pin.id && version === pin.version);
  if (!matches.length) return "missing";
  const [entry] = matches;
  if (matches.length !== 1 || !manifest(entry)) return "manifest";
  return matchesPin(entry, pin, known) ? entry : "pin";
}

type Changed = "stale" | "expired" | "revoked";
export type CatalogFailure = Refusal | Changed | "catalog" | "unavailable";
interface Approval {
  readonly entry: ExtensionManifest;
  readonly confirmPin: () => Promise<Changed | null>;
  readonly current: () => Changed | null;
}

async function withCatalog<T>(
  publicKey: string,
  signed: SignedCatalog,
  signal: AbortSignal,
  use: (catalog: Catalog, digest: string) => T,
): Promise<T | CatalogFailure> {
  const verified = await authenticate(publicKey, signed);
  if (!verified) return "catalog";
  const { catalog, digest } = verified;
  return navigator.locks.request<T | CatalogFailure>(registryKey, { signal }, () => {
    signal.throwIfAborted();
    if (!remember(catalog, digest)) return "stale";
    if (catalog.expiresAt <= Date.now()) return "expired";
    return use(catalog, digest);
  });
}

/** Apply signed withdrawals even when no package is eligible for a job. */
export async function refreshCatalog(publicKey: string, signed: SignedCatalog, signal: AbortSignal) {
  try {
    return await withCatalog(publicKey, signed, signal, () => null);
  } catch {
    return signal.aborted ? "cancelled" as const : "unavailable" as const;
  }
}

export function approval(
  publicKey: string,
  signed: SignedCatalog,
  pin: ExtensionPin,
  source: "release" | "cache",
  signal: AbortSignal,
): Promise<Approval | CatalogFailure> {
  return withCatalog<Approval | CatalogFailure>(publicKey, signed, signal, (catalog, digest) => {
    const entry = select(catalog, pin);
    if (typeof entry === "string") return entry;
    if (source === "cache" && localStorage.getItem(versionKey(pin)) === null) return "unavailable";
    // A newer tab can withdraw the build while the bytes are in flight. Only pin a complete install.
    function changed(): Changed | null {
      if (localStorage.getItem(registryKey) !== `${catalog.sequence}:${digest}`) return "stale";
      if (localStorage.getItem(versionKey(pin)) === "revoked") return "revoked";
      if (catalog.expiresAt <= Date.now()) return "expired";
      return null;
    }
    function confirmPin(): Changed | null {
      signal.throwIfAborted();
      if (source === "cache") return current();
      const failure = changed();
      if (failure) return failure;
      localStorage.setItem(versionKey(pin), pin.sha256);
      return null;
    }
    // Read-only after install: a running job must never restore a cleared pin.
    const current = () => changed() ?? (localStorage.getItem(versionKey(pin)) === pin.sha256 ? null : "stale");
    return { entry, confirmPin: () => navigator.locks.request(registryKey, { signal }, confirmPin), current };
  });
}
