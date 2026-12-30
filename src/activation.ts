import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { approval, type CatalogFailure, type SignedCatalog } from "./catalog";
import { compatible, type ExtensionManifest, type ExtensionPin, type ExtensionPolicy } from "./manifest";

export interface ExtensionHost {
  /** Same-origin directory ending in a slash, chosen by the trusted release. */
  readonly assetBase: string;
  /** Abort on logout or any change to host permissions. Null means no access. */
  readonly lifetime: AbortSignal | null;
}

export type Failure = CatalogFailure | "incompatible" | "permission" | "integrity" | "cancelled";
export type Activation =
  | { readonly status: "blocked"; readonly reason: Failure }
  | {
      readonly status: "verified";
      readonly pin: ExtensionPin;
      readonly manifest: ExtensionManifest;
      readonly module: Blob;
      readonly data: ReadonlyMap<string, Blob>;
      readonly current: () => Failure | null;
    };

// Cache Storage has no AbortSignal option. Stop waiting; a pending cache put
// can finish, but cannot advance the installation pin after cancellation.
async function waitForCache<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  const stopped = Promise.withResolvers<never>();
  const cancel = () => stopped.reject(signal.reason);
  signal.addEventListener("abort", cancel);
  try {
    signal.throwIfAborted();
    return await Promise.race([pending, stopped.promise]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

// A rejected response must not get to delay or replace the job's outcome.
function discard(body: ReadableStream | ReadableStreamDefaultReader) {
  void body.cancel().catch(() => {});
}

function packageBody(response: Response | null | undefined) {
  if (response?.status === 200 && response.body) return response.body;
  if (response?.body) discard(response.body);
  return response?.ok ? "integrity" as const : "unavailable" as const;
}

async function readPackage(body: ReadableStream<Uint8Array>, size: number, signal: AbortSignal) {
  const reader = body.getReader();
  const stop = () => discard(reader);
  signal.addEventListener("abort", stop);
  try {
    signal.throwIfAborted();
    const bytes = new Uint8Array(size);
    let offset = 0;
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return offset === size ? bytes : null;
      if (value.length > size - offset) return null;
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

function verify(bytes: Uint8Array<ArrayBuffer>, entry: ExtensionManifest) {
  let offset = 0;
  let module: Blob | null = null;
  const data = new Map<string, Blob>();
  for (const file of entry.artifacts) {
    const part = bytes.subarray(offset, offset + file.bytes);
    if (bytesToHex(sha256(part)) !== file.sha256) return null;
    if (file.role === "module") {
      if (!WebAssembly.validate(part)) return null;
      module = new Blob([part]);
    }
    if (file.role === "data") data.set(file.name, new Blob([part]));
    offset += file.bytes;
  }
  return module && { module, data };
}

function blocked(reason: Failure): Activation {
  return { status: "blocked", reason };
}

export type Source = "release" | "cache";

function localDirectory(base: URL) {
  return (
    base.origin === location.origin &&
    ["http:", "https:"].includes(base.protocol) &&
    !base.username &&
    !base.password &&
    !base.search &&
    !base.hash &&
    base.pathname.endsWith("/")
  );
}

function releaseFile(assetBase: string, filename: string, signal: AbortSignal) {
  const base = new URL(assetBase, location.origin);
  if (!assetBase.trim() || !localDirectory(base)) return null;
  return fetch(new URL(filename, base), {
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal,
  });
}

async function load(
  assetBase: string,
  pin: ExtensionPin,
  entry: ExtensionManifest,
  source: Source,
  signal: AbortSignal,
) {
  // A session-specific ingress prefix must never be persisted in a cache key.
  const filename = `${pin.sha256}.bin`;
  const path = new URL(`/extensions/${filename}`, location.origin).href;
  signal.throwIfAborted();
  const cache = await waitForCache(caches.open("prism3d.extensions.v1"), signal);
  const response = source === "cache"
    ? await waitForCache(cache.match(path), signal)
    : await releaseFile(assetBase, filename, signal);
  const body = packageBody(response);
  if (typeof body === "string") return body;
  const bytes = await readPackage(
    body,
    entry.artifacts.reduce((size, file) => size + file.bytes, 0),
    signal,
  );
  signal.throwIfAborted();
  if (!bytes) return "integrity" as const;
  const artifacts = verify(bytes, entry);
  if (!artifacts) return "integrity" as const;
  if (source === "release") await waitForCache(cache.put(path, new Response(bytes)), signal);
  return artifacts;
}

function authorize(entry: ExtensionManifest, policy: ExtensionPolicy): Failure | null {
  if (!compatible(entry, policy)) return "incompatible";
  if (!entry.permissions.every((permission) => policy.permissions.includes(permission))) return "permission";
  return null;
}

/** Only the trusted release constructs a store. Neither pins nor fetched bytes choose a key or URL. */
export function verifier(
  publicKey: string,
  catalog: SignedCatalog,
  { assetBase, lifetime }: ExtensionHost,
  check?: (entry: ExtensionManifest) => Failure | null,
) {
  const signed = { ...catalog };
  async function deliver(
    pin: ExtensionPin,
    policy: ExtensionPolicy,
    source: Source,
    signal: AbortSignal,
  ): Promise<Activation> {
    const approved = await approval(publicKey, signed, pin, source, signal);
    if (typeof approved === "string") return blocked(approved);
    const { entry, confirmPin } = approved;
    const denied = authorize(entry, policy) ?? check?.(entry);
    if (denied) return blocked(denied);
    const artifacts = await load(assetBase, pin, entry, source, signal);
    if (typeof artifacts === "string") return blocked(artifacts);
    signal.throwIfAborted();
    const changed = (await confirmPin()) ?? authorize(entry, policy);
    if (changed) return blocked(changed);
    return { status: "verified", pin, manifest: entry, ...artifacts, current: approved.current };
  }

  async function activate(
    selection: ExtensionPin,
    policy: ExtensionPolicy,
    source: Source,
    cancel?: AbortSignal,
  ): Promise<Activation> {
    if (!lifetime || lifetime.aborted) return blocked("cancelled");
    if (source !== "release" && source !== "cache") return blocked("unavailable");
    const signal = cancel ? AbortSignal.any([lifetime, cancel]) : lifetime;
    try {
      signal.throwIfAborted();
      const result = await deliver({ ...selection }, policy, source, signal);
      signal.throwIfAborted();
      return result;
    } catch {
      return blocked(signal.aborted ? "cancelled" : "unavailable");
    }
  }

  return activate;
}
