import { Evaluator, type Pins } from "@prism3d/cad";
import { decodeMesh, inspectMesh } from "@prism3d/cad/analysis";
import { evaluateOrganizer, organizerDescription } from "@prism3d/cad/organizer";
import { withCadReservation } from "../../src/cad-admission";
import { refreshCatalog, type SignedCatalog } from "../../src/catalog";
import { envelope } from "./protocol";

// Synthetic geometry fixture selected independently of an expansion result.
// This callable is not an installed provider or a release.
const pins = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };
const provider = organizerDescription(pins);
const limits = { maxInputBytes: 1, maxOutputBytes: 20000, timeoutMs: 1000 };

export function withdrawExpansion(publicKey: string, catalog: SignedCatalog) {
  return refreshCatalog(publicKey, catalog, new AbortController().signal);
}

function allowed(grant: Pins | null) {
  return grant && grant.engine === pins.engine && grant.adapter === pins.adapter && grant.extension === pins.extension;
}

async function inspectBin(data: Blob) {
  const mesh = decodeMesh(new Uint8Array(await data.arrayBuffer()), 0.001);
  const { volumeMm3, components, defects } = inspectMesh(mesh);
  if (volumeMm3 === null || defects.length) throw Error("Expected one closed bin");
  const spansMm = [0, 1, 2].map(i => {
    const axis = mesh.points.map(p => p[i]!);
    return Math.max(...axis) - Math.min(...axis);
  });
  return { volumeMm3, components: components.length, spansMm };
}

/** Reopen an ordinary saved recipe. This module has no Generator or expansion worker. */
export async function replaySaved(json: string, geometryGrant: Pins | null) {
  if (!allowed(geometryGrant)) return { status: "permission" as const, calls: 0 };
  const result = await withCadReservation(envelope.jobBytes, async () => ({
    value: await evaluateSaved(json), retainedBytes: envelope.jobBytes,
  }));
  return result.status === "settled" ? result.value : { status: result.status, calls: 0 };
}

async function evaluateSaved(json: string) {
  let calls = 0;
  const evaluator = new Evaluator(provider, limits, async job => {
    calls++;
    return evaluateOrganizer(job);
  }, { grant: new AbortController().signal, check: () => undefined });
  const rebuilt = await evaluator.evaluate(json, []);
  if (!rebuilt.ok) return { status: rebuilt.reason, calls };
  const [bin] = rebuilt.outputs;
  if (rebuilt.outputs.length !== 1 || bin?.id !== "bin" || bin.units !== "mm" || bin.space !== "design") {
    throw Error("Wrong named bin output");
  }
  return { status: "complete" as const, calls, id: bin.id, sha256: bin.sha256, ...await inspectBin(bin.data) };
}
