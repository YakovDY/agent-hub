import type { CoreOs } from "@agent-hub/contract";
import { messages, type PlainKey } from "./i18n/uk.ts";

/**
 * FB-96: the project path as typed, checked against the OS the core runs on, before anything is
 * sent. Pure. A wrong form gets a reason in words and, where the right path can be worked out, a
 * suggestion the user takes with one press.
 */
export type PathCheck =
  | { ok: true; path: string }
  | {
      ok: false;
      reason: PlainKey;
      suggestion?: { path: string; note?: PlainKey };
    };

const DRIVE = /^[A-Za-z]:[\\/]/;
const WSL_UNC = /^[\\/]{2}wsl(?:\$|\.localhost)[\\/]+[^\\/]+(.*)$/i;

/** Quotes and spaces around a path copied "as path" are not part of it. */
export function cleanPath(text: string): string {
  let out = text.trim();
  const quoted = /^(["'])(.*)\1$/.exec(out);
  if (quoted) out = (quoted[2] ?? "").trim();
  return out;
}

function fail(reason: PlainKey, suggestion?: { path: string; note?: PlainKey }): PathCheck {
  return suggestion ? { ok: false, reason, suggestion } : { ok: false, reason };
}

/** `\\wsl$\distro\home\me` as `/home/me`. */
function wslUncToLinux(rest: string): string {
  const path = rest.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  return path === "" ? "/" : path;
}

export function checkProjectPath(os: CoreOs | null | undefined, text: string): PathCheck {
  const path = cleanPath(text);
  if (path === "") return fail("projects.pathEmpty");
  const wsl = WSL_UNC.exec(path);
  // On Windows `//x` is a network path too; elsewhere only two backslashes are.
  const isUnc = os === "windows" ? /^[\\/]{2}[^\\/]/.test(path) : /^\\\\[^\\]/.test(path);
  const isDrive = DRIVE.test(path);

  if (os === "windows") {
    if (wsl) return fail("projects.pathWslOnWindows");
    if (isUnc) return fail("projects.pathUncOnWindows");
    if (isDrive || path === "~" || /^~[\\/]/.test(path)) return { ok: true, path };
    if (path.startsWith("/")) return fail("projects.pathWslOnWindows");
    return fail("projects.pathRelative");
  }

  if (os === "wsl" || os === "linux") {
    if (wsl) return fail("projects.pathWslUnc", { path: wslUncToLinux(wsl[1] ?? "") });
    if (isDrive) {
      if (os === "linux") return fail("projects.pathWindowsOnLinux");
      const rest = path.slice(2).replace(/\\/g, "/");
      const mounted = `/mnt/${path.slice(0, 1).toLowerCase()}${rest.startsWith("/") ? rest : `/${rest}`}`;
      return fail("projects.pathWindowsOnWsl", {
        path: mounted.length > 1 ? mounted.replace(/\/$/, "") : mounted,
        note: "projects.pathMntSlower",
      });
    }
    if (isUnc) return fail("projects.pathWindowsOnLinux");
    if (/^\\?home\\/.test(path)) {
      return fail("projects.pathBackslashUnix", {
        path: `/${path.replace(/\\/g, "/").replace(/^\//, "")}`,
      });
    }
  } else if (os === "macos" && (isDrive || isUnc)) {
    return fail("projects.pathWindowsOnMacos");
  }

  // Unknown OS (an older core) and the Unix kinds: absolute, or from the home folder.
  if (path.startsWith("/") || path === "~" || path.startsWith("~/") || isDrive || isUnc) {
    return { ok: true, path };
  }
  return fail("projects.pathRelative");
}

/** The field's placeholder; null (today's text) when the core did not say which OS it is. */
export function pathPlaceholderKey(os: CoreOs | null | undefined): PlainKey {
  if (os === "windows") return "projects.pathPlaceholder.windows";
  if (os === "linux" || os === "wsl") return "projects.pathPlaceholder.linux";
  return "projects.pathPlaceholder";
}

/** The line under the field saying which form the hub takes; null without a known OS. */
export function pathFormKey(os: CoreOs | null | undefined): PlainKey | null {
  const key = `projects.pathForm.${os}`;
  // An OS a newer core added has no words here.
  return os && Object.hasOwn(messages, key) ? (key as PlainKey) : null;
}

/**
 * Where the folder browser starts: the typed path when it is a full path of the core's own kind
 * (`~` and `~/x` included, the core's route takes them), else the home folder (undefined).
 */
export function browserStartPath(os: CoreOs | null | undefined, text: string): string | undefined {
  const checked = checkProjectPath(os, text);
  if (!checked.ok) return undefined;
  return checked.path;
}
