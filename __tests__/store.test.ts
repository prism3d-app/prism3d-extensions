import { afterEach, beforeEach, expect, test } from "bun:test";
import { bundledExtensions, type ExtensionJob } from "@prism3d/extensions";
import { cadGenerator, isolatedCad } from "@prism3d/extensions/cad";
import { isolatedSlicer, refreshCatalog } from "@prism3d/extensions/slicer";
import { cadBundle, cadLimits, cadModule, cadPolicy, command, generatorBundle } from "./cad-fixture";
import { bundle, palette, pinFor, registry, slicing } from "./fixtures";
import { programs, serial } from "./modules";
import { limits, slicePolicy, synthetic, wasm } from "./slice-fixture";

const engine = bundle();
const other = bundle(palette);
const { pin, manifest } = engine;
const { publicKey, signed } = registry();
const catalog = signed([manifest, other.manifest]);
const origin = "https://host.example";
const host = { assetBase: "/ingress/packages/", lifetime: new AbortController().signal };
const activate = bundledExtensions(publicKey, catalog, host);
const path = (digest: string) => `${origin}${host.assetBase}${digest}.bin`;
const cacheKey = (digest: string) => `${origin}/extensions/${digest}.bin`;
const cached = new Map<string, Uint8Array>();
const release = new Map<string, Uint8Array>();
const blocked = <T extends string>(reason: T) => ({ status: "blocked", reason }) as const;
const restore: (() => void)[] = [];

function replace(target: object, name: string, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { value, configurable: true });
  restore.push(() => {
    if (original) Object.defineProperty(target, name, original);
    else Reflect.deleteProperty(target, name);
  });
}

beforeEach(() => {
  const storage = new Map<string, string>();
  replace(globalThis, "location", { origin });
  replace(globalThis, "localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  cached.clear();
  release.clear();
  for (const item of [engine, other]) release.set(path(item.pin.sha256), item.bytes);
  replace(navigator, "locks", { request: (_key: string, _options: LockOptions, callback: () => unknown) => callback() });
  replace(globalThis, "fetch", async (url: URL) => {
    const bytes = release.get(url.href);
    return bytes ? new Response(bytes.slice()) : new Response(null, { status: 404 });
  });
  replace(globalThis, "caches", {
    open: async () => ({
      match: async (url: string) => {
        const bytes = cached.get(url);
        return bytes && new Response(bytes.slice());
      },
      put: async (url: string, response: Response) => cached.set(url, new Uint8Array(await response.arrayBuffer())),
    }),
  });
});

afterEach(() => {
  while (restore.length) restore.pop()?.();
});

test("only the host's same-origin directory is used, without credentials or persisted ingress paths", async () => {
  const requests: [string, RequestInit][] = [];
  replace(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    requests.push([url.href, options]);
    return new Response(engine.bytes);
  });
  for (const assetBase of [
    "",
    "https://other.example/",
    "//other.example/",
    "data:,",
    "/files/?query=x",
    "/files/#hash",
    "/files",
  ]) {
    const store = bundledExtensions(publicKey, catalog, { ...host, assetBase });
    expect(await store(pin, slicing, "release")).toEqual(blocked("unavailable"));
  }
  expect(requests).toHaveLength(0);
  expect((await activate(pin, slicing, "release")).status).toBe("verified");
  expect(requests).toEqual([
    [
      path(pin.sha256),
      { mode: "same-origin", credentials: "omit", cache: "no-store", redirect: "error", signal: host.lifetime },
    ],
  ]);
  expect([...cached.keys()]).toEqual([cacheKey(pin.sha256)]);
  const moved = bundledExtensions(publicKey, catalog, { ...host, assetBase: "/new/" });
  expect((await moved(pin, slicing, "cache")).status).toBe("verified");
  cached.clear();
  expect(await moved(pin, slicing, "cache")).toEqual(blocked("unavailable"));
  expect(requests).toHaveLength(1);
});

test("both contracts get only their own verified WASM and data, including offline", async () => {
  for (const [item, policy] of [
    [engine, slicing],
    [other, palette],
  ] as const) {
    const installed = await activate(item.pin, policy, "release");
    expect(installed.status).toBe("verified");
    release.delete(path(item.pin.sha256));
    const result = await activate(item.pin, policy, "cache");
    if (result.status !== "verified") throw new Error(result.reason);
    expect(result.pin).toEqual(item.pin);
    expect(result.manifest).toEqual(item.manifest);
    expect([...new Uint8Array(await result.module.arrayBuffer())]).toEqual([0, 97, 115, 109, 1, 0, 0, 0]);
    expect([...result.data.keys()]).toEqual(["description.json"]);
    expect(await result.data.get("description.json")?.text()).toEqual(JSON.stringify({ kind: policy.kind }));
  }
});

