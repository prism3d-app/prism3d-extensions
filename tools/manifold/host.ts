import type { Evaluated, Job, Recipe, Reply } from "@prism3d/cad";
import { bindAdapter, type Adapter } from "@prism3d/cad/adapter";
import { manifoldAdapter, meshFormat } from "@prism3d/cad/manifold";
import { type Activation, type Source, verifier } from "../../src/activation";
import type { SignedCatalog } from "../../src/catalog";
import { hash } from "../../src/cad-pin";
import { dispatch } from "../../src/dispatch";
import { type ExtensionManifest, fields, positive, record } from "../../src/manifest";
import type { Execution } from "../../src/messages";
import { descriptor, engine, limits, policy, type Request, type Selection, signature } from "./profile";
import { compatibility, type MeshOperation, signatureFor } from "./operation-profile";

export type Verified = Extract<Activation, { status: "verified" }>;
export interface Authority {
  publicKey: string;
  catalog: SignedCatalog;
  grant: Selection;
  qualified: Selection;
  lifetime: AbortSignal;
}

export function same(a: Selection, b: Selection) {
  return a.id === b.id && a.version === b.version && a.sha256 === b.sha256 &&
    a.adapter === b.adapter && a.target === b.target && a.caller === b.caller;
}

function check(entry: ExtensionManifest, { adapter, target }: Selection) {
  if (entry.permissions.length !== 2) return "permission";
  const module = entry.artifacts.find(f => f.role === "module");
  if (module?.sha256 !== engine || module.bytes !== 303186) return "incompatible";
  const data = entry.artifacts.filter(f => f.role === "data");
  const expected = new TextEncoder().encode(descriptor(adapter, target));
  if (data.length !== 1 || data[0]?.name !== "compatibility.json" ||
      data[0].bytes !== expected.length || data[0].sha256 !== hash(expected)) return "incompatible";
  return null;
}

function candidateMetadata(entry: ExtensionManifest, selected: Selection, inventorySha256: string, operation: MeshOperation) {
  const expected = new TextEncoder().encode(compatibility(selected, operation));
  const data = entry.artifacts.filter(file => file.role === "data");
  return data.length === 2
    && data.some(p => p.name === "compatibility.json" && p.bytes === expected.length && p.sha256 === hash(expected))
    && data.some(p => p.name === "inventory.json" && p.sha256 === inventorySha256);
}

export function candidateCheck(
  entry: ExtensionManifest, selected: Selection, inventorySha256: string, operation: MeshOperation = "mesh.difference",
) {
  const module = entry.artifacts.find(file => file.role === "module");
  if (module?.sha256 !== engine || module.bytes !== 303186 || entry.permissions.length !== 2) return "incompatible";
  return candidateMetadata(entry, selected, inventorySha256, operation) ? null : "incompatible";
}

export function supported({ inputs, outputs }: Recipe) {
  return inputs[0]?.id === "stock" && inputs[1]?.id === "tool" && outputs[0]?.id === "part" &&
    inputs.every(p => p.space === "design" && p.units === "mm");
}

function complete(data: Record<string, unknown>): Execution {
  const output = data["output"];
  if (!fields(data, ["id", "recipeSha256", "status", "output"]) || data["status"] !== "complete" ||
      !(output instanceof ArrayBuffer) || output.resizable || !positive(output.byteLength) ||
      output.byteLength > limits.maxOutputBytes) return { status: "invalid" };
  return { status: "complete", output };
}

function matches(data: unknown, job: Job): data is Record<string, unknown> {
  return record(data) && data["id"] === job.id && data["recipeSha256"] === job.recipeSha256;
}

function meshRefusal(data: Record<string, unknown>) {
  if (!fields(data, ["id", "recipeSha256", "status", "reason"]) || data["status"] !== "refused") return;
  switch (data["reason"]) {
    case "disconnected-result": case "disjoint": case "contact-only": case "empty-result":
    case "invalid-mesh": case "unsupported": case "limit": return data["reason"];
  }
  return undefined;
}

function mailbox(job: Job, onStart: () => void) {
  let started = false;
  let refusal: ReturnType<typeof meshRefusal>;
  function decode(data: unknown): Execution | undefined {
    if (!matches(data, job)) return { status: "invalid" };
    if (!started && fields(data, ["id", "recipeSha256", "status"]) && data["status"] === "started") {
      started = true;
      onStart();
      return undefined;
    }
    if (!started) return { status: "invalid" };
    refusal = meshRefusal(data);
    if (refusal) return { status: "refused" };
    return complete(data);
  }
  return { decode, refusal: () => refusal };
}

