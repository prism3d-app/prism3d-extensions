import { expect, test } from "bun:test";
import { type Invocation, invocation, reply } from "../src/messages";
import { execute } from "../src/serial";
import { programs, serial } from "./modules";

const id = "00000000-0000-4000-a000-000000000001";
const input = new Uint8Array([2, 7, 19]).buffer;

function request(bytes = serial()): Invocation {
  return { id, module: new Blob([bytes]), input };
}

test("only a complete, bounded reply belonging to this invocation can provide bytes", () => {
  const complete = { id, status: "complete", output: input };
  expect(reply(complete, id)).toEqual({ status: "complete", output: input });
  for (const message of [
    null,
    { ...complete, id: "old" },
    { ...complete, url: "https://example.invalid/" },
    { ...complete, status: "trap" },
    { ...complete, output: new ArrayBuffer(0) },
    { ...complete, output: new ArrayBuffer(32769) },
    { ...complete, output: new SharedArrayBuffer(8) },
    { ...complete, output: new ArrayBuffer(8, { maxByteLength: 100 }) },
    { id, status: "upload" },
  ]) {
    expect(reply(message, id)).toEqual({ status: "invalid" });
  }
  for (const status of ["trap", "refused", "limit"] as const) expect(reply({ id, status }, id)).toEqual({ status });
});

test("the guest sees neither ambient authority nor arbitrary messages", () => {
  const valid = request();
  expect(invocation(valid)).toBe(true);
  for (const message of [
    { ...valid, id: 1 },
    { ...valid, session: "unexpected" },
    { ...valid, input: new ArrayBuffer(32769) },
    { ...valid, module: new Blob([new ArrayBuffer(1048577)]) },
    { ...valid, module: "custom.js" },
  ]) {
    expect(invocation(message)).toBe(false);
  }
});

test("valid WASM cannot add another import, private table, type or larger memory", async () => {
  for (const bytes of [
    ...["fetch", "printer", "open", "session", "eval", "document"].map((operation) =>
      serial(programs.echo, { operation }),
    ),
    serial(programs.echo, { table: true }),
    serial(programs.echo, { pages: 2 }),
    serial(programs.echo, { type: 0x7e }),
  ]) {
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(await execute(request(bytes))).toEqual({ status: "refused" });
  }
});

test("growth, excess output and traps discard all bytes without poisoning the next invocation", async () => {
  expect(await execute(request(serial(programs.grow)))).toEqual({ status: "limit" });
  expect(await execute(request(serial(programs.overflow)))).toEqual({ status: "limit" });
  expect(await execute(request(serial(programs.trap)))).toEqual({ status: "trap" });
  expect(await execute(request())).toEqual({ status: "complete", output: input });
});

async function send(data: unknown) {
  const worker = new Worker(new URL("../src/extension.worker.ts", import.meta.url), { type: "module" });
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

test("the worker returns bytes only on success", async () => {
  expect(await send(null)).toEqual({ status: "invalid" });
  expect(await send(request(serial(programs.trap)))).toEqual({ id, status: "trap" });
  expect(await send(request())).toEqual({ id, status: "complete", output: input });
});
