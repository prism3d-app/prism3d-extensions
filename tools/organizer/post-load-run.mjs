import assert from "node:assert/strict";

const refused = reason => ({ ok: false, reason });
const ordinary = (page, args) =>
  page.evaluate(async args => (await import("/signed-case.js")).signedCase(args), args);

async function observeCalls(page) {
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    window.organizerCalls = 0;
    Worker.prototype.postMessage = function (data, ...rest) {
      if (data?.phase === "execute") window.organizerCalls++;
      return post.call(this, data, ...rest);
    };
  });
}

async function loadedPage(page) {
  let active;
  await page.exposeFunction("holdLoadedOrganizer", identity => {
    assert.ok(active, "Unexpected loaded worker");
    active.entered.resolve(identity);
    return active.release.promise;
  });
  await page.exposeFunction("organizerGateDrained", () => {
    assert.ok(active, "Unexpected gate release");
    active.drained.resolve();
  });
  return { page, prepare() {
    assert.equal(active, undefined, "Only one loaded organizer gate may be active in this tab");
    active = { entered: Promise.withResolvers(), release: Promise.withResolvers(), drained: Promise.withResolvers() };
    return { ...active, reset: () => { active = undefined; } };
  } };
}

async function holdLoaded({ page, prepare }, args, name) {
  const { entered, release, drained, reset } = prepare();
  const pending = page.evaluate(async args => (await import("/signed-case.js")).signedCase({
    ...args,
    exposeCancel: stop => { window.stopLoaded = stop; },
    exposeGrantLoss: lose => { window.loseLoaded = lose; },
    async afterLoaded(identity) {
      await window.holdLoadedOrganizer(identity);
      // Observe the next task, after the released host continuation has run.
      setTimeout(() => { void window.organizerGateDrained(); }, 0);
    },
  }), args);
  try {
    const identity = await Promise.race([entered.promise, pending.then(() => { throw Error(`Expected loaded ${name} job`); })]);
    assert.match(identity.id, /^[a-f0-9-]{36}$/);
    assert.match(identity.requestSha256, /^[a-f0-9]{64}$/);
    return { pending, identity, release: release.resolve, drained: drained.promise, reset };
  } catch (error) {
    release.resolve();
    reset();
    throw error;
  }
}

async function interrupt(control, args, name, reason, action = async () => {}) {
  const job = await holdLoaded(control, args, name);
  try {
    await action();
    const result = await job.pending;
    assert.deepEqual(result.result, refused(reason));
    return { ...result, identity: job.identity };
  } finally {
    job.release();
    try { await job.drained; } finally { job.reset(); }
  }
}

async function liveFaults(open, args) {
  const host = await open();
  try {
    await observeCalls(host.left);
    const control = await loadedPage(host.left);
    const cancelled = await interrupt(control, { ...args, source: "release" }, "cancelled", "cancelled",
      () => host.left.evaluate(() => window.stopLoaded()));
    const timedOut = await interrupt(control, args, "timeout", "timeout");
    const lostGrant = await interrupt(control, args, "grant", "permission",
      () => host.left.evaluate(() => window.loseLoaded()));
    assert.equal(await host.left.evaluate(() => window.organizerCalls), 0, "Released stale loaded gate executed");

    const retry = await ordinary(host.right, args);
    assert.ok(retry.result.ok, JSON.stringify(retry.result));
    assert.equal(retry.result.recipes[0].outputs[0].id, "bin");
    const identities = [cancelled.identity, timedOut.identity, lostGrant.identity, retry.result.provenance];
    assert.equal(new Set(identities.map(id => id.id)).size, identities.length);
    assert.equal(new Set(identities.map(id => id.requestSha256)).size, 1);
    assert.deepEqual(host.fetches, [host.urls.package]);
    assert.equal(host.workers.length, 4);
    return { cancelled, timedOut, lostGrant, retryMs: retry.elapsedMs };
  } finally {
    await host.context.close();
  }
}

async function revokedWhileLoaded(open, args) {
  const host = await open();
  try {
    await observeCalls(host.left);
    const control = await loadedPage(host.left);
    const revoked = await interrupt(control, { ...args, source: "release" }, "withdrawn", "stale", async () => {
      const updated = await host.right.evaluate(async ({ publicKey, withdrawal }) =>
        (await import("/replay-case.js")).withdrawExpansion(publicKey, withdrawal),
      { publicKey: args.publicKey, withdrawal: args.withdrawal });
      assert.equal(updated, null);
    });
    assert.deepEqual((await ordinary(host.right, args)).result, refused("stale"));
    assert.equal(await host.left.evaluate(() => window.organizerCalls), 0);
    assert.equal(host.workers.length, 1);
    assert.deepEqual(host.fetches, [host.urls.package]);
    return revoked;
  } finally {
    await host.context.close();
  }
}

async function ownerLostWhileLoaded(open, args) {
  const host = await open();
  try {
    const control = await loadedPage(host.left);
    const job = await holdLoaded(control, { ...args, source: "release" }, "owner");
    const closed = job.pending.catch(error => String(error));
    await host.left.close();
    assert.match(await closed, /closed/);
    job.release();
    job.reset();
    await host.right.evaluate(async () => (await import("/signed-case.js")).waitForOwnerRelease());
    const retry = await ordinary(host.right, args);
    assert.deepEqual(retry.result, refused("uncertain"));
    assert.equal(host.workers.length, 1);
    assert.deepEqual(host.fetches, [host.urls.package]);
    return retry;
  } finally {
    await host.context.close();
  }
}

export async function postLoadControls(open, args) {
  const faults = await liveFaults(open, args);
  const revoked = await revokedWhileLoaded(open, args);
  const lostOwner = await ownerLostWhileLoaded(open, args);
  return { faults, revoked, lostOwner };
}
