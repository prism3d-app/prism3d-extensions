import { expect, test } from "bun:test";
import { readCadLedger, release, reserve, settle, type CadLedger } from "../src/cad-ledger";

const empty = { version: 1, ceilingBytes: 100, residentBytes: 20, retained: [], active: null } satisfies CadLedger;
const id = "00000000-0000-4000-8000-000000000000";
const other = "00000000-0000-4000-8000-000000000001";

test("restore only complete ledger states with unique affordable charges", () => {
  const item = { id, bytes: 30 };
  const retained = [item, { id: other, bytes: 50 }];
  expect(readCadLedger({ ...empty, retained })).toEqual({ ...empty, retained });
  for (const bad of [null, {}, { ...empty, version: 2 }, { ...empty, retained: [item, item] },
    { ...empty, retained: [{ ...item, bytes: 0 }] }, { ...empty, retained, active: item },
    { ...empty, retained, active: { ...item, id: crypto.randomUUID() } }]) {
    expect(readCadLedger(bad)).toBeNull();
  }
});

test("settlement is specific to the active job and can transfer but not exceed its charge", () => {
  expect(reserve(empty, id, 81)).toBe("limit");
  const active = reserve(empty, id, 80);
  if (typeof active === "string") throw Error(active);
  expect(reserve(active, other, 1)).toBe("uncertain");
  expect(release(active, id)).toBe("uncertain");
  expect(settle(active, other, 0)).toBe("uncertain");
  expect(settle(active, id, 81)).toBe("uncertain");
  expect(settle(active, id, -1)).toBe("uncertain");
  expect(settle(active, id, 0)).toEqual(empty);
  const settled = settle(active, id, 20);
  if (typeof settled === "string") throw Error(settled);
  expect(settled).toEqual({ ...empty, retained: [{ id, bytes: 20 }] });
  expect(reserve(settled, other, 61)).toBe("limit");
  expect(release(settled, other)).toBe("unknown");
  expect(release(settled, id)).toEqual(empty);
});
