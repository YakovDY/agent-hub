/**
 * Windows access lists (FB-82 X10). A Windows file has no mode bits, so the state dir and the
 * files that hold secrets get an access list that names only the user, SYSTEM and the
 * Administrators group. The list is set in ONE step (a protected `D:P…` SDDL through .NET's
 * `SetAccessControl`, no cmdlet), so a failure leaves the old list, never a more open one, and a
 * directory is never reset. It is read back as SDDL (owner and DACL) to check it. Every account
 * is named by SID, never by a localised name, and every path and SDDL goes to PowerShell in the
 * environment (no shell, no quoting), so spaces and Cyrillic letters are safe. `PSModulePath` is
 * removed for the child: a PowerShell 7 parent's value breaks the cmdlet modules of 5.1. Nothing here throws: a failure is a result. Every call goes through an injectable
 * runner, so the win32 branches are tested on any host.
 */
import { execFileSync } from "node:child_process";

/** SYSTEM. */
export const SID_SYSTEM = "S-1-5-18";
/** The built-in Administrators group. */
export const SID_ADMINISTRATORS = "S-1-5-32-544";

export interface AclToolResult {
  ok: boolean;
  /** Exit code, or the spawn error code. */
  code: string;
  stdout: string;
  stderr: string;
}

export type AclRunner = (
  file: string,
  args: readonly string[],
  /** `env` adds variables; a key whose value is `undefined` is removed (any key case). */
  options?: { env?: Record<string, string | undefined> },
) => AclToolResult;

const TOOL_TIMEOUT_MS = 20_000;

function childEnv(over: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(over)) {
    for (const have of Object.keys(env))
      if (have.toLowerCase() === key.toLowerCase()) delete env[have];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** Runs a program to completion, blocking. Never throws. */
export const runToolSync: AclRunner = (file, args, options) => {
  try {
    const stdout = execFileSync(file, [...args], {
      encoding: "utf8",
      timeout: TOOL_TIMEOUT_MS,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      ...(options?.env === undefined ? {} : { env: childEnv(options.env) }),
    });
    return { ok: true, code: "0", stdout, stderr: "" };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      status?: number | null;
      stdout?: string;
      stderr?: string;
    };
    const code =
      typeof failure.status === "number" ? String(failure.status) : String(failure.code ?? "error");
    return {
      ok: false,
      code,
      stdout: String(failure.stdout ?? ""),
      stderr: String(failure.stderr ?? "").trim(),
    };
  }
};

export type AclKind = "dir" | "file";

export type AclApply = { ok: true } | { ok: false; reason: string };

export type AclInspect =
  | { ok: true; protectedDacl: boolean }
  /** Someone besides the user, SYSTEM and Administrators is granted access. */
  | { ok: false; reason: "open"; foreign: string[] }
  /** The list could not be read (the tool failed or printed something else). */
  | { ok: false; reason: "unreadable"; detail: string };

export interface WinAclDeps {
  run?: AclRunner;
  env?: NodeJS.ProcessEnv;
}

export interface WinAcl {
  /** The current user's SID (`whoami /user`), cached; null when it cannot be read. */
  userSid(): string | null;
  /** Resets the list, then grants only the user, SYSTEM and Administrators, inheritance off. */
  apply(path: string, kind: AclKind): AclApply;
  /** Reads the list and names every other account that has access. */
  inspect(path: string): AclInspect;
}

/** The first SID in `whoami /user /fo csv /nh`: `"DESKTOP\ім'я","S-1-5-21-…"`. */
export function parseUserSid(output: string): string | null {
  return /S-1-[\d-]+/.exec(output)?.[0] ?? null;
}

/** An absolute drive path (`C:\…`, `c:/…`) or a UNC one; the tools read anything else as an option. */
function isWinAbsolute(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\?]/.test(path);
}

/** The protected DACL for one object: the user, SYSTEM and Administrators, nothing inherited. */
export function privateSddl(kind: AclKind, sid: string): string {
  const flags = kind === "dir" ? "OICI" : "";
  const ace = (who: string) => `(A;${flags};FA;;;${who})`;
  return `D:P${ace("SY")}${ace("BA")}${ace(sid)}`;
}

interface Ace {
  type: string;
  trustee: string;
}

/** SDDL trustee aliases worth naming in a message. */
const ALIASES: Record<string, string> = {
  WD: "Everyone",
  BU: "Users",
  AU: "Authenticated Users",
  IU: "Interactive",
  NU: "Network",
  AN: "Anonymous",
  LG: "Guest",
  BG: "Guests",
  PU: "Power Users",
  RC: "Restricted Code",
  AC: "All Application Packages",
  OW: "Owner Rights",
  S: "Service",
  SU: "Service logon",
  LS: "Local Service",
  NS: "Network Service",
  DA: "Domain Admins",
  DU: "Domain Users",
  LU: "Performance Log Users",
};

