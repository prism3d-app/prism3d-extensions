import { readdir } from "node:fs/promises";
import { type BrowserContext, type Page, expect, test } from "@playwright/test";
import { build, preview, type PreviewServer } from "vite";
import type { bundledExtensions, SignedCatalog } from "@prism3d/extensions";
import type { CadPin, isolatedCad } from "@prism3d/extensions/cad";
import type { isolatedSlicer, refreshCatalog, SlicePin } from "@prism3d/extensions/slicer";
import { bundle, palette, registry } from "../__tests__/fixtures";
import { cadBundle, cadLimits, cadModule } from "../__tests__/cad-fixture";
import { serial } from "../__tests__/modules";
import { code, limits, synthetic, wasm } from "../__tests__/slice-fixture";
import type * as CadAdmission from "../src/cad-admission";

declare global {
  interface Window {
    bundledExtensions: typeof bundledExtensions;
    isolatedCad: typeof isolatedCad;
    stopCad: AbortController;
    isolatedSlicer: typeof isolatedSlicer;
    refreshCatalog: typeof refreshCatalog;
    started: () => Promise<void>;
    cadAdmission: typeof CadAdmission;
    admitted: () => Promise<void>;
    finishAdmission?: () => void;
  }
}

let host: PreviewServer;
test.beforeAll(async () => {
  const config = { root: "browser", logLevel: "warn" } as const;
  await build(config);
  host = await preview({ ...config, preview: { host: "127.0.0.1", port: 0 } });
});

test.afterAll(async () => {
  await host?.close();
});

function address() {
  const address = host.httpServer.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  return `http://127.0.0.1:${address.port}/`;
}

async function provisionTestLedger(page: Page, version = 1) {
  await page.evaluate(version => new Promise<void>((resolve, reject) => {
    const { name, store, key } = window.cadAdmission.cadAdmissionStorage;
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(store).add({
        version, ceilingBytes: 100, residentBytes: 20, active: null, retained: [],
      }, key);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      open.result.close();
      resolve();
    };
  }), version);
}

async function tryReservation(page: Page, bytes: number) {
  return page.evaluate(async bytes => {
    let reads = 0;
    const result = await window.cadAdmission.withCadReservation(bytes, async () => {
      reads++;
      return { value: "input read", retainedBytes: 0 };
    });
    if (reads !== (result.status === "settled" ? 1 : 0)) throw Error("Unexpected source read");
    return result;
  }, bytes);
}

async function holdReservation(page: Page, retainedBytes: number) {
  // Signal only from inside the work callback, after the active record commits.
  const started = Promise.withResolvers<void>();
  await page.exposeFunction("admitted", started.resolve);
  const done = page.evaluate(retained => window.cadAdmission.withCadReservation(75, async () => {
    const gate = Promise.withResolvers<void>();
    window.finishAdmission = gate.resolve;
    await window.admitted();
    await gate.promise;
    return { value: "accounted", retainedBytes: retained };
  }), retainedBytes);
  // Observe a closed page or early refusal instead of waiting for a signal that won't arrive.
  await Promise.race([started.promise, done.then(() => { throw Error("Reservation did not start"); })]);
  return { done };
}

test("CAD reservation denies another tab and accounts for retained bytes after settlement", async ({ page, context }) => {
  const other = await context.newPage();
  await Promise.all([page.goto(address()), other.goto(address())]);
  await provisionTestLedger(page);
  expect(await tryReservation(other, 75)).toMatchObject({ status: "settled" });
  const { done } = await holdReservation(page, 10);
  expect(await tryReservation(other, 75)).toEqual({ status: "busy" });
  await page.evaluate(() => window.finishAdmission?.());
  const result = await done;
  expect(result).toMatchObject({ status: "settled", value: "accounted" });
  if (result.status !== "settled" || !result.retained) throw Error("Missing retained charge");
  const id = result.retained;
  await other.reload();
  expect(await tryReservation(other, 75)).toEqual({ status: "limit" });
  expect(await page.evaluate(id => window.cadAdmission.releaseCadRetention(id), id)).toEqual({ status: "released" });
  expect(await page.evaluate(id => window.cadAdmission.releaseCadRetention(id), id)).toEqual({ status: "unknown" });
  expect(await tryReservation(other, 75)).toMatchObject({ status: "settled" });
});

