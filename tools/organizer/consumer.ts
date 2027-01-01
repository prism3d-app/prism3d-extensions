import { discover, Generator, type Job, type Reply, type Values } from "@prism3d/cad/generator";
import { expandOrganizer, organizerDescription, organizerJson } from "@prism3d/cad/organizer";
import { fields, limits, type Request, type Response } from "./protocol";

const provider = organizerDescription({ engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) });

export async function executeFixture(
  wasm: Request["wasm"], { id, requestSha256, values, signal }: Job, check = () => {},
): Promise<Reply> {
  signal.throwIfAborted();
  check();
  // Generator.preview checked the pinned declaration and exact value set.
  // Conversion here only packs checked numbers and 0/1 toggles for the ABI.
  const scalars = Object.fromEntries(fields.map(field => [field, Number(values[field])])) as Request["scalars"];
  const request: Request = { id, requestSha256, scalars, wasm };
  const worker = new Worker("/worker.js", { type: "module" });
  const pending = Promise.withResolvers<Response | null>();
  const cancel = () => pending.reject(signal.reason);
  const watch = setInterval(() => {
    try { check(); } catch (error) { pending.reject(error); }
  }, 25);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    worker.onmessage = ({ data }: MessageEvent<Response | null>) => pending.resolve(data);
    worker.onerror = () => pending.reject(Error("Fixture worker failed"));
    worker.onmessageerror = () => pending.reject(Error("Fixture reply was not cloned"));
    worker.postMessage(request);
    const reply = await pending.promise;
    if (!reply) throw Error("Fixture expansion failed");
    return workerReply(request, reply, check);
  } finally {
    clearInterval(watch);
    worker.terminate();
    signal.removeEventListener("abort", cancel);
  }
}

function workerReply(request: Request, reply: Response, check: () => void) {
  check();
  if (reply.id !== request.id || reply.requestSha256 !== request.requestSha256) throw Error("Wrong worker identity");
  const json = JSON.stringify(reply.result);
  if (new TextEncoder().encode(json).length > limits.maxOutputBytes) throw Error("Worker reply exceeded limit");
  return { id: reply.id, requestSha256: reply.requestSha256, json };
}

async function inspectDeclaration(json: string) {
  const found = await discover(json);
  if (!found.ok) throw Error(found.reason);
  return found;
}

async function dataOnlyControl(defaults: Values) {
  const { declaration } = await inspectDeclaration(organizerJson);
  const json = JSON.stringify({ ...declaration, expansion: [{
    outputId: "bin",
    parameters: Object.fromEntries(fields.map(field => [field, { parameter: field }])),
  }] });
  const { declarationSha256 } = await inspectDeclaration(json);
  const pin = {
    command: declaration.command, version: declaration.version,
    declarationSha256, buildSha256: declarationSha256, packageSha256: "e".repeat(64),
  };
  const client = new Generator(() => ({ pin, provider }), limits);
  return client.preview(json, defaults);
}

export async function run(bytes: number[], buildSha256: string, declarationSha256: string,
  examples: Record<string, Values>) {
  const wasm = Uint8Array.from(bytes);
  const found = await inspectDeclaration(organizerJson);
  const pin = { command: "organizer", version: 1, declarationSha256, buildSha256, packageSha256: "d".repeat(64) };
  const current = () => ({ pin, provider });
  const client = new Generator(current, limits, job => executeFixture(wasm, job));
  const reference = new Generator(current, limits, expandOrganizer);
  const defaults = Object.fromEntries(found.declaration.parameters.map(p => [p.id, p.default]));
  const dataOnly = await dataOnlyControl(defaults);
  const input = await client.preview(organizerJson, { ...defaults, wallMm: 0 });
  const changedDeclaration = await client.preview(organizerJson + "\n", defaults);
  const unsupported = new Generator(() => ({ pin, provider: { ...provider, operations: [] } }), limits,
    job => executeFixture(wasm, job));
  const missingProvider = await unsupported.preview(organizerJson, defaults);

  const results = [];
  for (const [name, edits] of Object.entries(examples)) {
    const values = { ...defaults, ...edits };
    results.push({ name, actual: await client.preview(organizerJson, values),
      reference: await reference.preview(organizerJson, values) });
  }
  return { declarationSha256: found.declarationSha256, dataOnly, input, changedDeclaration, missingProvider, results,
    refusedReplies: await exerciseReplyChecks(current, defaults) };
}

// Inject each bad reply at the packed SDK's callback boundary, not into the
// digest-locked Wasm or its trusted worker. These controls start no workers.
async function exerciseReplyChecks(current: ConstructorParameters<typeof Generator>[0], values: Values) {
  const json = '[{"outputId":"bin","parameters":{"columns":3}}]';
  const replies: Record<string, Partial<Reply>> = {
    staleId: { id: "another-job" },
    staleRequest: { requestSha256: "0".repeat(64) },
    wrongPort: { json: '[{"outputId":"other","parameters":{}}]' },
    undeclaredOperation: { json: '[{"outputId":"bin","parameters":{},"operation":"mesh.union"}]' },
    script: { json: '[{"outputId":"bin","parameters":{"wallMm":"script()"}}]' },
    badFields: { json: '{"invalidCombination":["wallMm","unknown"]}' },
    oversized: { json: json.padEnd(limits.maxOutputBytes + 1) },
  };
  const results = [];
  for (const [name, override] of Object.entries(replies)) {
    const client = new Generator(current, limits,
      async ({ id, requestSha256 }) => ({ id, requestSha256, json, ...override }));
    results.push([name, await client.preview(organizerJson, values)] as const);
  }
  return Object.fromEntries(results);
}
