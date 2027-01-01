import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Bun records dependency paths relative to the build directory. These
// bytes are built by check.sh under the repository's .delta directory
// with normal parent dependency resolution, not external symlinks.
export const reviewedBundles = Object.freeze({
  "exercise.js": "b4e5426f156c2726438e0c679a70b5a377e79462c991c32b4b35ffaad67b87b7",
  "worker.js": "dd5c661d307391922329b3257cc1021f38a32c84939ab2c70297353904a71128",
  "union-worker.js": "b71eaefe8a36380f771d3786f4f326bc40befb9d26e8517a8267c574f81cc04e",
  "intersection-worker.js": "5bdfe2963a62cd0872da909a2606f92877cb1878ffa32e47f67f99f422103d05",
});

export function checkBundles(directory) {
  for (const [file, expected] of Object.entries(reviewedBundles)) {
    const actual = createHash("sha256").update(readFileSync(join(directory, file))).digest("hex");
    assert.equal(actual, expected, `Unreviewed Manifold bundle: ${file}`);
    console.log(`${file}: ${actual}`);
  }
}
