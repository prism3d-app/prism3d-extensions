import { expect, test } from "@playwright/test";
import { build, preview, type PreviewServer } from "vite";
import type { bundledExtensions } from "@prism3d/extensions";
import { bundle, palette, registry } from "../__tests__/fixtures";
import { serial } from "../__tests__/modules";

declare global {
  interface Window {
    bundledExtensions: typeof bundledExtensions;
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

test("a bundled consumer runs a verified module, reopens from cache and respects withdrawal", async ({ page }) => {
  const { publicKey, signed } = registry();
  const { manifest, pin, bytes } = bundle(palette, serial());
  const catalog = signed([manifest]);
  const requests: string[] = [];
  await page.route("**/packages/*.bin", (route) => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ body: Buffer.from(bytes) });
  });
  const address = host.httpServer.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  await page.goto(`http://127.0.0.1:${address.port}/`);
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
