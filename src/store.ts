import { type ExtensionHost, type Source, verifier } from "./activation";
import type { SignedCatalog } from "./catalog";
import type { ExtensionPin, ExtensionPolicy } from "./manifest";
import { type ExtensionJob, invoke, withinLimits } from "./worker";

export type { ExtensionHost, ExtensionJob, ExtensionPin, ExtensionPolicy, SignedCatalog };
export type { ExtensionManifest } from "./manifest";

function hasAccess(lifetime: AbortSignal | null, job: ExtensionJob): lifetime is AbortSignal {
  return lifetime !== null && !lifetime.aborted && !job.access.aborted;
}

export function bundledExtensions(publicKey: string, catalog: SignedCatalog, host: ExtensionHost) {
  const { lifetime } = host;
  const verify = verifier(publicKey, catalog, host);

  async function activate(pin: ExtensionPin, policy: ExtensionPolicy, source: Source, cancel?: AbortSignal) {
    const result = await verify(pin, policy, source, cancel);
    if (result.status === "blocked") return result;
    const { current: _, ...assets } = result;
    return assets;
  }

  async function run(pin: ExtensionPin, policy: ExtensionPolicy, source: Source, request: ExtensionJob) {
    if (!hasAccess(lifetime, request)) return { status: "access-lost" } as const;
    if (!withinLimits(request)) return { status: "limit" } as const;
    // Snapshot only the selected view before activation can yield. Never detach the model's buffer.
    const job = { ...request, input: new Uint8Array(request.input) };
    const signal = AbortSignal.any([job.access, job.cancel]);
    const result = await activate(pin, policy, source, signal);
    if (!hasAccess(lifetime, job)) return { status: "access-lost" } as const;
    if (job.cancel.aborted) return { status: "cancelled" } as const;
    if (result.status === "blocked") return result;
    return invoke(result.manifest, result.module, lifetime, job);
  }

  return Object.assign(activate, { run });
}
