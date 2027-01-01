import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { manifest as validManifest } from "../../src/manifest.ts";

export const digest = bytes => createHash("sha256").update(bytes).digest("hex");

const manifold = {
  repository: "elalish/manifold", commit: "2800e3b453e4c16b4c28530d8cdaa6451d423369", archive: "manifold.zip",
  size: 40642482, sha256: "0d09062550c6636906343384fd6d2bbfa338ea3f7a71693baaa4f2fcdfc1dbc8",
};
const cad = {
  repository: "prism3d-app/prism3d-cad", commit: "05b1bb4fb9885505204ba4bbecf895148711ab5b", archive: "prism-cad.zip",
  size: 428825, sha256: "1e01119c6a03523e2355d97ba6a0fcb1485c8d2e015b7b20b74ec05b6e0fa1fa",
};
const upstreamNotices = [
  ["src/svd.h", "da914ed23e11256460d7b356fdc4536edb82e8f64d38f3171e73da67637b7c2b"],
  ["src/disjoint_sets.h", "36136cdcc215f8b89c66499729c09cab41fd9fa1b71f6b1d6fd7624c0ef80e9f"],
  ["include/manifold/linalg.h", "0a1ae64ec20c3e38f1f90d5d4a43942ea9a076fe91acaf0f9937404634858426"],
  ["src/quickhull.h", "36b9c5d6482bc581d626dba50ad11a4d66c5b2038be092eb90a7b537c3c54608"],
  ["src/quickhull.cpp", "0ef283c86b17f5182b16903fd04c68f346001520882d3a6ed4916f977cff917c"],
];
const license = "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4";
const cadNotice = "4d8a869446a240fad59e5a0adee941226a515292c0b606d6e6eed80a78a5a039";

export const sourceArchives = [manifold, cad].map(source => ({
  ...source, url: `https://codeload.github.com/${source.repository}/zip/${source.commit}`,
}));

export function checkedInput(label, bytes, expected) {
  assert.equal(digest(bytes), expected, `Unreviewed package input: ${label}`);
  return bytes;
}

function file(role, name, bytes) {
  return { role, name, bytes };
}

function member(directory, source, entry, sha256) {
  const prefix = source.repository.split("/")[1];
  const path = `${prefix}-${source.commit}/${entry}`;
  const bytes = execFileSync("unzip", ["-p", join(directory, source.archive), path], { maxBuffer: 128 * 1024 });
  return checkedInput(path, bytes, sha256);
}

function archives(directory) {
  return sourceArchives.map(({ archive, size, sha256 }) => {
    const path = join(directory, archive);
    assert.equal(statSync(path).size, size, `Unreviewed package input size: ${archive}`);
    return file("source", archive, checkedInput(archive, readFileSync(path), sha256));
  });
}

const licenseText = { name: "apache-2.0.txt", source: manifold, entry: "LICENSE", sha256: license };
const cadText = { name: "prism-cad-notice.txt", source: cad, entry: "NOTICE.md", sha256: cadNotice };
const noticeTexts = upstreamNotices.map(([entry, sha256], i) =>
  ({ name: `upstream-notice-${i}.txt`, source: manifold, entry, sha256 }));

export function stageCandidateSources(directory) {
  archives(directory); // Check complete ZIPs before passing any of them to unzip.
  member(directory, cad, "LICENSE", license); // Identical to the shared Apache text.
  for (const { name, source, entry, sha256 } of [licenseText, cadText, ...noticeTexts]) {
    writeFileSync(join(directory, name), member(directory, source, entry, sha256), { flag: "wx" });
  }
}

export function candidateSources(directory) {
  const read = ({ name, sha256 }) => checkedInput(name, readFileSync(join(directory, name)), sha256);
  const notices = noticeTexts.map(text => Buffer.concat([Buffer.from(`\n--- Manifold: ${text.entry} ---\n`), read(text)]));
  return [
    file("license", licenseText.name, read(licenseText)),
    file("notices", cadText.name, read(cadText)),
    file("notices", "manifold-notices.txt", Buffer.concat(notices)),
    ...archives(directory),
  ];
}

export function assembleCandidate(policy, files, id = "test.manifold-candidate") {
  const { protocol, ...profile } = policy;
  const manifest = {
    ...profile, id, publisher: "prism3d", version: "1.0.0",
    host: { min: 1, max: 1 }, protocol: { min: protocol, max: protocol },
    artifacts: files.map(({ role, name, bytes }) => ({ role, name, bytes: bytes.length, sha256: digest(bytes) })),
  };
  if (!validManifest(manifest)) throw Error("Invalid candidate manifest");
  const bytes = Buffer.concat(files.map(file => file.bytes));
  const pin = { id: manifest.id, version: manifest.version, sha256: digest(JSON.stringify(manifest)) };
  return { manifest, bytes, pin };
}

export function manifoldCandidate({ module, compatibility, policy, sources, build, id }) {
  const inventory = {
    schema: 1, purpose: "test-only", sources: sourceArchives, ...build,
    compatibilitySha256: digest(compatibility),
  };
  return assembleCandidate(policy, [
    file("module", "main.wasm", module),
    file("data", "compatibility.json", compatibility),
    file("data", "inventory.json", Buffer.from(JSON.stringify(inventory))),
    ...sources,
  ], id);
}
