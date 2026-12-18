/**
 * Windows access lists (FB-82 X10). A Windows file has no mode bits, so the state dir and the
 * files that hold secrets get an access list that names only the user, SYSTEM and the
 * Administrators group, set with `icacls` and read back as SDDL (`Get-Acl`) to check it. Every
 * account is named by SID, never by a localised name (`*S-1-5-18`, not `SYSTEM`/`СИСТЕМА`), and
 * every path goes to the tools as one argument (no shell), so spaces and Cyrillic letters need no
 * quoting. Nothing here throws: a failure is a result. Every call goes through an injectable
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
  options?: { env?: Record<string, string> },
) => AclToolResult;

const TOOL_TIMEOUT_MS = 20_000;

/** Runs a program to completion, blocking. Never throws. */
export const runToolSync: AclRunner = (file, args, options) => {
  try {
    const stdout = execFileSync(file, [...args], {
      encoding: "utf8",
      timeout: TOOL_TIMEOUT_MS,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      ...(options?.env === undefined ? {} : { env: { ...process.env, ...options.env } }),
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

/** `/grant:r` arguments for one object: directories pass the right on to what they hold. */
export function grantArgs(path: string, kind: AclKind, sid: string): string[] {
  const right = kind === "dir" ? "(OI)(CI)F" : "F";
  return [
    path,
    "/inheritance:r",
    "/grant:r",
    `*${SID_SYSTEM}:${right}`,
    `*${SID_ADMINISTRATORS}:${right}`,
    `*${sid}:${right}`,
  ];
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

/** Parses the DACL of an SDDL string; null when the string has no DACL part at all. */
export function parseSddl(sddl: string): { protectedDacl: boolean; aces: Ace[] } | null {
  const start = sddl.indexOf("D:");
  if (start < 0) return null;
  let rest = sddl.slice(start + 2);
  const sacl = rest.indexOf("S:");
  if (sacl >= 0) rest = rest.slice(0, sacl);
  const open = rest.indexOf("(");
  const flags = open < 0 ? rest : rest.slice(0, open);
  const aces: Ace[] = [];
  for (const match of rest.matchAll(/\(([^()]*)\)/g)) {
    const fields = (match[1] ?? "").split(";");
    aces.push({ type: fields[0] ?? "", trustee: (fields[5] ?? "").trim() });
  }
  return { protectedDacl: flags.replace(/AR|AI/g, "").includes("P"), aces };
}

/**
 * Who besides `userSid`, SYSTEM and Administrators is allowed in. Deny entries restrict and are
 * not counted; CREATOR OWNER (`CO`) is a template that only ever names the creator. A list with
 * no DACL part is open to everyone.
 */
export function foreignTrustees(sddl: string, userSid: string | null): string[] | "unparsed" {
  const parsed = parseSddl(sddl);
  if (parsed === null) {
    // An object with an owner but no DACL is open to everyone.
    return /^\s*[OG]:/.test(sddl) ? ["Everyone (no access list)"] : "unparsed";
  }
  const own = userSid?.toUpperCase() ?? null;
  const found: string[] = [];
  for (const ace of parsed.aces) {
    if (!/^(A|OA|XA)$/.test(ace.type)) continue;
    const trustee = ace.trustee.toUpperCase();
    if (trustee === "CO" || trustee === "S-1-3-0") continue;
    if (SYSTEM_TRUSTEES.has(trustee) || ADMIN_TRUSTEES.has(trustee)) continue;
    if (own !== null && trustee === own) continue;
    const name = ALIASES[trustee] ?? ace.trustee;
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

export function createWinAcl(deps: WinAclDeps = {}): WinAcl {
  const run = deps.run ?? runToolSync;
  const env = deps.env ?? process.env;
  let sid: string | null | undefined;

  const userSid = (): string | null => {
    if (sid !== undefined) return sid;
    const result = run(system32(env, "whoami.exe"), ["/user", "/fo", "csv", "/nh"]);
    sid = result.ok ? parseUserSid(result.stdout) : null;
    return sid;
  };

  const apply = (path: string, kind: AclKind): AclApply => {
    if (!isWinAbsolute(path))
      return { ok: false, reason: "the path is not an absolute Windows path" };
    const user = userSid();
    if (user === null) return { ok: false, reason: "the user's SID cannot be read (whoami /user)" };
    const icacls = system32(env, "icacls.exe");
    // `/reset` first drops every explicit entry (a stray grant to Users), then the list is set.
    for (const args of [[path, "/reset"], grantArgs(path, kind, user)]) {
      const result = run(icacls, args);
      if (!result.ok) {
        const step = args[1] === "/reset" ? "icacls /reset" : "icacls /grant";
        return { ok: false, reason: `${step} exited ${result.code}` };
      }
    }
    return { ok: true };
  };

  const inspect = (path: string): AclInspect => {
    if (!isWinAbsolute(path))
      return { ok: false, reason: "unreadable", detail: "not an absolute path" };
    const powershell = system32(env, "powershell.exe", "WindowsPowerShell\\v1.0\\");
    // The path travels in the environment: no quoting, whatever letters it holds.
    const result = run(
      powershell,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-Acl -LiteralPath $env:AGENT_HUB_ACL_PATH).Sddl",
      ],
      { env: { AGENT_HUB_ACL_PATH: path } },
    );
    if (!result.ok)
      return { ok: false, reason: "unreadable", detail: `powershell exited ${result.code}` };
    const sddl = result.stdout.trim();
    const foreign = foreignTrustees(sddl, userSid());
    if (foreign === "unparsed") {
      return { ok: false, reason: "unreadable", detail: "the access list is not SDDL" };
    }
    if (foreign.length > 0) return { ok: false, reason: "open", foreign };
    return { ok: true, protectedDacl: parseSddl(sddl)?.protectedDacl ?? false };
  };

  return { userSid, apply, inspect };
}

/** Bound to the running process. */
export const winAcl: WinAcl = createWinAcl();
