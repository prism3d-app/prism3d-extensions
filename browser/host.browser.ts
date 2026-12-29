import { expect, test } from "@playwright/test";
import { build, preview, type PreviewServer } from "vite";
import type { bundledExtensions } from "@prism3d/extensions";
import type { isolatedSlicer } from "@prism3d/extensions/slicer";
import { bundle, palette, registry } from "../__tests__/fixtures";
import { serial } from "../__tests__/modules";
import { code, limits, synthetic, wasm } from "../__tests__/slice-fixture";

declare global {
  interface Window {
    bundledExtensions: typeof bundledExtensions;
    isolatedSlicer: typeof isolatedSlicer;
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