/** The well-known SIDs the aliases stand for, where the grant is the same as ours. */
const SYSTEM_TRUSTEES = new Set(["SY", SID_SYSTEM]);
const ADMIN_TRUSTEES = new Set(["BA", SID_ADMINISTRATORS]);

export type ParsedSddl =
  | { kind: "ok"; owner: string | null; protectedDacl: boolean; aces: Ace[] }
  /** An owner (or group) and no DACL: the object is open to everyone. */
  | { kind: "nodacl"; owner: string | null }
  /** Anything this parser does not fully understand; never treated as private. */
  | { kind: "unparsed" };

const ACE_TYPES = new Set(["A", "D", "OA", "OD"]);

/**
 * Parses an SDDL string strictly: the DACL must be flags (`P`, `AR`, `AI`) followed by nothing
 * but plain six-field entries of allow/deny types. A conditional entry (`XA`), a nested
 * expression, `NO_ACCESS_CONTROL` or any other text is `unparsed`.
 */
export function parseSddl(sddl: string): ParsedSddl {
  const text = sddl.trim();
  const owner = /^O:([A-Za-z0-9-]+?)(?=G:|D:|S:|$)/.exec(text)?.[1] ?? null;
  const start = text.indexOf("D:");
  if (start < 0) return /^[OG]:/.test(text) ? { kind: "nodacl", owner } : { kind: "unparsed" };
  let rest = text.slice(start + 2);
  const sacl = rest.indexOf("S:");
  if (sacl >= 0) rest = rest.slice(0, sacl);
  const shape = /^((?:P|AR|AI)*)((?:\([^()]*\))*)$/.exec(rest);
  if (shape === null) return { kind: "unparsed" };
  const aces: Ace[] = [];
  for (const match of (shape[2] ?? "").matchAll(/\(([^()]*)\)/g)) {
    const fields = (match[1] ?? "").split(";");
    if (fields.length !== 6 || !ACE_TYPES.has(fields[0] ?? "")) return { kind: "unparsed" };
    aces.push({ type: fields[0] ?? "", trustee: (fields[5] ?? "").trim() });
  }
  return { kind: "ok", owner, protectedDacl: (shape[1] ?? "").includes("P"), aces };
}

/** True for the user's SID, SYSTEM, Administrators, and `LA` when the user is the built-in -500 account. */
function isAllowedWho(who: string, userSid: string): boolean {
  const upper = who.toUpperCase();
  if (SYSTEM_TRUSTEES.has(upper) || ADMIN_TRUSTEES.has(upper)) return true;
  if (upper === userSid.toUpperCase()) return true;
  return upper === "LA" && /-500$/.test(userSid);
}

const nameOf = (who: string): string => ALIASES[who.toUpperCase()] ?? who;

/**
 * Who besides `userSid`, SYSTEM and Administrators holds the object or is allowed in: a foreign
 * owner (`owner <name>`) and every allow entry for someone else. Deny entries restrict and are
 * not counted; CREATOR OWNER (`CO`) is a template that only ever names the creator. A list with
 * no DACL is open to everyone; text that is not fully understood is `"unparsed"`. An SDDL with no
 * owner part is not checked for an owner (the caller asks for it).
 */
export function foreignTrustees(sddl: string, userSid: string): string[] | "unparsed" {
  const parsed = parseSddl(sddl);
  if (parsed.kind === "unparsed") return "unparsed";
  const found: string[] = [];
  if (parsed.owner !== null && !isAllowedWho(parsed.owner, userSid)) {
    found.push(`owner ${nameOf(parsed.owner)}`);
  }
  if (parsed.kind === "nodacl") return [...found, "Everyone (no access list)"];
  for (const ace of parsed.aces) {
    if (ace.type !== "A" && ace.type !== "OA") continue;
    const trustee = ace.trustee.toUpperCase();
    if (trustee === "CO" || trustee === "S-1-3-0") continue;
    if (isAllowedWho(trustee, userSid)) continue;
    const name = nameOf(ace.trustee);
    if (!found.includes(name)) found.push(name);
  }
  return found;
}

/** The Windows tools by full path, so a folder earlier on PATH cannot stand in for them. */
function system32(env: NodeJS.ProcessEnv, tool: string, sub = ""): string {
  const key = Object.keys(env).find((k) => k.toLowerCase() === "systemroot");
  const root = (key === undefined ? undefined : env[key]) || "C:\\Windows";
  return `${root}\\System32\\${sub}${tool}`;
}