test("untrusted keys and altered signed metadata cannot authorize even cached bytes", async () => {
  await activate(pin, slicing, "release");
  const altered = { ...catalog, payload: signed([{ ...manifest, permissions: [] }]).payload };
  for (const store of [
    bundledExtensions(registry().publicKey, catalog, host),
    bundledExtensions(publicKey, altered, host),
    bundledExtensions(publicKey, { ...catalog, signature: "not-hex" }, host),
  ]) {
    expect(await store(pin, slicing, "cache")).toEqual(blocked("catalog"));
  }
});

test("unknown schema and additional catalog requirements fail closed", async () => {
  for (const change of [{ schema: 2 }, { key: publicKey }, { revoked: [{}] }]) {
    const store = bundledExtensions(publicKey, signed([manifest], change), host);
    expect(await store(pin, slicing, "release")).toEqual(blocked("catalog"));
  }
});

test("an unavailable version or different digest never selects a substitute", async () => {
  expect(await activate({ ...pin, version: "2" }, slicing, "release")).toEqual(blocked("missing"));
  expect(await activate({ ...pin, sha256: other.pin.sha256 }, slicing, "release")).toEqual(blocked("pin"));
  cached.set(cacheKey(pin.sha256), engine.bytes);
  expect(await activate(pin, slicing, "cache")).toEqual(blocked("unavailable"));
});

test("a later catalog cannot republish the same version with different requirements", async () => {
  await activate(pin, slicing, "release");
  const changed = { ...manifest, permissions: [] };
  const store = bundledExtensions(publicKey, signed([changed], { sequence: 2 }), host);
  expect(await store(pinFor(changed), slicing, "release")).toEqual(blocked("pin"));
});

test("a withdrawn version stays withdrawn across cached, older and newer releases", async () => {
  await activate(pin, slicing, "release");
  const revoked = [{ id: pin.id, version: pin.version }];
  const refresh = bundledExtensions(publicKey, signed([other.manifest], { sequence: 2, revoked }), host);
  expect((await refresh(other.pin, palette, "release")).status).toBe("verified");
  expect(await refresh(pin, slicing, "cache")).toEqual(blocked("revoked"));
  expect(await activate(pin, slicing, "cache")).toEqual(blocked("stale"));
  for (const sequence of [2, 3]) {
    const restored = bundledExtensions(publicKey, signed([manifest], { sequence }), host);
    expect(await restored(pin, slicing, "release")).toEqual(blocked(sequence === 2 ? "stale" : "revoked"));
  }
});

test("expired approval cannot activate a previously verified pin offline", async () => {
  await activate(pin, slicing, "release");
  const expired = bundledExtensions(publicKey, signed([manifest], { sequence: 2, expiresAt: 1 }), host);
  expect(await expired(pin, slicing, "cache")).toEqual(blocked("expired"));
});

test("kind, host, runtime, protocol and current permissions gate every reuse", async () => {
  await activate(pin, slicing, "release");
  for (const policy of [palette, { ...slicing, protocol: 3 }, { ...slicing, runtime: "another" }]) {
    expect(await activate(pin, policy, "cache")).toEqual(blocked("incompatible"));
  }
  expect(await activate(pin, { ...slicing, permissions: ["input"] }, "cache")).toEqual(blocked("permission"));
  const newer = { ...manifest, version: "2", host: { min: 2, max: 3 } };
  const store = bundledExtensions(publicKey, signed([newer], { sequence: 2 }), host);
  expect(await store(pinFor(newer), slicing, "release")).toEqual(blocked("incompatible"));
});

const files = manifest.artifacts;
const invalid = [
  { publisher: "unknown" },
  { serverPlugin: true },
  { permissions: ["network"] },
  { permissions: ["output", "output"] },
  { protocol: { min: 2, max: 1 } },
  { artifacts: [...files, files[0]] },
  { artifacts: [...files, { ...files[1], name: "glue.js" }] },
  { artifacts: [...files, { ...files[1], name: "../input.json" }] },
  { artifacts: [...files, { ...files[1], role: "script" }] },
  { artifacts: [...files, { ...files[1], name: "big.bin", bytes: 2 ** 30 }] },
  ...["source", "module", "license", "notices"].map((role) => ({
    artifacts: files.filter((file) => file.role !== role),
  })),
];
for (const [index, change] of invalid.entries()) {
  test(`refuse unsupported or incomplete signed manifest ${index} without disabling a sibling`, async () => {
    const bad = { ...manifest, ...change };
    const store = bundledExtensions(publicKey, signed([bad, other.manifest]), host);
    expect(await store(pinFor(bad), slicing, "release")).toEqual(blocked("manifest"));
    expect((await store(other.pin, palette, "release")).status).toBe("verified");
  });
}

test("even approved bytes must be a WebAssembly module", async () => {
  const script = bundle(slicing, new TextEncoder().encode("alert(1)"));
  release.set(path(script.pin.sha256), script.bytes);
  const store = bundledExtensions(publicKey, signed([script.manifest]), host);
  expect(await store(script.pin, slicing, "release")).toEqual(blocked("integrity"));
});