test("closing the owning tab releases its lock, not its recorded CAD charge", async ({ page, context }) => {
  const other = await context.newPage();
  await Promise.all([page.goto(address()), other.goto(address())]);
  await provisionTestLedger(page);
  const { done } = await holdReservation(page, 0);
  const closed = done.catch(error => String(error));
  await page.close();
  expect(await closed).toContain("closed");
  await expect.poll(() => tryReservation(other, 1)).toEqual({ status: "uncertain" });
  await other.reload();
  expect(await tryReservation(other, 1)).toEqual({ status: "uncertain" });
});

test("CAD work never starts on missing or uncommitted storage", async ({ page }) => {
  await page.goto(address());
  expect(await tryReservation(page, 1)).toEqual({ status: "unavailable" });
  await provisionTestLedger(page);
  const failed = await page.evaluate(async () => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      this.transaction.abort();
      return request;
    };
    try {
      let started = false;
      const result = await window.cadAdmission.withCadReservation(1, async () => {
        started = true;
        return { value: "unexpected", retainedBytes: 0 };
      });
      return { result, started };
    } finally {
      IDBObjectStore.prototype.put = put;
    }
  });
  expect(failed).toEqual({ result: { status: "unavailable" }, started: false });
  expect(await tryReservation(page, 1)).toMatchObject({ status: "settled" });
});

test("a failed settlement preserves the active CAD charge and withholds the result", async ({ page }) => {
  await page.goto(address());
  await provisionTestLedger(page);
  const failed = await page.evaluate(async () => {
    const put = IDBObjectStore.prototype.put;
    try {
      return await window.cadAdmission.withCadReservation(70, async () => {
        IDBObjectStore.prototype.put = function (...args) {
          const request = put.apply(this, args);
          this.transaction.abort();
          return request;
        };
        return { value: "must not escape", retainedBytes: 0 };
      });
    } finally {
      IDBObjectStore.prototype.put = put;
    }
  });
  expect(failed).toEqual({ status: "unavailable" });
  expect(await tryReservation(page, 1)).toEqual({ status: "uncertain" });
});

test("an unknown ledger format is not reset by CAD admission", async ({ page }) => {
  await page.goto(address());
  await provisionTestLedger(page, 2);
  expect(await tryReservation(page, 1)).toEqual({ status: "unavailable" });
  await page.reload();
  expect(await tryReservation(page, 1)).toEqual({ status: "unavailable" });
});

test("a thrown cleanup leaves CAD admission blocked rather than refunding the job", async ({ page }) => {
  await page.goto(address());
  await provisionTestLedger(page);
  const failed = await page.evaluate(() => window.cadAdmission.withCadReservation(1, async () => {
    throw Error("No accounting after cleanup failure");
  }));
  expect(failed).toEqual({ status: "uncertain" });
  expect(await tryReservation(page, 1)).toEqual({ status: "uncertain" });
});

test("a bundled consumer runs a verified module, reopens from cache and respects withdrawal", async ({ page }) => {
  const { publicKey, signed } = registry();
  const { manifest, pin, bytes } = bundle(palette, serial());
  const catalog = signed([manifest]);
  const requests: string[] = [];
  await page.route("**/packages/*.bin", (route) => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ body: Buffer.from(bytes) });
  });
  await page.goto(address());
  const result = await page.evaluate(async ({ publicKey, catalog, pin, palette }) => {
    const grant = new AbortController();
    const store = window.bundledExtensions(publicKey, catalog, {
      assetBase: "/packages/",
      lifetime: grant.signal,
    });
    async function run(source: "release" | "cache") {
      const result = await store.run(pin, palette, source, {
        input: new Uint8Array([5, 8, 13]).subarray(1),
        access: new AbortController().signal,
        cancel: new AbortController().signal,
        timeoutMs: 5000,
      });
      return result.status === "complete" ? Array.from(new Uint8Array(result.output)) : result.status;
    }
    const installed = await run("release");
    const cached = await run("cache");
    grant.abort();
    return { installed, cached, withdrawn: await run("cache") };
  }, { publicKey, catalog, pin, palette });
  expect(result).toEqual({ installed: [8, 13], cached: [8, 13], withdrawn: "access-lost" });
  expect(requests).toEqual([`/packages/${pin.sha256}.bin`]);
});

