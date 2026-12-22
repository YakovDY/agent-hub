import type { FolderListing, FolderStatus } from "@agent-hub/contract";
import { ApiError, NetworkError } from "../api/client.ts";
import { type PlainKey, t } from "../i18n/uk.ts";

/** FB-97: the folder browser's state as pure steps, so the rules need no DOM. */
export type BrowserFailure =
  | "unreadable"
  | "missing"
  | "oldCore"
  | "network"
  | "generic"
  // FB-104: browsing another computer.
  | "noRight"
  | "away"
  | "outdated";

export interface BrowserState {
  /** The last folder shown; stays visible (dimmed) while the next one loads. */
  listing: FolderListing | null;
  loading: boolean;
  failure: BrowserFailure | null;
  hidden: boolean;
  /** The newest request; an answer for any other one is dropped. */
  latest: number;
}

export const BROWSER_START: BrowserState = {
  listing: null,
  loading: false,
  failure: null,
  hidden: false,
  latest: 0,
};

export type BrowserAction =
  | { type: "request"; id: number }
  | { type: "loaded"; id: number; listing: FolderListing }
  | { type: "failed"; id: number; failure: BrowserFailure }
  | { type: "hidden"; hidden: boolean };

export function browserReducer(state: BrowserState, action: BrowserAction): BrowserState {
  switch (action.type) {
    case "request":
      return { ...state, loading: true, failure: null, latest: action.id };
    case "loaded":
      if (action.id !== state.latest) return state;
      return { ...state, listing: action.listing, loading: false, failure: null };
    case "failed":
      if (action.id !== state.latest) return state;
      return { ...state, loading: false, failure: action.failure };
    case "hidden":
      return { ...state, hidden: action.hidden };
  }
}

/** A 404 that is not the core's own path code means the core has no such route (an old core). */
export function classifyFailure(error: unknown): BrowserFailure {
  if (error instanceof NetworkError) return "network";
  if (error instanceof ApiError) {
    if (error.code === "right_missing") return "noRight";
    if (error.code === "machine_unreachable") return "away";
    if (error.code === "machine_outdated") return "outdated";
    if (error.code === "machine_not_found" || error.code === "hub_outdated") return "generic";
    if (error.code === "path_not_readable") return "unreadable";
    if (
      error.code === "path_not_found" ||
      error.code === "path_not_directory" ||
      error.code === "bad_request"
    ) {
      return "missing";
    }
    if (error.status === 404) return "oldCore";
  }
  return "generic";
}

/** A failure that starting at a typed path may fall back from, to the home folder. */
export function canFallBackToHome(failure: BrowserFailure): boolean {
  return failure === "unreadable" || failure === "missing";
}

export const FAILURE_TEXT: Record<BrowserFailure, PlainKey> = {
  unreadable: "folders.unreadable",
  missing: "folders.missing",
  oldCore: "folders.oldCore",
  network: "errors.networkDown",
  generic: "errors.generic",
  noRight: "errors.project.right_missing",
  away: "errors.project.machine_unreachable",
  outdated: "errors.project.machine_outdated",
};

/** The quiet word at a folder that cannot be a project; none for an `ok` folder. */
export function statusWord(
  status: FolderStatus,
  projectName?: string,
  folderName?: string,
): string | null {
  switch (status) {
    case "ok":
      return null;
    case "project":
      return projectName && projectName !== folderName
        ? t("folders.projectNamed", { name: projectName })
        : t("folders.status.project");
    case "home":
      return t("folders.status.home");
    case "root":
      return t("folders.status.root");
    case "inside_project":
      return t("folders.status.inside_project");
    case "contains_project":
      return t("folders.status.contains_project");
    default:
      // A status a newer core added: the folder cannot be chosen (`canChoose`).
      return t("folders.status.other");
  }
}

/** "Вибрати цю теку" works only on a folder that could be registered (not the drives list). */
export function canChoose(listing: FolderListing | null): boolean {
  return listing !== null && listing.path !== "" && listing.status === "ok";
}
