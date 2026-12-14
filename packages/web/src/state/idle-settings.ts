/**
 * FB-50 helpers for the project idle and noise settings: the sweep duration choice (presets and
 * the custom days / hours / minutes), the client-side check of an ignored folder (the core
 * checks again), and the sidebar's asleep group.
 */
import {
  isIgnoredByAny,
  MAX_IGNORED_FOLDER_LENGTH,
  MAX_IGNORED_FOLDERS,
  type Session,
  SLEEP_SWEEP_MAX_MS,
  SLEEP_SWEEP_MIN_MS,
} from "@agent-hub/contract";
import type { PlainKey } from "../i18n/uk.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The preset choices, in the order they are shown; `custom` follows, then `never`. */
export const SWEEP_PRESETS = [
  { id: "2h", ms: 2 * HOUR },
  { id: "12h", ms: 12 * HOUR },
  { id: "24h", ms: 24 * HOUR },
] as const;

export type SweepChoice = "2h" | "12h" | "24h" | "never" | "custom";

/** Which choice a stored `sleepSweepMs` is: a preset, never (null), or custom. */
export function sweepChoiceOf(ms: number | null): SweepChoice {
  if (ms === null) return "never";
  return SWEEP_PRESETS.find((preset) => preset.ms === ms)?.id ?? "custom";
}

export interface DurationParts {
  days: number;
  hours: number;
  minutes: number;
}

/** A duration as whole days, hours and minutes (the remainder below a minute is dropped). */
export function partsOf(ms: number): DurationParts {
  const total = Math.floor(ms / MINUTE);
  return {
    days: Math.floor(total / (24 * 60)),
    hours: Math.floor((total % (24 * 60)) / 60),
    minutes: total % 60,
  };
}

/** Days, hours and minutes as milliseconds, clamped to the core's bounds (1 minute, 365 days). */
export function msOfParts(parts: DurationParts): number {
  const whole = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);
  const ms = whole(parts.days) * DAY + whole(parts.hours) * HOUR + whole(parts.minutes) * MINUTE;
  return Math.min(SLEEP_SWEEP_MAX_MS, Math.max(SLEEP_SWEEP_MIN_MS, ms));
}

/** What a number input holds as text: empty and junk read as 0. */
export function readCount(text: string): number {
  const n = Number.parseInt(text, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export const SWEEP_CHOICE_LABEL = {
  "2h": "idle.sweep.2h",
  "12h": "idle.sweep.12h",
  "24h": "idle.sweep.24h",
  never: "idle.sweep.never",
  custom: "idle.sweep.custom",
} as const satisfies Record<SweepChoice, PlainKey>;

export type FolderCheck =
  | { ok: true; folder: string }
  | {
      ok: false;
      reason: "empty" | "absolute" | "parent" | "duplicate" | "tooLong" | "limit";
    };

/**
 * The normalised ignored folder for `input` given the list so far, or why it is refused. The
 * rules are the core's (`normalizeIgnoredFolder`): relative, no `..`, `./` and repeated slashes
 * dropped, at most 32 entries of at most 256 characters, no duplicates.
 */
export function checkFolder(input: string, existing: readonly string[]): FolderCheck {
  const text = input.trim();
  if (text === "") return { ok: false, reason: "empty" };
  if (text.length > MAX_IGNORED_FOLDER_LENGTH) return { ok: false, reason: "tooLong" };
  if (text.startsWith("/") || text.startsWith("~") || /^[A-Za-z]:/.test(text)) {
    return { ok: false, reason: "absolute" };
  }
  const parts: string[] = [];
  for (const part of text.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return { ok: false, reason: "parent" };
    parts.push(part);
  }
  if (parts.length === 0) return { ok: false, reason: "empty" };
  const folder = parts.join("/");
  if (existing.includes(folder)) return { ok: false, reason: "duplicate" };
  if (existing.length >= MAX_IGNORED_FOLDERS) return { ok: false, reason: "limit" };
  return { ok: true, folder };
}

/**
 * The project's asleep sessions that the sidebar folds into "Сплячі (N)": not live and asleep,
 * but never one that still needs a look: an unseen update, an open request, or the session
 * whose conversation is open (`selectedId`).
 */
export function groupedAsleep(
  sessions: readonly Session[],
  groupAsleep: boolean,
  selectedId: string | null = null,
): { shown: Session[]; asleep: Session[] } {
  if (!groupAsleep) return { shown: [...sessions], asleep: [] };
  const shown: Session[] = [];
  const asleep: Session[] = [];
  for (const session of sessions) {
    const folds =
      !session.live &&
      session.state === "asleep" &&
      session.attentionCount === 0 &&
      (session.unseenTurnEndAt ?? null) === null &&
      session.sessionId !== selectedId;
    (folds ? asleep : shown).push(session);
  }
  return { shown, asleep };
}

const OPEN_KEY = "agent-hub.asleepGroupOpen.";

/** Whether this device left the project's asleep group open; closed when unreadable. */
export function readAsleepOpen(projectId: string): boolean {
  try {
    return globalThis.localStorage?.getItem(`${OPEN_KEY}${projectId}`) === "1";
  } catch {
    return false;
  }
}

/** Remembers the open state for this project on this device; a failure is ignored. */
export function writeAsleepOpen(projectId: string, open: boolean): void {
  try {
    if (open) globalThis.localStorage?.setItem(`${OPEN_KEY}${projectId}`, "1");
    else globalThis.localStorage?.removeItem(`${OPEN_KEY}${projectId}`);
  } catch {
    // Storage may be blocked (private window): the group simply starts closed next time.
  }
}

/**
 * FB-66: how many of the project's sessions the ignored-folder list (plus an optional entry
 * still being typed) would hide, by the core's matcher. Counts the sessions the roster holds, so
 * sessions the saved list already hides are not in it.
 */
export function countHidden(
  sessions: readonly Pick<Session, "projectId" | "relativeCwd">[],
  projectId: string,
  entries: readonly string[],
): number {
  if (entries.length === 0) return 0;
  return sessions.filter((s) => s.projectId === projectId && isIgnoredByAny(s.relativeCwd, entries))
    .length;
}