test("interrupt an exporting guest, retry offline and withdraw one of two signed pins", async ({ page }) => {
  const { publicKey, signed } = registry();
  const first = synthetic("test.one", wasm(code.interruptible));
  const second = synthetic("test.two");
  const catalog = signed([first.manifest, second.manifest]);
  const { id, version } = first.selection;
  const refresh = signed([second.manifest], { sequence: 2, revoked: [{ id, version }] });
  const requests: string[] = [];
  await page.route("**/packages/*.bin", (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    const item = [first, second].find(({ selection }) => path === `/packages/${selection.sha256}.bin`);
    return item ? route.fulfill({ body: Buffer.from(item.bytes) }) : route.abort();
  });
  await page.goto(address());
  const result = await page.evaluate(async ({ publicKey, catalog, refresh, one, two, limits }) => {
    const lifetime = new AbortController();
    const host = { assetBase: "/packages/", lifetime: lifetime.signal, grant: one, qualified: one, limits };
    const run = window.isolatedSlicer(publicKey, catalog, host);
    const next = window.isolatedSlicer(publicKey, refresh, host);
    const plate = new Uint8Array([9, 0, 5, 6]);
    const job = {
      input: plate.subarray(1), timeoutMs: 5000, access: new AbortController().signal,
      cancel: new AbortController().signal, progress: (_percent: number) => {},
    };
    const updates: number[] = [];
    const stop = new AbortController();
    const cancelled = await run(one, "release", {
      ...job, cancel: stop.signal, progress(percent) { updates.push(percent); stop.abort(); },
    });
    const revoke = new AbortController();
    const lost = await run(one, "cache", { ...job, access: revoke.signal, progress() { revoke.abort(); } });
    const timeout = await run(one, "cache", { ...job, timeoutMs: 150 });
    const valid = { ...job, input: plate.subarray(2) };
    const retry = await run(one, "cache", valid);
    // After one progress event the worker loops without consulting the host.
    const started = Promise.withResolvers<void>();
    const pending = run(one, "cache", { ...job, progress: () => started.resolve() });
    await started.promise;
    const revoked = await next(one, "cache", valid);
    const interrupted = await pending;
    const old = await run(one, "cache", valid);
    const sibling = window.isolatedSlicer(publicKey, refresh, { ...host, grant: two, qualified: two });
    const recovered = await sibling(two, "release", valid);
    lifetime.abort();
    const denied = await sibling(two, "cache", valid);
    return {
      cancelled, lost, timeout, updates, revoked, interrupted, old, denied, plate: Array.from(plate),
      retry: retry.status === "complete" && Array.from(new Uint8Array(retry.output)),
      recovered: recovered.status === "complete" && Array.from(new Uint8Array(recovered.output)),
    };
  }, { publicKey, catalog, refresh, one: first.selection, two: second.selection, limits });
  expect(result).toEqual({
    cancelled: { status: "cancelled" }, lost: { status: "access-lost" }, timeout: { status: "timeout" },
    denied: { status: "access-lost" }, updates: [25], plate: [9, 0, 5, 6], retry: [5, 6], recovered: [5, 6],
    revoked: { status: "blocked", reason: "revoked" },
    interrupted: { status: "blocked", reason: "stale" }, old: { status: "blocked", reason: "stale" },
  });
  expect(requests).toEqual([first, second].map(({ selection }) => `/packages/${selection.sha256}.bin`));
});