const PS_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"] as const;
/** Pure .NET, no cmdlet module: nothing here depends on `PSModulePath`. */
const PS_READ =
  "$ErrorActionPreference='Stop'; $p=$env:AGENT_HUB_ACL_PATH; " +
  "if (Test-Path -LiteralPath $p -PathType Container) { $i = New-Object System.IO.DirectoryInfo -ArgumentList $p } " +
  "else { $i = New-Object System.IO.FileInfo -ArgumentList $p }; " +
  "$i.GetAccessControl().GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]'Owner,Access')";
const PS_WRITE =
  "$ErrorActionPreference='Stop'; $p=$env:AGENT_HUB_ACL_PATH; " +
  "if ($env:AGENT_HUB_ACL_KIND -eq 'dir') { $i = New-Object System.IO.DirectoryInfo -ArgumentList $p; $s = New-Object System.Security.AccessControl.DirectorySecurity } " +
  "else { $i = New-Object System.IO.FileInfo -ArgumentList $p; $s = New-Object System.Security.AccessControl.FileSecurity }; " +
  "$s.SetSecurityDescriptorSddlForm($env:AGENT_HUB_ACL_SDDL, [System.Security.AccessControl.AccessControlSections]::Access); " +
  "$i.SetAccessControl($s)";
/** A PowerShell 7 parent's module path breaks the cmdlets of 5.1 (any key case). */
const NO_MODULE_PATH = { PSModulePath: undefined } as const;

export function createWinAcl(deps: WinAclDeps = {}): WinAcl {
  const run = deps.run ?? runToolSync;
  const env = deps.env ?? process.env;
  let sid: string | null = null;

  /** Only a successful read is kept: a failed `whoami` is asked again, never remembered as null. */
  const userSid = (): string | null => {
    if (sid !== null) return sid;
    const result = run(system32(env, "whoami.exe"), ["/user", "/fo", "csv", "/nh"]);
    sid = result.ok ? parseUserSid(result.stdout) : null;
    return sid;
  };

  const powershell = (): string => system32(env, "powershell.exe", "WindowsPowerShell\\v1.0\\");

  const inspect = (path: string): AclInspect => {
    if (!isWinAbsolute(path))
      return { ok: false, reason: "unreadable", detail: "not an absolute path" };
    const user = userSid();
    if (user === null) {
      return {
        ok: false,
        reason: "unreadable",
        detail: "the user's SID cannot be read (whoami /user)",
      };
    }
    const result = run(powershell(), [...PS_ARGS, PS_READ], {
      env: { ...NO_MODULE_PATH, AGENT_HUB_ACL_PATH: path },
    });
    if (!result.ok)
      return { ok: false, reason: "unreadable", detail: `powershell exited ${result.code}` };
    const sddl = result.stdout.trim();
    const foreign = foreignTrustees(sddl, user);
    if (foreign === "unparsed") {
      return { ok: false, reason: "unreadable", detail: "the access list is not plain SDDL" };
    }
    if (foreign.length > 0) return { ok: false, reason: "open", foreign };
    const parsed = parseSddl(sddl);
    return { ok: true, protectedDacl: parsed.kind === "ok" && parsed.protectedDacl };
  };

  const apply = (path: string, kind: AclKind): AclApply => {
    if (!isWinAbsolute(path))
      return { ok: false, reason: "the path is not an absolute Windows path" };
    const user = userSid();
    if (user === null) return { ok: false, reason: "the user's SID cannot be read (whoami /user)" };
    // Already right (private and protected): nothing to change, so nothing can go wrong.
    const before = inspect(path);
    if (before.ok && before.protectedDacl) return { ok: true };
    // A foreign owner can change the list again whatever it says: a DACL cannot fix that.
    if (
      !before.ok &&
      before.reason === "open" &&
      before.foreign.some((f) => f.startsWith("owner "))
    ) {
      return {
        ok: false,
        reason: `the object is ${before.foreign.find((f) => f.startsWith("owner "))}`,
      };
    }
    // One call replaces the whole DACL; a failure leaves the list as it was.
    const result = run(powershell(), [...PS_ARGS, PS_WRITE], {
      env: {
        ...NO_MODULE_PATH,
        AGENT_HUB_ACL_PATH: path,
        AGENT_HUB_ACL_KIND: kind,
        AGENT_HUB_ACL_SDDL: privateSddl(kind, user),
      },
    });
    if (!result.ok) return { ok: false, reason: `set access list exited ${result.code}` };
    return { ok: true };
  };

  return { userSid, apply, inspect };
}

/** Bound to the running process. */
export const winAcl: WinAcl = createWinAcl();
