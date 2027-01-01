import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registry } from "../../__tests__/fixtures.ts";
import { replayAfterWithdrawal } from "../organizer/replay-run.mjs";
import { organizerCandidate } from "../organizer/signed-run.mjs";

const origin = "https://shared-cad-admission.invalid";
const workerUrl = `${origin}/worker.js`;
async function serve(context, path, body, contentType) {
  await context.route(`${origin}/${path}`, route => route.fulfill({ body, contentType }));
}

async function profilePage(context, worker, held) {
  const page = await context.newPage();
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let starts = 0;
  await page.route(workerUrl, async route => {
    starts++;
    entered.resolve();
    if (held) await resume.promise;
    return route.fulfill({ contentType: "text/javascript", body: worker });
  });
  await page.goto(`${origin}/`);
  return { page, entered: entered.promise, release: resume.resolve, starts: () => starts };
}

async function fixtures(context, mesh, organizer) {
  const requests = [];
  await serve(context, "", "<!doctype html>", "text/html");
  const scripts = {
    "exercise.js": mesh.caller, "signed-case.js": organizer.bundles["signed-case"],
    "replay-case.js": readFileSync("organizer/dist/replay-case.js"),
  };
  for (const [name, body] of Object.entries(scripts)) await serve(context, name, body, "text/javascript");
  for (const [name, { item }] of Object.entries({ mesh, organizer })) {
    await context.route(`${origin}/packages/${item.pin.sha256}.bin`, route => {
      requests.push(name);
      return route.fulfill({ body: item.bytes });
    });
  }
  return requests;
}

function sharedAuthority(mesh, organizer) {
  // One registry sequence and signing identity per origin/partition.
  const { publicKey, signed } = registry();
  const catalog = signed([mesh.item.manifest, organizer.item.manifest]);
  const { id, version } = organizer.item.pin;
  const withdrawal = signed([mesh.item.manifest], { sequence: 2, revoked: [{ id, version }] });
  const selected = { ...organizer.item.pin, ...organizer.loaded };
  return {
    mesh: mesh.args({ publicKey, catalog, withdrawal }),
    organizer: { publicKey, catalog, withdrawal, selected, authorized: selected, qualified: selected,
      loaded: organizer.loaded, values: organizer.defaults, effect: "ordinary" },
  };
}

function invoke(tab, profile, args, source = "release") {
  return tab.page.evaluate(async ({ profile, args, source }) => {
    if (profile === "mesh") return (await import("/exercise.js")).admittedCase({ ...args, mode: "ordinary", source });
    return (await import("/signed-case.js")).signedCase({ ...args, source });
  }, { profile, args, source });
}

function busyResult(profile, { result, reads }) {
  if (profile === "mesh") {
    assert.equal(result, "busy");
    assert.equal(reads, 0);
  } else {
    assert.deepEqual(result, { ok: false, reason: "busy" });
  }
}

function checkResults(replies, reference) {
  const mesh = replies.mesh.result;
  assert.equal(replies.mesh.reads, 1);
  assert.equal(mesh.components, 1);
  assert.ok(Math.abs(mesh.volumeMm3 - reference.volume) <= 0.001);
  assert.deepEqual(Buffer.from(mesh.bytes), reference.bytes);

  const result = replies.organizer.result;
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.recipes.length, 1);
  const [recipe] = result.recipes;
  assert.equal(recipe.operation, "fixture.organizer");
  assert.deepEqual(recipe.inputs, []);
  assert.deepEqual(recipe.outputs, [{ id: "bin", representation: "mesh.xyz32.tri32.v1" }]);
  return recipe;
}

async function race(tabs, args, first, requests) {
  const second = first === "mesh" ? "organizer" : "mesh";
  const pending = invoke(tabs[first], first, args[first]);
  let busy;
  try {
    await Promise.race([tabs[first].entered, pending.then(() => { throw Error("Expected first worker startup"); })]);
    busy = await invoke(tabs[second], second, args[second]);
    busyResult(second, busy);
    assert.deepEqual(requests, [first]);
    assert.equal(tabs[second].starts(), 0);
  } finally {
    tabs[first].release();
  }
  const replies = { [first]: await pending, [second]: await invoke(tabs[second], second, args[second]) };
  assert.deepEqual(requests, [first, second]);
  return { replies, busy, second };
}

async function direction(browser, mesh, organizer, reference, first) {
  const context = await browser.newContext({ offline: true });
  try {
    const requests = await fixtures(context, mesh, organizer);
    const tabs = {
      mesh: await profilePage(context, mesh.worker, first === "mesh"),
      organizer: await profilePage(context, organizer.bundles.worker, first === "organizer"),
    };
    await tabs.mesh.page.evaluate(async () => (await import("/exercise.js")).provisionTrialLedger());
    const args = sharedAuthority(mesh, organizer);
    const { replies, busy, second } = await race(tabs, args, first, requests);
    const recipe = checkResults(replies, reference);
    const savedReplay = first === "organizer" ? await replayAfterWithdrawal(tabs.organizer.page, args.organizer, recipe,
      () => invoke(tabs.organizer, "organizer", args.organizer, "cache")) : null;
    assert.equal(tabs.mesh.starts(), 1);
    assert.equal(tabs.organizer.starts(), 1);
    assert.deepEqual(requests, [first, second]);
    return { first, refused: second, busyMs: busy.elapsedMs, meshSha256: replies.mesh.result.sha256,
      packageRequests: requests, workers: 2, savedReplay };
  } finally {
    await context.close();
  }
}

export async function sharedTrial(browser, target, mesh, reference) {
  const organizer = organizerCandidate(target, "organizer/dist");
  const meshFirst = await direction(browser, mesh, organizer, reference, "mesh");
  const organizerFirst = await direction(browser, mesh, organizer, reference, "organizer");
  assert.equal(meshFirst.meshSha256, organizerFirst.meshSha256);
  return { kind: "shared-cad-admission-trial", target, meshPin: mesh.item.pin, organizerPin: organizer.item.pin,
    meshFirst, organizerFirst };
}
