import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { registry } from "../../__tests__/fixtures.ts";
import { prism, cases, boundaryCases } from "../../cad/engines/manifold/cases.mjs";
import { checkedBytes, peakMemory } from "../../cad/engines/manifold/verify.mjs";
import { checked, references } from "../../cad/engines/clipper2/verify.mjs";
import { inspect } from "../../dist/compare.js";
import { operationTrial } from "../manifold/operation-run.mjs";
import { reviewedBundles } from "../manifold/bundle-pins.mjs";
import { signature } from "../manifold/profile.ts";
import { inspectClipper } from "./abi.mjs";
import { checkBundles, bundles } from "./bundle-pins.mjs";
import { clipperCandidate } from "./package.mjs";
import { engine } from "./profile.ts";

function clipperFixtures(operation) {
  const cwd = process.cwd();
  process.chdir("cad");
  try {
    const wasm = checked("prisms.wasm");
    const records = references().filter(({ test }) => test.operation === operation)
      .map(({ test, native }) => ({ ...test, bytes: native }));
    return { wasm, records };
  } finally {
    process.chdir(cwd);
  }
}

function manifoldReference(operation, canonical) {
  const bytes = checkedBytes("native.results", readFileSync("cad/target/manifold/native.results"));
  let offset = 0;
  for (const test of [...cases, ...boundaryCases]) {
    const size = bytes.readInt32LE(offset);
    offset += 4;
    if (size <= 0) continue;
    if (test.operation === operation) {
      assert.deepEqual(test.part, canonical.part);
      assert.deepEqual(test.tool, canonical.tool);
      return bytes.subarray(offset, offset + size);
    }
    offset += size;
  }
  throw Error("Missing independent Manifold reference");
}

function compare(candidate, reference) {
  const measured = inspect(candidate, reference);
  assert.deepEqual(measured.boundary, inspect(reference.bytes, reference).boundary);
  if (reference.manifold) assert.deepEqual(measured.boundary, inspect(reference.manifold, reference).boundary);
  return { orientedBoundaryAgreement: true, manifoldOverlap: !!reference.manifold, ...measured.measurements };
}

function profileFor(wasm, target, operation, abi) {
  const { caller, worker } = checkBundles();
  const build = { adapter: bundles.worker, caller: bundles.caller, target };
  const { item, inventorySha256 } = clipperCandidate(wasm, build, operation, abi);
  const selection = { ...item.pin, ...build };
  const { publicKey, signed } = registry();
  // The exact existing ARM64 Manifold difference pin is an intentionally invalid grant for Clipper2.
  const difference = { id: "test.manifold-candidate", version: "1.0.0", target, adapter: reviewedBundles["worker.js"],
    sha256: "69eb92833e10a8ed1a038c46e340a060885b5759ef4bb11d52e1fa7082ed9fc0" };
  return {
    item, inventorySha256, publicKey, caller, worker, selection, difference, operation, engine, compare,
    workerName: "clipper-worker.js", representation: signature.inputs[0], stale: true, catalog: signed([item.manifest]),
    withdrawal: signed([], { sequence: 2, revoked: [{ id: selection.id, version: selection.version }] }),
  };
}

const operation = process.argv[2];
assert.ok(["difference", "union", "intersection"].includes(operation), "Expected one reviewed operation");
const { wasm, records: [canonical, ...rest] } = clipperFixtures(operation);
const abi = await inspectClipper(wasm);
const browser = await chromium.launch();
try {
  const target = `${process.platform}-${process.arch}/wasm32-chromium-${browser.version()}`;
  assert.equal(target, "linux-arm64/wasm32-chromium-161.0.8219.4");
  const profile = profileFor(wasm, target, `mesh.${operation}`, abi);
  profile.controls = rest.filter(test => !test.reason && (test.label === "touch" || test.label === "thin"));
  const stock = prism([[-2, 3], [2, 3], [2, 5], [1, 6], [-2, 6]], -1, 1);
  const report = await operationTrial(browser, profile, [
    { ...canonical, manifold: manifoldReference(operation, canonical) }, ...rest.filter(test => test.reason),
  ], stock);
  const memory = await peakMemory(1024 ** 3);
  assert.ok(memory.bytes > 0 && memory.bytes <= 1024 ** 3);
  console.log(JSON.stringify({ ...report, kind: "admitted-clipper2-operation", abi, memory }));
} finally {
  await browser.close();
}
