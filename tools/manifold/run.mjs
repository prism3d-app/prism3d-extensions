import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { bundle, registry } from "../../__tests__/fixtures.ts";
import { boundaryCases, cases, nativeRequests, prism } from "../../cad/engines/manifold/cases.mjs";
import { checkedBytes, lockedDigest, peakMemory } from "../../cad/engines/manifold/verify.mjs";
import { descriptor, engine, limits, policy, signature } from "./profile.ts";
import { candidateSources, manifoldCandidate } from "./package-candidate.mjs";
import { envelope } from "./admission-limits.ts";
import { sharedTrial } from "./shared-run.mjs";
import { operationTrial } from "./operation-run.mjs";
import { compatibility } from "./operation-profile.ts";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const read = name => readFileSync(`cad/target/manifold/${name}`);
const module = checkedBytes("boolean.wasm", read("boolean.wasm"));
const caller = readFileSync("dist/exercise.js");
const worker = readFileSync("dist/worker.js");
const adapter = hash(worker);
const isolated = process.argv.includes("--isolated");
const admission = process.argv.includes("--admission");
const shared = process.argv.includes("--shared");
const requestedOperation = process.argv.find(argument => argument.startsWith("--operation="))?.slice("--operation=".length);
// Reviewed worker built from the packed SDK with Bun 1.4.4. Changing the
// signing fixture alone cannot admit a different worker.
const reviewedAdapter = "dd5c661d307391922329b3257cc1021f38a32c84939ab2c70297353904a71128";

// Inspect only the exact digest-locked, validated binary. This is not a
// Wasm validator for arbitrary packages. Never instantiate it on the host.
async function inspectBuild() {
  assert.equal(hash(module), engine);
  const compiled = await WebAssembly.compile(module);
  assert.deepEqual(WebAssembly.Module.imports(compiled), []);
  const exports = WebAssembly.Module.exports(compiled);
  assert.deepEqual(exports.map(e => e.name), [
    "memory", "operandA", "operandB", "resultMesh", "combine", "__indirect_function_table",
    "_initialize", "setThrew", "_emscripten_stack_restore", "emscripten_stack_get_current",
  ]);
  const sections = [];
  let at = 8;
  while (at < module.length) {
    const id = module[at++];
    sections.push(id);
    let length = 0, scale = 1;
    for (;;) {
      const byte = module[at++];
      length += (byte & 127) * scale;
      if (byte < 128) break;
      scale *= 128;
    }
    // One nonshared wasm32 memory, min = max = 512 pages.
    if (id === 5) assert.deepEqual([...module.subarray(at, at + length)], [1, 1, 128, 4, 128, 4]);
    at += length;
  }
  assert.deepEqual(sections, [1, 3, 4, 5, 6, 7, 9, 12, 10, 11]); // no import or start
}

function references(operation = "difference") {
  const batch = [...cases, ...boundaryCases];
  checkedBytes("requests.bin", nativeRequests(batch));
  const native = checkedBytes("native.results", read("native.results"));
  const selected = [];
  let offset = 0;
  for (const test of batch) {
    const length = native.readInt32LE(offset);
    offset += 4;
    const bytes = native.subarray(offset, offset + Math.max(0, length));
    offset += bytes.length;
    if (test.operation !== operation) continue;
    const refusal = { "invalid-mesh": -1, disjoint: -2, "contact-only": -3, "empty-result": -4, "disconnected-result": -5 };
    if (test.reason) assert.equal(length, refusal[test.reason]);
    else assert.ok(length > 0 && length === bytes.length);
    selected.push({ ...test, bytes });
  }
  assert.equal(offset, native.length);
  assert.ok(selected.length > 1);
  return selected;
}

function checkCut(cut, reference) {
  if (reference.reason) {
    assert.equal(cut, "disconnected-result");
    return cut;
  }
  const { bytes, points, ...report } = cut;
  assert.deepEqual(Buffer.from(bytes), reference.bytes);
  assert.equal(report.sha256, hash(reference.bytes));
  assert.ok(Math.abs(report.volumeMm3 - reference.volume) <= 0.001);
  assert.deepEqual(report.bounds, reference.bounds);
  assert.equal(report.euler, reference.euler ?? 2);
  const corners = reference.euler === undefined ? [[4, 2], [3, 3]] : [[0, 0], [4, 4]];
  for (const [x, y] of corners) {
    for (const z of [0, reference.bounds[5]]) {
      assert.ok(points.some(p => p[0] === x && p[1] === y && p[2] === z));
    }
  }
  return { ...report, outputBytes: bytes.length, nativeAgreement: true };
}

