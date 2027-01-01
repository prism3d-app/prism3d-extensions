import assert from "node:assert/strict";

const organizerFixtureGrant = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };

export async function replayAfterWithdrawal(page, args, recipe, expandAgain) {
  const withdrawn = await page.evaluate(
    async ({ publicKey, withdrawal }) => (await import("/replay-case.js")).withdrawExpansion(publicKey, withdrawal),
    { publicKey: args.publicKey, withdrawal: args.withdrawal },
  );
  assert.equal(withdrawn, null);
  const deniedExpansion = await expandAgain();
  assert.deepEqual(deniedExpansion.result, { ok: false, reason: "stale" });

  const ask = grant => page.evaluate(
    async ({ json, grant }) => (await import("/replay-case.js")).replaySaved(json, grant),
    { json: JSON.stringify(recipe), grant },
  );
  const noGrant = await ask(null);
  const expansionPin = await ask({ ...organizerFixtureGrant, extension: args.selected.sha256 });
  assert.deepEqual(noGrant, { status: "permission", calls: 0 });
  assert.deepEqual(expansionPin, noGrant);
  const saved = await ask(organizerFixtureGrant);
  assert.equal(saved.status, "complete");
  assert.equal(saved.calls, 1);
  assert.equal(saved.id, "bin");
  assert.equal(saved.components, 1);
  assert.ok(saved.volumeMm3 > 0);
  assert.deepEqual(saved.spansMm, [125.5, 83.5, 28]);
  return { deniedExpansion, noGrant, expansionPin, saved };
}