test("every artifact is checked again on cache hits; reinstall restores a corrupt entry", async () => {
  let offset = 0;
  for (const file of files) {
    const result = await activate(pin, slicing, "release");
    expect(result.status).toBe("verified");
    const damaged = engine.bytes.slice();
    damaged[offset] = 255;
    cached.set(cacheKey(pin.sha256), damaged);
    expect(await activate(pin, slicing, "cache")).toEqual(blocked("integrity"));
    offset += file.bytes;
  }
});

test("missing, interrupted or overlong delivery cannot replace a complete offline pin", async () => {
  await activate(pin, slicing, "release");
  release.clear();
  expect(await activate(pin, slicing, "release")).toEqual(blocked("unavailable"));
  for (const bytes of [engine.bytes.slice(0, -1), new Uint8Array([...engine.bytes, 0])]) {
    release.set(path(pin.sha256), bytes);
    expect(await activate(pin, slicing, "release")).toEqual(blocked("integrity"));
  }
  expect((await activate(pin, slicing, "cache")).status).toBe("verified");
});

for (const status of [404, 206, 200]) {
  test(`reject HTTP ${status} with excess bytes without waiting for stream cleanup, then recover`, async () => {
    const { manifest, selection, bytes } = synthetic();
    const approved = { ...host, grant: selection, qualified: selection, limits };
    const run = isolatedSlicer(publicKey, signed([manifest]), approved);
    const work = { ...job(), progress() {} };
    let cancellations = 0;
    replace(globalThis, "fetch", async () => {
      if (cancellations === 2) return new Response(bytes);
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(bytes.length + 1)); },
        cancel() {
          if (++cancellations === 1) return new Promise<void>(() => {});
          return Promise.reject(new Error("Cleanup failed"));
        },
      }), { status });
    });
    for (const attempt of [1, 2]) {
      expect(await run(selection, "release", work)).toEqual(blocked(status === 404 ? "unavailable" : "integrity"));
      expect(cancellations).toBe(attempt);
      expect(await run(selection, "cache", work)).toEqual(blocked("unavailable"));
    }
    expect((await run(selection, "release", work)).status).toBe("complete");
  });
}

test("a revocation observed during delivery wins over the in-flight approval", async () => {
  const revoked = [{ id: pin.id, version: pin.version }];
  const next = bundledExtensions(publicKey, signed([], { sequence: 2, revoked }), host);
  replace(globalThis, "fetch", async () => {
    await next(pin, slicing, "cache");
    return new Response(engine.bytes);
  });
  expect(await activate(pin, slicing, "release")).toEqual(blocked("stale"));
});

test("aborted activation and unavailable storage release no module", async () => {
  expect(await activate(pin, slicing, "release", AbortSignal.abort())).toEqual(blocked("cancelled"));
  expect((await activate(pin, slicing, "release")).status).toBe("verified");
  replace(globalThis, "caches", undefined);
  expect(await activate(pin, slicing, "cache")).toEqual(blocked("unavailable"));
});

test("host withdrawal during a release aborts the fetch and withholds the module", async () => {
  const grant = new AbortController();
  const store = bundledExtensions(publicKey, catalog, { ...host, lifetime: grant.signal });
  const started = Promise.withResolvers<AbortSignal>();
  replace(globalThis, "fetch", async (_url: URL, { signal }: { signal: AbortSignal }) => {
    started.resolve(signal);
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    signal.throwIfAborted();
  });
  const pending = store(pin, slicing, "release", new AbortController().signal);
  const signal = await started.promise;
  grant.abort();
  expect(signal.aborted).toBe(true);
  expect(await pending).toEqual(blocked("cancelled"));
  expect(cached.size).toBe(0);
});

function job(): ExtensionJob {
  return {
    input: new Uint8Array([9, 3, 7, 6]).subarray(1, 3),
    timeoutMs: 5000,
    access: new AbortController().signal,
    cancel: new AbortController().signal,
  };
}

function installed(policy = slicing, lifetime: AbortSignal | null = host.lifetime) {
  const item = bundle(policy, serial());
  release.set(path(item.pin.sha256), item.bytes);
  const store = bundledExtensions(publicKey, signed([item.manifest]), { ...host, lifetime });
  return (work: ExtensionJob) => store.run(item.pin, policy, "release", work);
}

test("a job requires a live grant and fresh package approval, not a previous successful activation", async () => {
  const work = job();
  const run = installed();
  for (const lifetime of [null, AbortSignal.abort()]) {
    const store = bundledExtensions(publicKey, catalog, { ...host, lifetime });
    expect(await store(pin, slicing, "release")).toEqual(blocked("cancelled"));
    expect(await store.run(pin, slicing, "release", work)).toEqual({ status: "access-lost" });
  }
  expect(await run({ ...work, cancel: AbortSignal.abort() })).toEqual({ status: "cancelled" });
  expect(await run({ ...work, access: AbortSignal.abort() })).toEqual({ status: "access-lost" });
  expect(await run({ ...work, input: new Uint8Array(0) })).toEqual({ status: "limit" });
  expect(await run({ ...work, input: new Uint8Array(32769) })).toEqual({ status: "limit" });
  expect(await run({ ...work, timeoutMs: 0 })).toEqual({ status: "limit" });
  expect(await run({ ...work, timeoutMs: 5001 })).toEqual({ status: "limit" });
  const complete = await run(work);
  if (complete.status !== "complete") throw new Error(complete.status);
  expect([...new Uint8Array(complete.output)]).toEqual([3, 7]);
  release.clear();
  expect(await run(work)).toEqual(blocked("unavailable"));
});

