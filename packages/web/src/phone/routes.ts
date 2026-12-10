/** The phone entry (`/m/…`, AD-73): same client, own paths; the layout is chosen by path only. */

import { t } from "../i18n/uk.ts";

export type PhoneRoute =
  | { kind: "attention" }
  | { kind: "sessions" }
  | { kind: "settings" }
  | { kind: "pair" }
  | { kind: "session"; sessionId: string }
  | { kind: "request"; attentionId: string };

export const PHONE_MANIFEST = "/m/manifest.webmanifest";
export const PHONE_TITLE = t("app.titleMobile");

/** `/m` and everything below `/m/`. */
export function isPhonePath(path: string): boolean {
  return path === "/m" || path.startsWith("/m/");
}

function decodePart(part: string | undefined): string | null {
  if (!part) return null;
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/** The phone view of `path`; anything unknown is the Attention tab. */
export function parsePhonePath(path: string): PhoneRoute {
  const rest = path.replace(/^\/m\/?/, "").replace(/\/$/, "");
  if (rest === "sessions") return { kind: "sessions" };
  if (rest === "settings") return { kind: "settings" };
  if (rest === "pair") return { kind: "pair" };
  const session = /^s\/([^/]+)$/.exec(rest);
  const sessionId = decodePart(session?.[1]);
  if (sessionId) return { kind: "session", sessionId };
  const request = /^a\/([^/]+)$/.exec(rest);
  const attentionId = decodePart(request?.[1]);
  if (attentionId) return { kind: "request", attentionId };
  return { kind: "attention" };
}

export function phoneSessionPath(sessionId: string): string {
  return `/m/s/${encodeURIComponent(sessionId)}`;
}

export function phoneAttentionPath(attentionId: string): string {
  return `/m/a/${encodeURIComponent(attentionId)}`;
}

/** Points the document at the phone manifest and title (a deep link got the root shell). */
export function applyPhoneHead(doc: {
  title: string;
  querySelector(selector: string): { setAttribute(name: string, value: string): void } | null;
}): void {
  doc.title = PHONE_TITLE;
  doc.querySelector('link[rel="manifest"]')?.setAttribute("href", PHONE_MANIFEST);
}
