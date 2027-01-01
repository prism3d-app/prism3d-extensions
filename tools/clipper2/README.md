# Signed Clipper2 grid-prism trials

Test-authority evidence for [Extensions #22](https://github.com/prism3d-app/prism3d-extensions/issues/22)
under [the reviewed mesh profiles](https://github.com/prism3d-app/prism3d-architecture/pull/37).
This is not an installed provider, public runtime, or release package.

Run `bun install --frozen-lockfile --ignore-scripts` and
`bun run test:manifold` on Linux ARM64 Docker with cgroup v2. The launcher
reuses the locked CAD archive, compiler and native references. It builds
Clipper2 twice and compares the module and native reference stream, then
runs difference, union and intersection in separate offline no-swap
1 GiB containers. `bun run test:manifold --bundle-check` verifies the
Manifold and Clipper2 host bundle digests without running native code.

Each Clipper2 operation has its own signed test identity, compatibility
descriptor, independent grant and qualification. It uses the shared CAD
reservation ledger, the existing signed verifier, the packed SDK, the
actual Boost license and pinned notice/source files. The exact Wasm digest,
import/start restrictions, fixed 32 MiB memory, private table and called
function types are checked before instantiation. No package JavaScript,
fallback or provider activation is involved.

The requested inputs must be independently placed, ordered design-mm
`mesh.xyz32.tri32.v1` operands. The worker uses the SDK's Clipper2 adapter
and checks the bounded straight, convex grid-prism domain. The trials
refuse off-grid inputs and off-grid intersections, rather than snapping.
They also cover damaged topology, contact-only union, disjoint operands,
empty results, and split or nested boundaries. A touching cutter may
leave the stock unchanged in difference; compare the actual result.

For the common clipped-prism fixture, check placed bytes, topology,
oriented surfaces, bounds and volume against native Clipper2 and compare
the oriented boundary to native Manifold without assuming the same
triangulation. Extra difference controls retain a 1/64 mm wall and the
unchanged touching-tool stock. Refuse a Manifold grant or qualification
before source reads, package delivery or worker startup. Controls cancel
the active worker and explicitly retry from verified offline cache;
revision change, withdrawal and exhausted retirement credits withhold
the result.

The `admitted-clipper2-operation` records contain the exact profile
identity, native agreement, measurements, refusal and recovery times and
whole-container peak. The ledger keeps the full invocation charged
until the disposable partition ends. These measurements are not a
production memory guarantee, a running-Wasm preemption claim, or
authorization to distribute linked runtimes.
