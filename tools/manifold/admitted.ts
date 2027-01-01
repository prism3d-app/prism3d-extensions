import type { Recipe, Source as Operand } from "@prism3d/cad";
import { decodeMesh, inspectMesh } from "@prism3d/cad/analysis";
import { meshFormat } from "@prism3d/cad/manifold";
import { type Source, verifier } from "../../src/activation";
import { withCadReservation } from "../../src/cad-admission";
import { hash } from "../../src/cad-pin";
import { type Authority, candidateCheck, meshClient, partMesh, same, supported } from "./host";
import { engine, operandBytes, limits, policy, type Selection } from "./profile";
import { envelope } from "./admission-limits";
import type { MeshOperation } from "./operation-profile";

interface Scope {
  readonly revision: string;
  readonly grant: Selection;
  readonly qualified: Selection;
}

interface Host extends Pick<Authority, "publicKey" | "catalog" | "lifetime"> {
  readonly current: () => Scope | null;
  readonly inventorySha256: string;
  readonly operation: MeshOperation;
}

interface Request {
  readonly selected: Selection;
  readonly source: Source;
  readonly revision: string;
  readonly recipe: Recipe;
  readonly cancel: AbortSignal;
  // The trusted host may check a source plan without acquiring any blobs.
  readonly read: () => Promise<Blob[]>;
  readonly cancelOnStart?: boolean;
  readonly beforeInputs?: () => Promise<void>; // test hook, before the source gate
  readonly beforeDelivery?: () => Promise<void>; // test hook, still inside admission
}

function current(host: Host, { selected, revision, cancel }: Request) {
  if (host.lifetime.aborted) return "withdrawn";
  if (cancel.aborted) return "cancelled";
  const scope = host.current();
  if (!scope || scope.revision !== revision) return "stale";
  if (!same(scope.grant, selected)) return "permission";
  if (!same(scope.qualified, selected)) return "unqualified";
  return null;
}

function boundedOperand(input: Operand) {
  return input.representation === meshFormat && input.references.length === 0
    && Number.isSafeInteger(input.bytes) && input.bytes > 0 && input.bytes <= operandBytes;
}

function meshPorts(recipe: Recipe) {
  return recipe.inputs.length === 2 && recipe.outputs.length === 1 && supported(recipe)
    && recipe.outputs[0]!.representation === meshFormat
    && recipe.inputs.every(boundedOperand);
}

function pinnedOperation(recipe: Recipe, selected: Selection, operation: MeshOperation) {
  return recipe.protocol === 1 && recipe.operation === operation && recipe.version === 1
    && recipe.pins.engine === engine && recipe.pins.adapter === selected.adapter && recipe.pins.extension === selected.sha256;
}

function recipeJson({ selected, recipe }: Request, operation: MeshOperation) {
  if (!pinnedOperation(recipe, selected, operation)) return;
  if (!meshPorts(recipe) || Object.keys(recipe.parameters).length) return;
  if (!Number.isFinite(recipe.toleranceMm) || recipe.toleranceMm < 0.001) return;
  const json = JSON.stringify(recipe);
  if (new TextEncoder().encode(json).length <= 65536) return json;
  return undefined;
}

async function checkedOutput(data: Blob) {
  try {
    const bytes = new Uint8Array(await data.arrayBuffer());
    const mesh = decodeMesh(bytes, 0.001);
    const report = inspectMesh(mesh);
    if (report.volumeMm3 !== null && !report.defects.length) {
      const axes = [0, 1, 2].map(i => mesh.points.map(point => point[i]!));
      const bounds = [...axes.map(axis => Math.min(...axis)), ...axes.map(axis => Math.max(...axis))];
      return { bytes: Array.from(bytes), volumeMm3: report.volumeMm3, components: report.components.length, bounds };
    }
  } catch {
    // A malformed or unsupported packed surface is not a candidate.
  }
  return undefined;
}

async function activate(host: Host, request: Request) {
  const { catalog, publicKey, lifetime, inventorySha256 } = host;
  const { selected, source, cancel } = request;
  const deadline = AbortSignal.timeout(limits.timeoutMs);
  const result = await verifier(publicKey, catalog, { assetBase: "/packages/", lifetime }, entry => {
    const size = entry.artifacts.reduce((sum, file) => sum + file.bytes, 0);
    return size > envelope.packageBytes ? "incompatible" : candidateCheck(entry, selected, inventorySha256, host.operation);
  })(selected, policy, source, AbortSignal.any([cancel, deadline]));
  return deadline.aborted ? { status: "blocked" as const, reason: "timeout" as const } : result;
}

async function checkedWork(host: Host, request: Request, json: string) {
  const { selected, cancel } = request;
  const assets = await activate(host, request);
  if (assets.status === "blocked") return { value: current(host, request) ?? assets.reason };
  const check = () => current(host, request) ?? assets.current();
  await request.beforeInputs?.();
  const guard = check();
  if (guard) return { value: guard, check };
  const operands = await request.read();
  const changed = check();
  if (changed) return { value: changed, check };
  const access = AbortSignal.any([host.lifetime, cancel]);
  const client = meshClient(selected, assets, access, {
    operation: host.operation,
    cancelOnStart: request.cancelOnStart ?? false, current: () => current(host, request) ? "stale" : assets.current(),
  });
  const result = await client.evaluate(json, operands);
  if (!result.ok) return { value: check() ?? result.reason, check };
  const port = partMesh(result.outputs);
  const measured = await checkedOutput(port.data);
  if (!measured) return { value: "invalid-result", check };
  const { id, recipeSha256 } = result.provenance;
  if (recipeSha256 !== hash(new TextEncoder().encode(json))) return { value: "stale", check };
  await request.beforeDelivery?.();
  return { value: check() ?? { ...measured, id, recipeSha256, sha256: port.sha256 }, check };
}

/** Trusted test-authority binding to one fixed Manifold profile. Never adopts the result. */
export async function evaluateAdmitted(host: Host, request: Request) {
  const bound = { ...request, selected: { ...request.selected } };
  const denied = current(host, bound);
  if (denied) return denied;
  const json = recipeJson(bound, host.operation);
  if (!json) return "unsupported";
  const booked = await withCadReservation(envelope.invocationBytes, async () => ({
    value: await checkedWork(host, bound, json),
    // Do not infer memory reclamation from termination or IDB settlement.
    // This disposable test partition never releases a retired job's credits.
    retainedBytes: envelope.invocationBytes,
  }));
  if (booked.status !== "settled") return booked.status;
  return booked.value.check?.() ?? current(host, bound) ?? booked.value.value;
}