test("a trap discards all output; the next pin runs in a fresh worker, including offline", async () => {
  const bad = bundle(slicing, serial(programs.trap));
  const good = bundle(palette, serial());
  for (const item of [bad, good]) release.set(path(item.pin.sha256), item.bytes);
  const store = bundledExtensions(publicKey, signed([bad.manifest, good.manifest]), host);
  expect(await store.run(bad.pin, slicing, "release", job())).toEqual({ status: "trap" });
  expect((await store(good.pin, palette, "release")).status).toBe("verified");
  release.clear();
  const work = job();
  const pending = store.run(good.pin, palette, "cache", work);
  work.input.fill(0);
  const result = await pending;
  if (result.status !== "complete") throw new Error(result.status);
  expect([...new Uint8Array(result.output)]).toEqual([3, 7]);
  expect(work.input.buffer.byteLength).toBe(4);
});

test("a signed request without output permission cannot use the serial adapter", async () => {
  const run = installed({ ...palette, permissions: ["input"] });
  expect(await run(job())).toEqual({ status: "refused" });
});

test("withdrawal during verification prevents dispatch", async () => {
  const grant = new AbortController();
  const result = installed(slicing, grant.signal)(job());
  grant.abort();
  expect(await result).toEqual({ status: "access-lost" });
});

function mailbox() {
  const started = Promise.withResolvers<{ worker: Inbox; id: string; input: ArrayBuffer }>();
  const stopped = Promise.withResolvers<void>();
  class Inbox extends EventTarget {
    postMessage({ id, input }: { id: string; input: ArrayBuffer }) {
      started.resolve({ worker: this, id, input });
    }
    terminate() {
      stopped.resolve();
    }
    answer(data: unknown) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
  }
  replace(globalThis, "Worker", Inbox);
  return { started: started.promise, stopped: stopped.promise };
}

test("a job transfers only the selected bytes and rejects a forged result", async () => {
  const box = mailbox();
  const work = job();
  const result = installed()(work);
  work.input.fill(0);
  const { worker, id, input } = await box.started;
  expect([...new Uint8Array(input)]).toEqual([3, 7]);
  expect(input).not.toBe(work.input.buffer);
  worker.answer({ id: "wrong", status: "complete", output: input });
  await box.stopped;
  worker.answer({ id, status: "complete", output: input });
  expect(await result).toEqual({ status: "invalid" });
});

for (const stop of ["cancel", "access", "lifetime", "error", "messageerror"] as const) {
  test(`${stop} terminates the worker and discards late output`, async () => {
    const work = job();
    const cancel = new AbortController();
    const access = new AbortController();
    const grant = new AbortController();
    const box = mailbox();
    const result = installed(slicing, grant.signal)({ ...work, cancel: cancel.signal, access: access.signal });
    const { worker, id, input } = await box.started;
    if (stop === "lifetime") grant.abort();
    if (stop === "cancel") cancel.abort();
    if (stop === "access") access.abort();
    if (stop === "error" || stop === "messageerror") worker.dispatchEvent(new Event(stop));
    await box.stopped;
    worker.answer({ id, status: "complete", output: input });
    const failure = stop === "error" || stop === "messageerror" ? "failed" : "access-lost";
    expect(await result).toEqual({ status: stop === "cancel" ? "cancelled" : failure });
  });
}

test("a silent worker is terminated at the deadline and late bytes are discarded", async () => {
  const box = mailbox();
  const result = installed()({ ...job(), timeoutMs: 1 });
  const { worker, id, input } = await box.started;
  await box.stopped;
  worker.answer({ id, status: "complete", output: input });
  expect(await result).toEqual({ status: "timeout" });
});

test("a startup or transfer failure releases no output", async () => {
  const run = installed();
  replace(globalThis, "Worker", undefined);
  expect(await run(job())).toEqual({ status: "failed" });
  class Broken extends EventTarget {
    postMessage() {
      throw new Error("Transfer failed");
    }
    terminate() {}
  }
  replace(globalThis, "Worker", Broken);
  expect(await run(job())).toEqual({ status: "failed" });
});

function cadJob() {
  return { ...job(), id: crypto.randomUUID(), recipeSha256: "d".repeat(64), expectedBytes: 2 };
}

function geometry() {
  const { manifest, bytes, selection } = cadBundle();
  release.set(path(selection.sha256), bytes);
  const catalog = signed([manifest]);
  const approved = { ...host, grant: selection, qualified: selection, limits: cadLimits };
  return { selection, approved, catalog, run: isolatedCad(publicKey, catalog, approved) };
}

