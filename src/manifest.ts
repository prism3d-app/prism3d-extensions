type Sha256 = string;
type Version = number;
type Permission = "input" | "output" | "progress";
type Role = "module" | "data" | "license" | "notices" | "source";

export interface ExtensionPin {
  readonly id: string;
  readonly version: string;
  readonly sha256: Sha256;
}

/** Supplied by the consuming host, never inferred from the package or a document. */
export interface ExtensionPolicy {
  readonly kind: string;
  readonly runtime: string;
  readonly protocol: Version;
  readonly permissions: readonly Permission[];
}

interface Artifact {
  readonly role: Role;
  readonly name: string;
  readonly bytes: number;
  readonly sha256: Sha256;
}

interface Range {
  readonly min: Version;
  readonly max: Version;
}

export interface ExtensionManifest extends Omit<ExtensionPolicy, "protocol"> {
  readonly id: string;
  readonly version: string;
  readonly publisher: "prism3d";
  readonly host: Range;
  readonly protocol: Range;
  readonly artifacts: readonly Artifact[];
}

// One contiguous package is read before use. Bound both allocation and the number of slices.
const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
const MAX_ARTIFACTS = 1024;
const HOST_VERSION = 1;

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function fields(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return record(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(value);
}

function range(value: unknown): value is Range {
  return (
    fields(value, ["min", "max"]) && positive(value["min"]) && positive(value["max"]) && value["min"] <= value["max"]
  );
}

function allowedName(role: unknown, name: string) {
  if (role === "module") return name.endsWith(".wasm");
  if (role === "data") return /\.(bin|json)$/.test(name);
  if (role === "source") return /\.(txt|zip)$/.test(name);
  return (role === "license" || role === "notices") && name.endsWith(".txt");
}

function artifact(value: unknown): value is Artifact {
  if (!fields(value, ["role", "name", "bytes", "sha256"])) return false;
  const { name, role, bytes, sha256 } = value;
  return (
    identifier(name) &&
    allowedName(role, name) &&
    positive(bytes) &&
    typeof sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(sha256)
  );
}

function complete(artifacts: readonly Artifact[]) {
  const roles = artifacts.map(({ role }) => role);
  return (
    new Set(artifacts.map(({ name }) => name)).size === artifacts.length &&
    roles.filter((role) => role === "module").length === 1 &&
    roles.includes("license") &&
    roles.includes("notices") &&
    roles.includes("source") &&
    artifacts.reduce((total, file) => total + file.bytes, 0) <= MAX_PACKAGE_BYTES
  );
}

function artifactList(value: unknown): value is readonly Artifact[] {
  return Array.isArray(value) && value.length <= MAX_ARTIFACTS && value.every(artifact) && complete(value);
}

function permission(value: unknown): value is Permission {
  return value === "input" || value === "output" || value === "progress";
}

function requestedPermissions(value: unknown): value is readonly Permission[] {
  return Array.isArray(value) && value.every(permission) && new Set(value).size === value.length;
}

export function manifest(value: unknown): value is ExtensionManifest {
  if (
    !fields(value, ["id", "version", "publisher", "kind", "runtime", "host", "protocol", "permissions", "artifacts"])
  ) {
    return false;
  }
  const { id, version, publisher, kind, runtime, host, protocol, permissions, artifacts } = value;
  return (
    [id, version, kind, runtime].every(identifier) &&
    publisher === "prism3d" &&
    range(host) &&
    range(protocol) &&
    requestedPermissions(permissions) &&
    artifactList(artifacts)
  );
}

export function compatible(entry: ExtensionManifest, policy: ExtensionPolicy) {
  return (
    entry.kind === policy.kind &&
    entry.runtime === policy.runtime &&
    entry.host.min <= HOST_VERSION &&
    HOST_VERSION <= entry.host.max &&
    positive(policy.protocol) &&
    entry.protocol.min <= policy.protocol &&
    policy.protocol <= entry.protocol.max
  );
}
