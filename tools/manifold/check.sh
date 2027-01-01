#!/bin/sh
set -eu
root=$PWD
mkdir -p .delta
work=$(mktemp -d "$PWD/.delta/manifold.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/cad" "$work/tools" "$work/__tests__" "$work/node_modules/@prism3d/cad"
cp -R src tsconfig.json "$work"
cp -R tools/manifold tools/organizer tools/clipper2 "$work/tools"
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
"$root/node_modules/.bin/tsc" --noEmit -p tools/clipper2
bun build tools/manifold/exercise.ts tools/manifold/worker.ts --target=browser --outdir=dist
bun build tools/manifold/union-worker.ts tools/manifold/intersection-worker.ts --target=browser --outdir=dist
bun build tools/clipper2/caller.ts --target=browser --outfile=dist/clipper-caller.js
bun build tools/clipper2/worker.ts --target=browser --outfile=dist/clipper-worker.js
bun build cad/engines/clipper2/compare.mjs --target=node --outfile=dist/compare.js
node --input-type=module -e '
    import { checkBundles } from "./tools/manifold/bundle-pins.mjs";
    import { checkBundles as checkClipper } from "./tools/clipper2/bundle-pins.mjs";
    checkBundles("dist");
    checkClipper();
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
mkdir first-build/manifold first-build/clipper2
cp cad/target/manifold/boolean.wasm cad/target/manifold/native.results first-build/manifold/
(cd cad && sh engines/manifold/build.sh)
cmp first-build/manifold/boolean.wasm cad/target/manifold/boolean.wasm
cmp first-build/manifold/native.results cad/target/manifold/native.results
bun build tools/manifold/exercise.ts tools/manifold/worker.ts --target=browser --outdir=first-build
bun build tools/manifold/union-worker.ts tools/manifold/intersection-worker.ts --target=browser --outdir=first-build
cmp first-build/exercise.js dist/exercise.js
cmp first-build/worker.js dist/worker.js
cmp first-build/union-worker.js dist/union-worker.js
cmp first-build/intersection-worker.js dist/intersection-worker.js

node --input-type=module -e '
    import { clipperSource as source } from "./tools/clipper2/package.mjs";
    console.log(source.size, source.url);
' > clipper-url
read -r clipper_size clipper_url < clipper-url
curl -fsSL --retry 3 --proto '=https' --max-filesize "$clipper_size" "$clipper_url" -o sources/clipper2.zip
node --input-type=module -e '
    import { stageClipperNotices } from "./tools/clipper2/package.mjs";
    stageClipperNotices("sources");
'
(cd cad && sh engines/clipper2/build.sh)
cp cad/target/clipper2/prisms.wasm cad/target/clipper2/native.results first-build/clipper2/
(cd cad && sh engines/clipper2/build.sh)
cmp first-build/clipper2/prisms.wasm cad/target/clipper2/prisms.wasm
cmp first-build/clipper2/native.results cad/target/clipper2/native.results
bun build tools/clipper2/caller.ts --target=browser --outfile=first-build/clipper-caller.js
bun build tools/clipper2/worker.ts --target=browser --outfile=first-build/clipper-worker.js
cmp first-build/clipper-caller.js dist/clipper-caller.js
cmp first-build/clipper-worker.js dist/clipper-worker.js

image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
offline() {
    docker run --rm --init --platform linux/arm64 --network none --memory=1g --memory-swap=1g --shm-size=256m \
        --mount "type=bind,src=$work,dst=/suite,readonly" \
        --mount "type=bind,src=$root/node_modules,dst=/suite/node_modules,readonly" \
        -w /suite "$image" node "$@"
}
offline tools/manifold/run.mjs --isolated
offline tools/manifold/run.mjs --isolated --admission
offline tools/manifold/run.mjs --isolated --shared
offline tools/manifold/run.mjs --isolated --operation=mesh.union
offline tools/manifold/run.mjs --isolated --operation=mesh.intersection
for operation in difference union intersection; do
    offline tools/clipper2/run.mjs "$operation"
done
