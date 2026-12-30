import { expect, test } from "bun:test";
import { cadInvocation, cadReply } from "../src/cad-messages";
import { checkPackage, exact } from "../src/cad-pin";
import { cadBundle, cadModule } from "./cad-fixture";
import { programs, serial } from "./modules";
import { wasm } from "./slice-fixture";

function invocation(bytes = cadModule()) {
  return {
    id: crypto.randomUUID(), recipeSha256: "d".repeat(64), expectedBytes: 3,
    input: new Uint8Array([2, 5, 7]).buffer, module: new Blob([bytes]),
  };
}

async function send(data: unknown) {
  const worker = new Worker(new URL("../src/cad.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = reject;
      worker.postMessage(data);
    });
  } finally {
    worker.terminate();
  }
}

test("selection is closed and signed compatibility binds one adapter, signature and target", () => {
  const { selection, manifest } = cadBundle();
  expect(exact(selection, selection)).toBe(true);
  expect(exact(null, selection)).toBe(false);
  expect(exact(selection, { ...selection, extra: true } as typeof selection)).toBe(false);
  for (const key of Object.keys(selection)) expect(exact(selection, { ...selection, [key]: "other" })).toBe(false);
  for (const patch of [{ input: "" }, { engineSha256: "short" }, { operationVersion: -1 }, { target: "*" }]) {
    const invalid = { ...selection, ...patch };
    expect(exact(invalid, invalid)).toBe(false);
  }
  expect(checkPackage(manifest, selection)).toBeNull();
  expect(checkPackage({ ...manifest, permissions: ["input"] }, selection)).toBe("permission");
});

test("CAD envelope checks identity and rejects partial, stale and oversized replies including failures", async () => {
  const request = invocation();
  const { id, recipeSha256, input } = request;
  expect(cadInvocation(request)).toBe(true);
  for (const patch of [
    { id: "x" }, { recipeSha256: null }, { input: new SharedArrayBuffer(3) }, { input: new ArrayBuffer(32769) },
    { expectedBytes: 0 }, { expectedBytes: 32769 }, { application: {} }, { module: new Blob([new ArrayBuffer(1048577)]) },
  ]) expect(cadInvocation({ ...request, ...patch })).toBe(false);
  expect(await send(null)).toEqual({ status: "invalid" });
  const complete = { id, recipeSha256, status: "complete", output: input };
  expect(cadReply(complete, request)).toEqual({ status: "complete", output: input });
  for (const reply of [
    null, { ...complete, id: crypto.randomUUID() }, { ...complete, recipeSha256: "b".repeat(64) },
    { ...complete, output: input.slice(1) }, { ...complete, output: new ArrayBuffer(4) },
    { ...complete, status: "trap" }, { id, status: "trap" }, { ...complete, progress: 1 },
  ]) expect(cadReply(reply, request)).toEqual({ status: "invalid" });
});

test("only the CAD entry and fixed memory import are admitted; a fresh worker recovers", async () => {
  const denied = [
    serial(), wasm(), cadModule(undefined, { table: true }), cadModule(undefined, { pages: 2 }),
    ...["fetch", "printer", "document", "session", "open", "eval"].map((operation) => cadModule(undefined, { operation })),
    new Uint8Array([...cadModule(), 0, 1, 0]),
  ];
  for (const bytes of denied) {
    expect(WebAssembly.validate(bytes)).toBe(true);
    const request = invocation(bytes);
    expect(cadReply(await send(request), request)).toEqual({ status: "refused" });
  }
  for (const code of [programs.grow, programs.overflow, [0x41, 2], programs.trap]) {
    const request = invocation(cadModule(code));
    expect(cadReply(await send(request), request)).toEqual({ status: code === programs.trap ? "trap" : "limit" });
  }
  const request = invocation();
  expect(cadReply(await send(request), request)).toEqual({ status: "complete", output: new Uint8Array([3, 5, 7]).buffer });
});
