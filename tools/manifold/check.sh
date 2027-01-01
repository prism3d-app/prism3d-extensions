#!/bin/sh
set -eu
root=$PWD
mkdir -p .delta
work=$(mktemp -d "$PWD/.delta/manifold.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/cad" "$work/tools" "$work/__tests__" "$work/node_modules/@prism3d/cad"
cp -R src tsconfig.json "$work"
cp -R tools/manifold tools/organizer "$work/tools"
cp __tests__/fixtures.ts "$work/__tests__/"
cp package.json LICENSE "$work/"
cd "$work"
curl -fsSL --retry 3 --proto '=https' \
    https://codeload.github.com/prism3d-app/prism3d-cad/tar.gz/05b1bb4fb9885505204ba4bbecf895148711ab5b \
    -o cad.tar.gz
echo 'eea678f22096e52cca9d104a5267a06033c9369a2ceb64a7ae190adeb66f7499  cad.tar.gz' | sha256sum --strict -c -
tar -xzf cad.tar.gz --strip-components=1 -C cad
(cd cad && bun pm pack --ignore-scripts --filename ../sdk.tgz --quiet)
tar -xzf sdk.tgz --strip-components=1 -C node_modules/@prism3d/cad
"$root/node_modules/.bin/tsc" --noEmit -p tools/manifold
bun build tools/manifold/exercise.ts tools/manifold/worker.ts --target=browser --outdir=dist
bun build tools/manifold/union-worker.ts tools/manifold/intersection-worker.ts --target=browser --outdir=dist
node --input-type=module -e '
    import { checkBundles } from "./tools/manifold/bundle-pins.mjs";
    checkBundles("dist");
'
if [ "${1:-}" = --bundle-check ]; then
    exit
fi

mkdir "$work/organizer"
(cd "$root" && sh tools/organizer/check.sh --stage "$work/organizer")
mkdir sources
node --input-type=module -e '
    import { sourceArchives } from "./tools/manifold/package-candidate.mjs";
    for (const { archive, size, url } of sourceArchives) console.log(archive, size, url);
' > source-urls
while read -r name size url; do
    curl -fsSL --retry 3 --proto '=https' --max-filesize "$size" "$url" -o "sources/$name"
done < source-urls
node --input-type=module -e '
    import { stageCandidateSources } from "./tools/manifold/package-candidate.mjs";
    stageCandidateSources("sources");
'

if [ "${1:-}" = --local ]; then
    # Developer replay of the same two locked artifacts. No peak evidence.
    mkdir -p cad/target/manifold
    cp "$2/boolean.wasm" "$2/native.results" cad/target/manifold/
    node tools/manifold/run.mjs
    node tools/manifold/run.mjs --admission
    node tools/manifold/run.mjs --shared
    node tools/manifold/run.mjs --operation=mesh.union
    node tools/manifold/run.mjs --operation=mesh.intersection
    exit
fi

(cd cad && sh engines/manifold/build.sh)
# The build script starts a clean, network-isolated compiler container each time.
mkdir first-build
cp cad/target/manifold/boolean.wasm cad/target/manifold/native.results first-build/
(cd cad && sh engines/manifold/build.sh)
cmp first-build/boolean.wasm cad/target/manifold/boolean.wasm
cmp first-build/native.results cad/target/manifold/native.results
bun build tools/manifold/exercise.ts tools/manifold/worker.ts --target=browser --outdir=first-build
bun build tools/manifold/union-worker.ts tools/manifold/intersection-worker.ts --target=browser --outdir=first-build
cmp first-build/exercise.js dist/exercise.js
cmp first-build/worker.js dist/worker.js
cmp first-build/union-worker.js dist/union-worker.js
cmp first-build/intersection-worker.js dist/intersection-worker.js
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
offline() {
    docker run --rm --init --platform linux/arm64 --network none --memory=1g --memory-swap=1g --shm-size=256m \
        --mount "type=bind,src=$work,dst=/suite,readonly" \
        --mount "type=bind,src=$root/node_modules,dst=/suite/node_modules,readonly" \
        -w /suite "$image" node tools/manifold/run.mjs --isolated "$@"
}
offline
offline --admission
offline --shared
offline --operation=mesh.union
offline --operation=mesh.intersection
