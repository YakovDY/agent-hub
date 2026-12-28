/**
 * FB-116 (AD-130): the linked computers that have a page, kept on this device, so that the page
 * can offer them when its own core does not answer. Cleared when this device is signed out.
 */
import { hubPageOrigin, type Machine } from "@agent-hub/contract";

export const REMEMBERED_KEY = "agent-hub.computers";

export interface RememberedComputer {
  coreId: string;
  label: string;
  pageOrigin: string;
}

type Storage_ = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function browserStorage(): Storage_ | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readRemembered(storage: Storage_ | null = browserStorage()): RememberedComputer[] {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(REMEMBERED_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry) => {
      const { coreId, label, pageOrigin } = (entry ?? {}) as Record<string, unknown>;
      const origin = hubPageOrigin(pageOrigin);
      return typeof coreId === "string" && typeof label === "string" && origin !== null
        ? [{ coreId, label: label.slice(0, 64), pageOrigin: origin }]
        : [];
    });
  } catch {
    return [];
  }
}

export function forgetComputers(storage: Storage_ | null = browserStorage()): void {
  try {
    storage?.removeItem(REMEMBERED_KEY);
  } catch {
    // Blocked site data: nothing was kept.
  }
}

/**
 * The list as the core has it now. A computer whose link is down may not say its address (after a
 * restart of this core): the one known before stays.
 */
export function rememberComputers(
  machines: readonly Machine[],
  storage: Storage_ | null = browserStorage(),
): void {
  const before = new Map(readRemembered(storage).map((one) => [one.coreId, one.pageOrigin]));
  const next = machines.flatMap(({ coreId, label, link, pageOrigin }) => {
    if (coreId === undefined) return [];
    const origin =
      hubPageOrigin(pageOrigin) ?? (link === "online" ? null : (before.get(coreId) ?? null));
    return origin === null ? [] : [{ coreId, label, pageOrigin: origin }];
  });
  if (next.length === 0) {
    forgetComputers(storage);
    return;
  }
  try {
    storage?.setItem(REMEMBERED_KEY, JSON.stringify(next));
  } catch {
    // Blocked site data: the offline panel has nothing to offer.
  }
}
