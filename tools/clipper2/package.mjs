import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assembleCandidate, checkedInput, digest, sourceArchives } from "../manifold/package-candidate.mjs";
import { compatibility, domain, engine, policy } from "./profile.ts";

const commit = "21ebba05db8894f0c7217ad35ea518080f324946";
export const clipperSource = {
  url: `https://codeload.github.com/AngusJohnson/Clipper2/zip/${commit}`, commit,
  archive: "clipper2.zip", size: 816969, sha256: "0cc44a823c9a4ea14bfc176f3ce811cf611e0f843507915fc0323fadd432534a",
};
const cad = sourceArchives[1];
const texts = [
  ["license", "clipper-license.txt", "LICENSE", "c9bff75738922193e67fa726fa225535870d2aa1059f91452c411736284ad566"],
  ["notices", "clipper-engine.txt", "CPP/Clipper2Lib/src/clipper.engine.cpp", "4c66d5cd0c69a1d1caee2434a0099a9366771dcf186a8d987ab1b2d294872e98"],
  ["notices", "clipper-triangulation.txt", "CPP/Clipper2Lib/src/clipper.triangulation.cpp", "5f5e634479b0da062e9345cf90e511efd7d098535b297e92701fc319880fb230"],
];

function archive(directory, source) {
  const path = join(directory, source.archive);
  assert.equal(statSync(path).size, source.size);
  return { role: "source", name: source.archive, bytes: checkedInput(source.archive, readFileSync(path), source.sha256) };
}

export function stageClipperNotices(directory) {
  archive(directory, clipperSource);
  for (const [, name, entry, sha] of texts) {
    const bytes = execFileSync("unzip", ["-p", join(directory, clipperSource.archive), `Clipper2-${commit}/${entry}`],
      { maxBuffer: 256 * 1024 });
    writeFileSync(join(directory, name), checkedInput(entry, bytes, sha), { flag: "wx" });
  }
}

function materials(directory) {
  const file = (role, name, sha) => ({ role, name, bytes: checkedInput(name, readFileSync(join(directory, name)), sha) });
  return [
    ...texts.map(([role, name, , sha]) => file(role, name, sha)),
    file("license", "apache-2.0.txt", "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"),
    file("notices", "prism-cad-notice.txt", "4d8a869446a240fad59e5a0adee941226a515292c0b606d6e6eed80a78a5a039"),
    archive(directory, clipperSource), archive(directory, cad),
  ];
}

export function clipperCandidate(module, build, operation, abi) {
  const compatibilityBytes = Buffer.from(compatibility(build, operation));
  const inventory = Buffer.from(JSON.stringify({
    schema: 1, purpose: "test-only", provider: "clipper2", engine, sources: [clipperSource, cad], ...build, operation,
    domain, abi, compatibilitySha256: digest(compatibilityBytes),
    compilerImage: "emscripten/emsdk@sha256:ee03ae8611b1f71584b8419bb0edcecbde7c1003a6d45269049bbb51df1227bd",
  }));
  const item = assembleCandidate(policy, [
    { role: "module", name: "prisms.wasm", bytes: module },
    { role: "data", name: "compatibility.json", bytes: compatibilityBytes },
    { role: "data", name: "inventory.json", bytes: inventory },
    ...materials("sources"),
  ], `test.clipper2-${operation.slice(5)}`);
  return { item, inventorySha256: digest(inventory) };
}