test("cad-v1 requires independent exact authorization, qualification and signed metadata before delivery", async () => {
  const { selection, approved, catalog, run } = geometry();
  const work = cadJob();
  const requests: string[] = [];
  replace(globalThis, "fetch", async (url: URL) => {
    requests.push(url.href);
    return new Response(release.get(url.href)!.slice());
  });
  for (const change of [
    { adapterSha256: "a".repeat(64) }, { engineSha256: "b".repeat(64) }, { operationVersion: 2 },
    { target: "other" }, { operation: "other" }, { input: "other" }, { output: "other" },
  ]) {
    const other = { ...selection, ...change };
    expect(await run(other, "release", work)).toEqual(blocked("permission"));
    const unqualified = isolatedCad(publicKey, catalog, { ...approved, qualified: other });
    expect(await unqualified(selection, "release", work)).toEqual(blocked("unqualified"));
    const mismatch = isolatedCad(publicKey, catalog, { ...approved, grant: other, qualified: other });
    expect(await mismatch(other, "release", work)).toEqual(blocked("incompatible"));
  }
  expect(requests).toEqual([]);
  const pending = run(selection, "release", work);
  work.input.fill(0);
  const complete = {
    status: "complete", id: work.id, recipeSha256: work.recipeSha256, output: new Uint8Array([4, 7]).buffer,
  } as const;
  expect(await pending).toEqual(complete);
  expect(work.input.buffer.byteLength).toBe(4);
  const retry = cadJob();
  expect(await run(selection, "cache", retry)).toEqual({ ...complete, id: retry.id });
  for (const [key, reason] of [["grant", "permission"], ["qualified", "unqualified"]] as const) {
    const denied = isolatedCad(publicKey, catalog, { ...approved, [key]: null });
    expect(await denied(selection, "cache", retry)).toEqual(blocked(reason));
  }
  const serialStore = bundledExtensions(publicKey, catalog, host);
  expect(await serialStore.run(selection, cadPolicy, "cache", work)).toEqual({ status: "refused" });
  const wrongKey = isolatedCad(registry().publicKey, catalog, approved);
  expect(await wrongKey(selection, "cache", work)).toEqual(blocked("catalog"));
  cached.set(cacheKey(selection.sha256), new Uint8Array([0]));
  expect(await run(selection, "cache", retry)).toEqual(blocked("integrity"));
  expect(requests).toEqual([path(selection.sha256)]);
});

test("CAD denies invalid jobs, stale approvals and withdrawn inputs without returning bytes", async () => {
  const { run, selection, approved } = geometry();
  const work = cadJob();
  for (const change of [
    { input: new Uint8Array(9) }, { input: new Uint8Array(new SharedArrayBuffer(2)) },
    { expectedBytes: 5 }, { timeoutMs: 5001 }, { expectedBytes: -1 },
  ]) expect(await run(selection, "release", { ...work, ...change })).toEqual({ status: "limit" });
  expect(await run(selection, "release", { ...work, id: "bad" })).toEqual({ status: "invalid" });
  const stop = new AbortController();
  const pending = run(selection, "release", { ...work, cancel: stop.signal });
  stop.abort();
  expect(await pending).toEqual({ status: "cancelled" });
  expect(await run(selection, "release", { ...work, cancel: stop.signal })).toEqual({ status: "cancelled" });
  expect(await run(selection, "release", { ...work, access: stop.signal })).toEqual({ status: "access-lost" });
  const expired = isolatedCad(publicKey, signed([], { sequence: 3, expiresAt: 1 }), approved);
  expect(await expired(selection, "cache", work)).toEqual(blocked("expired"));
  expect(cached.size).toBe(0);
});

const interruptions = {
  cancel: { status: "cancelled" }, lifetime: { status: "access-lost" }, access: { status: "access-lost" },
  "late-loss": { status: "access-lost" }, "stale-recipe": { status: "invalid" }, refresh: blocked("stale"),
} as const;

function signals(event: string, signal: AbortSignal) {
  return {
    lifetime: event === "lifetime" ? signal : host.lifetime,
    access: event === "access" || event === "late-loss" ? signal : host.lifetime,
    cancel: event === "cancel" ? signal : new AbortController().signal,
  };
}

for (const [event, expected] of Object.entries(interruptions)) {
  test(`CAD ignores queued output after ${event} and terminates the worker`, async () => {
    const { selection, approved, catalog } = geometry();
    const controller = new AbortController();
    const signal = controller.signal;
    const box = mailbox();
    const { access, cancel, lifetime } = signals(event, signal);
    const run = isolatedCad(publicKey, catalog, { ...approved, lifetime });
    const job = cadJob();
    const pending = run(selection, "release", { ...job, access, cancel });
    const { worker, input, id } = await box.started;
    const complete = { id, recipeSha256: job.recipeSha256, status: "complete", output: input };
    if (event === "refresh") {
      const { id, version } = selection;
      const revoked = signed([], { sequence: 2, revoked: [{ id, version }] });
      expect(await refreshCatalog(publicKey, revoked, signal)).toBeNull();
    } else if (event === "stale-recipe") worker.answer({ ...complete, recipeSha256: "e".repeat(64) });
    else if (event !== "late-loss") controller.abort();
    worker.answer(complete);
    if (event === "late-loss") controller.abort();
    await box.stopped;
    expect(await pending).toEqual(expected);
  });
}

