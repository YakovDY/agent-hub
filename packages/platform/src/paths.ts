import { accessSync, constants, statSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { posix, win32 } from "node:path";
import { type OsKind, osKind } from "./os.ts";

export interface PathsDeps {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  homedir?: () => string;
  isFile?: (path: string) => boolean;
  isExecutable?: (path: string) => boolean;
}

export interface Paths {
  homeDir(): string;
  stateDir(): string;
  expandHome(path: string): string;
  samePath(a: string, b: string): boolean;
  isUnder(child: string, parent: string): boolean;
  resolveExecutable(name: string): string | null;
}

/** True for `/a`, `C:\a`, `c:/a`; false for UNC, `\\?\` paths, drive-relative `C:a` and relative paths. */
export function isAbsoluteAnyOs(path: string): boolean {
  if (path.startsWith("/")) return true;
  return /^[A-Za-z]:[\\/]/.test(path);
}

function defaultIsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function defaultIsExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function envValue(env: NodeJS.ProcessEnv, key: string, kind: OsKind): string | undefined {
  if (kind !== "win32") return env[key];
  const found = Object.keys(env).find((k) => k.toLowerCase() === key.toLowerCase());
  return found === undefined ? undefined : env[found];
}

/**
 * Case fold for win32 comparison: each code point goes to its simple one-to-one upper case, the
 * way NTFS compares names. Cyrillic (`ї`/`Ї`, `є`/`Є`, `ґ`/`Ґ`), Greek and Latin letters match
 * their case variants; a letter whose upper case is more than one code point (`ß`) or is an ASCII
 * letter of another script (`ı` U+0131, `ſ` U+017F) stays as it is, so the fold never admits
 * what NTFS keeps apart. The Kelvin sign (U+212A) is already upper case and stays distinct from
 * `k`/`K`. Normal forms are not touched (NFC and NFD names stay different).
 */
export function foldCase(text: string): string {
  let out = "";
  for (const ch of text) {
    const up = ch.toUpperCase();
    const single = [...up].length === 1;
    const asciiFromOther = (ch.codePointAt(0) as number) > 127 && up.length === 1 && up < "\u0080";
    out += single && !asciiFromOther ? up : ch;
  }
  return out;
}

export function createPaths(deps: PathsDeps = {}): Paths {
  const kind = osKind(deps.platform);
  const env = deps.env ?? process.env;
  const homedir = deps.homedir ?? osHomedir;
  const isFile = deps.isFile ?? defaultIsFile;
  const isExecutable = deps.isExecutable ?? defaultIsExecutable;
  const p = kind === "win32" ? win32 : posix;
  const win = kind === "win32";

  const homeDir = (): string => {
    const raw = win ? envValue(env, "USERPROFILE", kind) : env.HOME;
    return raw && raw.length > 0 ? raw : homedir();
  };

  const expandHome = (path: string): string => {
    if (path === "~") return homeDir();
    if (path.startsWith("~/") || (win && path.startsWith("~\\"))) {
      return p.join(homeDir(), path.slice(2));
    }
    return path;
  };

  const stateDir = (): string => {
    const raw = env.AGENT_HUB_HOME;
    return p.resolve(expandHome(raw && raw.length > 0 ? raw : "~/.agent-hub"));
  };

  const norm = (path: string): string => {
    if (!win) return p.normalize(path).replace(/(.)\/+$/, "$1");
    return foldCase(p.normalize(path).replace(/(.)\\+$/, "$1"));
  };

  const samePath = (a: string, b: string): boolean => norm(a) === norm(b);

  const isUnder = (child: string, parent: string): boolean => {
    const c = norm(child);
    const par = norm(parent);
    if (c === par) return true;
    const prefix = par.endsWith(p.sep) ? par : par + p.sep;
    return c.startsWith(prefix);
  };

  const resolveExecutable = (name: string): string | null => {
    const exts = win
      ? (envValue(env, "PATHEXT", kind) || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""];
    const hasExt = win && exts.some((e) => name.toLowerCase().endsWith(e.toLowerCase()));
    const variants = (base: string): string[] =>
      win ? (hasExt ? [base] : exts.map((e) => base + e)) : [base];
    const ok = (path: string): boolean => isFile(path) && (win || isExecutable(path));
    const direct = isAbsoluteAnyOs(name) || name.includes("/") || (win && name.includes("\\"));
    if (direct) return variants(name).find(ok) ?? null;
    const dirs = (envValue(env, "PATH", kind) ?? "")
      .split(win ? ";" : ":")
      .filter((d) => d.length > 0);
    for (const dir of dirs) {
      const hit = variants(p.join(dir, name)).find(ok);
      if (hit) return hit;
    }
    return null;
  };

  return { homeDir, stateDir, expandHome, samePath, isUnder, resolveExecutable };
}

type EnvOpt = { env?: NodeJS.ProcessEnv };
const real = (o?: EnvOpt) => createPaths(o?.env ? { env: o.env } : {});

export const homeDir = (o?: EnvOpt): string => real(o).homeDir();
export const stateDir = (o?: EnvOpt): string => real(o).stateDir();
export const expandHome = (path: string, o?: EnvOpt): string => real(o).expandHome(path);
export const samePath = (a: string, b: string): boolean => real().samePath(a, b);
export const isUnder = (child: string, parent: string): boolean => real().isUnder(child, parent);
export const resolveExecutable = (name: string, o?: EnvOpt): string | null =>
  real(o).resolveExecutable(name);
