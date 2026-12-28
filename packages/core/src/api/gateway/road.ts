/**
 * FB-116: what a request under `/api/v1/via/` names. Read from the address as it was sent, never
 * decoded and put together again: only `/api/` paths of a computer named by its core id come
 * out, so nothing a caller writes can choose another host or leave the API.
 */
import { GATEWAY_MAX_STEPS } from "@agent-hub/contract";

const VIA = "/api/v1/via/";
const ROAD = /^\/api\/v1\/via\/([^/?#]+)(\/[^?#]*)(\?[^#]*)?$/;

export interface Road {
  /** The computers, the next one first. Only that one is this core's to look up. */
  steps: string[];
  /** The path at the next computer, as sent, starting with `/api/`. */
  path: string;
  /** With its `?`, or empty. */
  query: string;
}

/** A path that means the same to every reader of it. */
function plain(path: string): boolean {
  if (!path.startsWith("/api/") || path.includes("\\") || path.includes("//")) return false;
  return path.split("/").every((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    // An encoded slash or dot segment would read as another path further on.
    return decoded !== "." && decoded !== ".." && !/[/\\\p{Cc}]/u.test(decoded);
  });
}

/** Null: refused. `ownCoreId` may not be any step: that road would be a circle. */
export function roadOf(url: string, ownCoreId: string | null): Road | null {
  const match = ROAD.exec(url);
  if (!match) return null;
  const [, first = "", path = "", query = ""] = match;
  if (!plain(path)) return null;
  const steps = [first];
  for (let rest = path; rest.startsWith(VIA); ) {
    const next = ROAD.exec(rest);
    if (!next?.[2]?.startsWith("/api/")) return null;
    steps.push(next[1] ?? "");
    rest = next[2];
  }
  const circle = new Set(steps).size !== steps.length || steps.includes(ownCoreId ?? "");
  return circle || steps.length > GATEWAY_MAX_STEPS ? null : { steps, path, query };
}
