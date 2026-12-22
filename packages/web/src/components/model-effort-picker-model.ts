/** Pure state and keyboard logic of the model and effort picker (FB-72 S1). */
import type { EffortLevel, ProjectModel, ProjectModels } from "@agent-hub/contract";
import { type PlainKey, t } from "../i18n/uk.ts";

/** The effort scale, lowest first; bar heights and fills follow this order. */
export const EFFORT_SCALE: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

const EFFORT_KEY: Record<EffortLevel, PlainKey> = {
  low: "picker.effort.low",
  medium: "picker.effort.medium",
  high: "picker.effort.high",
  xhigh: "picker.effort.xhigh",
  max: "picker.effort.max",
};

/** The level in full Ukrainian words (the code value goes in the tooltip). */
export function effortWord(level: EffortLevel): string {
  // A level a newer core added is shown as it was sent.
  return Object.hasOwn(EFFORT_KEY, level) ? t(EFFORT_KEY[level]) : level;
}

/** The same word in lower case, for the trigger's "Opus 5.5 · високе". */
export function effortWordLower(level: EffortLevel): string {
  return effortWord(level).toLowerCase();
}

/** The model the selection means: the picked one, else the project's default (may be absent). */
export function chosenModel(models: ProjectModels, value: string): ProjectModel | undefined {
  return value === ""
    ? models.models.find((m) => m.isDefault)
    : models.models.find((m) => m.value === value);
}

/** Effort levels the selection offers, in scale order; empty = the model has none. */
export function levelsOf(models: ProjectModels, model: string): EffortLevel[] {
  const listed = chosenModel(models, model)?.effortLevels ?? [];
  return EFFORT_SCALE.filter((level) => listed.includes(level));
}

/** Claude Code's default effort is known only for the project's default model. */
export function defaultEffortOf(models: ProjectModels, model: string): EffortLevel | null {
  return model === "" ? models.defaultEffort : null;
}

/** An alias ("opus", "sonnet[1m]") has no digit and no hyphen; a full id ("claude-opus-4-5") has. */
export function isAlias(model: ProjectModel): boolean {
  return !/[-\d]/.test(model.value.replace(/\[[^\]]*\]$/, ""));
}

/** The model rows after the default row: the project's default model folds into that row. */
export function pickableModels(models: ProjectModels): ProjectModel[] {
  return models.models.filter((m) => !m.isDefault);
}

/** Rows shown at once, and those behind "Показати інші версії"; the chosen row is never hidden. */
export function foldModels(
  models: ProjectModels,
  selected: string,
): { shown: ProjectModel[]; hidden: ProjectModel[] } {
  const all = pickableModels(models);
  const shown = all.filter((m) => isAlias(m) || m.value === selected);
  return { shown, hidden: all.filter((m) => !shown.includes(m)) };
}

export interface PickerValue {
  /** "" = the project's default model. */
  model: string;
  /** "" = Claude Code's default effort. */
  effort: EffortLevel | "";
}

/** Choosing a model keeps the effort if the new model lists it, else resets it to the default. */
export function applyModel(
  models: ProjectModels,
  current: PickerValue,
  model: string,
): { value: PickerValue; reset: boolean } {
  const keep = current.effort === "" || levelsOf(models, model).includes(current.effort);
  return {
    value: { model, effort: keep ? current.effort : "" },
    reset: !keep,
  };
}

/** The trigger's text: "Opus 5.5 · високе" and a muted second line while defaults are in play. */
export function triggerText(
  models: ProjectModels,
  value: PickerValue,
): { primary: string; secondary: string | null } {
  const name = chosenModel(models, value.model)?.displayName ?? value.model;
  const effort = value.effort || defaultEffortOf(models, value.model) || null;
  const levels = levelsOf(models, value.model);
  const word = effort && levels.includes(effort) ? effortWordLower(effort) : null;
  const primary = name ? (word ? `${name} · ${word}` : name) : t("picker.defaultRowBare");
  let secondary: string | null = null;
  if (value.model === "") secondary = t("picker.projectDefault");
  else if (value.effort === "" && levels.length > 0) secondary = t("picker.effortDefault");
  return { primary, secondary };
}

/** Where a key moves in a radio group of `count` items: Home/End jump, arrows wrap; else null. */
export function stepRadio(
  key: string,
  index: number,
  count: number,
  axis: "vertical" | "horizontal",
): number | null {
  if (count === 0) return null;
  const next = axis === "vertical" ? "ArrowDown" : "ArrowRight";
  const prev = axis === "vertical" ? "ArrowUp" : "ArrowLeft";
  if (key === next) return (index + 1) % count;
  if (key === prev) return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** The effort group's options: "Типово" first, then the offered levels. */
export function effortOptions(levels: readonly EffortLevel[]): Array<EffortLevel | ""> {
  return ["", ...levels];
}

/** Bars filled for a choice: those up to and including the selected level (none for default). */
export function filledBars(levels: readonly EffortLevel[], effort: EffortLevel | ""): number {
  return effort === "" ? 0 : levels.indexOf(effort) + 1;
}

/** Bar height in px: the level's place on the full scale (10, 14, 18, 22, 26). */
export function barHeight(level: EffortLevel): number {
  return 10 + EFFORT_SCALE.indexOf(level) * 4;
}

/** A bar of the small 12 px effort glyph (chip, change item): 4, 6, 8, 10, 12 px, a rising ladder. */
export function glyphBarHeight(level: EffortLevel): number {
  return 4 + EFFORT_SCALE.indexOf(level) * 2;
}

/** What the popover's key does at the top level: close on Esc. */
export function isCloseKey(key: string): boolean {
  return key === "Escape";
}

/** What a key does on the closed trigger: open (Enter, Space, ↓ — Enter/Space come as clicks). */
export function opensPicker(key: string): boolean {
  return key === "ArrowDown";
}
