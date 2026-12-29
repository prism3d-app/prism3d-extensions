import { expect, test } from "bun:test";
import { executeSlice } from "../src/slice-abi";
import { limitsValid, sliceInvocation, sliceReply } from "../src/slice-messages";
import { checkPackage, exact } from "../src/slice-pin";
import { serial } from "./modules";
import { code, limits, synthetic, wasm } from "./slice-fixture";

function invocation(module = wasm()) {
  return {
    id: crypto.randomUUID(),
    input: new Uint8Array([6, 7, 8]).buffer,
    module: new Blob([module]),
    limits,
  };
}

test("only an exact, closed and separately pinned combination matches", () => {
  const { manifest, selection } = synthetic();
  expect(exact(selection, selection)).toBe(true);
  expect(checkPackage(manifest, selection)).toBeNull();
  expect(exact(null, selection)).toBe(false);
  expect(exact(selection, { ...selection, runtime: "serial-v1" } as unknown as typeof selection)).toBe(false);
  expect(exact(selection, Object.assign({ extra: true }, selection))).toBe(false);
  for (const key of Object.keys(selection)) {
    expect(exact(selection, { ...selection, [key]: "changed" })).toBe(false);
  }
  for (const key of ["distributionId", "adapterSha256", "artifactSha256", "catalogSha256", "combinationSha256"]) {
    expect(checkPackage(manifest, { ...selection, [key]: "a".repeat(64) })).toBe("incompatible");
  }
  expect(checkPackage({ ...manifest, permissions: ["input", "output"] }, selection)).toBe("permission");
});

test("worker messages reject stale, partial and over-budget data", () => {
  const request = invocation();
  const { id, input } = request;
  expect(sliceInvocation(request)).toBe(true);
  expect(sliceInvocation({ ...request, session: "x" })).toBe(false);
  expect(sliceInvocation({ ...request, input: new SharedArrayBuffer(8) })).toBe(false);
  expect(sliceInvocation({ ...request, input: new ArrayBuffer(9) })).toBe(false);
  for (const size of [-1, 0, 1.5, 1048577, NaN]) expect(limitsValid({ ...limits, scratchBytes: size })).toBe(false);
  const complete = { id, status: "complete", output: input };
  for (const message of [
    { ...complete, id: "other" },
    { ...complete, status: "trap" },
    { ...complete, output: new ArrayBuffer(4) },
    { ...complete, output: new ArrayBuffer(0) },
    { ...complete, output: new ArrayBuffer(1, { maxByteLength: 2 }) },
    { id, status: "progress", percent: 25 },
    { id, status: "progress", percent: 100 },
  ]) expect(sliceReply(message, request, 25)).toEqual({ status: "invalid" });
});

test("valid Wasm cannot change imports, memory or add sections", async () => {
  for (const bytes of [
    serial(), wasm(code.echo, "write", 17),
    ...["fetch", "open", "printer", "session", "eval"].map((name) => wasm(code.echo, name)),
    new Uint8Array([...wasm(), 0, 1, 0]),
  ]) {
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(await executeSlice(invocation(bytes), () => {})).toEqual({ status: "refused" });
  }
});

test("writers enforce cumulative limits during calls; no bytes survive failures", async () => {
  const updates: number[] = [];
  const report = (percent: number) => updates.push(percent);
  for (const program of [
    code.scratchOverflow, code.outputOverflow, code.badRead, code.badPointer, code.badProgress, code.mismatch, code.grow,
  ]) {
    expect(await executeSlice(invocation(wasm(program)), report)).toEqual({ status: "limit" });
  }
  expect(await executeSlice(invocation(wasm(code.trap)), report)).toEqual({ status: "trap" });
  const work = invocation();
  expect(await executeSlice(work, report)).toEqual({ status: "complete", output: work.input });
  expect(updates).toEqual([25, 25]);
});
