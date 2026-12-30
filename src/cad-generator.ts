import { type ExtensionHost, type Failure, type Source, verifier } from "./activation";
import { digest } from "./cad-messages";
import { cadName, hash } from "./cad-pin";
import type { SignedCatalog } from "./catalog";
import { type ExtensionManifest, type ExtensionPin, fields, positive } from "./manifest";

const policy = { kind: "cad-generator", runtime: "cad-data-v1", protocol: 1, permissions: [] } as const;
// Manifest v1 requires one module. Only the Wasm magic and version are legal here.
const empty = hash(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));

export interface GeneratorPin extends ExtensionPin {
  readonly command: string;
  readonly commandVersion: number;
  readonly declarationSha256: string;
}

// Supply discover from @prism3d/cad/generator. The SDK owns the command grammar.
type Discover = (json: string) => Promise<
  | { ok: false }
  | { ok: true; declarationSha256: string; declaration: {
      protocol: 1; command: string; version: number; expansion: "executor" | readonly unknown[];
    } }
>;

function packageCheck(entry: ExtensionManifest, pin: GeneratorPin) {
  const module = entry.artifacts.find((file) => file.role === "module");
  const data = entry.artifacts.filter((file) => file.role === "data");
  if (module?.bytes !== 8 || module.sha256 !== empty || data.length !== 1 ||
      data[0]?.name !== "declaration.json" || data[0].bytes > 65536 ||
      data[0].sha256 !== pin.declarationSha256) return "incompatible";
  return null;
}

type Discovery =
  | { status: "verified"; pin: GeneratorPin; json: string }
  | { status: "blocked"; reason: Failure };

function validSelection(pin: GeneratorPin) {
  return fields(pin, ["id", "version", "sha256", "command", "commandVersion", "declarationSha256"]) &&
    cadName(pin.command) && positive(pin.commandVersion) && digest(pin.declarationSha256);
}

async function declaration(data: Blob, pin: GeneratorPin, discover: Discover) {
  const bytes = await data.arrayBuffer();
  const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const info = await discover(json);
  if (!info.ok || info.declarationSha256 !== pin.declarationSha256) return null;
  const { protocol, command, version, expansion } = info.declaration;
  if (protocol !== 1 || command !== pin.command || version !== pin.commandVersion || !Array.isArray(expansion)) return null;
  return json;
}

/** Discovery exposes only the exact declaration, never executable assets or a runner. */
export function cadGenerator(publicKey: string, catalog: SignedCatalog, host: ExtensionHost, discover: Discover) {
  const signed = { ...catalog };
  const { assetBase } = host;
  const lifetime = host.lifetime ?? AbortSignal.abort();
  return async function read(selection: GeneratorPin, source: Source, cancel: AbortSignal): Promise<Discovery> {
    const pin = { ...selection };
    if (!validSelection(pin)) return { status: "blocked", reason: "pin" };
    const verify = verifier(publicKey, signed, { lifetime, assetBase }, (entry) => packageCheck(entry, pin));
    const result = await verify(pin, policy, source, cancel);
    if (result.status === "blocked") return result;
    try {
      const json = await declaration(result.data.get("declaration.json")!, pin, discover);
      if (json === null) return { status: "blocked", reason: "incompatible" };
      if (lifetime.aborted || cancel.aborted) return { status: "blocked", reason: "cancelled" };
      const reason = result.current();
      return reason ? { status: "blocked", reason } : { status: "verified", pin, json };
    } catch {
      return { status: "blocked", reason: "incompatible" };
    }
  };
}
