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

Run `bun install --frozen-lockfile` and `bun run test:organizer --container`
on Linux with Docker and cgroup v2. This uses the pinned Playwright image
without network under a 1 GiB no-swap cap. Developer runs with
`bunx playwright install chromium` and `bun run test:organizer` exercise
the same browser paths but do not report a process peak. The check verifies a locked
CAD source archive and installs its packed SDK into a throwaway directory.
The lockfile pins WABT 1.0.39; two independent compilations of
[`expand.wat`](expand.wat) must agree with each other and with the digest
in [`run.mjs`](run.mjs). The test also pins the original UTF-8 declaration
and checks the Wasm frame: seven scalar arguments, one result tag, no
imports, memory, tables or start function. No sibling checkout is used.

The `organizer-abi-fixture` control receives the built bytes directly.
The separate `admitted-organizer-trial` uses the shared verifier with
an ephemeral test authority and the exact declaration, Wasm, host
adapter, worker and browser target. It checks independent grant and
qualification before reserving one job with the same ledger key as
geometry. All execution-path package reads, SDK validation and worker
creation are under the reservation. The host checks currency before and
after expansion and settlement, even for field errors. Only the exact
seven scalars and invocation identity cross into the worker, apart from
the verified Wasm bytes. An ordinary numeric `bin` recipe is not a
geometry grant and the harness owns no geometry execution path.

The tests open two tabs in one partition. While the delivery path holds
the shared slot, the other tab is refused, then explicitly retries
from verified cache. Missing cache, corrupt bytes, stale revision,
withdrawal, expiry, rollback, mismatched host build and exhausted
retirement credits refuse. Separate controls cancel and time out while
the worker script is held at startup, then retry from cache in a fresh
worker. They do not claim interruption of a running Wasm instruction.
Each exercise starts from a disposable
partition; the host retires all booked credits through partition
closure instead of claiming that worker termination freed memory.
The test ledger uses 256 MiB resident and 128 MiB per booked job under
1 GiB. Those are credits, not estimates of JavaScript heap or Wasm size.
The measured peak covers the whole container and both controls.

The saved-recipe control withdraws the signed organizer build and
requires further expansion to refuse. It then reopens the saved
ordinary `bin` recipe with the packed SDK geometry fixture. No grant
or the organizer pin alone both refuse before geometry evaluation.
An independent geometry fixture grant produces one closed
125.5 × 83.5 × 28 mm bin with no expansion request or new worker.
This checks the SDK handoff, not an installed organizer geometry provider.

The [shared-slot control](../manifold/README.md#one-slot-for-expansion-and-geometry)
also races this exact organizer package against real Manifold difference.
Faults after the organizer worker loads remain separate from the tested
startup controls. Neither this evidence nor the SDK's TypeScript
reference authorizes production execution, a grant, or publication.