// Supply only the bundled host and worker assets locally, never a package.
async function offline(context: BrowserContext) {
  const assets = new Map([[address(), "browser/dist/index.html"]]);
  for (const file of await readdir("browser/dist/assets")) {
    assets.set(`${address()}assets/${file}`, `browser/dist/assets/${file}`);
  }
  const unexpected: string[] = [];
  await context.route("**/*", route => {
    const url = route.request().url();
    const path = assets.get(url);
    if (path && route.request().method() === "GET") return route.fulfill({ path });
    unexpected.push(url);
    return route.abort();
  });
  await context.setOffline(true);
  return unexpected;
}

interface CadCase {
  publicKey: string;
  catalog: SignedCatalog;
  selection: CadPin;
  limits: typeof cadLimits;
  source: "release" | "cache";
  spin?: boolean;
  timeoutMs?: number;
}

async function shift({ publicKey, catalog, selection, limits, source, spin, timeoutMs = 5000 }: CadCase) {
  const lifetime = new AbortController();
  const run = window.isolatedCad(publicKey, catalog, {
    assetBase: "/packages/", lifetime: lifetime.signal, grant: selection, qualified: selection, limits,
  });
  const cancel = new AbortController();
  window.stopCad = cancel;
  const point = new Uint8Array([99, spin ? 0 : 5, 6, 7, 99]);
  const id = crypto.randomUUID(), recipeSha256 = "a".repeat(64);
  const result = await run(selection, source, {
    id, recipeSha256, input: point.subarray(1, 4), expectedBytes: 3, timeoutMs,
    access: new AbortController().signal, cancel: cancel.signal,
  });
  if (result.status !== "complete") return result;
  if (result.id !== id || result.recipeSha256 !== recipeSha256) throw Error("Stale CAD result");
  return { point: [...point], output: [...new Uint8Array(result.output)] };
}

test("CAD cache rechecks approval during silent work; no fallback on revocation or rollback", async ({ page, context }) => {
  const { publicKey, signed } = registry();
  const item = cadBundle(), other = cadBundle("test.other");
  const unsafe = cadBundle("test.denied", cadModule(undefined, { operation: "fetch" }));
  const expiresAt = Date.UTC(2030, 0, 1);
  const catalog = signed([item.manifest, other.manifest, unsafe.manifest], { expiresAt });
  const { id, version } = item.selection;
  const renewal = signed([item.manifest, other.manifest], { sequence: 2 });
  const refresh = signed([other.manifest], { sequence: 3, revoked: [{ id, version }] });
  await page.clock.setFixedTime(new Date(expiresAt - 1000));
  await page.goto(address());
  const sibling = await context.newPage();
  await sibling.goto(address());
  const args: CadCase = { publicKey, catalog, selection: item.selection, limits: cadLimits, source: "cache" };
  const expected = { point: [99, 5, 6, 7, 99], output: [6, 6, 7] };
  const requests: string[] = [];
  for (const { bytes, selection } of [item, other, unsafe]) {
    await page.route(`**/packages/${selection.sha256}.bin`, (route) => {
      requests.push(route.request().url());
      return route.fulfill({ body: Buffer.from(bytes) });
    });
    const result = await page.evaluate(shift, { ...args, selection, source: "release" as const });
    expect(result).toEqual(selection === unsafe.selection ? { status: "refused" } : expected);
  }
  await page.unrouteAll();
  const unexpected = await offline(context);
  await page.reload();
  const spin = { ...args, spin: true };
  expect(await page.evaluate(shift, { ...spin, timeoutMs: 100 })).toEqual({ status: "timeout" });
  const started = page.waitForEvent("worker");
  const pending = page.evaluate(shift, spin);
  await started;
  await page.evaluate(() => window.stopCad.abort());
  expect(await pending).toEqual({ status: "cancelled" });
  expect(await page.evaluate(shift, args)).toEqual(expected);
  const expiring = page.waitForEvent("worker");
  const expired = page.evaluate(shift, spin);
  await expiring;
  await page.clock.setFixedTime(new Date(expiresAt));
  expect(await expired).toEqual({ status: "blocked", reason: "expired" });
  expect(await page.evaluate(shift, { ...args, catalog: renewal })).toEqual(expected);
  const running = page.waitForEvent("worker");
  const interrupted = page.evaluate(shift, { ...spin, catalog: renewal });
  await running;
  expect(await sibling.evaluate(({ publicKey, refresh }) =>
    window.refreshCatalog(publicKey, refresh, new AbortController().signal), { publicKey, refresh })).toBeNull();
  expect(await interrupted).toEqual({ status: "blocked", reason: "stale" });
  expect(await page.evaluate(shift, args)).toEqual({ status: "blocked", reason: "stale" });
  expect(await page.evaluate(shift, { ...args, catalog: refresh })).toEqual({ status: "blocked", reason: "revoked" });
  expect(await page.evaluate(shift, { ...args, catalog: refresh, selection: other.selection })).toEqual(expected);
  expect(requests).toHaveLength(3);
  expect(unexpected).toEqual([]);
});

