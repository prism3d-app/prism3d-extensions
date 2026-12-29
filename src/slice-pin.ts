import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { type ExtensionManifest, type ExtensionPin, fields, identifier } from "./manifest";
import { MAX_MODULE } from "./slice-messages";

export const policy = {
  kind: "slicing-engine",
  runtime: "slice-v1",
  protocol: 1,
  permissions: ["input", "output", "progress"],
} as const;

/** A host projection of one already resolved protocol-1 selection. */
export interface SlicePin extends ExtensionPin {
  readonly runtime: "slice-v1";
  readonly distributionId: string;
  readonly adapterSha256: string;
  readonly artifactSha256: string;
  readonly catalogSha256: string;
  readonly combinationSha256: string;
}

const hashes = ["sha256", "adapterSha256", "artifactSha256", "catalogSha256", "combinationSha256"] as const;
const keys = ["id", "version", "runtime", "distributionId", ...hashes] as const;

export function exact(pin: SlicePin | null, selection: SlicePin) {
  return fields(pin, keys) && fields(selection, keys) &&
    pin.runtime === policy.runtime && [pin.id, pin.version, pin.distributionId].every(identifier) &&
    hashes.every((key) => typeof pin[key] === "string" && /^[a-f0-9]{64}$/.test(pin[key])) &&
    keys.every((key) => pin[key] === selection[key]);
}

// Bind compatibility via a normal signed data artifact, without extending the
// generic manifest or including the manifest's own digest in its preimage.
export function checkPackage(entry: ExtensionManifest, pin: SlicePin) {
  if (!policy.permissions.every((name) => entry.permissions.includes(name))) return "permission";
  const module = entry.artifacts.find((file) => file.role === "module");
  if (module?.sha256 !== pin.artifactSha256 || module.bytes > MAX_MODULE) return "incompatible";
  const { distributionId, adapterSha256, catalogSha256, combinationSha256 } = pin;
  const descriptor = JSON.stringify({ distributionId, adapterSha256, catalogSha256, combinationSha256 });
  const digest = bytesToHex(sha256(new TextEncoder().encode(descriptor)));
  const data = entry.artifacts.filter((file) => file.role === "data");
  if (data.length !== 1 || data[0]?.name !== "compatibility.json" || data[0].sha256 !== digest) return "incompatible";
  return null;
}