test("signed generator discovery returns only exact data and never starts a worker", async () => {
  const item = generatorBundle();
  const { selection, bytes, manifest, json } = item;
  release.set(path(selection.sha256), bytes);
  const box = mailbox();
  const discover = async (text: string) => {
    expect(text).toBe(json);
    return { ok: true, declaration: command, declarationSha256: selection.declarationSha256 } as const;
  };
  const read = cadGenerator(publicKey, signed([manifest]), host, discover);
  const signal = new AbortController().signal;
  const expected = { status: "verified", pin: selection, json } as const;
  expect(await read(selection, "release", signal)).toEqual(expected);
  release.clear();
  expect(await read(selection, "cache", signal)).toEqual(expected);
  expect(await read({ ...selection, commandVersion: 1 }, "cache", signal)).toEqual(blocked("incompatible"));
  expect(await read({ ...selection, command: "" }, "cache", signal)).toEqual(blocked("pin"));
  const stop = new AbortController();
  const interrupted = cadGenerator(publicKey, signed([manifest]), host, async (text) => {
    stop.abort();
    return discover(text);
  });
  expect(await interrupted(selection, "cache", stop.signal)).toEqual(blocked("cancelled"));
  const broken = cadGenerator(publicKey, signed([manifest]), host, async () => { throw Error("Invalid declaration"); });
  expect(await broken(selection, "cache", signal)).toEqual(blocked("incompatible"));
  expect(await Promise.race([box.started, Promise.resolve("not started")])).toBe("not started");
});

for (const kind of ["executor", "invalid", "code", "permissions", "digest"] as const) {
  test(`generator discovery refuses ${kind} without issuing an execution grant`, async () => {
    const declaration = kind === "executor" ? { ...command, expansion: "executor" as const } : command;
    const item = generatorBundle(JSON.stringify(declaration), kind === "code" ? cadModule() : undefined);
    const manifest = kind === "permissions" ? { ...item.manifest, permissions: ["input"] } : item.manifest;
    const pin = { ...item.selection, ...pinFor(manifest) };
    release.set(path(pin.sha256), item.bytes);
    const read = cadGenerator(publicKey, signed([manifest]), host, async () => ({
      ok: kind !== "invalid", declaration, declarationSha256: kind === "digest" ? "b".repeat(64) : pin.declarationSha256,
    }));
    expect(await read(pin, "release", host.lifetime)).toEqual(blocked(kind === "permissions" ? "permission" : "incompatible"));
  });
}

test("CAD worker creation, post and approval read failures do not release bytes", async () => {
  const { run, selection } = geometry();
  replace(globalThis, "Worker", undefined);
  expect(await run(selection, "release", cadJob())).toEqual({ status: "failed" });
  class Broken extends EventTarget {
    postMessage() { throw Error("Transfer failed"); }
    terminate() {}
  }
  replace(globalThis, "Worker", Broken);
  expect(await run(selection, "cache", cadJob())).toEqual({ status: "failed" });
  const box = mailbox();
  const pending = run(selection, "cache", cadJob());
  const { worker } = await box.started;
  replace(globalThis, "localStorage", undefined);
  worker.answer({});
  expect(await pending).toEqual({ status: "failed" });
});

test("slice-v1 checks the complete grant, qualification and signed compatibility before delivery", async () => {
  const { manifest, selection, bytes } = synthetic();
  const catalog = signed([manifest]);
  const approved = { ...host, grant: selection, qualified: selection, limits };
  const work = { ...job(), progress() {} };
  const requests: string[] = [];
  replace(globalThis, "fetch", async (url: URL) => {
    requests.push(url.href);
    return new Response(bytes);
  });
  const run = isolatedSlicer(publicKey, catalog, approved);
  const denied = isolatedSlicer(publicKey, catalog, { ...approved, grant: null });
  const unqualified = isolatedSlicer(publicKey, catalog, { ...approved, qualified: null });
  expect(await denied(selection, "release", work)).toEqual(blocked("permission"));
  expect(await unqualified(selection, "release", work)).toEqual(blocked("unqualified"));
  expect(await run(selection, "release", { ...work, input: new Uint8Array(9) })).toEqual({ status: "limit" });
  expect(await run(selection, "release", { ...work, timeoutMs: 5001 })).toEqual({ status: "limit" });
  expect(await run(selection, "release", { ...work, cancel: AbortSignal.abort() })).toEqual({ status: "cancelled" });
  for (const key of ["distributionId", "adapterSha256", "artifactSha256", "catalogSha256", "combinationSha256"]) {
    const other = { ...selection, [key]: "b".repeat(64) };
    expect(await run(other, "release", work)).toEqual(blocked("permission"));
    const mismatch = isolatedSlicer(publicKey, catalog, { ...approved, qualified: other });
    expect(await mismatch(selection, "release", work)).toEqual(blocked("unqualified"));
    const both = isolatedSlicer(publicKey, catalog, { ...approved, grant: other, qualified: other });
    expect(await both(other, "release", work)).toEqual(blocked("incompatible"));
  }
  expect(requests).toEqual([]);
  const pending = run(selection, "release", work);
  work.input.fill(0);
  expect(await pending).toEqual({ status: "complete", output: new Uint8Array([3, 7]).buffer });
  expect(requests).toEqual([path(selection.sha256)]);
  expect(await denied(selection, "cache", work)).toEqual(blocked("permission"));
  expect(await unqualified(selection, "cache", work)).toEqual(blocked("unqualified"));
  const wrongKey = isolatedSlicer(registry().publicKey, catalog, approved);
  expect(await wrongKey(selection, "cache", work)).toEqual(blocked("catalog"));
  const serialStore = bundledExtensions(publicKey, catalog, host);
  expect(await serialStore.run(selection, slicePolicy, "cache", work)).toEqual({ status: "refused" });
  cached.set(cacheKey(selection.sha256), bytes.slice(1));
  expect(await run(selection, "cache", work)).toEqual(blocked("integrity"));
  expect(requests).toHaveLength(1);
});

