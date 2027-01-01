import type { Recipe, Source } from "@prism3d/cad";
import { decodeMesh, inspectMesh } from "@prism3d/cad/analysis";
import { meshFormat } from "@prism3d/cad/manifold";
import { verifier } from "../../src/activation";
import { refreshCatalog, type SignedCatalog } from "../../src/catalog";
import { hash } from "../../src/cad-pin";
import { type Authority, evaluate } from "./host";
import { descriptor, engine, limits, policy, type Selection } from "./profile";

interface Inputs {
  stock: number[];
  tool: number[];
}

interface Trial {
  publicKey: string;
  selection: Selection;
  authorized: Selection;
  qualified: Selection;
  catalog: SignedCatalog;
  withdrawal: SignedCatalog;
  cases: Inputs[];
}

function fixture(selected: Selection, { stock, tool }: Inputs) {
  const bytes = [new Uint8Array(stock), new Uint8Array(tool)];
  const inputs = bytes.map((data, i): Source => ({
    id: i ? "tool" : "stock", representation: meshFormat, bytes: data.length, sha256: hash(data),
    references: [], space: "design", units: "mm",
  }));
  const recipe: Recipe = {
    protocol: 1, version: 1, operation: "mesh.difference", toleranceMm: 0.001, parameters: {},
    pins: { engine, adapter: selected.adapter, extension: selected.sha256 },
    inputs, outputs: [{ id: "part", representation: meshFormat }],
  };
  return { recipe, operands: bytes.map(data => new Blob([data])) };
}

type Fixture = ReturnType<typeof fixture>;

async function refuse(host: Authority, selected: Selection, { recipe, operands }: Fixture) {
  const wrong = { ...selected, target: "different" };
  const run = (changes: Partial<Recipe>) => evaluate(host, selected, "cache", { ...recipe, ...changes }, operands);
  return {
    grant: await evaluate(host, wrong, "cache", recipe, operands),
    qualification: await evaluate({ ...host, qualified: wrong }, selected, "cache", recipe, operands),
    metadata: await evaluate({ ...host, grant: wrong, qualified: wrong }, wrong, "cache", recipe, operands),
    operation: await run({ operation: "mesh.union" }),
    version: await run({ version: 2 }),
    precision: await run({ toleranceMm: 0.0001 }),
    order: await run({ inputs: [...recipe.inputs].reverse() }),
    representation: await run({ outputs: [{ id: "part", representation: "other" }] }),
    output: await run({ outputs: [{ id: "tool", representation: meshFormat }] }),
    adapter: await run({ pins: { ...recipe.pins, adapter: "b".repeat(64) } }),
    budget: await evaluate(host, selected, "cache", recipe, operands, { budget: limits.maxWorkingBytes - 1 }),
    cancel: await evaluate(host, selected, "cache", recipe, operands, { cancel: true }),
  };
}

async function measure(host: Authority, selected: Selection, { recipe, operands }: Fixture) {
  const start = performance.now();
  const result = await evaluate(host, selected, "cache", recipe, operands);
  const elapsedMs = performance.now() - start;
  for (const [i, blob] of operands.entries()) {
    if (hash(new Uint8Array(await blob.arrayBuffer())) !== recipe.inputs[i]!.sha256) throw Error("Changed input");
  }
  if (typeof result === "string") return result;
  const mesh = decodeMesh(new Uint8Array(result.bytes), 0.001);
  const { defects, components, volumeMm3 } = inspectMesh(mesh);
  if (defects.length || components.length !== 1 || !volumeMm3) throw Error("Invalid boundary");
  const axes = [0, 1, 2].map(i => mesh.points.map(point => point[i]!));
  const bounds = [...axes.map(a => Math.min(...a)), ...axes.map(a => Math.max(...a))];
  const euler = mesh.points.length - mesh.indices.length / 6;
  return { ...result, elapsedMs, volumeMm3, bounds, euler, points: mesh.points };
}

export async function run({ publicKey, selection, authorized, qualified, catalog, cases, withdrawal }: Trial) {
  const grant = new AbortController();
  const host = { publicKey, catalog, lifetime: grant.signal, grant: authorized, qualified };
  const fixtures = cases.map(data => fixture(selection, data));
  const first = fixtures[0]!;
  const { recipe, operands } = first;
  const installed = await evaluate(host, selection, "release", recipe, operands);
  const denied = await refuse(host, selection, first);
  const cuts = [];
  for (const item of fixtures) cuts.push(await measure(host, selection, item));
  const lost = await evaluate(host, selection, "cache", recipe, operands, {
    beforeAdoption: async () => grant.abort(),
  });
  const fresh = { ...host, lifetime: new AbortController().signal };
  const retry = await evaluate(fresh, selection, "cache", recipe, operands);
  const stale = await evaluate(fresh, selection, "cache", recipe, operands, {
    async beforeAdoption() {
      if (await refreshCatalog(publicKey, withdrawal, fresh.lifetime)) throw Error("Registry refresh failed");
    },
  });
  const rollback = await evaluate(fresh, selection, "cache", recipe, operands);
  const revoked = await evaluate({ ...fresh, catalog: withdrawal }, selection, "cache", recipe, operands);
  return { installed, denied, cuts, lost, retry, stale, rollback, revoked };
}

export async function verifyCandidate({
  publicKey, selection, catalog, withdrawal, expired, inventorySha256,
}: Pick<Trial, "publicKey" | "selection" | "catalog" | "withdrawal"> & {
  expired: SignedCatalog; inventorySha256: string;
}) {
  const lifetime = new AbortController().signal;
  const verify = (signed: SignedCatalog, { adapter, target } = selection) =>
    verifier(publicKey, signed, { assetBase: "/packages/", lifetime }, entry => {
      const files = entry.artifacts.filter(file => file.role === "data");
      const expected = hash(new TextEncoder().encode(descriptor(adapter, target)));
      return files.length === 2 && files.some(p => p.name === "compatibility.json" && p.sha256 === expected)
        && files.some(p => p.name === "inventory.json" && p.sha256 === inventorySha256) ? null : "incompatible";
    });
  async function read(use: ReturnType<typeof verify>, source: "release" | "cache") {
    const result = await use(selection, policy, source);
    return result.status === "blocked" ? result.reason
      : { engineSha256: hash(new Uint8Array(await result.module.arrayBuffer())),
        inventorySha256: hash(new Uint8Array(await result.data.get("inventory.json")!.arrayBuffer())) };
  }
  const wrongAdapter = await read(verify(catalog, { ...selection, adapter: "b".repeat(64) }), "release");
  const wrongTarget = await read(verify(catalog, { ...selection, target: "different" }), "release");
  const verified = await read(verify(catalog), "release");
  const offline = await read(verify(catalog), "cache");
  if (await refreshCatalog(publicKey, withdrawal, lifetime)) throw Error("Candidate withdrawal not recorded");
  const rollback = await read(verify(catalog), "cache");
  const revoked = await read(verify(withdrawal), "cache");
  const staleApproval = await read(verify(expired), "cache");
  return { wrongAdapter, wrongTarget, verified, offline, rollback, revoked, expired: staleApproval };
}
