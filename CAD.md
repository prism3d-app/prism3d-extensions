# CAD: one verified operation or one data-only declaration

This opt-in, synthetic contract implements the [execution boundary](https://github.com/prism3d-app/prism3d-architecture/blob/main/docs/diagrams/cad-execution.md)
in [ARCH-0003](https://github.com/prism3d-app/prism3d-architecture/blob/main/docs/adr/0003-hybrid-cad.md)
and [APP-0036](https://github.com/prism3d-app/prism3d/blob/main/docs/adr/0036-extension-store.md).
See the [host and SDK review](https://github.com/prism3d-app/prism3d-extensions/issues/13#issuecomment-8232374625).
It does **not** enable a real geometry kernel. Neither serial nor slicing
packages can be used as CAD engines.

## Bind one qualified operation

The trusted host resolves the [SDK signature and pins](https://github.com/prism3d-app/prism3d-cad/blob/main/docs/evaluation.md)
before reading geometry. The adapter must reject unsupported parameters,
placements, tolerances, port counts and budgets in `requirements`. Use
one input and one output for this fixture. Project the negotiated recipe
into a [CadPin](src/cad-pin.ts):

| Field | Source |
| --- | --- |
| `id`, `version`, `sha256` | Registry package ID, immutable version string and manifest digest (`pins.extension`) |
| `runtime`, `engineSha256`, `adapterSha256` | `cad-v1`, exact Wasm digest (`pins.engine`), independently verified **host** adapter digest (`pins.adapter`) |
| `operation`, `operationVersion` | SDK operation and positive numeric version |
| `input`, `output` | Exact input and output representation names |
| `target` | Host identifier for the tested browser/platform combination |

Use the [existing signed registry and package format](README.md#release-format-and-offline-state).
Require kind `cad-engine`, runtime `cad-v1`, protocol compatible with 1,
permissions exactly `input` and `output`, and one data artifact,
`compatibility.json`. Its exact UTF-8 bytes are
`JSON.stringify({adapterSha256, operation, operationVersion, input, output, target})`
in that key order. The manifest already binds the module digest. No circular
manifest reference, package JavaScript, custom imports or new registry.

```ts
import { isolatedCad, refreshCatalog } from "@prism3d/extensions/cad";

// On registry update pause starts, refresh even without a grant, and abort
// affected lifetimes across tabs. A failed refresh keeps starts paused.
const failure = await refreshCatalog(publicKey, catalog, refreshSignal);
if (failure) throw Error(failure);

const run = isolatedCad(publicKey, catalog, {
  assetBase: "/packages/", lifetime, grant, qualified,
  limits: { inputBytes: 1024, outputBytes: 1024, timeoutMs: 2000 },
});
// Inside the reviewed SDK adapter session, after input validation:
const result = await run(selection, "cache", {
  id: job.id, recipeSha256: job.recipeSha256,
  input: selectedView, expectedBytes: 3, timeoutMs: 1000,
  access, cancel: job.signal,
});
```

The host must supply separate exact `grant` and `qualified` pins or `null`.
Neither the document nor the registry can supply these decisions. Match
the actual browser target, build and resource envelope against qualification
evidence; passing a digest is not proof the host loaded that adapter.
The host selects the tighter budgets, including the SDK limits, and
accounts for copies, concurrent jobs and the fixed page before starting.
Use a fresh binding when policy, build, target or qualification changes.
Abort `lifetime` on any such change or logout. Abort `access` for lost
selection or on [session disposal](https://github.com/prism3d-app/prism3d-cad/blob/main/docs/adapter.md).
Keep SDK retention off: a retained rebuild can skip the runner.

Each invocation verifies the pin, signature and bytes, even from cache.
`"release"` is an explicit host choice, never a fallback. The host must
bound package delivery separately. The execution deadline includes worker
startup and compilation. The worker receives only the verified module,
a copy of the selected nonshared view, expected length, SDK invocation
ID and digest of the **original** UTF-8 recipe. It accepts only the
[reviewed wasm32 interface](src/cad.worker.ts):

- Module up to 1 MiB. Import only `host.memory`, one fixed private 64 KiB
  page. One function `evaluate(i32) -> i32`. No start, extra sections,
  host functions, page, storage, session, network or device access.
- Input at offset zero, length passed to `evaluate`. Return the exact
  expected positive output length at offset zero. Each buffer is at most
  32 KiB; the worker copies no output until the length matches. Execution
  is limited to 1–5,000 ms. These limits are not browser RSS bounds.
- The host checks expiry, catalog sequence and installed pin on dispatch,
  every 50 ms during execution and on receipt. Timers depend on browser
  scheduling. Cancellation, timeout, access loss and all terminal replies
  terminate the worker. A disconnected device cannot learn unseen revocations.

Only `complete` returns bytes, with the matching ID and recipe digest.
The host adapter validates and names the output; the SDK and session
check representation, geometry, current recipe, revision and authority
before use. Discard every failure, including `blocked` (with reason),
`access-lost`, `cancelled`, `timeout`, `limit`, `trap`, `refused`, `invalid`
and `failed`. Preserve editable work. Never substitute an engine or upload.

## Inspect a generator without execution

```ts
import { cadGenerator } from "@prism3d/extensions/cad";
import { discover } from "@prism3d/cad/generator";

const read = cadGenerator(publicKey, catalog, { assetBase: "/packages/", lifetime }, discover);
const declaration = await read(generatorPin, "cache", cancel);
```

Use a separate `cad-generator` / `cad-data-v1` manifest, protocol 1,
zero permissions and one `declaration.json` (at most 65,536 UTF-8 bytes).
V1 requires one module: use exactly `00 61 73 6d 01 00 00 00`. The verifier
checks this empty marker but never instantiates it. Supply only the trusted
[SDK discover function](https://github.com/prism3d-app/prism3d-cad/blob/main/docs/generator.md).
It owns schema validation. The reader checks the declaration digest, command,
version and data-only expansion; `"executor"` is refused.

`verified` returns the original `json` and matching `GeneratorPin`. Map
`command`, `commandVersion`, `sha256` to SDK `command`, `version`,
`packageSha256`. For this data-only contract the declaration **is** the
build: both `declarationSha256` and `buildSha256` use its exact byte digest,
not the shared empty module. Omit the generator executor. Each resulting
geometry recipe still needs independent authorization and qualification.

## Rollout and recovery

Run the [standard checks](README.md#check-the-package) with synthetic
[packages](__tests__/cad-fixture.ts). The [browser consumer](browser/host.browser.ts)
reopens offline, cancels silent work, expires approval and withdraws a
build from another tab, then recovers using an explicitly selected sibling.
Disable this entry point to roll back; never restore older registry state.
Real engines, different imports or larger budgets require separate review
and per-build evidence before [application integration](https://github.com/prism3d-app/prism3d/issues/1771).

## Real profile admission work

The [reviewed boundary](https://github.com/prism3d-app/prism3d-architecture/blob/62ea4648e1caf81dd686de0bbca1ea6d545705c3/docs/cad-runtime-admission.md)
starts with one Manifold difference invocation at a time per cooperating
origin and browser storage partition. [Extensions #19](https://github.com/prism3d-app/prism3d-extensions/issues/19)
has an internal [admission ledger](src/cad-admission.ts). The
[Manifold trial](tools/manifold/README.md#one-admitted-manifold-job) exercises
it with the real pinned kernel and test authority; there is no public entry
point or production provisioning.

The ledger takes a host-derived byte reservation, covering the full job,
from a pre-provisioned measured ceiling after resident and retained
charges. A shared Web Lock is held while an active record is committed
in IndexedDB, the caller runs and accounts for its work, and settlement
commits. The callback cannot run before the first commit or return a
result before the second. Another tab gets `busy` rather than queuing.
Bytes that remain live, including retirement allowances, become a
separate retained charge. Only the trusted owner should release it once
the corresponding allocations are accounted for.

An unresolved active record returns `uncertain`, even after the
origin lock becomes available. Missing, invalid or non-durable storage
returns `unavailable`. There is no automatic provisioning, expiry,
reset or worker-termination refund. The browser tests provision a
disposable ledger, abort storage writes, close the owner tab, and check
that a separate tab still refuses. The isolated provider trials measure
their whole-container peaks with booked retirement credits; those runs
do not establish a supported production headroom or crash-recovery
policy. The synthetic runtime above is unchanged.

## Organizer ABI evidence

The [organizer fixture](tools/organizer/README.md) exercises the
[reviewed scalar/tag design](https://github.com/prism3d-app/prism3d-architecture/pull/34)
against a packed SDK in Chromium. It checks both direct ABI behavior and a
separate, signed test package with independent grant and qualification
checks and the shared ledger. The data-only reader still refuses executor
declarations. Neither test supplies a production-qualified executor,
a public runtime entry point or a downstream geometry grant.