test("even a signed, granted module cannot import a network operation", async () => {
  const { manifest, selection, bytes } = synthetic("test.unsafe", wasm(undefined, "fetch"));
  release.set(path(selection.sha256), bytes);
  const run = isolatedSlicer(publicKey, signed([manifest]), { ...host, grant: selection, qualified: selection, limits });
  expect(await run(selection, "release", { ...job(), progress() {} })).toEqual({ status: "refused" });
});

test("a runner snapshots timeout and preserves a host's progress method", async () => {
  const { manifest, selection, bytes } = synthetic();
  release.set(path(selection.sha256), bytes);
  const run = isolatedSlicer(publicKey, signed([manifest]), { ...host, grant: selection, qualified: selection, limits });
  class Work {
    input = new Uint8Array([7]);
    access = host.lifetime;
    cancel = new AbortController().signal;
    updates: number[] = [];
    reads = 0;
    get timeoutMs() { return ++this.reads === 1 ? 5000 : 0; }
    progress(percent: number) { this.updates.push(percent); }
  }
  const work = new Work();
  expect((await run(selection, "release", work)).status).toBe("complete");
  expect(work.reads).toBe(1);
  expect(work.updates).toEqual([25]);
});

test("a newly observed catalog fences a queued success before the watchdog fires", async () => {
  const { manifest, selection, bytes } = synthetic();
  release.set(path(selection.sha256), bytes);
  const approved = { ...host, grant: selection, qualified: selection, limits };
  const { id, version } = selection;
  const revoked = signed([], { sequence: 2, revoked: [{ id, version }] });
  const run = isolatedSlicer(publicKey, signed([manifest]), approved);
  const next = isolatedSlicer(publicKey, revoked, { ...approved, qualified: null });
  const box = mailbox();
  const work = { ...job(), progress() {} };
  const pending = run(selection, "release", work);
  const active = await box.started;
  expect(await next(selection, "cache", work)).toEqual(blocked("unqualified"));
  active.worker.answer({ id: active.id, status: "complete", output: active.input });
  await box.stopped;
  expect(await pending).toEqual(blocked("stale"));
  expect(await run(selection, "cache", work)).toEqual(blocked("stale"));
});

for (const change of ["expired", "cleared"] as const) {
  test(`${change} approval fences a queued completion before polling`, async () => {
    const { manifest, selection, bytes } = synthetic();
    release.set(path(selection.sha256), bytes);
    const approved = { ...host, grant: selection, qualified: selection, limits };
    const run = isolatedSlicer(publicKey, signed([manifest], { expiresAt: 2000 }), approved);
    replace(Date, "now", () => 1000);
    const box = mailbox();
    const work = { ...job(), progress() {} };
    const pending = run(selection, "release", work);
    const { worker, id, input } = await box.started;
    if (change === "expired") replace(Date, "now", () => 2000);
    else localStorage.removeItem(`prism3d.extensions.pin:${selection.id}:${selection.version}`);
    worker.answer({ id, status: "complete", output: input });
    await box.stopped;
    expect(await pending).toEqual(blocked(change === "expired" ? "expired" : "stale"));
  });
}

