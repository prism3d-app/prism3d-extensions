import type { Description } from "@prism3d/cad";
import { Generator, type Preview, type Values } from "@prism3d/cad/generator";
import { type Activation, type Source, verifier } from "../../src/activation";
import { withCadReservation } from "../../src/cad-admission";
import { hash } from "../../src/cad-pin";
import type { SignedCatalog } from "../../src/catalog";
import type { ExtensionManifest, ExtensionPin } from "../../src/manifest";
import { executeFixture, type LoadedGate } from "./transport";
import { buildSha256, compatibility, declarationSha256, envelope, limits, policy, type Build } from "./protocol";

export type Binding = ExtensionPin & Build;
type Verified = Extract<Activation, { status: "verified" }>;

interface Scope {
  readonly revision: string;
  readonly grant: Binding | null;
  readonly qualified: Binding | null;
}

interface Host {
  readonly publicKey: string;
  readonly catalog: SignedCatalog;
  readonly lifetime: AbortSignal;
  readonly loaded: Build;
  readonly provider: Description; // A description is not a geometry grant or evaluator.
  readonly current: () => Scope | null;
}

interface Request {
  readonly selected: Binding;
  readonly revision: string;
  readonly source: Source;
  readonly values: Values;
  readonly cancel: AbortSignal;
  readonly beforePreview?: () => Promise<void>; // test-only gates
  readonly afterLoaded?: LoadedGate;
  readonly beforeDelivery?: () => Promise<void>;
}

const reject = <T extends string>(reason: T) => ({ ok: false as const, reason });

function sameBuild(a: Build, b: Build) {
  return a.adapter === b.adapter && a.worker === b.worker && a.target === b.target;
}

function same(a: Binding | null, b: Binding) {
  return a && a.id === b.id && a.version === b.version && a.sha256 === b.sha256 && sameBuild(a, b);
}

function current(host: Host, { selected, revision, cancel }: Request) {
  if (host.lifetime.aborted || cancel.aborted) return "cancelled";
  const scope = host.current();
  if (!scope || scope.revision !== revision) return "stale";
  if (!same(scope.grant, selected)) return "permission";
  if (!same(scope.qualified, selected)) return "unqualified";
  return sameBuild(host.loaded, selected) ? null : "incompatible";
}

function checkPackage(entry: ExtensionManifest, selected: Binding) {
  const module = entry.artifacts.find(file => file.role === "module");
  if (module?.sha256 !== buildSha256 || module.bytes !== 164) return "incompatible";
  if (entry.artifacts.reduce((sum, file) => sum + file.bytes, 0) > envelope.maxPackageBytes) return "incompatible";
  const data = entry.artifacts.filter(file => file.role === "data");
  const descriptor = new TextEncoder().encode(compatibility(selected));
  const expected = hash(descriptor);
  const found = (name: string, sha: string) => data.some(file => file.name === name && file.sha256 === sha);
  return data.length === 2 && found("declaration.json", declarationSha256) && found("compatibility.json", expected)
    ? null : "incompatible";
}

function selectedSdk(host: Host, selected: Binding) {
  return {
    pin: { command: "organizer", version: 1, declarationSha256, buildSha256, packageSha256: selected.sha256 },
    provider: host.provider,
  };
}

async function runSdk(host: Host, request: Request, assets: Verified, fence: () => string | null) {
  const beforeRead = fence();
  if (beforeRead) return reject(beforeRead);
  const file = assets.data.get("declaration.json")!;
  const declaration = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
  const wasm = new Uint8Array(await assets.module.arrayBuffer());
  const beforeSdk = fence();
  if (beforeSdk) return reject(beforeSdk);

  const selection = selectedSdk(host, request.selected);
  const check = () => { if (fence()) throw Error("Expansion no longer current"); };
  const client = new Generator(() => fence() ? undefined : selection, limits,
    job => executeFixture(wasm, job, check, request.afterLoaded));
  return client.preview(declaration, request.values);
}

async function expansion(host: Host, request: Request, deadline: number) {
  const { publicKey, catalog, lifetime } = host;
  const { selected, cancel, source } = request;
  const remaining = deadline - performance.now();
  if (remaining <= 0) return { result: reject("timeout") };
  const timeout = AbortSignal.timeout(Math.ceil(remaining));
  const verify = verifier(publicKey, catalog, { assetBase: "/packages/", lifetime }, entry => checkPackage(entry, selected));
  const assets = await verify(selected, policy, source, AbortSignal.any([cancel, timeout]));
  const elapsed = () => performance.now() >= deadline;
  if (assets.status === "blocked") return { result: reject(current(host, request) ?? (elapsed() ? "timeout" : assets.reason)) };

  const fence = () => current(host, request) ?? (elapsed() ? "timeout" : assets.current());
  await request.beforePreview?.();
  const result: Preview | ReturnType<typeof reject> = await runSdk(host, request, assets, fence);
  await request.beforeDelivery?.();
  return { result, fence };
}

/** Admits a test-only numeric expansion. There is no geometry execution or document adoption here. */
export async function expandAdmitted(host: Host, request: Request) {
  const bound = { ...request, selected: { ...request.selected }, values: { ...request.values } };
  const denied = current(host, bound);
  if (denied) return reject(denied);
  const deadline = performance.now() + limits.timeoutMs;
  const booked = await withCadReservation(envelope.jobBytes, async () => ({
    value: await expansion(host, bound, deadline),
    // Verification buffers and disposed workers are not assumed reclaimed.
    retainedBytes: envelope.jobBytes,
  }));
  if (booked.status !== "settled") return reject(booked.status);
  const changed = booked.value.fence?.() ?? current(host, bound);
  if (changed) return reject(changed);
  if (performance.now() >= deadline) return reject("timeout");
  return booked.value.result;
}
