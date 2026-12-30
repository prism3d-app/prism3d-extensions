# prism3d-extensions

The headless part of the Prism3D Extension Store. It verifies an exact,
registry-approved WebAssembly package from a release or offline cache and
can run it in a disposable browser worker. No storefront, installer UI,
signing service, session management or workshop policy is included.

See [Prism3D architecture](https://github.com/prism3d-app/prism3d-architecture)
for the host and verifier boundaries. Follow [ecosystem review](https://github.com/prism3d-app/prism3d-architecture/blob/main/CONTRIBUTING.md)
before changing the manifest contract, worker capabilities or trust policy.
The [target slicing flow](https://github.com/prism3d-app/prism3d-architecture/blob/main/docs/diagrams/activation.md)
does not describe what `serial-v1` can execute today.

The separate [slice-v1 host adapter](SLICE.md) is an opt-in contract for
review with synthetic Wasm. It neither qualifies nor enables an engine.
The [CAD host adapter](CAD.md) runs one bounded synthetic geometry operation
or reads a signed, data-only generator declaration without executing it.
The separate [Manifold trial](tools/manifold/README.md) checks a real cut
in a test-only host. It does not expand any public runtime.

## Check the package

From this directory with Bun (tested with 1.4.4):

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bunx playwright install chromium
bun run test:browser
```

The unit tests use storage and delivery doubles and real Wasm and Bun workers.
The Chromium consumer tests build all three public entry points with Vite and run
the resulting workers with real browser storage and synthetic signed packages.
No release keys or workshop services are needed. The npm `private` flag
prevents accidental publication of this public source package.

## Use it in a browser host

Link this checkout as `@prism3d/extensions` in your workspace. Use a
TypeScript-aware bundler that builds `new Worker(new URL(..., import.meta.url), …)`
as a separate module worker, including for linked dependencies. Serve the
host and worker in a secure context with Web Crypto Ed25519, Web Locks,
local storage, Cache Storage, `AbortSignal.any`, `Promise.withResolvers` and WebAssembly.

```ts
import {
  bundledExtensions,
  type ExtensionPin,
  type SignedCatalog,
} from "@prism3d/extensions";

// Only trusted host code chooses these values. Create one store per grant.
function paletteStore(publicKey: string, catalog: SignedCatalog, lifetime: AbortSignal | null) {
  const activate = bundledExtensions(publicKey, catalog, {
    assetBase: "/assets/extensions/",
    lifetime,
  });
  const policy = {
    kind: "palette",
    runtime: "serial-v1",
    protocol: 1,
    permissions: ["input", "output"],
  } as const;

  return (pin: ExtensionPin, input: Uint8Array, access: AbortSignal, cancel: AbortSignal) =>
    activate.run(pin, policy, "release", { input, access, cancel, timeoutMs: 1000 });
}
```

- Pin the registry's raw Ed25519 public key (hex) separately from the signed
  catalog. Never take a key, registry, asset path or policy from a document.
  A package requests permissions; the host grants them.
- Abort `lifetime` immediately on logout or any host permission change.
  `null` or an aborted signal denies use. Construct a new store for a new
  grant. Abort `access` when the selected input or package is withdrawn;
  abort `cancel` to stop just this job. The worker receives no signals,
  session data or application handles.
- `"release"` fetches `<assetBase><pin.sha256>.bin` from a same-origin
  directory ending in `/`, without credentials or redirects. Only verified
  bytes enter Cache Storage. `"cache"` requires a previously installed pin,
  verifies it again and never retries over the network.
- To verify without executing, call `await activate(pin, policy, source, cancel)`.
  It returns `verified` with the manifest, pin, module Blob and named data,
  or `blocked` with a reason. Do **not** instantiate that Blob on the page.
  `run` repeats verification itself.
- Only `complete` has an `output` ArrayBuffer. Validate it against your
  application protocol and check the job is still current. On `blocked`,
  report the pin and reason. On `access-lost`, `cancelled`, `timeout`,
  `refused`, `limit`, `trap`, `invalid` or `failed`, discard the job.
  Never substitute another version or upload the input as a fallback.

## Release format and offline state

Use the [manifest types and validation rules](src/manifest.ts). The v1 host
accepts publisher `prism3d`, a compatible kind, runtime and protocol, and
only requested permissions covered by the host policy. Concatenate files
in manifest order without padding: one `.wasm` module, optional data, and
license, notices and corresponding source artifacts. Include the exact
byte count and lowercase hex SHA-256 of each file. Limits: 1,024 files,
256 MiB total. Review licenses and source separately; a digest proves
identity, not compliance.

The document pin is `{id, version, sha256}`. Its digest covers the UTF-8
bytes of `JSON.stringify(manifest)`, **not** the concatenation. Preserve
property order. The catalog is `{payload, signature}`: `payload` is the
exact string `JSON.stringify({schema: 1, sequence, expiresAt, approved, revoked})`,
signed as UTF-8 with a hex-encoded Ed25519 signature. `approved` contains
manifests; `revoked` contains cumulative `{id, version}` withdrawals.
Use a strictly increasing positive safe integer sequence and an expiry in
Unix milliseconds. See the [test producer](__tests__/fixtures.ts) for
synthetic examples.

One registry history is shared across tabs on an origin. Web Locks serialize
updates to local sequence, withdrawal and immutable version records.
Ship the signed catalog with the host for offline use. Offline clients
cannot learn new withdrawals until they refresh; expired approvals stop
working. Clearing site data removes that history and requires reinstallation.

## `serial-v1`

The reference adapter requires `input` and `output` and exposes no host
functions, including progress. A module (at most 1 MiB) imports only
`host.memory`, one fixed, private 64 KiB wasm32 page, and exports only
`run(i32) -> i32`. The argument is the input length; the return value is
the output length. Both buffers start at offset zero and each length must
be 1–32,768 bytes. Only the selected view is copied. Package data is not
mapped. No start section, private memories, tables or extra function types.
The 1–5,000 ms worker budget includes startup and compilation, not package
delivery. Each invocation ends by terminating the worker.

## License

Copyright (C) 2026 coffeehorn. [Apache-2.0](LICENSE) for this standalone
work. See [source provenance and scope](PROVENANCE.md).
