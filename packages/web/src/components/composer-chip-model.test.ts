import type {
  ConversationItem,
  ConversationOutline,
  ProjectModels,
  Session,
} from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client.ts";
import {
  chipAriaName,
  chipMode,
  chipView,
  continueChoice,
  mergeOutline,
  modelName,
  modelValueOf,
  performSwitch,
  pickerValueOf,
  settingChangeAria,
  settingChangeText,
  settingNamesOf,
  settingOutlineEntries,
  settingsReasonText,
  switchOf,
} from "./composer-chip-model.ts";

const MODELS: ProjectModels = {
  source: "listing",
  fetchedAt: "2026-12-15T10:00:00.000Z",
  defaultEffort: "high",
  models: [
    {
      value: "opus",
      displayName: "Opus 5.5",
      isDefault: true,
      effortLevels: ["low", "medium", "high"],
    },
    { value: "sonnet", displayName: "Sonnet 5.5", isDefault: false, effortLevels: ["low", "high"] },
    { value: "haiku", displayName: "Haiku 5.5", isDefault: false, effortLevels: [] },
  ],
};
const NAMES = settingNamesOf(MODELS);

const steer = (extra: Record<string, unknown> = {}) =>
  ({ message: true, continue: false, ...extra }) as Parameters<typeof chipMode>[0];

describe("chipMode", () => {
  it("is full for a hosted live session and for a resting one that can continue", () => {
    expect(chipMode(steer({ model: true, effort: true }), false, true)).toBe("full");
    expect(chipMode(steer({ message: false, continue: true }), true, false)).toBe("full");
  });

  it("is model-only when only the model switches (PhpStorm with set_model)", () => {
    expect(chipMode(steer({ model: true, effort: false }), false, true)).toBe("model");
  });

  it("is read-only when nothing switches and the model is known, else hidden", () => {
    expect(chipMode(steer({ model: false, effort: false }), false, true)).toBe("readonly");
    expect(chipMode(steer(), false, true)).toBe("readonly");
    expect(chipMode(steer({ model: false, effort: false }), false, false)).toBe("hidden");
  });

  it("does not offer a continue the composer cannot send", () => {
    expect(chipMode(steer({ message: false, continue: true }), false, true)).toBe("readonly");
  });
});

describe("settingsReasonText", () => {
  it("names PhpStorm, the terminal, or the generic reason", () => {
    expect(settingsReasonText("plugin_no_set_model")).toBe("Модель цієї сесії змінюють у PhpStorm");
    expect(settingsReasonText("terminal_session")).toBe("Модель цієї сесії змінюють у терміналі");
    expect(settingsReasonText("watch_only")).toBe("Цей агент не дозволяє змінювати модель");
    expect(settingsReasonText(null)).toBe("Цей агент не дозволяє змінювати модель");
  });
});

describe("model matching", () => {
  it("maps ids to list entries and the default entry to the empty value", () => {
    expect(modelValueOf(MODELS, "claude-opus-5-5-20261201")).toBe("");
    expect(modelValueOf(MODELS, "claude-sonnet-5-5")).toBe("sonnet");
    expect(modelValueOf(MODELS, "sonnet")).toBe("sonnet");
    expect(modelValueOf(MODELS, "mystery-1")).toBe("mystery-1");
    expect(modelName(MODELS, "claude-sonnet-5-5")).toBe("Sonnet 5.5");
    expect(modelName(MODELS, "mystery-1")).toBe("mystery-1");
  });

  it("reads the picker value of a session: the effort only when the user chose it", () => {
    const model = { value: "claude-sonnet-5-5", displayName: "Sonnet 5.5" };
    expect(pickerValueOf({ model, effort: "low", effortSource: "chosen" }, MODELS)).toEqual({
      model: "sonnet",
      effort: "low",
    });
    expect(pickerValueOf({ model, effort: "high", effortSource: "default" }, MODELS)).toEqual({
      model: "sonnet",
      effort: "",
    });
    expect(pickerValueOf({ model: null }, MODELS)).toEqual({ model: "", effort: "" });
  });
});

