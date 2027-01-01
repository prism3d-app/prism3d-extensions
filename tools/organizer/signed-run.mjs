import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registry } from "../../__tests__/fixtures.ts";
import { manifest as validManifest } from "../../src/manifest.ts";
import { buildSha256, compatibility, declarationSha256, envelope, policy } from "./protocol.ts";
import { replayAfterWithdrawal } from "./replay-run.mjs";
import { postLoadControls } from "./post-load-run.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const defaults = { columns: 3, rows: 2, heightUnits: 4, wallMm: 3, dividers: false, lip: false, magnets: false };
const { protocol, ...profile } = policy;
const version = { min: protocol, max: protocol };
const reviewed = {
  adapter: "80769bc72412daba06d49105a9eca8b9f4148d0348264a05776167d6dbb2f6b7",
  worker: "e47fa649d3740a681e104fd8baf8c2a2f4328bf81c6f49b19e8f187e25e26de1",
};

function signedPackage(wasm, declaration, build) {
  const files = [
    ["module", "expand.wasm", wasm],
    ["data", "declaration.json", declaration],
    ["data", "compatibility.json", Buffer.from(compatibility(build))],
    ["license", "license.txt", readFileSync("LICENSE")],
    ["notices", "notices.txt", Buffer.from("Prism3D Extensions organizer ABI fixture. Test authority and local evidence only.\n")],
    ["source", "expand.wat.txt", readFileSync("tools/organizer/expand.wat")],
  ];
  const manifest = {
    ...profile, id: "test.organizer-expansion", publisher: "prism3d", version: "1.1.0", host: version, protocol: version,
    artifacts: files.map(([role, name, bytes]) => ({ role, name, bytes: bytes.length, sha256: hash(bytes) })),
  };
  assert.ok(validManifest(manifest));
  const bytes = Buffer.concat(files.map(([, , data]) => data));
  assert.ok(bytes.length <= envelope.maxPackageBytes);
  const pin = { id: manifest.id, version: manifest.version, sha256: hash(JSON.stringify(manifest)) };
  return { pin, manifest, bytes };
}

