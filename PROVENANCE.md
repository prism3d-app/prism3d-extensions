# Source provenance

Copyright (C) 2026 coffeehorn.

At the copyright holder's direction, this standalone headless verifier,
worker runtime and their tests are offered under the [Apache License,
Version 2.0](LICENSE). This is a separate grant for this extraction, not
a change to the license of Prism3D or a grant for third-party works.

The source is [prism3d-app/prism3d at
`e3ac339c77614f7a19626884f79b6149a4c77f83`](https://github.com/prism3d-app/prism3d/tree/e3ac339c77614f7a19626884f79b6149a4c77f83).
That repository distributes the originals under **AGPL-3.0-or-later**;
see its [copyright and license statement](https://github.com/prism3d-app/prism3d/blob/e3ac339c77614f7a19626884f79b6149a4c77f83/README.md)
and [ADR 0002](https://github.com/prism3d-app/prism3d/blob/e3ac339c77614f7a19626884f79b6149a4c77f83/docs/adr/0002-agpl.md).

Only `shared/web/src/extensions/*.ts` and
`shared/web/__tests__/extensions/*.ts` were extracted, into `src/` and
`__tests__/` respectively. Their history, by coffeehorn (Maxwell Burdick):

| Original commit | Contribution |
| --- | --- |
| `f7fe3e25f95e22955fdaa6d785dbd982cbf75030` | Signed package verification, pins, offline use and fixtures |
| `fa06b894fd96ac9500c87429e63c656eaad39a90` | Artifact-type and immutable pin checks |
| `04787798b2309c13838e54e2068e813b0ac5c87c` | Unique permission requests |
| `3b076c896f5e5f85745375be3c884b30d782f5db` | One-shot Wasm workers, memory bounds, permission lifetimes and tests |
| `fb327fac3ee0407a9fbeb128f19088eabfbc4afa` | Input snapshot and reply checks |

This version replaces application imports with local JSON checks, a
host-supplied permission lifetime and same-origin asset directory. Cache
keys are independent of the host's delivery prefix. Tests use standalone
storage doubles and exercise workers without the application. The small
Wasm programs and artifact contents are synthetic test data, not distributed
engines. No application runtime, UI, workshop policy or build tooling was
imported.

Dependencies are installed separately, not vendored or relicensed.
`@noble/hashes` (MIT) supplies SHA-256 and hex conversion. Development uses
TypeScript (Apache-2.0) and Bun/Node type packages (MIT). Extensions checked
by this library retain their own licenses and notices.
