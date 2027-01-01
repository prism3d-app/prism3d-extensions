import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { buildSha256, declarationSha256, envelope } from "./protocol.ts";
import { signedTrial } from "./signed-run.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const wasm = readFileSync("dist/expand.wasm");
const trap = readFileSync("dist/trap.wasm");
const trapSha256 = "341b6b031833e91261f987494ad43223e1c06cdd5ea53150b7c8cb54443cb5dd";

async function inspectFixture(bytes, digest) {
  assert.equal(hash(bytes), digest);
  assert.ok(bytes.length <= 16 * 1024);
  // Header, one type (seven scalars -> i32), one function and one export
  // followed by a code section. The section length is one byte for this
  // exact build. No import, memory, start, table or other sections fit this
  // frame. This is an assertion about the fixture, not a general validator.
  const frame = Buffer.from("0061736d01000000010c0160077f7f7f7c7f7f7f017f03020100070a0106657870616e6400000a", "hex");
  assert.deepEqual(bytes.subarray(0, frame.length), frame);
  assert.equal(bytes[frame.length], bytes.length - frame.length - 1);
  const compiled = await WebAssembly.compile(bytes);
  assert.deepEqual(WebAssembly.Module.imports(compiled), []);
  assert.deepEqual(WebAssembly.Module.exports(compiled), [{ name: "expand", kind: "function" }]);
}

const examples = {
  initial: {},
  divider: { columns: 1, dividers: true },
  rows: { rows: 1, wallMm: 4, lip: true },
  columns: { columns: 1, wallMm: 4, lip: true },
  repaired: { rows: 1, wallMm: 3.75, lip: true },
  resized: { columns: 2, heightUnits: 5, dividers: true, magnets: true },
  retried: {},
};

function recipes(result) {
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.recipes.length, 1);
  const [{ operation, version, inputs, outputs, toleranceMm, parameters }] = result.recipes;
  assert.equal(operation, "fixture.organizer");
  assert.equal(version, 1);
  assert.deepEqual(inputs, []);
  assert.deepEqual(outputs, [{ id: "bin", representation: "mesh.xyz32.tri32.v1" }]);
  assert.equal(toleranceMm, 0.001);
  return parameters;
}

const refused = reason => ({ ok: false, reason });
const fields = (...ids) => ({ ...refused("invalid-combination"), fields: ids });

function checkPreviews({ dataOnly, input, changedDeclaration, missingProvider, results }) {
  const defaults = { columns: 3, rows: 2, heightUnits: 4, wallMm: 3, dividers: 0, lip: 0, magnets: 0 };
  const actual = Object.fromEntries(results.map(({ name, actual }) => [name, actual]));
  assert.deepEqual(recipes(dataOnly), defaults);
  assert.deepEqual(input, { ...refused("invalid-parameter"), fields: ["wallMm"] });
  assert.deepEqual(changedDeclaration, refused("unavailable"));
  assert.deepEqual(missingProvider, refused("unsupported"));
  for (const { actual, reference } of results) {
    if (actual.ok) assert.deepEqual(actual.recipes, reference.recipes);
    else assert.deepEqual(actual, reference);
  }
  assert.deepEqual(recipes(actual.initial), defaults);
  assert.deepEqual(actual.divider, fields("columns", "dividers"));
  assert.deepEqual(actual.rows, fields("rows", "wallMm", "lip"));
  assert.deepEqual(actual.columns, fields("columns", "wallMm", "lip"));
  assert.deepEqual(recipes(actual.repaired), { ...defaults, rows: 1, wallMm: 3.75, lip: 1 });
  assert.deepEqual(recipes(actual.resized), { ...defaults, columns: 2, heightUnits: 5, dividers: 1, magnets: 1 });
  assert.deepEqual(recipes(actual.retried), defaults);
  assert.notEqual(actual.retried.provenance.id, actual.initial.provenance.id);
  assert.equal(actual.retried.provenance.requestSha256, actual.initial.provenance.requestSha256);
}

function checkRefusedReplies(replies) {
  assert.deepEqual(replies, {
    staleId: refused("stale"),
    staleRequest: refused("stale"),
    wrongPort: refused("invalid-result"),
    undeclaredOperation: refused("invalid-result"),
    script: refused("invalid-result"),
    badFields: refused("invalid-result"),
    oversized: refused("limit"),
  });
}

async function inBrowser(browser) {
  const page = await browser.newPage({ offline: true });
  const origin = "https://organizer-fixture.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const name of ["consumer.js", "worker.js"]) {
    const body = readFileSync(`dist/${name}`);
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  const workers = [];
  page.on("worker", worker => workers.push(worker.url()));
  await page.goto(`${origin}/`);
  const result = await page.evaluate(async ({ bytes, buildSha256, declarationSha256, examples }) =>
    (await import("/consumer.js")).run(bytes, buildSha256, declarationSha256, examples),
  { bytes: [...wasm], buildSha256, declarationSha256, examples });
  const fault = await page.evaluate(async ({ bytes, digest, declarationSha256 }) =>
    (await import("/consumer.js")).trapControl(bytes, digest, declarationSha256),
  { bytes: [...trap], digest: trapSha256, declarationSha256 });
  assert.deepEqual(fault, { result: refused("failed"), loaded: 1, fault: "Organizer worker trap" });
  assert.deepEqual(workers, Array(Object.keys(examples).length + 1).fill(`${origin}/worker.js`));
  await page.close();
  return { ...result, fault };
}

function measuredPeak() {
  if (!process.argv.includes("--isolated")) return null;
  const counter = name => Number(readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8"));
  assert.equal(counter("swap.max"), 0);
  assert.equal(counter("max"), envelope.ceilingBytes);
  const bytes = counter("peak");
  assert.ok(bytes > 0 && bytes <= envelope.ceilingBytes);
  return { method: "isolated-no-swap-cgroup-peak", bytes };
}

await inspectFixture(wasm, buildSha256);
await inspectFixture(trap, trapSha256);
const browser = await chromium.launch();
try {
  const result = await inBrowser(browser);
  assert.equal(result.declarationSha256, declarationSha256);
  checkPreviews(result);
  checkRefusedReplies(result.refusedReplies);
  const target = `${process.platform}-${process.arch}/wasm32-chromium-${browser.version()}`;
  console.log(JSON.stringify({ kind: "organizer-abi-fixture", target, buildSha256,
    declarationSha256: result.declarationSha256, wasmBytes: wasm.length, previews: result.results.length,
    refusals: Object.keys(result.refusedReplies).length, trapControl: result.fault }));
  const admitted = await signedTrial(browser, target);
  console.log(JSON.stringify({ ...admitted, memory: measuredPeak() }));
} finally {
  await browser.close();
}