describe("commands of a pick", () => {
  it("sends only what changed, null for the default", () => {
    const before = { model: "", effort: "" } as const;
    expect(switchOf(before, { model: "sonnet", effort: "" })).toEqual({ model: "sonnet" });
    expect(switchOf(before, { model: "", effort: "low" })).toEqual({ effort: "low" });
    expect(switchOf({ model: "sonnet", effort: "low" }, { model: "", effort: "" })).toEqual({
      model: null,
      effort: null,
    });
    expect(switchOf(before, before)).toBeNull();
  });

  it("carries a resting session's choice only where it chose something", () => {
    expect(continueChoice(null)).toBeNull();
    expect(continueChoice({ model: "", effort: "" })).toBeNull();
    expect(continueChoice({ model: "sonnet", effort: "medium" })).toEqual({
      model: "sonnet",
      effort: "medium",
    });
  });
});

describe("chipView", () => {
  const session = {
    model: { value: "claude-opus-5-5", displayName: "Opus 5.5" },
    effort: "high" as const,
  };

  it("is muted with the project's defaults while nothing is chosen", () => {
    const view = chipView(MODELS, { model: "", effort: "" }, session, false);
    expect(view.muted).toBe(true);
    expect(view.text).toBe("Opus 5.5 · високе");
    expect(view.defaultsText).toBe("Opus 5.5 · високе");
    expect(chipAriaName(view, false)).toBe(
      "Модель і зусилля: Opus 5.5, високе, типово для проєкту",
    );
  });

  it("shows a chosen value in full and a pending one from the picker, not the roster", () => {
    const chosen = chipView(
      MODELS,
      { model: "sonnet", effort: "low" },
      { model: { value: "sonnet", displayName: "Sonnet 5.5" }, effort: "low" },
      false,
    );
    expect(chosen.muted).toBe(false);
    expect(chosen.text).toBe("Sonnet 5.5 · низьке");
    const pending = chipView(MODELS, { model: "sonnet", effort: "" }, session, true);
    expect(pending.name).toBe("Sonnet 5.5");
    expect(pending.effort).toBeNull();
  });

  it("shows only the model when the effort is unknown, and says read-only", () => {
    const view = chipView(EMPTY(), { model: "", effort: "" }, { model: session.model }, false);
    expect(view.effort).toBeNull();
    expect(view.glyph).toBeNull();
    expect(chipAriaName(view, true)).toContain("лише перегляд");
  });
});

function EMPTY(): ProjectModels {
  return { source: "none", fetchedAt: null, models: [], defaultEffort: null };
}

describe("setting-change text", () => {
  const model = { axis: "model", from: "claude-opus-5-5", to: "claude-sonnet-5-5", source: "hub" };
  const effort = { axis: "effort", from: "high", to: "low", source: "hub" };

  it("words a model switch and an effort switch in Ukrainian", () => {
    expect(settingChangeText(model as never, NAMES)).toBe("Модель змінено: Opus 5.5 → Sonnet 5.5");
    expect(settingChangeText(effort as never, NAMES)).toBe("Зусилля змінено: Високе → Низьке");
    expect(settingChangeAria(model as never, NAMES)).toBe(
      "Модель змінено з Opus 5.5 на Sonnet 5.5",
    );
  });

  it("says the default when an effort returns to it, with the level when known", () => {
    const back = { axis: "effort", from: "low", to: null, source: "hub" };
    expect(settingChangeText(back as never, NAMES)).toBe(
      "Зусилля змінено: Низьке → Типове (Високе)",
    );
    expect(settingChangeText(back as never, settingNamesOf(null))).toBe(
      "Зусилля змінено: Низьке → Типове",
    );
  });

  it("falls back to the raw id without a list", () => {
    expect(settingChangeText(model as never, settingNamesOf(null))).toBe(
      "Модель змінено: claude-opus-5-5 → claude-sonnet-5-5",
    );
  });
});

function setting(id: string, at: string, axis: "model" | "effort", to: string): ConversationItem {
  return {
    itemId: id,
    kind: "setting_change",
    at,
    agentId: null,
    parentToolUseId: null,
    cut: false,
    setting: { axis, from: null, to, source: "hub" },
  };
}

