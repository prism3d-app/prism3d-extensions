# `slice-v1`: opt-in host adapter for review

This is a **synthetic** wasm32 contract, not an engine recommendation,
qualification result, distribution decision or extension to `serial-v1`.
The [activation flow](https://github.com/prism3d-app/prism3d-architecture/blob/main/docs/diagrams/activation.md)
separates registry verification, host permission and engine qualification.
The host integrates this adapter with a disposable runner and cancellation
signal. The [plate SDK](https://github.com/prism3d-app/prism3d-slicer/blob/main/docs/plate-protocol.md)
does not import this package. Neither repository needs a sibling checkout.

## Authorize one combination

Use the [browser prerequisites and registry format](README.md). Import the
separate entry point only in the trusted host:

```ts
import { isolatedSlicer, refreshCatalog } from "@prism3d/extensions/slicer";

// On each registry update, even without a grant or active job.
// Pause new starts while refreshing. Do not use a job's cancel signal.
const failure = await refreshCatalog(publicKey, signedCatalog, refreshSignal);
if (failure !== null) {
  abortAffectedGrants(); // host aborts their lifetime controllers, including in other tabs
  throw new Error(failure); // keep starts paused until a successful refresh
}

// At explicit slice time, not when listing or enabling an engine:
const run = isolatedSlicer(publicKey, signedCatalog, {
  assetBase: "/packages/",
  lifetime,   // abort on logout, qualification withdrawal or any policy change
  grant,      // exact SlicePin authorized for input, output and progress, or null
  qualified,  // independent evidence for this exact SlicePin, or null
  limits: { inputBytes: 65536, scratchBytes: 4096, outputBytes: 65536 },
});
const result = await run(selection, "cache", {
  input, access, cancel, timeoutMs: 1000, progress: (percent) => report(percent),
});
```

The three pins use the closed [SlicePin](src/slice-pin.ts) shape. Project
one resolved [protocol-1 selection](https://github.com/prism3d-app/prism3d-slicer/blob/main/docs/recipe-identity.md):

| Field | Value |
| --- | --- |
| `id`, `version`, `sha256` | `build.packageId`, `build.packageVersion`, `build.manifestSha256` |
| `runtime`, `adapterSha256`, `artifactSha256` | Same-named build fields; `slice-v1` only; artifact digest covers the exact Wasm module |
| `distributionId`, `catalogSha256` | `distribution.id`, `profiles.catalogSha256` |
| `combinationSha256` | Lowercase hex SHA-256 of UTF-8 `JSON.stringify([distribution, profiles, target, format])` in the protocol decoder's normalized field order, including upstream source, ordered inherited preset pins, printer and nozzle |

The host verifies the profile catalog and inheritance bytes, checks
`profiles.distributionId === distribution.id`, resolves the combination
and prepares one immutable input. Never use a document or signed registry
as the source of grants or qualification. The adapter compares pins, not
the truth of those claims. It does not parse plates, resolve profiles,
interpret toolpaths, check printer safety or construct SDK result recipes.

Sign a normal v1 manifest with kind `slicing-engine`, runtime `slice-v1`,
protocol compatible with 1, permissions exactly `input`, `output`, `progress`,
one Wasm module (at most 1 MiB), license, notices, source and **one** data
file `compatibility.json`. Its exact bytes are UTF-8
`JSON.stringify({distributionId, adapterSha256, catalogSha256, combinationSha256})`
in that order. This binds compatibility without a circular manifest digest.
For these fixtures one package version identifies one combination.
All three pins and the signed metadata must agree before reading a package.
Every invocation verifies the actual bytes, including on cache hits. No
package data file or JavaScript is loaded into the worker.

## Worker interface

The host owns the module worker and [glue](src/slice-abi.ts). This deliberately
narrow fixture ABI admits only the canonical type, import, function and
export sections shown there, followed by one code section. No start,
additional memory, tables, threads, WASI, network, storage, session or
printer imports. All parameters and results below are `i32`.

| Import in `host` (in order) | Effect |
| --- | --- |
| `memory` | Fixed private 16 pages (1 MiB); the copied input starts at zero |
| `scratch(offset, length)` | Append a positive-length memory range to job-local scratch |
| `read(dest, offset, length)` | Copy only already written scratch into memory |
| `write(offset, length)` | Append a positive-length memory range to private output |
| `progress(percent)` | Strictly increasing 1–99; no arbitrary messages |

Each function import returns nothing. The sole export
`slice(inputLength) -> outputLength` must return the exact nonzero total
written. Each of the three host byte limits must be a positive integer no
larger than 1 MiB. Writes are checked **before copying**, cumulatively.
An invalid call poisons the invocation, even if the guest catches the error.
Input is a nonshared, nonempty byte view; only its snapshot is transferred.
The 1–5,000 ms execution deadline includes worker startup and compilation,
not package delivery. These bounds do not measure browser RSS, compiler
memory or time to reclaim a terminated worker.

## Stop and recover

Abort `access` for lost selection or withdrawn input, `cancel` to stop
just one job. A new signed catalog sequence invalidates old workers, even
if only a sibling changed. Approval, expiry and the installed pin are checked
before dispatch, on replies and every 50 ms while running; browser scheduling
can delay timers. A disconnected client cannot know unpublished or unseen
withdrawals. `refreshCatalog` authenticates and records registry changes
without loading a package. On refresh failure, withhold execution and
abort affected grants. Construct a fresh runner with current approvals.

Even a denied selection attempts to record withdrawals without reading a
package. A refresh failure takes precedence over `permission` or
`unqualified`; losing access or cancelling during either verification path
returns `access-lost` or `cancelled`. This is not a replacement for an
independent refresh: an already stopped or invalid job can return before
the registry check. A failed storage write need not leave a durable signal
for other tabs. The host must propagate the loss of access itself.

Cache-only execution requires locally available host and worker scripts
as well as the installed package and current signed catalog. The execution
deadline does not cover delivery; the host must bound that wait separately.
Rejected response bodies are cancelled best-effort. A stalled or failed
stream cleanup does not delay or replace the refusal.

Every terminal path disposes of the worker. Only `complete` carries an
`output` ArrayBuffer. Validate format, invocation currency and recipe
before use. `blocked` includes a reason such as `unqualified`, `permission`,
`stale` or `revoked`. Discard the job on `access-lost`, `cancelled`,
`timeout`, `refused`, `invalid`, `limit`, `trap` or `failed`. Preserve
the editable plate. Never switch engines, upload or retry automatically.

## Independent review: synthetic use only

The [runtime review](https://github.com/prism3d-app/prism3d-extensions/issues/7)
supports keeping this narrow fixture contract separate from `serial-v1`.
The [packaged SDK smoke test](https://github.com/prism3d-app/prism3d-extensions/issues/7#issuecomment-8201623050)
used a temporary host channel, not application wiring. The browser checks
exercise offline reload with local host assets, expiry, withdrawal from
another tab and recovery on an approved sibling. They do not establish
offline delivery policy or qualify a build.

Before application use, verify the actual profile chains, grant and
qualification independently. Test the host bridge with real input encoding,
the tighter applicable write limits, and access and recipe checks through
final output verification. Worker completion alone does not authorize use.

See the [fixture producer](__tests__/slice-fixture.ts), [worker checks](__tests__/slice.test.ts),
[activation tests](__tests__/store.test.ts) and [Chromium consumer](browser/host.browser.ts).
The fixtures echo bytes or fail deliberately. A real adapter, any new
imports or larger budgets need separate runtime review and
[per-build resource evidence](https://github.com/prism3d-app/prism3d-slicer/issues/21)
before [application integration](https://github.com/prism3d-app/prism3d/issues/1174).
