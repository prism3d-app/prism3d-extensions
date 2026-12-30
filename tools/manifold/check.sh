#!/bin/sh
set -eu
root=$PWD
mkdir -p .delta
work=$(mktemp -d "$PWD/.delta/manifold.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/cad" "$work/tools" "$work/__tests__" "$work/node_modules/@prism3d/cad"
cp -R src tsconfig.json "$work"
cp -R tools/manifold "$work/tools"
cp __tests__/fixtures.ts "$work/__tests__/"
cp package.json "$work/"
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

if [ "${1:-}" = --local ]; then
    # Developer replay of the same two locked artifacts. No peak evidence.
    mkdir -p cad/target/manifold
    cp "$2/boolean.wasm" "$2/native.results" cad/target/manifold/
    node tools/manifold/run.mjs
    exit
fi

(cd cad && sh engines/manifold/build.sh)
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
docker run --rm --init --platform linux/arm64 --network none --memory=1g --memory-swap=1g --shm-size=256m \
    --mount "type=bind,src=$work,dst=/suite,readonly" \
    --mount "type=bind,src=$root/node_modules,dst=/suite/node_modules,readonly" \
    -w /suite "$image" node tools/manifold/run.mjs --isolated