describe("outline of setting changes (↑↓ stops and search)", () => {
  const items = [
    setting("s1", "2026-12-15T10:02:00.000Z", "model", "claude-sonnet-5-5"),
    setting("s2", "2026-12-15T10:04:00.000Z", "effort", "low"),
  ];
  const outline: ConversationOutline = {
    sessionId: "x",
    more: false,
    entries: [
      { itemId: "u1", kind: "user_text", at: "2026-12-15T10:01:00.000Z", text: "one" },
      { itemId: "u2", kind: "user_text", at: "2026-12-15T10:03:00.000Z", text: "two" },
      { itemId: "u3", kind: "user_text", at: "2026-12-15T10:05:00.000Z", text: "three" },
    ],
  };

  it("places them among the user messages by time", () => {
    const merged = mergeOutline(outline, settingOutlineEntries(items, NAMES, null), null);
    expect(merged.entries.map((e) => e.itemId)).toEqual(["u1", "s1", "u2", "s2", "u3"]);
  });

  it("matches search on the item's text, newest first", () => {
    const hits = settingOutlineEntries(items, NAMES, "змінено");
    expect(hits).toHaveLength(2);
    expect(settingOutlineEntries(items, NAMES, "sonnet").map((e) => e.itemId)).toEqual(["s1"]);
    const results: ConversationOutline = { ...outline, entries: [...outline.entries].reverse() };
    expect(mergeOutline(results, hits, "змінено").entries.map((e) => e.itemId)).toEqual([
      "u3",
      "s2",
      "u2",
      "s1",
      "u1",
    ]);
  });
});

describe("performSwitch", () => {
  it("returns the applied session", async () => {
    const out = await performSwitch(async () => ({ session: { ok: 1 } as unknown as Session }), {
      model: "sonnet",
    });
    expect(out.ok).toBe(true);
  });

  it("turns a refusal into the message with the core's code and no session", async () => {
    const out = await performSwitch(
      async () => {
        throw new ApiError(502, "host_unreachable", "x");
      },
      { effort: "low" },
    );
    expect(out).toEqual({ ok: false, message: "Не вдалося змінити модель (host_unreachable)" });
  });

  it("names a network failure", async () => {
    const out = await performSwitch(
      async () => {
        throw new Error("down");
      },
      { effort: "low" },
    );
    expect(out).toEqual({ ok: false, message: "Не вдалося змінити модель (network)" });
  });
});

// FB-103: a resting session after a core restart carries the id as its name.
describe("the session model's name", () => {
  const cold = (id: string) => ({ model: { value: id, displayName: id }, effort: null });
  const view = (id: string, models = MODELS, listReady = true) =>
    chipView(models, { model: "", effort: "" }, cold(id), false, listReady).name;

  it("comes from the list once it is loaded", () => {
    expect(view("claude-opus-5-5")).toBe("Opus 5.5");
    expect(view("claude-sonnet-5-5-20261201")).toBe("Sonnet 5.5");
    expect(view("claude-opus-5-5[1m]")).toBe("Opus 5.5");
  });

  it("stays as the session has it while the list loads or after it failed", () => {
    const empty: ProjectModels = { ...MODELS, source: "none", models: [] };
    expect(view("claude-opus-5-5", empty, false)).toBe("claude-opus-5-5");
    const known = { model: { value: "claude-opus-5-5", displayName: "Opus 5.5" }, effort: null };
    expect(chipView(empty, { model: "", effort: "" }, known, false, false).name).toBe("Opus 5.5");
  });

  it("keeps an id the list does not know, another version of an alias included", () => {
    expect(view("mystery-1")).toBe("mystery-1");
    expect(view("claude-opus-4-1-20250805")).toBe("claude-opus-4-1-20250805");
    expect(modelName(MODELS, "claude-opus-4-1")).toBe("claude-opus-4-1");
  });

  it("does not read a context size in a name as a version", () => {
    const long: ProjectModels = {
      ...MODELS,
      models: [
        { value: "opus", displayName: "Opus (1M context)", isDefault: true, effortLevels: [] },
      ],
    };
    expect(view("claude-opus-5-5", long)).toBe("Opus (1M context)");
  });
});