interface OfflineJob {
  publicKey: string;
  catalog: SignedCatalog;
  selection: SlicePin;
  limits: typeof limits;
  source: "release" | "cache";
  spin?: boolean;
}

// Evaluated in a fresh document. Only browser storage survives the offline reload.
async function runFixture({ publicKey, catalog, selection, limits, source, spin }: OfflineJob) {
  const run = window.isolatedSlicer(publicKey, catalog, {
    assetBase: "/packages/", lifetime: new AbortController().signal, grant: selection, qualified: selection, limits,
  });
  const result = await run(selection, source, {
    input: new Uint8Array([spin ? 0 : 7]), timeoutMs: 5000,
    access: new AbortController().signal, cancel: new AbortController().signal,
    progress() { if (spin) void window.started(); },
  });
  return result.status === "complete" ? Array.from(new Uint8Array(result.output)) : result;
}

for (const event of ["withdrawal", "expiry"] as const) {
  test(`offline reload: ${event} stops a silent worker and a current sibling can recover`, async ({ page, context }) => {
    const { publicKey, signed } = registry();
    const first = synthetic("test.one", wasm(code.interruptible));
    const second = synthetic("test.two");
    const expiresAt = Date.UTC(2030, 0, 1);
    const catalog = signed([first.manifest, second.manifest], { expiresAt });
    const { id, version } = first.selection;
    const refresh = signed([second.manifest], { sequence: 2, revoked: [{ id, version }] });
    const args = { publicKey, catalog, limits, selection: first.selection };
    await page.clock.setFixedTime(new Date(expiresAt - 1000));
    await page.goto(address());
    for (const { selection, bytes } of [first, second]) {
      await page.route(`**/packages/${selection.sha256}.bin`, route => route.fulfill({ body: Buffer.from(bytes) }));
      expect(await page.evaluate(runFixture, { ...args, selection, source: "release" as const })).toEqual([7]);
    }
    await page.unrouteAll();

    const unexpected = await offline(context);
    await page.reload();
    const other = await context.newPage();
    await other.goto(address());
    const started = Promise.withResolvers<void>();
    await page.exposeFunction("started", () => started.resolve());
    const cached = { ...args, source: "cache" as const };
    const pending = page.evaluate(runFixture, { ...cached, spin: true });
    await started.promise;
    const update = () => other.evaluate(({ publicKey, refresh }) =>
      window.refreshCatalog(publicKey, refresh, new AbortController().signal), { publicKey, refresh });
    if (event === "withdrawal") expect(await update()).toBeNull();
    else await page.clock.setFixedTime(new Date(expiresAt));
    const denial = { status: "blocked", reason: event === "withdrawal" ? "stale" : "expired" };
    expect(await pending).toEqual(denial);
    expect(await page.evaluate(runFixture, cached)).toEqual(denial);
    if (event === "expiry") expect(await update()).toBeNull();
    expect(await page.evaluate(runFixture, { ...cached, catalog: refresh })).toEqual({
      status: "blocked", reason: "revoked",
    });
    expect(await page.evaluate(runFixture, { ...cached, catalog: refresh, selection: second.selection })).toEqual([7]);
    expect(unexpected).toEqual([]);
  });
}