function workerFor(operation: MeshOperation) {
  switch (operation) {
    case "mesh.union": return new Worker("/union-worker.js", { type: "module" });
    case "mesh.intersection": return new Worker("/intersection-worker.js", { type: "module" });
    case "mesh.difference": return new Worker("/worker.js", { type: "module" });
  }
}

async function invoke(
  job: Job, assets: Verified, access: AbortSignal, onStart: () => void, current: Verified["current"], operation: MeshOperation,
): Promise<Reply> {
  const { id, recipeSha256, recipe, sources } = job;
  const input = await sources[0]!.arrayBuffer();
  if (access.aborted || job.signal.aborted || current()) return { id, recipeSha256, ok: false, reason: "unavailable" };
  const request: Request = { id, recipeSha256, recipe, module: assets.module, input, tool: sources[1]! };
  const channel = mailbox(job, onStart);
  const create = () => workerFor(operation);
  const outcome = await dispatch(request, { access, cancel: job.signal, timeoutMs: limits.timeoutMs },
    current, create, channel.decode);
  if (outcome.status !== "complete") {
    return { id, recipeSha256, ok: false, reason: channel.refusal() ?? "failed" };
  }
  return { id, recipeSha256, ok: true, outputs: [{ ...recipe.outputs[0]!, data: new Blob([outcome.output]) }] };
}

async function authorize(host: Authority, selected: Selection, source: Source) {
  const { lifetime, publicKey, catalog } = host;
  if (!same(host.grant, selected)) return "permission";
  if (!same(host.qualified, selected)) return "unqualified";
  const verify = verifier(publicKey, catalog, { lifetime, assetBase: "/packages/" }, entry => check(entry, selected));
  const assets = await verify(selected, policy, source);
  return assets.status === "blocked" ? assets.reason : assets;
}

export function partMesh(outputs: readonly Evaluated[]) {
  const port = outputs.find(output => output.id === "part");
  if (outputs.length !== 1 || port?.representation !== meshFormat || port.space !== "design" || port.units !== "mm") {
    throw Error("Expected only the part mesh in design millimetres");
  }
  return port;
}

export function meshClient(
  selected: Selection, assets: Verified, lifetime: AbortSignal,
  { cancelOnStart, workingBytes = limits.maxWorkingBytes, current = assets.current, operation = signature.operation as MeshOperation }: {
    cancelOnStart?: boolean; workingBytes?: number; current?: Verified["current"]; operation?: MeshOperation;
  } = {},
) {
  const pins = { engine, adapter: selected.adapter, extension: selected.sha256 };
  const provider = manifoldAdapter(pins, () => { throw Error("Unexpected direct worker"); });
  const adapter: Adapter = {
    description: { pins, operations: [signatureFor(operation)] },
    requirements: r => supported(r) ? provider.requirements(r) : null,
    open() {
      const session = new AbortController();
      const access = AbortSignal.any([session.signal, lifetime]);
      return {
        run: job => invoke(job, assets, access, () => { if (cancelOnStart) client.cancel(); }, current, operation),
        dispose: () => session.abort(),
      };
    },
  };
  const client = bindAdapter(adapter, { ...limits, maxWorkingBytes: workingBytes }, lifetime);
  return client;
}

// This trial wraps only the reviewed SDK operation, never the broader
// provider description. Keep evaluation cold, even for cached packages.
export async function evaluate(
  host: Authority, selected: Selection, source: Source, recipe: Recipe, operands: Blob[],
  options: { cancel?: boolean; budget?: number; beforeAdoption?: () => Promise<void> } = {},
) {
  const { lifetime } = host;
  const assets = await authorize(host, selected, source);
  if (typeof assets === "string") return assets;
  const client = meshClient(selected, assets, lifetime, {
    cancelOnStart: options.cancel ?? false, workingBytes: options.budget ?? limits.maxWorkingBytes,
  });
  const json = JSON.stringify(recipe);
  const result = await client.evaluate(json, operands);
  if (!result.ok) return result.reason;
  const port = partMesh(result.outputs);
  const bytes = new Uint8Array(await port.data.arrayBuffer());
  await options.beforeAdoption?.();
  if (lifetime.aborted) return "withdrawn";
  const changed = assets.current();
  if (changed) return changed;
  if (result.provenance.recipeSha256 !== hash(new TextEncoder().encode(json))) throw Error("Stale recipe");
  return { bytes: Array.from(bytes), sha256: port.sha256, recipeSha256: result.provenance.recipeSha256 };
}
