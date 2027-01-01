import { expect, test } from "bun:test";
import { assembleCandidate, checkedInput, digest, manifoldCandidate } from "./package-candidate.mjs";

const policy = { kind: "cad-engine", runtime: "trial-manifold", protocol: 1, permissions: ["input", "output"] };
const bytes = text => Buffer.from(text);
const sources = [
  { role: "license", name: "license.txt", bytes: bytes("fixture license") },
  { role: "notices", name: "notice.txt", bytes: bytes("fixture notice") },
  { role: "source", name: "source.txt", bytes: bytes("fixture source") },
];
const module = { role: "module", name: "main.wasm", bytes: bytes("fixture module") };

test("produce a deterministic identity and inventory on the existing manifest format", () => {
  const build = { target: "fixture", engineSha256: digest(module.bytes) };
  const compatibility = bytes("fixture compatibility");
  const input = { module: module.bytes, compatibility, policy, sources, build };
  const first = manifoldCandidate(input);
  const rebuilt = manifoldCandidate(structuredClone(input));
  expect(rebuilt).toEqual(first);
  expect(first.pin.sha256).toBe(digest(JSON.stringify(first.manifest)));
  let offset = 0;
  for (const artifact of first.manifest.artifacts) {
    const part = first.bytes.subarray(offset, offset + artifact.bytes);
    expect(digest(part)).toBe(artifact.sha256);
    if (artifact.name === "inventory.json") {
      expect(JSON.parse(part.toString())).toMatchObject({
        purpose: "test-only", ...build, compatibilitySha256: digest(compatibility),
      });
    }
    offset += artifact.bytes;
  }
  expect(offset).toBe(first.bytes.length);
});

test("refuse drift and missing or duplicated package material", () => {
  const notice = sources[1];
  expect(checkedInput(notice.name, notice.bytes, digest(notice.bytes))).toEqual(notice.bytes);
  expect(() => checkedInput(notice.name, bytes("substitute"), digest(notice.bytes)))
    .toThrow("Unreviewed package input: notice.txt");
  expect(() => assembleCandidate(policy, [module, sources[0], sources[2]])).toThrow("Invalid candidate manifest");
  expect(() => assembleCandidate(policy, [module, ...sources, notice])).toThrow("Invalid candidate manifest");
});

test("separate operation identities do not overwrite the existing difference identity", () => {
  const files = [module, ...sources];
  const difference = assembleCandidate(policy, files);
  const union = assembleCandidate(policy, files, "test.manifold-union");
  const intersection = assembleCandidate(policy, files, "test.manifold-intersection");
  expect(difference.pin.id).toBe("test.manifold-candidate");
  expect(union.bytes).toEqual(difference.bytes);
  expect(new Set([difference.pin.sha256, union.pin.sha256, intersection.pin.sha256]).size).toBe(3);
});
