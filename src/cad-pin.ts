import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { digest } from "./cad-messages";
import { type ExtensionManifest, type ExtensionPin, fields, identifier, positive } from "./manifest";
import { MAX_MODULE_BYTES } from "./messages";

export const policy = {
  kind: "cad-engine", runtime: "cad-v1", protocol: 1, permissions: ["input", "output"],
} as const;

/** One exact, single-input/single-output SDK signature on one host target. */
export interface CadPin extends ExtensionPin {
  readonly runtime: "cad-v1";
  readonly engineSha256: string;
  readonly adapterSha256: string;
  readonly operation: string;
  readonly operationVersion: number;
  readonly input: string;
  readonly output: string;
  readonly target: string;
}

const keys = [
  "id", "version", "sha256", "runtime", "engineSha256", "adapterSha256",
  "operation", "operationVersion", "input", "output", "target",
] as const;

export function cadName(value: unknown) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value);
}

function validPin(pin: CadPin | null): pin is CadPin {
  return fields(pin, keys) && pin.runtime === policy.runtime && identifier(pin.id) && identifier(pin.version) &&
    [pin.sha256, pin.adapterSha256, pin.engineSha256].every(digest) &&
    [pin.operation, pin.input, pin.output, pin.target].every(cadName) && positive(pin.operationVersion);
}

export function exact(pin: CadPin | null, selection: CadPin) {
  return validPin(pin) && fields(selection, keys) && keys.every((key) => pin[key] === selection[key]);
}

export function hash(bytes: Uint8Array) {
  return bytesToHex(sha256(bytes));
}

export function checkPackage(entry: ExtensionManifest, pin: CadPin) {
  if (!policy.permissions.every((name) => entry.permissions.includes(name))) return "permission";
  const module = entry.artifacts.find((file) => file.role === "module");
  if (module?.sha256 !== pin.engineSha256 || module.bytes > MAX_MODULE_BYTES) return "incompatible";
  const { adapterSha256, operation, operationVersion, input, output, target } = pin;
  const descriptor = JSON.stringify({ adapterSha256, operation, operationVersion, input, output, target });
  const bytes = new TextEncoder().encode(descriptor);
  const data = entry.artifacts.filter((file) => file.role === "data");
  if (data.length !== 1 || data[0]?.name !== "compatibility.json" ||
      data[0].bytes !== bytes.length || data[0].sha256 !== hash(bytes)) return "incompatible";
  return null;
}
