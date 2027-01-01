# One signed package, one real mesh cut

This is a **test host**, not a supported extension ABI. It compares one
locked, import-free Manifold build with its native reference behind the
shared catalog verifier and disposable-worker lifecycle. It does not run a
real signing service, change the application or qualify other targets.
See the [boundary proposal](https://github.com/prism3d-app/prism3d-architecture/issues/18#issuecomment-8234135878)
and [review limits](https://github.com/prism3d-app/prism3d-extensions/issues/15#issuecomment-8234176729).

## Reproduce

From the repository root on Linux ARM64 with Docker, cgroup v2, `curl`,
`sha256sum`, `unzip`, Bun 1.4.4 and Node 24.22.1:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:manifold
```

The [launcher](check.sh) checks the pinned public CAD source archive,
packs the SDK, typechecks the isolated consumer against its installed
tarball and rebuilds the [locked native and Wasm fixtures](https://github.com/prism3d-app/prism3d-cad/blob/05b1bb4fb9885505204ba4bbecf895148711ab5b/engines/manifold/README.md)
in the SDK's pinned compiler image. No sibling checkout is used. The build
verifies the upstream notices; see that link for provenance, license terms
and limitations. The geometry trial still uses its original fixture package.
A separate packaging control uses the same **ephemeral test authority**
with actual source and notice artifacts. Never distribute either package.

For development only, install Playwright Chromium and run
`bun run test:manifold --local /absolute/path/to/artifacts` with the two
hash-matched files `boolean.wasm` and `native.results` from that build.
This still checks the SDK and both artifacts but skips compilation and
reports `memory: null`. The isolated run uses Chromium 161.0.8219.4 in a
fresh offline, no-swap 1 GiB container. Its peak includes Node, Chromium,
workers and transport copies; it is **not** the module's linear memory.

## What passes

The launcher checks the exact kernel and worker digests, imports, exports,
absence of a start section and fixed private 32 MiB memory before packaging.
The host provides the only worker script. Only this test uses the
`trial-manifold` descriptor; no registry approval, grant or qualification
is inferred for an installed engine. The synthetic grant and qualification
project a specific package, adapter and browser target. The signed
[descriptor](profile.ts) binds the operation, formats, engine, target and
limits. Existing `cad-v1`, `slice-v1` and `serial-v1` remain unchanged.

- Admit `mesh.difference/1` only, ordered `stock` minus `tool`, in design
  millimetres, `mesh.xyz32.tri32.v1` and 0.001 mm tolerance. The independent
  native fixture uses the identical already-placed vertex and triangle order.
  At most 64 KiB per operand, 256 KiB for `part` and 10 seconds per SDK job.
- Verify one release fetch, then cache-only execution without retained SDK
  results. Require byte agreement with native, closed outward-oriented
  connected geometry, original corners and bounds, and volumes within
  0.001 mm³ of 21 (trimmed prism), 63 (blind pocket) and 60 (through cut).
  Require Euler characteristic 2, 2 and 0 respectively. Reject split stock
  and enclosed cavities as disconnected boundaries with no usable bytes.
- Reject incompatible selections and requests, refuse a working budget one
  byte too small and cancel on the worker's start message. This tests host
  interruption, not a guarantee about a particular Wasm instruction. Lose a
  grant after evaluation but before adoption, retry in a new session,
  refresh a signed withdrawal at the same boundary, and refuse both a stale
  catalog and the now-revoked cached build.

The `signed-manifold-trial` JSON line records digests, actual measurements,
timings and refusals. The native digest identifies the locked reference,
not a claim that `--local` rebuilt it. Changed artifacts or limits require
review, not automatic re-pinning. Rollback removes the trial; it never
restores older registry state. Neither this evidence nor a passing SDK
comparison authorizes publication, application activation or Beta acceptance.

## Verification-only package candidate

For [#23](https://github.com/prism3d-app/prism3d-extensions/issues/23), the
same command assembles a separate `test.manifold-candidate` in the existing
version-1 format. It binds the two exact public source ZIPs, Apache license,
CAD NOTICE and upstream notice-bearing source text. ZIPs are checked before
extracting only named notice members. The signed manifest binds the
compatibility descriptor and `inventory.json` along with all artifact bytes.
The inventory records the original source commits, compiler image and
build input digests, exact host-owned worker and engine, target, operation
and limits. No glue is packaged or supplied by the archive.

The isolated run rebuilds the locked bridge and native reference in two
fresh compiler containers and compares the module, native result stream
and separately built host worker bytes. The package verifier then
checks one release delivery and a cache-only repeat in a fresh offline
browser context, with **no worker start**. Wrong adapter and target,
expiry, withdrawal and catalog rollback are negative controls. Inspect
the `manifold-package-candidate` JSON line for the manifest, package
digest, inventory digest and outcomes. Its peak is the whole isolated
run through the verification control, not a per-package RSS bound;
`--local` reports no rebuild or peak evidence.

This is internal evidence for one `mesh.difference/1` candidate on the
isolated Linux ARM64 Chromium target. Local replays are development only.
No other operations, providers, browser targets, Workspace or Workshop
integration are qualified. The upstream/CAD files carried here do not
complete a linked toolchain-runtime license or corresponding-source
review for distribution. Neither the signed test catalog nor this
package may be installed or used as a production authority; separate
reviewed host admission, qualification and grants would still be needed.

## One admitted Manifold job

For [#22](https://github.com/prism3d-app/prism3d-extensions/issues/22), the
same build runs a third control in a separate no-swap container. A trusted
test host binds the exact signed candidate to the shared admission ledger
and the packed SDK. The host still owns the revision, current grant and
qualification, and result adoption. There is no public runtime entry point.

The binding refuses a different grant, qualification or operation before
reservation. It commits a shared reservation before verifying or copying the
package or acquiring the selected source blobs. It admits only the reviewed
design-mm stock/tool difference. It checks the same package and current
authority at delivery, before sources, during worker dispatch, after
independent geometry inspection, and again after settling the reservation.
A live result still belongs to the invoking revision; it is not an adoption
or manufacturing receipt.

The trial grants 1 GiB in the ledger, with 192 MiB marked resident and a
416 MiB credit per admitted invocation (package capped at 42 MiB). These
are conservative test credits, not a measured allocation breakdown or a
supported browser policy. It keeps **all** invocation credits until the
disposable browser partition ends, even after timeout, cancellation or
success. A worker's `terminate()` call is not evidence of reclaimed
memory. The test can recover within the remaining credit; it never resets
an uncertain ledger or refunds an old worker to admit the retry.

The `admitted-manifold-trial` record reports the no-swap process peak and
timings. A second tab is refused before its source callback while the
first owns the slot. The first job is cancelled at its worker's start
message, the second retries from cache in a fresh worker and matches
the native cut, and a third is refused with both credits still charged.
Independent controls discard a checked result after a revision change
and stop a withdrawn job before source acquisition. Local replay has
no process-cap evidence. This slice does not admit Clipper2, union,
intersection, local placement, additional targets or production recovery.

## One slot for expansion and geometry

The same command also stages the
[pinned organizer package](../organizer/README.md) from its separately
packed CAD SDK. A fresh offline container runs the `shared-cad-admission-trial`
in both directions. One test catalog approves both immutable packages.
Two tabs share an origin and the same ledger; the trial holds the first
worker's script response at startup. The other profile must return `busy`
without fetching its package or starting a worker. A refused Manifold
call must also report zero source reads. Releasing the startup gate
produces the checked first result; only an explicit second attempt
may start. Both Manifold outputs must match the same native cut.

The reverse race also withdraws the organizer package after saving a
numeric `bin` recipe. An independent SDK geometry fixture can replay the
saved recipe only with its own grant. The expansion pin is not a grant
for that fixture, and replay must not start an organizer worker or fetch
the withdrawn package. This test does not install a real organizer
geometry provider. Both trial contexts retire job credits until disposal;
the report measures whole-container peak, not supported target headroom
or production recovery.

## Separate Manifold union and intersection candidates

[Architecture PR #37](https://github.com/prism3d-app/prism3d-architecture/pull/37)
reviews these next test-only operation profiles for
[#22](https://github.com/prism3d-app/prism3d-extensions/issues/22).
The same command builds two fixed, host-owned workers and gives each
operation its own package identity, signed descriptor, current grant
and independent qualification. Both use the same locked `boolean.wasm`,
shared ledger and packed SDK binding; neither changes the original
difference pin or extends what a difference grant can do.

The positive control independently places a translated stock and a
rotated centimetre cutter before admission, checks the placed bytes
against the native reference, and passes only those ordered design-mm
operands to the worker. A local-frame request must fail at the binding.
For each operation, a difference grant or qualification and a mismatched
recipe are refused before package fetch, worker start, or source reads.
Each trial cancels on worker startup and explicitly retries after
verifying the cached package, with the previous charge still retired.
The complete output is checked for one closed component, expected bounds
and volume, and exact native bytes for the same indexed inputs.

Union tests gap, contact and damaged or inverted inputs; intersection
tests empty overlap. Withdrawal before source acquisition and exhausted
capacity return no result. Each operation has a separate no-swap
container. The `admitted-manifold-operation` record reports timing,
input digests, package identity, refusals and whole-container peak.
Local replay has no process-cap evidence. Clipper2, arbitrary local
placement, production admission and enablement are not part of these
profiles.

Run `bun run test:manifold --bundle-check` to verify all pinned host
and worker bundles without Docker or native fixtures. It uses the exact
same repository-local staging layout as the isolated run; Bun includes
relative dependency paths in emitted comments, so building through a
different directory or symlink layout can change the caller digest.

The same launcher runs the separately signed
[Clipper2 grid-prism controls](../clipper2/README.md). They use the
existing CAD reservation ledger and do not change these Manifold pins.
