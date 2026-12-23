/**
 * FB-72 S2b: pure logic of the composer's model and effort chip and of the conversation's
 * setting-change item: what the chip shows per session and capability, which commands a pick
 * becomes, and the item's Ukrainian text.
 */
import type {
  ConversationItem,
  ConversationOutline,
  ConversationOutlineEntry,
  ConversationSettingChange,
  EffortLevel,
  ProjectModel,
  ProjectModels,
  Session,
} from "@agent-hub/contract";
import { ApiError } from "../api/client.ts";
import { steerReasonText } from "../command-text.ts";
import { t } from "../i18n/uk.ts";
import { LEGACY_PROVIDER, providerText, type WebProvider } from "../providers/capabilities.ts";
import {
  chosenModel,
  defaultEffortOf,
  effortWord,
  effortWordLower,
  isAlias,
  levelsOf,
  type PickerValue,
} from "./model-effort-picker-model.ts";
import { modeChangeText } from "./permission-mode-model.ts";

/** A models list that offers nothing; the picker needs one while the real one loads. */
export const EMPTY_MODELS: ProjectModels = {
  source: "none",
  fetchedAt: null,
  models: [],
  defaultEffort: null,
};

const EFFORT_LEVELS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

export function isEffortLevel(value: string | null): value is EffortLevel {
  return value !== null && EFFORT_LEVELS.includes(value);
}

/** The list entry a model id from the transcript or the host means: exact, else by alias. */
export function matchModel(models: ProjectModels, id: string): ProjectModel | undefined {
  const exact = models.models.find((m) => m.value === id);
  if (exact) return exact;
  const parts = id.replace(/\[[^\]]*\]$/, "").split("-");
  const bare = (m: ProjectModel) => m.value.replace(/\[[^\]]*\]$/, "");
  return models.models.find((m) => isAlias(m) && parts.includes(bare(m)));
}

/** The picker value of a model id: "" for the project's default model, else the list value. */
export function modelValueOf(models: ProjectModels, id: string | null): string {
  if (id === null) return "";
  const found = matchModel(models, id);
  if (found) return found.isDefault ? "" : found.value;
  return id;
}

/** The version in a model id: "claude-opus-4-1-20250805" is "4.1" (the date is not part of it). */
function idVersion(id: string): string {
  return (id.replace(/\[[^\]]*\]$/, "").match(/(?<!\d)\d{1,2}(?!\d)/g) ?? []).join(".");
}

/**
 * The list's name of a model id. An alias row names one version only, so it is not taken for an
 * id of another one: "claude-opus-4-1" is not "Opus 5.5". "1M" in a name is no version.
 */
function listedName(models: ProjectModels, id: string): string | undefined {
  const found = matchModel(models, id);
  if (!found || found.value === id) return found?.displayName;
  const asked = idVersion(id);
  const named = found.displayName.match(/(?<![\w.])\d{1,2}(?:\.\d{1,2})?(?![\w.])/)?.[0];
  return asked && named && asked !== named ? undefined : found.displayName;
}

/** The model's name for people: the list's display name, else the id as it is. */
export function modelName(models: ProjectModels, id: string | null): string {
  if (id === null) return t("setting.unknown");
  return listedName(models, id) ?? id;
}

/** What the session runs with, as the picker's value ("" = nothing chosen). */
export function pickerValueOf(
  session: Pick<Session, "model" | "effort" | "effortSource">,
  models: ProjectModels,
): PickerValue {
  const model = modelValueOf(models, session.model?.value ?? null);
  const effort =
    session.effortSource === "chosen" && session.effort !== null && session.effort !== undefined
      ? session.effort
      : "";
  return { model, effort };
}

/** How the chip behaves for a session. */
export type ChipMode = "full" | "model" | "readonly" | "hidden";

export interface ChipSteer {
  message: boolean;
  continue: boolean;
  model?: boolean | undefined;
  effort?: boolean | undefined;
}

/**
 * `full`: both groups switch (hosted live session, or a resting one: the choice rides the
 * continue); `model`: the model switches and the effort group is a read-only line (PhpStorm with
 * `set_model`); `readonly`: shows the model only; `hidden`: nothing to show.
 */
export function chipMode(steer: ChipSteer, canContinue: boolean, modelKnown: boolean): ChipMode {
  if (!steer.message && steer.continue && canContinue) return "full";
  const model = steer.model === true;
  const effort = steer.effort === true;
  if (model && effort) return "full";
  if (model) return "model";
  return modelKnown ? "readonly" : "hidden";
}

