import { Evaluator, type Job, type Recipe, type Reply, type Source as Operand } from "@prism3d/cad";
import { decodeMesh, inspectMesh } from "@prism3d/cad/analysis";
import { meshFormat } from "@prism3d/cad/clipper2";
import { type Activation, type Source, verifier } from "../../src/activation";
import { withCadReservation } from "../../src/cad-admission";
import { hash } from "../../src/cad-pin";
import { dispatch } from "../../src/dispatch";
import { fields, positive, record, type ExtensionManifest } from "../../src/manifest";
import type { Execution } from "../../src/messages";
import { envelope } from "../manifold/admission-limits";
import { type Authority, partMesh, same, supported } from "../manifold/host";
import { signatureFor, type MeshOperation } from "../manifold/operation-profile";
import { limits, operandBytes, type Request, type Selection } from "../manifold/profile";
import { compatibility, domain, engine, moduleBytes, policy } from "./profile";

interface Host extends Authority {
  readonly operation: MeshOperation;
  readonly inventorySha256: string;
  readonly current: () => boolean;
}
interface Review {
  readonly selected: Selection;
  readonly source: Source;
  readonly recipe: Recipe;
  readonly read: () => Blob[];
  readonly cancelOnStart: boolean;
  readonly beforeRead: () => Promise<void>;
  readonly beforeDelivery: () => void;
}
type Verified = Extract<Activation, { status: "verified" }>;

function current(host: Host, selected: Selection) {
  if (host.lifetime.aborted) return "withdrawn";
  if (!host.current()) return "stale";
  if (!same(host.grant, selected)) return "permission";
  if (!same(host.qualified, selected)) return "unqualified";
  return null;
}

function packageCheck(entry: ExtensionManifest, host: Host, selected: Selection) {
  const module = entry.artifacts.find(file => file.role === "module");
  if (module?.sha256 !== engine || module.bytes !== moduleBytes || entry.permissions.length !== 2) return "incompatible";
  const data = entry.artifacts.filter(file => file.role === "data");
  const expected = hash(new TextEncoder().encode(compatibility(selected, host.operation)));
  const matches = (name: string, sha256: string) => data.some(file => file.name === name && file.sha256 === sha256);
  return data.length === 2 && matches("compatibility.json", expected) && matches("inventory.json", host.inventorySha256)
    ? null : "incompatible";
}

function checkPins(recipe: Recipe, selected: Selection, operation: MeshOperation) {
  return recipe.protocol === 1 && recipe.version === 1 && recipe.operation === operation
    && recipe.pins.engine === engine && recipe.pins.adapter === selected.adapter && recipe.pins.extension === selected.sha256;
}

function operand(source: Operand) {
  return source.representation === meshFormat && source.references.length === 0
    && positive(source.bytes) && source.bytes <= operandBytes;
}

function placedPorts(recipe: Recipe) {
  return supported(recipe) && recipe.inputs.length === 2 && recipe.outputs.length === 1
    && recipe.outputs[0]!.representation === meshFormat && recipe.inputs.every(operand);
}

function checkRecipe(recipe: Recipe, selected: Selection, operation: MeshOperation) {
  return checkPins(recipe, selected, operation) && placedPorts(recipe) && Object.keys(recipe.parameters).length === 0
    && Number.isFinite(recipe.toleranceMm) && recipe.toleranceMm >= domain.toleranceMm;
}

const refusals = ["invalid-mesh", "disjoint", "contact-only", "empty-result", "disconnected-result", "unsupported", "limit"] as const;
const refusal = (reason: unknown) => refusals.find(item => item === reason);

function complete(message: unknown): Execution {
  if (!fields(message, ["id", "recipeSha256", "status", "output"]) || message["status"] !== "complete") {
    return { status: "invalid" };
  }
  const output = message["output"];
  if (!(output instanceof ArrayBuffer) || output.resizable || !positive(output.byteLength)
    || output.byteLength > limits.maxOutputBytes) return { status: "invalid" };
  return { status: "complete", output };
}

function matches(message: unknown, job: Job): message is Record<string, unknown> {
  return record(message) && message["id"] === job.id && message["recipeSha256"] === job.recipeSha256;
}

