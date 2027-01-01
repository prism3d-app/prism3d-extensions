import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const origin = "https://admitted-mesh-operation.invalid";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const placed = { space: "design", units: "mm" };
const stockPlacement = { space: "local", units: "mm", transform: [1, 0, 0, 2, 0, 1, 0, -3, 0, 0, 1, 1] };

async function openTrial(browser, { item, caller, worker, selection, operation, publicKey, catalog, workerName }) {
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  const traffic = { packageRequests: 0, workers: 0 };
  const workerPath = workerName ?? (operation === "mesh.union" ? "union-worker.js" : "intersection-worker.js");
  await context.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const [path, body] of [["exercise.js", caller], [workerPath, worker]]) {
    await context.route(`${origin}/${path}`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  await context.route(`${origin}/packages/${selection.sha256}.bin`, route => {
    traffic.packageRequests++;
    return route.fulfill({ body: item.bytes });
  });
  page.on("worker", () => traffic.workers++);
  await page.goto(`${origin}/`);
  await page.evaluate(async () => (await import("/exercise.js")).provisionTrialLedger());
  return { context, page, traffic, publicKey, catalog };
}

async function placeOperands(page, stock, reference) {
  const { part, tool } = await page.evaluate(async ({ stock, tool }) => {
    const { placeFixture } = await import("/exercise.js");
    return { part: placeFixture(stock.bytes, stock.placement), tool: placeFixture(tool.bytes, tool.placement) };
  }, {
    stock: { bytes: [...stock], placement: stockPlacement },
    tool: { bytes: [...reference.local.bytes], placement: reference.local.placement },
  });
  assert.deepEqual(Buffer.from(part), reference.part);
  assert.deepEqual(Buffer.from(tool), reference.tool);
  return { part: Buffer.from(part), tool: Buffer.from(tool), inputDigests: [hash(Buffer.from(part)), hash(Buffer.from(tool))] };
}

function request(trial, profile, reference) {
  const { publicKey, catalog } = trial;
  const { selection, withdrawal, inventorySha256, operation, engine, representation } = profile;
  const recipe = {
    protocol: 1, version: 1, operation, toleranceMm: 0.001, parameters: {},
    pins: { engine, adapter: selection.adapter, extension: selection.sha256 },
    inputs: [reference.part, reference.tool].map((bytes, i) => ({
      id: i ? "tool" : "stock", bytes: bytes.length, sha256: hash(bytes), representation, references: [], ...placed,
    })),
    outputs: [{ id: "part", representation }],
  };
  return {
    selection, authorized: selection, qualified: selection, publicKey, catalog, withdrawal, inventorySha256, operation, recipe,
    geometry: { stock: [...reference.part], tool: [...reference.tool] },
  };
}

function invoke(page, args, source = "cache", mode = "ordinary") {
  return page.evaluate(async args => (await import("/exercise.js")).admittedCase(args), { ...args, source, mode });
}

function refused({ result, reads, elapsedMs }, reason, count) {
  assert.equal(result, reason);
  assert.equal(reads, count);
  return { reason, reads, elapsedMs };
}

async function authorityRefusals(page, args, difference) {
  const wrongGrant = await invoke(page, { ...args, authorized: difference }, "release");
  const wrongQualification = await invoke(page, { ...args, qualified: difference }, "release");
  const other = args.operation === "mesh.difference" ? "mesh.union" : "mesh.difference";
  const wrongOperation = await invoke(page, { ...args, recipe: { ...args.recipe, operation: other } }, "release");
  const local = { ...args.recipe.inputs[0], ...stockPlacement };
  const wrongFrame = await invoke(page, { ...args, recipe: { ...args.recipe, inputs: [local, args.recipe.inputs[1]] } }, "release");
  return {
    differenceGrant: refused(wrongGrant, "permission", 0),
    differenceQualification: refused(wrongQualification, "unqualified", 0),
    operation: refused(wrongOperation, "unsupported", 0),
    frame: refused(wrongFrame, "unsupported", 0),
  };
}

function checkedPositive({ result, reads, elapsedMs }, reference, compare) {
  assert.equal(reads, 1);
  assert.ok(result && typeof result === "object", JSON.stringify(result));
  const { bytes, components, ...evidence } = result;
  assert.equal(components, 1);
  assert.ok(Math.abs(result.volumeMm3 - reference.volume) <= 0.001);
  const output = Buffer.from(bytes);
  let comparison;
  if (compare) comparison = compare(output, reference);
  else {
    assert.deepEqual(result.bounds, reference.bounds);
    assert.deepEqual(output, reference.bytes);
  }
  return { ...evidence, bytes: bytes.length, elapsedMs, components, nativeAgreement: true, ...comparison };
}

async function success(browser, profile, reference, localStock) {
  const trial = await openTrial(browser, profile);
  try {
    const positioned = await placeOperands(trial.page, localStock, reference);
    const args = request(trial, profile, positioned);
    const denied = await authorityRefusals(trial.page, args, profile.difference);
    assert.deepEqual(trial.traffic, { packageRequests: 0, workers: 0 });
    const cancelled = refused(await invoke(trial.page, args, "release", "cancel"), "cancelled", 1);
    const positive = checkedPositive(await invoke(trial.page, args), reference, profile.compare);
    const budget = refused(await invoke(trial.page, args), "limit", 0);
    assert.deepEqual(trial.traffic, { packageRequests: 1, workers: 2 });
    return { denied, cancelled, positive, budget, placedInputSha256: positioned.inputDigests };
  } finally {
    await trial.context.close();
  }
}

async function negatives(browser, profile, references) {
  const results = [];
  // A fixture partition has at most two charged jobs. Never refund one to make room.
  for (let i = 0; i < references.length; i += 2) {
    const trial = await openTrial(browser, profile);
    try {
      const group = references.slice(i, i + 2);
      for (const [index, reference] of group.entries()) {
        const result = await invoke(trial.page, request(trial, profile, reference), index ? "cache" : "release");
        results.push(refused(result, reference.reason, 1));
      }
      assert.deepEqual(trial.traffic, { packageRequests: 1, workers: group.length });
    } finally {
      await trial.context.close();
    }
  }
  return results;
}

async function withdrawal(browser, profile, reference) {
  const trial = await openTrial(browser, profile);
  try {
    const args = request(trial, profile, reference);
    const first = await invoke(trial.page, args, "release", profile.stale ? "stale" : "ordinary");
    const stale = profile.stale ? refused(first, "stale", 1) : null;
    if (!stale) checkedPositive(first, reference);
    const denied = await invoke(trial.page, args, "cache", "withdraw");
    assert.deepEqual(trial.traffic, { packageRequests: 1, workers: 1 });
    const withdrawn = refused(denied, "stale", 0);
    return stale ? { stale, withdrawn } : withdrawn;
  } finally {
    await trial.context.close();
  }
}

async function extraPositives(browser, profile) {
  const records = [];
  for (const reference of profile.controls ?? []) {
    const trial = await openTrial(browser, profile);
    try {
      const result = await invoke(trial.page, request(trial, profile, reference), "release");
      records.push({ fixture: reference.label, ...checkedPositive(result, reference, profile.compare) });
      assert.deepEqual(trial.traffic, { packageRequests: 1, workers: 1 });
    } finally {
      await trial.context.close();
    }
  }
  return records;
}

export async function operationTrial(browser, profile, [reference, ...negative], localStock) {
  assert.ok(reference.local, "Expected independently placed native case");
  const checked = await success(browser, profile, reference, localStock);
  const refusals = await negatives(browser, profile, negative);
  const withdrawn = await withdrawal(browser, profile, reference);
  const controls = await extraPositives(browser, profile);
  return { kind: "admitted-manifold-operation", operation: profile.operation, pin: profile.item.pin,
    target: profile.selection.target, ...checked, refusals, withdrawn, ...(controls.length && { controls }) };
}