async function pages(browser, bundles, item, firstDelivery = item.bytes) {
  const origin = "https://organizer-admission.invalid";
  const urls = { page: `${origin}/`, package: `${origin}/packages/${item.pin.sha256}.bin` };
  const context = await browser.newContext({ offline: true });
  const fetches = [];
  await context.route(urls.page, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await context.route(urls.package, route => {
    fetches.push(route.request().url());
    return route.fulfill({ body: fetches.length === 1 ? firstDelivery : item.bytes });
  });
  for (const [name, body] of Object.entries(bundles)) {
    await context.route(`${origin}/${name}.js`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  const left = await context.newPage(), right = await context.newPage();
  const workers = [];
  for (const page of [left, right]) page.on("worker", worker => workers.push(worker.url()));
  await Promise.all([left.goto(urls.page), right.goto(urls.page)]);
  await left.evaluate(async () => (await import("/signed-case.js")).provisionTrialLedger());
  return { context, left, right, fetches, workers, urls, origin };
}

function run(page, args, changes = {}, held = false) {
  return page.evaluate(async ({ args, held }) => {
    const hooks = {
      ...(held ? { pause: () => window.holdExpansion() } : {}),
      exposeCancel: cancel => { window.cancelExpansion = cancel; },
    };
    return (await import("/signed-case.js")).signedCase({ ...args, ...hooks });
  }, { args: { ...args, ...changes }, held });
}

const refused = reason => ({ ok: false, reason });
const checkRefusal = (trial, reason) => assert.deepEqual(trial.result, refused(reason));

async function metadataRefusals(page, args) {
  const missingGrant = await run(page, args, { authorized: null, source: "release" });
  const noQualification = await run(page, args, { qualified: null, source: "release" });
  const wrongAdapter = await run(page, args, { loaded: { ...args.loaded, adapter: "0".repeat(64) }, source: "release" });
  checkRefusal(missingGrant, "permission");
  checkRefusal(noQualification, "unqualified");
  checkRefusal(wrongAdapter, "incompatible");
  return { missingGrant, noQualification, wrongAdapter };
}

async function raceAdmission({ left, right }, args) {
  const firstInside = Promise.withResolvers(), release = Promise.withResolvers();
  await left.exposeFunction("holdExpansion", () => { firstInside.resolve(); return release.promise; });
  const pending = run(left, args, { source: "release" }, true);
  let busy;
  try {
    await Promise.race([firstInside.promise, pending.then(() => { throw Error("Organizer did not hold its reservation"); })]);
    busy = await run(right, args);
    checkRefusal(busy, "busy");
  } finally {
    release.resolve();
  }
  return { busy, initial: await pending };
}

function checkPreview({ result }, selected, columns) {
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.provenance.pin.packageSha256, selected.sha256);
  assert.equal(result.provenance.pin.buildSha256, buildSha256);
  const [step] = result.recipes;
  assert.equal(result.recipes.length, 1);
  assert.equal(step.operation, "fixture.organizer");
  assert.deepEqual(step.inputs, []);
  assert.deepEqual(step.outputs, [{ id: "bin", representation: "mesh.xyz32.tri32.v1" }]);
  assert.equal(step.parameters.columns, columns);
  assert.equal(step.parameters.rows, 2);
}

async function afterReplay(page, args) {
  const stale = await run(page, args, { effect: "stale", values: { ...defaults, columns: 1, dividers: true } });
  const withdrawn = await run(page, args, { effect: "withdraw" });
  const rollback = await run(page, args);
  const limit = await run(page, args);
  checkRefusal(stale, "stale"); // The field diagnosis was computed but is now obsolete.
  checkRefusal(withdrawn, "stale"); // Catalog advanced while the approved cache read was held.
  checkRefusal(rollback, "stale");
  checkRefusal(limit, "limit");
  return { stale, withdrawn, rollback, limit };
}

async function deliveryControls(browser, bundles, item, args, expiredCatalog) {
  const changed = Buffer.from(item.bytes);
  changed[0] ^= 1;
  const host = await pages(browser, bundles, item, changed);
  try {
    const integrity = await run(host.left, args, { source: "release" });
    checkRefusal(integrity, "integrity");
    assert.deepEqual(host.workers, []);
    const restored = await run(host.left, args, { source: "release" });
    checkPreview(restored, args.selected, 3);
    const expired = await run(host.right, args, { catalog: expiredCatalog });
    checkRefusal(expired, "expired");
    assert.deepEqual(host.fetches, [host.urls.package, host.urls.package]);
    assert.deepEqual(host.workers, [`${host.origin}/worker.js`]);
    return { integrity, expired, restoredMs: restored.elapsedMs };
  } finally {
    await host.context.close();
  }
}

async function stalledWorker(page, workerUrl, args, cancel) {
  const requested = Promise.withResolvers(), unblockRoute = Promise.withResolvers();
  const hold = async route => {
    requested.resolve();
    await unblockRoute.promise;
    await route.abort().catch(() => {}); // Worker may already have been terminated.
  };
  await page.route(workerUrl, hold);
  const pending = run(page, args, { source: cancel ? "release" : "cache" });
  try {
    await Promise.race([requested.promise, pending.then(() => { throw Error("Expected worker startup before interruption"); })]);
    if (cancel) await page.evaluate(() => window.cancelExpansion());
    const result = await pending;
    checkRefusal(result, cancel ? "cancelled" : "timeout");
    return result;
  } finally {
    unblockRoute.resolve();
    await page.unroute(workerUrl, hold);
  }
}

async function interrupted(browser, bundles, item, args) {
  const host = await pages(browser, bundles, item);
  try {
    const workerUrl = `${host.origin}/worker.js`;
    const cancelled = await stalledWorker(host.left, workerUrl, args, true);
    const timedOut = await stalledWorker(host.left, workerUrl, args, false);
    const recovered = await run(host.right, args);
    checkPreview(recovered, args.selected, 3);
    assert.deepEqual(host.fetches, [host.urls.package]);
    return { cancelled, timedOut, recoveredMs: recovered.elapsedMs };
  } finally {
    await host.context.close();
  }
}

async function savedControl(browser, bundles, item, args) {
  const replayBundle = readFileSync("dist/replay-case.js");
  const host = await pages(browser, { ...bundles, "replay-case": replayBundle }, item);
  try {
    const produced = await run(host.left, args, { source: "release" });
    checkPreview(produced, args.selected, 3);
    const [recipe] = produced.result.recipes;
    const replay = await replayAfterWithdrawal(host.right, args, recipe, () => run(host.right, args));
    assert.deepEqual(host.fetches, [host.urls.package]);
    assert.deepEqual(host.workers, [`${host.origin}/worker.js`]);
    return replay;
  } finally {
    await host.context.close();
  }
}

export function organizerCandidate(target, dist = "dist") {
  const wasm = readFileSync(`${dist}/expand.wasm`);
  const declaration = readFileSync(`${dist}/declaration.json`);
  assert.equal(hash(wasm), buildSha256);
  assert.equal(hash(declaration), declarationSha256);
  const adapter = readFileSync(`${dist}/signed-case.js`), worker = readFileSync(`${dist}/worker.js`);
  const loaded = { adapter: hash(adapter), worker: hash(worker), target };
  assert.deepEqual({ adapter: loaded.adapter, worker: loaded.worker }, reviewed, "Unreviewed organizer host bundle");
  const item = signedPackage(wasm, declaration, loaded);
  return { item, loaded, bundles: { "signed-case": adapter, worker }, defaults };
}

export async function signedTrial(browser, target) {
  const { item, loaded, bundles } = organizerCandidate(target);
  const { publicKey, signed } = registry();
  const selected = { ...item.pin, ...loaded };
  const withdrawal = signed([], { sequence: 2, revoked: [{ id: selected.id, version: selected.version }] });
  const args = { publicKey, selected, loaded, authorized: selected, qualified: selected,
    catalog: signed([item.manifest]), withdrawal, values: defaults, source: "cache", effect: "ordinary" };
  const expiredCatalog = signed([item.manifest], { sequence: 2, expiresAt: 1 });
  const delivery = await deliveryControls(browser, bundles, item, args, expiredCatalog);
  const cancellation = await interrupted(browser, bundles, item, args);
  const savedReplay = await savedControl(browser, bundles, item, args);
  const postLoad = await postLoadControls(
    () => pages(browser, { ...bundles, "replay-case": readFileSync("dist/replay-case.js") }, item), args);
  const host = await pages(browser, bundles, item);
  try {
    const denied = await metadataRefusals(host.left, args);
    const missing = await run(host.left, args);
    checkRefusal(missing, "unavailable");
    assert.deepEqual(host.fetches, []);
    assert.deepEqual(host.workers, []);
    const { initial, busy } = await raceAdmission(host, args);
    const retry = await run(host.right, args, { values: { ...defaults, columns: 2 } });
    checkPreview(initial, selected, 3);
    checkPreview(retry, selected, 2);
    assert.notEqual(initial.result.provenance.id, retry.result.provenance.id);
    const later = await afterReplay(host.right, args);
    assert.deepEqual(host.fetches, [host.urls.package]);
    assert.deepEqual(host.workers, Array(3).fill(`${host.origin}/worker.js`));
    const timingsMs = { initial: initial.elapsedMs, retry: retry.elapsedMs, busy: busy.elapsedMs };
    return { kind: "admitted-organizer-trial", target, buildSha256, declarationSha256, loaded, pin: item.pin,
      packageBytes: item.bytes.length, envelope, timingsMs, denied, missing, busy, ...later, delivery, cancellation, savedReplay, postLoad,
      workerStarts: host.workers.length };
  } finally {
    await host.context.close();
  }
}