/** Why a read-only chip cannot switch, from `steer.settingsReason`. */
export function settingsReasonText(
  reason: string | null | undefined,
  provider: WebProvider = LEGACY_PROVIDER,
): string {
  if (reason === null || reason === undefined) return t("chip.reason.other");
  // FB-83 R5: another computer's own reasons are worded as for its controls.
  if (reason.startsWith("machine_")) {
    return steerReasonText(reason, provider) ?? t("chip.reason.other");
  }
  // `plugin_no_effort` reads like `plugin_no_set_model`: both mean the IDE plugin holds the setting.
  const code = reason === "plugin_no_effort" ? "plugin_no_set_model" : reason;
  return providerText(provider, `settings_reason.${code}`) ?? t("chip.reason.other");
}

/** What a pick changes: the `sessions.setModel` fields, with null = back to the default. */
export function switchOf(
  before: PickerValue,
  after: PickerValue,
): { model?: string | null; effort?: EffortLevel | null } | null {
  const change: { model?: string | null; effort?: EffortLevel | null } = {};
  if (after.model !== before.model) change.model = after.model === "" ? null : after.model;
  if (after.effort !== before.effort) change.effort = after.effort === "" ? null : after.effort;
  return Object.keys(change).length === 0 ? null : change;
}

/** What a pick in a resting session's chip adds to `sessions.continue` (null = defaults). */
export function continueChoice(
  value: PickerValue | null,
): { model?: string; effort?: EffortLevel } | null {
  if (value === null) return null;
  const choice: { model?: string; effort?: EffortLevel } = {};
  if (value.model !== "") choice.model = value.model;
  if (value.effort !== "") choice.effort = value.effort;
  return Object.keys(choice).length === 0 ? null : choice;
}

export interface ChipView {
  name: string;
  /** Lower-case effort word, null when the effort is not known. */
  effort: string | null;
  /** The level the glyph fills, over `levels`; null = no glyph. */
  glyph: { levels: EffortLevel[]; level: EffortLevel | "" } | null;
  /** Nothing chosen: muted text and the project-default tooltip. */
  muted: boolean;
  /** "Opus 5.5 · високе". */
  text: string;
  /** What the project defaults are, for the tooltip of a muted chip. */
  defaultsText: string | null;
}

/**
 * The chip's content. `value` is what is chosen (or pending); `session` supplies the live model
 * and the effort the hub knows when nothing is pending.
 */
export function chipView(
  models: ProjectModels,
  value: PickerValue,
  session: Pick<Session, "model" | "effort">,
  pending: boolean,
  listReady = true,
): ChipView {
  const levels = levelsOf(models, value.model);
  const live = pending ? null : session.model;
  // FB-103: the session's own name may be the bare id until its provider has listed the folder.
  const name = live
    ? (listedName(models, live.value) ?? live.displayName)
    : (chosenModel(models, value.model)?.displayName ?? "");
  const level: EffortLevel | null =
    value.effort !== ""
      ? value.effort
      : ((pending ? null : session.effort) ?? defaultEffortOf(models, value.model));
  const effort = level === null ? null : effortWordLower(level);
  // Until the list arrives the project's default model is not known: only the effort tells.
  const muted = (listReady ? value.model === "" : true) && value.effort === "";
  const def = models.models.find((m) => m.isDefault);
  const defaultsText = def
    ? [def.displayName, models.defaultEffort ? effortWordLower(models.defaultEffort) : null]
        .filter((part) => part !== null)
        .join(" · ")
    : null;
  return {
    name: name || t("picker.defaultRowBare"),
    effort,
    glyph: level !== null && levels.includes(level) ? { levels, level } : null,
    muted,
    text: effort ? `${name} · ${effort}` : name,
    defaultsText,
  };
}

/** The chip's accessible name: "Модель і зусилля: Opus 5.5, високе, типово для проєкту". */
export function chipAriaName(view: ChipView, readOnly: boolean): string {
  return t("picker.nameOf", {
    value: [
      view.name,
      view.effort,
      view.muted ? t("picker.projectDefault") : null,
      readOnly ? t("picker.readOnly") : null,
    ]
      .filter((part) => part !== null && part !== "")
      .join(", "),
  });
}

/** The words of a setting-change item's two ends. */
export interface SettingNames {
  /** Display name of a model id. */
  model: (id: string | null) => string;
  /** The project's default effort, for "типове (Високе)". */
  defaultEffort: EffortLevel | null;
}

export const PLAIN_NAMES: SettingNames = {
  model: (id) => id ?? t("setting.unknown"),
  defaultEffort: null,
};

export function settingNamesOf(models: ProjectModels | null): SettingNames {
  if (models === null) return PLAIN_NAMES;
  return { model: (id) => modelName(models, id), defaultEffort: models.defaultEffort };
}

/** One end of a change item: the value, and for the default effort its level as a note. */
export interface SettingEnd {
  /** "Високе", "Opus 5.5", or "Типове" for the default effort. */
  value: string;
  /** The default's level ("Високе") shown quieter after it; null otherwise. */
  note: string | null;
}

