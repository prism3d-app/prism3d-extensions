import assert from "node:assert/strict";
import { checkedInput } from "../manifold/package-candidate.mjs";
import { engine, moduleBytes } from "./profile.ts";

// This inspector is only for the exact locked, WebAssembly-validated build.
function reader(bytes) {
  let at = 0;
  const byte = () => bytes.readUInt8(at++);
  function number() {
    let value = 0, scale = 1, next;
    do {
      next = byte();
      value += (next & 127) * scale;
      scale *= 128;
    } while (next >= 128);
    return value;
  }
  const take = size => bytes.subarray(at, at += size);
  const list = read => Array.from({ length: number() }, read);
  return { byte, number, take, list, end: () => at >= bytes.length };
}

function sections(bytes) {
  const body = reader(bytes.subarray(8));
  const found = new Map();
  while (!body.end()) {
    const id = body.byte(), size = body.number();
    const section = body.take(size);
    assert.ok(!found.has(id), "Unexpected duplicate section");
    found.set(id, section);
  }
  return found;
}

function checkFunctions(parts) {
  const types = reader(parts.get(1));
  const rows = types.list(() => {
    assert.equal(types.byte(), 0x60);
    return [types.list(types.byte), types.list(types.byte)];
  });
  const functions = reader(parts.get(3));
  const signatures = functions.list(functions.number);
  const table = reader(parts.get(7));
  const names = new Map(table.list(() => {
    const name = table.take(table.number()).toString("utf8");
    return [name, { kind: table.byte(), index: table.number() }];
  }));
  const int = 0x7f;
  for (const [name, shape] of Object.entries({
    _initialize: [[], []], operandA: [[], [int]], operandB: [[], [int]],
    resultMesh: [[], [int]], combine: [[int, int, int], [int]],
  })) {
    const entry = names.get(name);
    assert.equal(entry?.kind, 0, `Expected export ${name}`);
    assert.deepEqual(rows[signatures[entry.index]], shape, `ABI mismatch: ${name}`);
  }
}

function checkTable(bytes) {
  if (!bytes) return null;
  const table = reader(bytes);
  assert.equal(table.number(), 1, "Expected one private table");
  assert.equal(table.byte(), 0x70, "Expected funcref");
  assert.equal(table.number(), 1, "Expected a declared maximum");
  const min = table.number(), max = table.number();
  assert.ok(min === max && max <= 256 && table.end(), "Unbounded private table");
  return { min, max };
}

export async function inspectClipper(bytes) {
  assert.equal(bytes.length, moduleBytes);
  checkedInput("Clipper2 ABI", bytes, engine);
  const module = await WebAssembly.compile(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const parts = sections(bytes);
  assert.ok(!parts.has(2) && !parts.has(8), "Unexpected imports or start");
  assert.deepEqual([...parts.get(5)], [1, 1, 128, 4, 128, 4]); // fixed private 512 pages
  checkFunctions(parts);
  return { table: checkTable(parts.get(4)), memoryPages: 512, exports: WebAssembly.Module.exports(module) };
}
