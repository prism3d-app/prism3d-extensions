import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { bundle, registry } from "../../__tests__/fixtures.ts";
import { boundaryCases, cases, nativeRequests } from "../../cad/engines/manifold/cases.mjs";
import { checkedBytes, lockedDigest, peakMemory } from "../../cad/engines/manifold/verify.mjs";
import { descriptor, engine, limits, policy } from "./profile.ts";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const read = name => readFileSync(`cad/target/manifold/${name}`);
const module = checkedBytes("boolean.wasm", read("boolean.wasm"));
const caller = readFileSync("dist/exercise.js");
const worker = readFileSync("dist/worker.js");
const adapter = hash(worker);
const isolated = process.argv.includes("--isolated");
// Reviewed worker built from the packed SDK with Bun 1.4.4. Changing the
// signing fixture alone cannot admit a different worker.
const reviewedAdapter = "fc866216aa2f937a914cd50527adca891358414f6328c2a3ec8ed58df250b830";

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

function references() {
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
    if (test.operation !== "difference") continue;
    if (test.reason) assert.equal(length, -5);
    else assert.ok(length > 0 && length === bytes.length);
    selected.push({ ...test, bytes });
  }
  assert.equal(offset, native.length);
  assert.equal(selected.length, 5);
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

async function exercise(browser, target, tests) {
  assert.equal(adapter, reviewedAdapter);
  const data = new TextEncoder().encode(descriptor(adapter, target));
  const item = bundle(policy, module, { name: "compatibility.json", bytes: data });
  const { publicKey, signed } = registry();
  const { id, version } = item.pin;
  const selection = { ...item.pin, adapter, target };
  const qualified = { ...item.pin, adapter: reviewedAdapter, target };
  const authorized = { ...item.pin, adapter, target };
  const catalog = signed([item.manifest]);
  const withdrawal = signed([], { sequence: 2, revoked: [{ id, version }] });
  const page = await browser.newPage({ offline: true });
  const origin = "https://trial.invalid";
  const requests = [];
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const [name, body] of [["exercise.js", caller], ["worker.js", worker]]) {
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  await page.route(`${origin}/packages/${selection.sha256}.bin`, route => {
    requests.push(route.request().url());
    return route.fulfill({ body: Buffer.from(item.bytes) });
  });
  await page.goto(`${origin}/`);
  const inputs = tests.map(t => ({ stock: [...t.part], tool: [...t.tool] }));
  const result = await page.evaluate(async args => (await import("/exercise.js")).run(args),
    { publicKey, catalog, selection, qualified, authorized, withdrawal, cases: inputs });
  assert.equal(requests.length, 1);
  const cuts = verify(result, tests);
  return { selection, cuts, denied: result.denied, lost: result.lost, stale: result.stale,
    rollback: result.rollback, revoked: result.revoked, retry: result.retry.sha256 };
}

await inspectBuild();
const tests = references();
const browser = await chromium.launch();
try {
  const target = `${process.platform}-${process.arch}/wasm32-chromium-${browser.version()}`;
  if (isolated) assert.equal(target, "linux-arm64/wasm32-chromium-161.0.8219.4");
  const start = performance.now();
  const report = await exercise(browser, target, tests);
  const elapsedMs = performance.now() - start;
  const memory = isolated ? await peakMemory(1024 ** 3) : null;
  if (memory) assert.ok(memory.bytes > 0 && memory.bytes <= 1024 ** 3);
  console.log(JSON.stringify({ kind: "signed-manifold-trial", engine, caller: hash(caller), nativeReference: lockedDigest("boolean"),
    inputs: lockedDigest("requests.bin"), limits, elapsedMs, memory, ...report }));
} finally {
  await browser.close();
}
