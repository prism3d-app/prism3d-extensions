# Organizer scalar/tag fixture

Test-only evidence for [Extensions #24](https://github.com/prism3d-app/prism3d-extensions/issues/24)
and [Architecture PR #34](https://github.com/prism3d-app/prism3d-architecture/pull/34).
The fixture runs only the organizer's divider and opening checks, not a
geometry operation. It compares the fixed ABI's steps and three field
diagnoses with the packed SDK organizer reference and checks the exact
expected parameters and `bin` port. A repeated request gets a fresh ID.
Discovery, data-only preview, input refusal and injected bad SDK replies
start no worker. Reply controls cover stale ID or digest, undeclared
operation, wrong port, script strings, unknown field IDs and oversized JSON.

Run `bun install --frozen-lockfile`, `bunx playwright install chromium`
and `bun run test:organizer`. On Linux without browser libraries, run
`bun run test:organizer -- --container` instead; it uses the pinned
Playwright image and no container network. The check verifies a locked
CAD source archive and installs its packed SDK into a throwaway directory.
The lockfile pins WABT 1.0.39; two independent compilations of
[`expand.wat`](expand.wat) must agree with each other and with the digest
in [`run.mjs`](run.mjs). The test also pins the original UTF-8 declaration
and checks the Wasm frame: seven scalar arguments, one result tag, no
imports, memory, tables or start function. No sibling checkout is used.

The offline browser receives the built test bytes directly. This does
**not** exercise signed delivery, an independent grant or qualification,
or the shared reservation ledger and accounted retirement. No measured
peak, withdrawal, offline missing-package recovery or publication
authority is established. Those remain separate work under #24; neither
this fixture nor the SDK's TypeScript reference authorizes execution.
