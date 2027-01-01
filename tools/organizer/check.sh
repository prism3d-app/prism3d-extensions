#!/bin/sh
set -eu
root=$PWD
mkdir -p .delta
work=$(mktemp -d "$PWD/.delta/organizer.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/cad" "$work/tools" "$work/__tests__" "$work/node_modules/@prism3d/cad"
cp -R tools/organizer "$work/tools"
cp -R src "$work/"
cp __tests__/fixtures.ts "$work/__tests__/"
cp tsconfig.json LICENSE "$work/"
cd "$work"
curl -fsSL --retry 3 --proto '=https' \
    https://codeload.github.com/prism3d-app/prism3d-cad/tar.gz/c4188786ad38a74cff4d197d512525cab8045328 \
    -o cad.tar.gz
echo 'ea7a817c50005557ee8c514dfae95d0e07f5451f6cf4928ec6316862b32b1a5f  cad.tar.gz' | sha256sum --strict -c -
tar -xzf cad.tar.gz --strip-components=1 -C cad
(cd cad && bun pm pack --ignore-scripts --filename ../sdk.tgz --quiet)
tar -xzf sdk.tgz --strip-components=1 -C node_modules/@prism3d/cad
"$root/node_modules/.bin/tsc" --noEmit -p tools/organizer
bun build tools/organizer/consumer.ts tools/organizer/worker.ts tools/organizer/signed-case.ts --target=browser --outdir=dist
# Keep the independently authorized replay outside the digest-locked expansion build.
bun build tools/organizer/replay-case.ts --target=browser --outdir=dist
bun -e 'import { organizerJson } from "@prism3d/cad/organizer"; process.stdout.write(organizerJson);' > dist/declaration.json
node "$root/node_modules/wabt/bin/wat2wasm" tools/organizer/expand.wat -o dist/expand.wasm
node "$root/node_modules/wabt/bin/wat2wasm" tools/organizer/expand.wat -o repeat.wasm
cmp dist/expand.wasm repeat.wasm
node "$root/node_modules/wabt/bin/wat2wasm" tools/organizer/trap.wat -o dist/trap.wasm

if [ "${1:-}" = --stage ]; then
    # The combined test supplies its own throwaway directory.
    cp -R dist "${2:?missing staging directory}/"
elif [ "${1:-}" = --container ]; then
    # Same Playwright revision as CI, for hosts without Chromium libraries.
    image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
    docker run --rm --init --network none --memory=1g --memory-swap=1g --shm-size=256m \
        --mount "type=bind,src=$root,dst=/suite,readonly" \
        -w "/suite/${work#"$root"/}" "$image" node tools/organizer/run.mjs --isolated
else
    node tools/organizer/run.mjs
fi
