/**
 * FB-49 (AD-101, AD-104, AD-117): a `providers` specifier (absolute module path or package name)
 * to a module file, the package's `agentHub` metadata, and whether it is first-party. First-party
 * means the module's realpath lies inside the hub's own `packages/` directory and its
 * package.json says `agentHub.firstParty: true`; only then do `required` and `unprefixedIds`
 * count. Config never grants a privilege.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ProviderPackageMeta } from "@agent-hub/contract/provider/v2";

/** `<repo>/packages/`, from this file in `src` or `dist` (`packages/core/{src,dist}/providers/runtime`). */
export const DEFAULT_HUB_PACKAGES_DIR = fileURLToPath(new URL("../../../../", import.meta.url));

export interface ResolvedProvider {
  specifier: string;
  /** Absolute path of the module the worker or the inline import loads. */
  modulePath: string;
  meta: ProviderPackageMeta;
  firstParty: boolean;
}

export interface ResolveOptions {
  /** Defaults to `<repo>/packages/`; tests point it at a temp dir. */
  hubPackagesDir?: string;
  /** Package name to module path; defaults to `import.meta.resolve`. */
  resolveModule?: (specifier: string) => string;
}

export class ResolveError extends Error {
  readonly code = "resolve_failed";
  constructor(message: string) {
    super(message);
    this.name = "ResolveError";
  }
}

function defaultResolveModule(specifier: string): string {
  return fileURLToPath(import.meta.resolve(specifier));
}

function safeRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The nearest package.json at or above `file`'s directory: its folder and parsed content. */
function nearestPackage(file: string): { dir: string; json: Record<string, unknown> } | null {
  let dir = dirname(file);
  for (;;) {
    const candidate = join(dir, "package.json");
    if (existsSync(candidate)) {
      try {
        const json = JSON.parse(readFileSync(candidate, "utf8")) as unknown;
        if (typeof json === "object" && json !== null && !Array.isArray(json)) {
          return { dir, json: json as Record<string, unknown> };
        }
      } catch {
        // Unreadable package.json: no metadata.
      }
      return null;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function insideDir(path: string, dir: string): boolean {
  const base = dir.endsWith(sep) ? dir : `${dir}${sep}`;
  return path.startsWith(base);
}

export function resolveProvider(specifier: string, options: ResolveOptions = {}): ResolvedProvider {
  let modulePath: string;
  if (isAbsolute(specifier)) {
    modulePath = specifier;
  } else {
    try {
      modulePath = (options.resolveModule ?? defaultResolveModule)(specifier);
    } catch {
      throw new ResolveError("package not found");
    }
  }
  const real = safeRealpath(modulePath);
  const pkg = nearestPackage(real);
  const parsed = pkg ? ProviderPackageMeta.safeParse(pkg.json.agentHub ?? {}) : null;
  const declared = parsed?.success ? parsed.data : {};
  const hubDir = safeRealpath(options.hubPackagesDir ?? DEFAULT_HUB_PACKAGES_DIR);
  const firstParty =
    declared.firstParty === true &&
    pkg !== null &&
    insideDir(real, hubDir) &&
    insideDir(pkg.dir, hubDir);
  // Privileges come from the package being first-party, never from what it claims.
  const meta: ProviderPackageMeta = firstParty
    ? declared
    : { ...(declared.legacyConfigKeys ? { legacyConfigKeys: declared.legacyConfigKeys } : {}) };
  return { specifier, modulePath: real, meta, firstParty };
}