function mailbox(job: Job, onStart: () => void) {
  let started = false;
  let reason: ReturnType<typeof refusal>;
  function decode(message: unknown): Execution | undefined {
    if (!matches(message, job)) return { status: "invalid" };
    if (message["status"] === "refused" && fields(message, ["id", "recipeSha256", "status", "reason"])) {
      reason = refusal(message["reason"]);
      return { status: "refused" };
    }
    if (started) return complete(message);
    if (message["status"] !== "started" || !fields(message, ["id", "recipeSha256", "status"])) return { status: "invalid" };
    started = true;
    onStart();
    return undefined;
  }
  return { decode, reason: () => reason };
}

async function runWorker(job: Job, host: Host, assets: Verified, check: () => ReturnType<Verified["current"]>, onStart: () => void) {
  const { id, recipeSha256, recipe, sources } = job;
  const identity = { id, recipeSha256 };
  const input = await sources[0]!.arrayBuffer();
  if (job.signal.aborted || host.lifetime.aborted || check()) return { ...identity, ok: false, reason: "unavailable" } as const;
  const request: Request = { ...identity, recipe, input, tool: sources[1]!, module: assets.module };
  const channel = mailbox(job, onStart);
  const outcome = await dispatch(request, { access: host.lifetime, cancel: job.signal, timeoutMs: limits.timeoutMs },
    check, () => new Worker("/clipper-worker.js", { type: "module" }), channel.decode);
  if (outcome.status !== "complete") return { ...identity, ok: false, reason: channel.reason() ?? "failed" } as const;
  return { ...identity, ok: true, outputs: [{ ...recipe.outputs[0]!, data: new Blob([outcome.output]) }] } as const;
}

async function measure(data: Blob) {
  const bytes = new Uint8Array(await data.arrayBuffer());
  const mesh = decodeMesh(bytes, domain.toleranceMm);
  const { volumeMm3, components, defects } = inspectMesh(mesh);
  if (volumeMm3 === null || defects.length) return;
  const axes = [0, 1, 2].map(i => mesh.points.map(point => point[i]!));
  return { bytes: Array.from(bytes), volumeMm3, components: components.length,
    bounds: [...axes.map(axis => Math.min(...axis)), ...axes.map(axis => Math.max(...axis))] };
}

function activate(host: Host, { selected, source }: Review) {
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  return verifier(host.publicKey, host.catalog, { assetBase: "/packages/", lifetime: host.lifetime }, entry => {
    const size = entry.artifacts.reduce((sum, file) => sum + file.bytes, 0);
    return size > envelope.packageBytes ? "incompatible" : packageCheck(entry, host, selected);
  })(selected, policy, source, timeout);
}

async function evaluate(host: Host, request: Review, json: string, assets: Verified) {
  const { selected, read, cancelOnStart } = request;
  const check = () => current(host, selected) ?? assets.current();
  await request.beforeRead();
  const guard = check();
  if (guard) return { value: guard, check };
  const provider = { pins: { engine, adapter: selected.adapter, extension: selected.sha256 }, operations: [signatureFor(host.operation)] };
  const client = new Evaluator(provider, limits,
    (job): Promise<Reply> => runWorker(job, host, assets, () => current(host, selected) ? "stale" : assets.current(),
      () => { if (cancelOnStart) client.cancel(); }),
    { grant: host.lifetime, check: () => check() ? "unavailable" : undefined });
  const result = await client.evaluate(json, read());
  if (!result.ok) return { value: check() ?? result.reason, check };
  const output = partMesh(result.outputs);
  const measured = await measure(output.data);
  if (!measured) return { value: "invalid-result", check };
  if (result.provenance.recipeSha256 !== hash(new TextEncoder().encode(json))) return { value: "stale", check };
  request.beforeDelivery();
  return { value: { ...measured, sha256: output.sha256, recipeSha256: result.provenance.recipeSha256 }, check };
}

/** Test authority only. Hold the shared slot through complete SDK and host inspection. */
export async function admittedClipper(host: Host, request: Review) {
  const selected = { ...request.selected };
  const denied = current(host, selected);
  if (denied) return denied;
  if (!checkRecipe(request.recipe, selected, host.operation)) return "unsupported";
  const json = JSON.stringify(request.recipe);
  if (new TextEncoder().encode(json).length > 65536) return "limit";
  const booked = await withCadReservation(envelope.invocationBytes, async () => {
    const assets = await activate(host, { ...request, selected });
    const value = assets.status === "blocked"
      ? { value: assets.reason, check: undefined } : await evaluate(host, { ...request, selected }, json, assets);
    return { value, retainedBytes: envelope.invocationBytes };
  });
  if (booked.status !== "settled") return booked.status;
  return booked.value.check?.() ?? current(host, selected) ?? booked.value.value;
}
