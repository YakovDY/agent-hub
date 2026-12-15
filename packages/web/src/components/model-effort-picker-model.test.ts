import type { ProjectModels } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import {
  applyModel,
  barHeight,
  EFFORT_SCALE,
  effortOptions,
  effortWord,
  filledBars,
  foldModels,
  glyphBarHeight,
  isAlias,
  levelsOf,
  stepRadio,
  triggerText,
} from "./model-effort-picker-model.ts";

const MODELS: ProjectModels = {
  source: "listing",
  fetchedAt: "2026-12-15T10:00:00.000Z",
  defaultEffort: "high",
  models: [
    {
      value: "opus",
      displayName: "Opus 5.5",
      isDefault: true,
      effortLevels: ["low", "medium", "high", "xhigh", "max"],
    },
    {
      value: "sonnet",
      displayName: "Sonnet 5.5",
      isDefault: false,
      effortLevels: ["low", "medium", "high"],
    },
    { value: "haiku", displayName: "Haiku 5.5", isDefault: false, effortLevels: [] },
    { value: "claude-sonnet-4-5", displayName: "Sonnet 4.5", isDefault: false, effortLevels: [] },
  ],
};

describe("effort words and bars", () => {
  it("names levels in full Ukrainian words", () => {
    expect(effortWord("xhigh")).toBe("Дуже високе");
    expect(effortWord("max")).toBe("Максимальне");
  });

  it("offers Типово first, then only the listed levels in scale order", () => {
    expect(effortOptions(levelsOf(MODELS, "sonnet"))).toEqual(["", "low", "medium", "high"]);
    expect(levelsOf(MODELS, "haiku")).toEqual([]);
    expect(levelsOf(MODELS, "")).toHaveLength(5);
  });

  it("fills bars up to the level and none for the default", () => {
    expect(filledBars(["low", "medium", "high"], "medium")).toBe(2);
    expect(filledBars(["low", "medium", "high"], "")).toBe(0);
    expect(barHeight("low")).toBe(10);
    expect(barHeight("max")).toBe(26);
  });
});

describe("model rows", () => {
  it("folds the default model into the first row and hides full ids", () => {
    expect(isAlias(MODELS.models[1] as never)).toBe(true);
    const { shown, hidden } = foldModels(MODELS, "");
    expect(shown.map((m) => m.value)).toEqual(["sonnet", "haiku"]);
    expect(hidden.map((m) => m.value)).toEqual(["claude-sonnet-4-5"]);
  });

  it("never hides the chosen row", () => {
    const { shown, hidden } = foldModels(MODELS, "claude-sonnet-4-5");
    expect(shown.map((m) => m.value)).toContain("claude-sonnet-4-5");
    expect(hidden).toEqual([]);
  });
});

describe("applyModel", () => {
  it("keeps the effort when the new model lists it", () => {
    expect(applyModel(MODELS, { model: "", effort: "low" }, "sonnet")).toEqual({
      value: { model: "sonnet", effort: "low" },
      reset: false,
    });
  });

  it("resets the effort when the new model does not list it", () => {
    expect(applyModel(MODELS, { model: "", effort: "max" }, "sonnet")).toEqual({
      value: { model: "sonnet", effort: "" },
      reset: true,
    });
    expect(applyModel(MODELS, { model: "", effort: "low" }, "haiku").reset).toBe(true);
  });

  it("does not announce a reset when the effort was already the default", () => {
    expect(applyModel(MODELS, { model: "", effort: "" }, "haiku").reset).toBe(false);
  });
});

describe("triggerText", () => {
  it("shows the default model and effort with the project-default line", () => {
    expect(triggerText(MODELS, { model: "", effort: "" })).toEqual({
      primary: "Opus 5.5 · високе",
      secondary: "типово для проєкту",
    });
  });

  it("shows a chosen model with its effort, or the effort-default line", () => {
    expect(triggerText(MODELS, { model: "sonnet", effort: "medium" })).toEqual({
      primary: "Sonnet 5.5 · середнє",
      secondary: null,
    });
    expect(triggerText(MODELS, { model: "sonnet", effort: "" }).secondary).toBe("зусилля типове");
    expect(triggerText(MODELS, { model: "haiku", effort: "" })).toEqual({
      primary: "Haiku 5.5",
      secondary: null,
    });
  });
});

describe("stepRadio keys", () => {
  it("moves with the arrows of its axis, wrapping, and jumps with Home/End", () => {
    expect(stepRadio("ArrowDown", 0, 3, "vertical")).toBe(1);
    expect(stepRadio("ArrowUp", 0, 3, "vertical")).toBe(2);
    expect(stepRadio("ArrowRight", 2, 6, "horizontal")).toBe(3);
    expect(stepRadio("ArrowLeft", 0, 6, "horizontal")).toBe(5);
    expect(stepRadio("Home", 2, 4, "vertical")).toBe(0);
    expect(stepRadio("End", 0, 4, "vertical")).toBe(3);
  });

  it("ignores the other axis and other keys", () => {
    expect(stepRadio("ArrowLeft", 1, 3, "vertical")).toBeNull();
    expect(stepRadio("ArrowDown", 1, 3, "horizontal")).toBeNull();
    expect(stepRadio("a", 1, 3, "vertical")).toBeNull();
    expect(stepRadio("ArrowDown", 0, 0, "vertical")).toBeNull();
  });
});

describe("glyphBarHeight (FB-75 follow-up)", () => {
  it("draws the small glyph as a rising 4–12 px ladder that fits its 12 px box", () => {
    expect(EFFORT_SCALE.map(glyphBarHeight)).toEqual([4, 6, 8, 10, 12]);
  });
});
