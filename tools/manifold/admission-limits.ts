const MiB = 1024 ** 2;
// Test-envelope proposal only. These are credits under the outer 1 GiB
// no-swap cap, not browser RSS estimates or production target qualification.
export const envelope = Object.freeze({
  ceilingBytes: 1024 * MiB, residentBytes: 192 * MiB, invocationBytes: 416 * MiB, packageBytes: 42 * MiB,
});
