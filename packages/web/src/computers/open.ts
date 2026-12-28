/**
 * FB-116 (AD-130): moving to the hub of another computer. The page stays with the core that
 * served it; this only says where to go and takes the browser there.
 */
import { hubPageOrigin, type Machine, remoteSessionId } from "@agent-hub/contract";
import { openMachine } from "../api/machines.ts";
import { session } from "../auth/session.ts";
import { parsePhonePath, phoneSessionPath } from "../phone/routes.ts";
import { parseConversationPath, sessionPath } from "../router.ts";

/** The same place there: the open session when it is that computer's, else the start page. */
export function pathThere(path: string, machineId: string, phone: boolean): string {
  const route = phone ? parsePhonePath(path) : null;
  const sessionId =
    route === null
      ? parseConversationPath(path)?.sessionId
      : route.kind === "session"
        ? route.sessionId
        : undefined;
  if (sessionId?.startsWith(`${machineId}:`)) {
    const theirs = remoteSessionId(sessionId.slice(machineId.length + 1));
    return phone ? phoneSessionPath(theirs) : sessionPath(theirs);
  }
  return phone ? "/m/" : "/";
}

/** The answer of `machines.open`, taken only when it leads to that computer's page. */
export function safeTarget(url: string, origin: string): string | null {
  try {
    return new URL(url).origin === origin ? url : null;
  } catch {
    return null;
  }
}

export interface OpenDeps {
  ask: (id: string, path: string) => Promise<string>;
  /** `window.open`; null when the browser blocks the tab. */
  newTab: () => Pick<Window, "opener" | "location" | "close"> | null;
  /** Leaves this page. */
  go: (url: string) => void;
}

const browser: OpenDeps = {
  ask: (id, path) => session.authed((token) => openMachine(token, id, path)),
  newTab: () => window.open("about:blank", "_blank"),
  go: (url) => window.location.assign(url),
};

/**
 * On the desktop in a new tab, opened inside the click so it is not blocked, and cut from this
 * page; on the phone in place. Without the core's answer the plain page is opened.
 */
export async function openComputer(
  machine: Pick<Machine, "id" | "pageOrigin">,
  path: string,
  phone: boolean,
  deps: OpenDeps = browser,
): Promise<void> {
  const origin = hubPageOrigin(machine.pageOrigin);
  if (origin === null) return;
  const there = pathThere(path, machine.id, phone);
  const tab = phone ? null : deps.newTab();
  if (tab) tab.opener = null;
  let url = `${origin}${there}`;
  try {
    url = safeTarget(await deps.ask(machine.id, there), origin) ?? url;
  } catch {
    // The plain page pairs the usual way.
  }
  if (tab) tab.location.replace(url);
  else deps.go(url);
}
