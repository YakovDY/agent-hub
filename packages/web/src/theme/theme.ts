/**
 * FB-43: the per-device interface theme (Ясна, Контрастна, Тепла) and colour mode (system, light,
 * dark), kept in `localStorage` like the FB-28 layout choice: a convenience, never state the hub
 * needs. The choice is applied as classes on `<html>`; `tokens.css` holds the colours. Pure
 * helpers; the browser's storage and document are passed in so tests can fake them.
 *
 * `public/theme-init.js` repeats the read and the class names as a tiny blocking script, so the
 * first paint is already themed; `theme.test.ts` keeps the two equal.
 */

export const THEME_IDS = ["clear", "contrast", "warm"] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export const MODES = ["system", "light", "dark"] as const;
export type Mode = (typeof MODES)[number];

export interface ThemeChoice {
  theme: ThemeId;
  mode: Mode;
}

export const DEFAULT_CHOICE: ThemeChoice = { theme: "clear", mode: "system" };

export const THEME_KEY = "agent-hub.theme";
export const MODE_KEY = "agent-hub.mode";

/** The part of `Storage` used here, so tests pass a fake that can throw. */
export type ThemeStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): ThemeStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function isThemeId(value: unknown): value is ThemeId {
  return (THEME_IDS as readonly unknown[]).includes(value);
}

export function isMode(value: unknown): value is Mode {
  return (MODES as readonly unknown[]).includes(value);
}

/** The stored choice; each half falls back to its default when missing, unknown or unreadable. */
export function readThemeChoice(storage: ThemeStorage | null = browserStorage()): ThemeChoice {
  try {
    const theme = storage?.getItem(THEME_KEY);
    const mode = storage?.getItem(MODE_KEY);
    return {
      theme: isThemeId(theme) ? theme : DEFAULT_CHOICE.theme,
      mode: isMode(mode) ? mode : DEFAULT_CHOICE.mode,
    };
  } catch {
    return DEFAULT_CHOICE;
  }
}

/** Stores the choice; a blocked storage only costs the memory of it. */
export function writeThemeChoice(
  choice: ThemeChoice,
  storage: ThemeStorage | null = browserStorage(),
): void {
  try {
    storage?.setItem(THEME_KEY, choice.theme);
    storage?.setItem(MODE_KEY, choice.mode);
  } catch {
    // Private window or blocked site data: the choice still applies for this page load.
  }
}

/** The classes for `<html>`: the theme, plus a forced mode unless it follows the system. */
export function themeClassName(choice: ThemeChoice): string {
  return choice.mode === "system"
    ? `theme-${choice.theme}`
    : `theme-${choice.theme} mode-${choice.mode}`;
}

/**
 * Applies the choice: sets the classes on `<html>`, then points `<meta name="theme-color">` at
 * the page colour the theme resolved to (the browser UI around a standalone app follows it).
 */
export function applyTheme(choice: ThemeChoice, doc: Document = document): void {
  // Only the theme and mode classes change; any other class on <html> stays.
  const root = doc.documentElement;
  const others = root.className.split(/\s+/).filter((c) => c !== "" && !/^(theme|mode)-/.test(c));
  root.className = [themeClassName(choice), ...others].join(" ");
  const meta = doc.querySelector('meta[name="theme-color"]');
  const body = doc.body;
  const view = doc.defaultView;
  if (!meta || !body || !view) return;
  // `--surface-0` is a `light-dark()` token; the body's computed background is its resolved colour.
  const colour = view.getComputedStyle(body).backgroundColor;
  if (colour !== "" && colour !== "rgba(0, 0, 0, 0)") meta.setAttribute("content", colour);
}
