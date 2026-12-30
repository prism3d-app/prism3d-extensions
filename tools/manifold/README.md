# One signed package, one real mesh cut

This is a **test host**, not a supported extension ABI. It compares one
locked, import-free Manifold build with its native reference behind the
shared catalog verifier and disposable-worker lifecycle. It does not run a
real signing service, change the application or qualify other targets.
See the [boundary proposal](https://github.com/prism3d-app/prism3d-architecture/issues/18#issuecomment-8234135878)
and [review limits](https://github.com/prism3d-app/prism3d-extensions/issues/15#issuecomment-8234176729).

## Reproduce

From the repository root on Linux ARM64 with Docker, cgroup v2, `curl`,
`sha256sum`, Bun 1.4.4 and Node 24.22.1:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:manifold
```

The [launcher](check.sh) checks the pinned public CAD source archive,
packs the SDK, typechecks the isolated consumer against its installed
tarball and rebuilds the [locked native and Wasm fixtures](https://github.com/prism3d-app/prism3d-cad/blob/05b1bb4fb9885505204ba4bbecf895148711ab5b/engines/manifold/README.md)
in the SDK's pinned compiler image. No sibling checkout is used. The build
verifies the upstream notices; see that link for provenance, license terms
and limitations. The temporary signed package uses the **synthetic** test
authority and placeholder ancillary artifacts. Never distribute it.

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