test("denied selection reports failed withdrawal storage; host retires the grant until refresh succeeds", async () => {
  const { manifest, selection, bytes } = synthetic();
  release.set(path(selection.sha256), bytes);
  const lifetime = new AbortController();
  const approved = { ...host, lifetime: lifetime.signal, grant: selection, qualified: selection, limits };
  const old = isolatedSlicer(publicKey, signed([manifest]), approved);
  const work = { ...job(), progress() {} };
  expect((await old(selection, "release", work)).status).toBe("complete");
  const box = mailbox();
  const pending = old(selection, "cache", work);
  await box.started;
  const { id, version } = selection;
  const update = signed([], { sequence: 2, revoked: [{ id, version }] });
  const denied = isolatedSlicer(publicKey, update, { ...approved, grant: null });
  const set = localStorage.setItem;
  replace(localStorage, "setItem", () => { throw new DOMException("Full", "QuotaExceededError"); });
  expect(await refreshCatalog(publicKey, update, host.lifetime)).toBe("unavailable");
  expect(await denied(selection, "cache", work)).toEqual(blocked("unavailable"));
  lifetime.abort();
  await box.stopped;
  expect(await pending).toEqual({ status: "access-lost" });
  replace(localStorage, "setItem", set);
  expect(await old(selection, "cache", work)).toEqual({ status: "access-lost" });
  expect(await refreshCatalog(publicKey, update, host.lifetime)).toBeNull();
  const fresh = isolatedSlicer(publicKey, update, { ...approved, lifetime: host.lifetime });
  expect(await fresh(selection, "cache", work)).toEqual(blocked("revoked"));
});

for (const stop of ["access", "cancel"] as const) {
  test(`${stop} during a denied selection's refresh takes precedence over the pin refusal`, async () => {
    const { manifest, selection } = synthetic();
    const denied = isolatedSlicer(publicKey, signed([manifest]), { ...host, grant: selection, qualified: null, limits });
    const queued = Promise.withResolvers<void>();
    replace(navigator, "locks", {
      request: (_key: string, { signal }: { signal: AbortSignal }) => {
        queued.resolve();
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      },
    });
    const controller = new AbortController();
    const pending = denied(selection, "release", { ...job(), progress() {}, [stop]: controller.signal });
    await queued.promise;
    controller.abort();
    expect(await pending).toEqual({ status: stop === "access" ? "access-lost" : "cancelled" });
  });
}

test("refresh applies only signed withdrawals, without a grant, job or package request", async () => {
  const { id, version } = pin;
  const revoked = signed([], { sequence: 2, revoked: [{ id, version }] });
  expect(await refreshCatalog(registry().publicKey, revoked, host.lifetime)).toBe("catalog");
  expect((await activate(pin, slicing, "release")).status).toBe("verified");
  expect(await refreshCatalog(publicKey, revoked, host.lifetime)).toBeNull();
  expect(await activate(pin, slicing, "cache")).toEqual(blocked("stale"));
});

test("a cache read never reinstalls a pin cleared during delivery", async () => {
  await activate(pin, slicing, "release");
  const key = `prism3d.extensions.pin:${pin.id}:${pin.version}`;
  const get = localStorage.getItem;
  let cleared = false;
  replace(localStorage, "getItem", (name: string) => cleared && name === key ? null : get(name));
  replace(globalThis, "caches", { open: async () => ({
    match: async () => {
      cleared = true;
      return new Response(engine.bytes);
    },
  }) });
  expect(await activate(pin, slicing, "cache")).toEqual(blocked("stale"));
});

test("losing access stops waiting for cache storage; late delivery cannot start the job", async () => {
  const { manifest, selection } = synthetic();
  const run = isolatedSlicer(publicKey, signed([manifest]), { ...host, grant: selection, qualified: selection, limits });
  const opened = Promise.withResolvers<void>();
  const cache = Promise.withResolvers<Cache>();
  replace(globalThis, "caches", { open: () => { opened.resolve(); return cache.promise; } });
  const access = new AbortController();
  const pending = run(selection, "release", { ...job(), access: access.signal, progress() {} });
  await opened.promise;
  access.abort();
  expect(await pending).toEqual({ status: "access-lost" });
  cache.reject(new Error("Late storage error"));
});

test("cancel interrupts a stalled offline response body", async () => {
  await activate(pin, slicing, "release");
  const reading = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  replace(globalThis, "caches", { open: async () => ({
    match: () => Promise.resolve(new Response(new ReadableStream({
      pull() { reading.resolve(); },
      cancel() { stopped.resolve(); },
    }, { highWaterMark: 0 }))),
  }) });
  const cancel = new AbortController();
  const pending = activate(pin, slicing, "cache", cancel.signal);
  await reading.promise;
  cancel.abort();
  expect(await pending).toEqual(blocked("cancelled"));
  await stopped.promise;
});

test("cancel while queued for the installation lock does not write a pin", async () => {
  const queued = Promise.withResolvers<AbortSignal>();
  let requests = 0;
  replace(navigator, "locks", {
    request: (_key: string, { signal }: { signal: AbortSignal }, callback: () => unknown) => {
      if (++requests === 1) return callback();
      queued.resolve(signal);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    },
  });
  const cancel = new AbortController();
  const pending = activate(pin, slicing, "release", cancel.signal);
  const signal = await queued.promise;
  cancel.abort();
  expect(signal.aborted).toBe(true);
  expect(await pending).toEqual(blocked("cancelled"));
  expect(localStorage.getItem(`prism3d.extensions.pin:${pin.id}:${pin.version}`)).toBeNull();
});