function verify(result, tests) {
  assert.deepEqual(result.denied, {
    grant: "permission", qualification: "unqualified", metadata: "incompatible", operation: "unsupported",
    version: "unsupported", precision: "unsupported", order: "unsupported", output: "unsupported",
    representation: "unsupported",
    adapter: "unavailable", budget: "limit", cancel: "cancelled",
  });
  assert.equal(result.lost, "withdrawn");
  assert.equal(result.stale, "stale");
  assert.equal(result.rollback, "stale");
  assert.equal(result.revoked, "revoked");
  assert.deepEqual(result.retry, result.installed);
  assert.equal(result.cuts.length, tests.length);
  const cuts = tests.map((test, i) => checkCut(result.cuts[i], test));
  assert.equal(result.installed.sha256, cuts[0].sha256);
  assert.equal(result.installed.recipeSha256, cuts[0].recipeSha256);
  return cuts;
}

async function trialPage(browser, target, item) {
  const { publicKey, signed } = registry();
  const { id, version } = item.pin;
  const selection = { ...item.pin, adapter, target };
  const qualified = { ...item.pin, adapter: reviewedAdapter, target };
  const authorized = { ...item.pin, adapter, target };
  const catalog = signed([item.manifest]);
  const withdrawal = signed([], { sequence: 2, revoked: [{ id, version }] });
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  const origin = "https://trial.invalid";
  const requests = [];
  await context.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const [name, body] of [["exercise.js", caller], ["worker.js", worker]]) {
    await context.route(`${origin}/${name}`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  await context.route(`${origin}/packages/${selection.sha256}.bin`, route => {
    requests.push(route.request().url());
    const body = Buffer.isBuffer(item.bytes) ? item.bytes : Buffer.from(item.bytes);
    return route.fulfill({ body });
  });
  await page.goto(`${origin}/`);
  return { page, requests, selection, qualified, authorized, catalog, withdrawal, publicKey, signed };
}

async function exercise(browser, target, tests) {
  const data = new TextEncoder().encode(descriptor(adapter, target));
  const item = bundle(policy, module, { name: "compatibility.json", bytes: data });
  const { page, requests, selection, qualified, authorized, catalog, withdrawal, publicKey } = await trialPage(browser, target, item);
  const inputs = tests.map(t => ({ stock: [...t.part], tool: [...t.tool] }));
  const result = await page.evaluate(async args => (await import("/exercise.js")).run(args),
    { publicKey, catalog, selection, qualified, authorized, withdrawal, cases: inputs });
  assert.equal(requests.length, 1);
  const cuts = verify(result, tests);
  await page.context().close();
  return { selection, cuts, denied: result.denied, lost: result.lost, stale: result.stale,
    rollback: result.rollback, revoked: result.revoked, retry: result.retry.sha256 };
}

function candidate(target, { operation = "mesh.difference", workerSha256 = adapter, callerSha256 } = {}) {
  const metadata = Buffer.from(compatibility({ adapter: workerSha256, caller: callerSha256, target }, operation));
  const build = {
    target, engineSha256: engine, adapterSha256: workerSha256,
    ...(callerSha256 ? { callerSha256 } : {}),
    sdkBuild: "Bun 1.4.4",
    compilerImage: "emscripten/emsdk@sha256:ee03ae8611b1f71584b8419bb0edcecbde7c1003a6d45269049bbb51df1227bd",
    upstreamBuildArchiveSha256: lockedDigest("manifold.tar.gz"),
    compileScriptSha256: lockedDigest("compile.sh"), bridgeSha256: lockedDigest("boolean.cpp"),
    operation, operationVersion: 1, limits,
  };
  const id = operation === "mesh.difference" ? undefined : `test.manifold-${operation.slice(5)}`;
  const item = manifoldCandidate({ module, compatibility: metadata, policy, build, sources: candidateSources("sources"), id });
  const inventorySha256 = item.manifest.artifacts.find(p => p.name === "inventory.json").sha256;
  return { item, build, inventorySha256 };
}

async function verifyPackage(browser, target) {
  const { item, build, inventorySha256 } = candidate(target);
  const { page, requests, selection, catalog, withdrawal, publicKey, signed } = await trialPage(browser, target, item);
  let workers = 0;
  page.on("worker", () => workers++);
  const expired = signed([], { sequence: 3, expiresAt: 1, revoked: [{ id: selection.id, version: selection.version }] });
  const start = performance.now();
  const report = await page.evaluate(async args => (await import("/exercise.js")).verifyCandidate(args),
    { publicKey, selection, catalog, withdrawal, expired, inventorySha256 });
  const elapsedMs = performance.now() - start;
  const verified = { engineSha256: engine, inventorySha256 };
  assert.deepEqual(report, { verified, offline: verified, wrongAdapter: "incompatible", wrongTarget: "incompatible",
    rollback: "stale", revoked: "revoked", expired: "expired" });
  assert.equal(workers, 0, "Package verification started a worker");
  assert.equal(requests.length, 1);
  await page.context().close();
  return { kind: "manifold-package-candidate", manifest: item.manifest, pin: item.pin, build, packageSha256: hash(item.bytes),
    packageBytes: item.bytes.length, cleanBuilds: isolated ? 2 : 0, elapsedMs, report };
}

function admittedRecipe({ selection, authorized, qualified, publicKey, catalog, withdrawal }, reference, inventorySha256) {
  const representation = signature.inputs[0];
  const inputs = [reference.part, reference.tool].map((bytes, i) => ({
    id: i ? "tool" : "stock", representation, bytes: bytes.length, sha256: hash(bytes), references: [], space: "design", units: "mm",
  }));
  const recipe = {
    protocol: 1, version: signature.version, operation: signature.operation, toleranceMm: 0.001, parameters: {},
    pins: { engine, adapter, extension: selection.sha256 }, inputs, outputs: [{ id: "part", representation }],
  };
  return { selection, authorized, qualified, publicKey, catalog, withdrawal, inventorySha256, recipe,
    geometry: { stock: [...reference.part], tool: [...reference.tool] } };
}

async function admittedPages(browser, target, { item, inventorySha256 }, reference) {
  const binding = await trialPage(browser, target, item);
  await binding.page.evaluate(async () => (await import("/exercise.js")).provisionTrialLedger());
  return { ...binding, args: admittedRecipe(binding, reference, inventorySha256) };
}

function admit(page, args, mode, source, paused = false) {
  return page.evaluate(async ({ args, mode, source, paused }) => {
    const { admittedCase } = await import("/exercise.js");
    const hooks = paused ? { pause: () => window.holdAdmission() } : {};
    return admittedCase({ ...args, mode, source, ...hooks });
  }, { args, mode, source, paused });
}

function refuseAdmission({ result, reads }, expected, count) {
  assert.equal(result, expected);
  assert.equal(reads, count);
}

async function contention(browser, target, material, reference) {
  const { page, args, requests } = await admittedPages(browser, target, material, reference);
  const other = await page.context().newPage();
  let workers = 0;
  for (const tab of [page, other]) tab.on("worker", () => workers++);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.exposeFunction("holdAdmission", () => { entered.resolve(); return release.promise; });
  await other.goto(page.url());
  const pending = admit(page, args, "cancel", "release", true);
  let busy;
  try {
    await Promise.race([entered.promise, pending.then(() => { throw Error("Job did not reserve before inputs"); })]);
    busy = await admit(other, args, "ordinary", "cache");
    refuseAdmission(busy, "busy", 0);
  } finally {
    release.resolve();
  }
  const cancelled = await pending;
  refuseAdmission(cancelled, "cancelled", 1);
  const retry = await admit(other, args, "ordinary", "cache");
  assert.equal(retry.reads, 1);
  assert.deepEqual(Buffer.from(retry.result.bytes), reference.bytes);
  assert.equal(retry.result.components, 1);
  assert.ok(Math.abs(retry.result.volumeMm3 - reference.volume) <= 0.001);
  const limit = await admit(other, args, "ordinary", "cache");
  refuseAdmission(limit, "limit", 0);
  assert.equal(requests.length, 1);
  assert.equal(workers, 2);
  await page.context().close();
  const { bytes, ...checked } = retry.result;
  return { busy, cancelled, retry: { ...retry, result: { ...checked, bytes: bytes.length } }, limit, workers };
}

async function fences(browser, target, material, reference) {
  const { page, args, requests } = await admittedPages(browser, target, material, reference);
  let workers = 0;
  page.on("worker", () => workers++);
  const wrong = { ...args.selection, adapter: "b".repeat(64) };
  const grant = await admit(page, { ...args, authorized: wrong }, "ordinary", "release");
  const qualification = await admit(page, { ...args, qualified: wrong }, "ordinary", "release");
  const operation = await admit(page, { ...args, recipe: { ...args.recipe, operation: "mesh.union" } }, "ordinary", "release");
  refuseAdmission(grant, "permission", 0);
  refuseAdmission(qualification, "unqualified", 0);
  refuseAdmission(operation, "unsupported", 0);
  const stale = await admit(page, args, "stale", "release");
  refuseAdmission(stale, "stale", 1);
  const withdrawn = await admit(page, args, "withdraw", "cache");
  refuseAdmission(withdrawn, "stale", 0);
  assert.equal(requests.length, 1);
  assert.equal(workers, 1);
  await page.context().close();
  return { grant, qualification, operation, stale, withdrawn, workers };
}

function sharedMesh(target, reference) {
  const { item, inventorySha256 } = candidate(target);
  const selection = { ...item.pin, adapter, target };
  return { item, caller, worker,
    args: authority => admittedRecipe({ ...authority, selection, qualified: selection, authorized: selection },
      reference, inventorySha256) };
}

async function additionalOperation(browser, target, kind) {
  assert.ok(kind === "mesh.union" || kind === "mesh.intersection", `Unreviewed operation: ${kind}`);
  const name = kind.slice(5);
  const worker = readFileSync(`dist/${name}-worker.js`);
  const workerSha256 = hash(worker), callerSha256 = hash(caller);
  // Verify the exact release-owned bundles independently of the test signer.
  const reviewed = {
    caller: "965c6ebdf45ccf35c6c3ded9466833b955a64bb5c103f5ddf4424038c5b6c585",
    union: "b71eaefe8a36380f771d3786f4f326bc40befb9d26e8517a8267c574f81cc04e",
    intersection: "5bdfe2963a62cd0872da909a2606f92877cb1878ffa32e47f67f99f422103d05",
  };
  assert.deepEqual({ caller: callerSha256, worker: workerSha256 }, { caller: reviewed.caller, worker: reviewed[name] });
  const { item, inventorySha256 } = candidate(target, { operation: kind, workerSha256, callerSha256 });
  const difference = { ...candidate(target).item.pin, adapter, target };
  if (isolated) assert.equal(difference.sha256, "69eb92833e10a8ed1a038c46e340a060885b5759ef4bb11d52e1fa7082ed9fc0");
  const selection = { ...item.pin, adapter: workerSha256, caller: callerSha256, target };
  const { publicKey, signed } = registry();
  const withdrawal = signed([], { sequence: 2, revoked: [{ id: selection.id, version: selection.version }] });
  const stock = prism([[-2, 3], [2, 3], [2, 5], [1, 6], [-2, 6]], -1, 1);
  return operationTrial(browser, {
    item, caller, worker, selection, difference, operation: kind, publicKey, inventorySha256, withdrawal, engine,
    catalog: signed([item.manifest]), representation: signature.inputs[0],
  }, references(name), stock);
}

await inspectBuild();
assert.equal(adapter, reviewedAdapter);
const tests = references();
const browser = await chromium.launch();
try {
  const target = `${process.platform}-${process.arch}/wasm32-chromium-${browser.version()}`;
  if (isolated) assert.equal(target, "linux-arm64/wasm32-chromium-161.0.8219.4");
  if (requestedOperation) {
    const report = await additionalOperation(browser, target, requestedOperation);
    const memory = isolated ? await peakMemory(envelope.ceilingBytes) : null;
    if (memory) assert.ok(memory.bytes > 0 && memory.bytes <= envelope.ceilingBytes);
    console.log(JSON.stringify({ ...report, memory }));
  } else if (shared) {
    const reference = tests[0];
    const report = await sharedTrial(browser, target, sharedMesh(target, reference), reference);
    const memory = isolated ? await peakMemory(envelope.ceilingBytes) : null;
    if (memory) assert.ok(memory.bytes > 0 && memory.bytes <= envelope.ceilingBytes);
    console.log(JSON.stringify({ ...report, memory }));
  } else if (admission) {
    const material = candidate(target);
    const race = await contention(browser, target, material, tests[0]);
    const current = await fences(browser, target, material, tests[0]);
    const memory = isolated ? await peakMemory(envelope.ceilingBytes) : null;
    if (memory) assert.ok(memory.bytes > 0 && memory.bytes <= envelope.ceilingBytes);
    console.log(JSON.stringify({ kind: "admitted-manifold-trial", target, engine, adapter, inventorySha256: material.inventorySha256,
      pin: material.item.pin, envelope, race, current, memory }));
  } else {
    const start = performance.now();
    const report = await exercise(browser, target, tests);
    const elapsedMs = performance.now() - start;
    const trialMemory = isolated ? await peakMemory(1024 ** 3) : null;
    const packageReport = await verifyPackage(browser, target);
    const memory = isolated ? await peakMemory(1024 ** 3) : null;
    if (memory) assert.ok(memory.bytes > 0 && memory.bytes <= 1024 ** 3);
    console.log(JSON.stringify({ kind: "signed-manifold-trial", engine, caller: hash(caller), nativeReference: lockedDigest("boolean"),
      inputs: lockedDigest("requests.bin"), limits, elapsedMs, memory: trialMemory, ...report }));
    console.log(JSON.stringify({ ...packageReport, memory }));
  }
} finally {
  await browser.close();
}
