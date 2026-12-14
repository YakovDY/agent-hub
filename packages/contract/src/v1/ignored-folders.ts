/**
 * FB-66: matching a session's folder against a project's ignored-folder entries. An entry is a
 * path from the project root, optionally with glob segments: `*` inside a segment stands for any
 * characters of that one folder level, a whole `**` segment for any number of levels (zero or
 * more). An entry matches the folder it names and everything under it, whole segments only
 * (`sandbox` never matches `sandbox2`). An entry without wildcards is the plain FB-50 path
 * prefix. One pure rule shared by the core (membership) and the web client (live count).
 */

const segmentCache = new Map<string, RegExp>();

function segmentRegExp(segment: string): RegExp {
  let re = segmentCache.get(segment);
  if (!re) {
    const body = segment
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^/]*");
    re = new RegExp(`^${body}$`);
    if (segmentCache.size > 512) segmentCache.clear();
    segmentCache.set(segment, re);
  }
  return re;
}

function matchFrom(
  pattern: readonly string[],
  pi: number,
  path: readonly string[],
  si: number,
): boolean {
  if (pi === pattern.length) return true; // the entry's folder matched; anything below is inside
  const seg = pattern[pi] as string;
  if (seg === "**") {
    for (let skip = si; skip <= path.length; skip++) {
      if (matchFrom(pattern, pi + 1, path, skip)) return true;
    }
    return false;
  }
  if (si >= path.length) return false;
  const here = path[si] as string;
  const ok = seg.includes("*") ? segmentRegExp(seg).test(here) : seg === here;
  return ok && matchFrom(pattern, pi + 1, path, si + 1);
}

/** True when `entry` (a plain path or a glob) covers the folder `relativeCwd` (`/`-separated). */
export function matchesIgnoredFolder(entry: string, relativeCwd: string): boolean {
  if (relativeCwd === "") return false;
  if (!entry.includes("*")) return relativeCwd === entry || relativeCwd.startsWith(`${entry}/`);
  return matchFrom(entry.split("/"), 0, relativeCwd.split("/"), 0);
}

/** True when any entry of `ignored` covers `relativeCwd` (`""`, the root, is never ignored). */
export function isIgnoredByAny(relativeCwd: string, ignored: readonly string[]): boolean {
  if (relativeCwd === "" || ignored.length === 0) return false;
  const rel = relativeCwd.split("\\").join("/");
  return ignored.some((entry) => matchesIgnoredFolder(entry, rel));
}