function effortEnd(value: string | null, names: SettingNames): SettingEnd {
  if (value === null) {
    return {
      value: t("setting.defaultEffort"),
      note: names.defaultEffort ? effortWord(names.defaultEffort) : null,
    };
  }
  return { value: isEffortLevel(value) ? effortWord(value) : value, note: null };
}

/** The ends of the item in parts, for the rendered item (the note is styled apart). */
export function settingEndParts(
  setting: ConversationSettingChange,
  names: SettingNames,
): { from: SettingEnd; to: SettingEnd } {
  if (setting.axis === "model") {
    return {
      from: { value: names.model(setting.from), note: null },
      to: { value: names.model(setting.to), note: null },
    };
  }
  // `from: null` of an effort switch means it was the default before.
  return { from: effortEnd(setting.from, names), to: effortEnd(setting.to, names) };
}

/** An end as one string: "Високе", or "Типове (Високе)" for the default effort. */
export function settingEndText(end: SettingEnd): string {
  return end.note === null
    ? end.value
    : t("setting.withNote", { value: end.value, note: end.note });
}

/** The ends of the item: the model's name or the effort's Ukrainian word, `null` = default. */
export function settingEnds(
  setting: ConversationSettingChange,
  names: SettingNames,
): { from: string; to: string } {
  const { from, to } = settingEndParts(setting, names);
  return { from: settingEndText(from), to: settingEndText(to) };
}

/** "Модель змінено: Opus 5.5 → Sonnet 5.5", also the text conversation search matches. */
export function settingChangeText(setting: ConversationSettingChange, names: SettingNames): string {
  const { from, to } = settingEnds(setting, names);
  return `${settingLabel(setting)} ${from} → ${to}`;
}

/** The item's lead words: "Модель змінено:" or "Зусилля змінено:". */
export function settingLabel(setting: ConversationSettingChange): string {
  return setting.axis === "model" ? t("setting.model.label") : t("setting.effort.label");
}

/** Held `setting_change` items as outline entries (↑↓ stops and search), with their text. */
export function settingOutlineEntries(
  items: readonly ConversationItem[],
  names: SettingNames,
  query: string | null,
  /** FB-110: the words of a permission mode. */
  mode: (name: string) => string = (name) => name,
): ConversationOutlineEntry[] {
  const needle = query?.trim().toLowerCase() ?? null;
  const found: ConversationOutlineEntry[] = [];
  for (const item of items) {
    if (item.kind !== "setting_change" || item.agentId !== null) continue;
    const text = item.setting
      ? settingChangeText(item.setting, names)
      : item.permissionChange
        ? modeChangeText(item.permissionChange, mode)
        : null;
    if (text === null) continue;
    if (needle !== null && !text.toLowerCase().includes(needle)) continue;
    found.push({ itemId: item.itemId, kind: "user_text", at: item.at, text });
  }
  return found;
}

/**
 * Puts the entries of `extra` among the outline's by time: ascending for the user-message list
 * (`query` null), newest first for search results. Entries without a time keep their place.
 */
export function mergeOutline(
  outline: ConversationOutline,
  extra: readonly ConversationOutlineEntry[],
  query: string | null,
): ConversationOutline {
  if (extra.length === 0) return outline;
  const entries = [...outline.entries];
  const ordered = query === null ? [...extra] : [...extra].reverse();
  for (const entry of ordered) {
    if (entry.at === null) continue;
    const at = entry.at;
    const index = entries.findIndex((other) =>
      other.at === null ? false : query === null ? other.at > at : other.at < at,
    );
    entries.splice(index < 0 ? entries.length : index, 0, entry);
  }
  return { ...outline, entries };
}

/** The screen-reader sentence: "Модель змінено з Opus 5.5 на Sonnet 5.5". */
export function settingChangeAria(setting: ConversationSettingChange, names: SettingNames): string {
  const ends = settingEnds(setting, names);
  return setting.axis === "model" ? t("setting.modelAria", ends) : t("setting.effortAria", ends);
}

/** What a failed switch says under the composer: "Не вдалося змінити модель (code)". */
export function switchFailureText(error: unknown): string {
  const code = error instanceof ApiError ? error.code : "network";
  return t("chip.failed", { code });
}

export type SwitchOutcome<S> = { ok: true; session: S } | { ok: false; message: string };

/** Sends one switch; a refusal or a network error becomes the message and changes nothing else. */
export async function performSwitch<S>(
  send: (change: { model?: string | null; effort?: EffortLevel | null }) => Promise<{ session: S }>,
  change: { model?: string | null; effort?: EffortLevel | null },
): Promise<SwitchOutcome<S>> {
  try {
    return { ok: true, session: (await send(change)).session };
  } catch (failure) {
    return { ok: false, message: switchFailureText(failure) };
  }
}
