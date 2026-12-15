/** FB-72: the model of a transcript's tail, and `/model` / `/effort` rows as setting items. */
import { describe, expect, it } from "vitest";
import { flatItems, mapMessages } from "./conversation.ts";
import { latestEffortOf, latestModelOf, parseSetModelText } from "./model.ts";

const assistant = (model: string) =>
  JSON.stringify({ type: "assistant", message: { model, content: [] } });
const stdout = (text: string) =>
  JSON.stringify({
    type: "user",
    message: { content: `<local-command-stdout>${text}</local-command-stdout>` },
  });

describe("latestModelOf", () => {
  it("takes the latest assistant model and skips synthetic rows", () => {
    const text = [
      assistant("claude-opus-5-5"),
      assistant("claude-haiku-5-5"),
      assistant("<synthetic>"),
    ];
    expect(latestModelOf(text.join("\n"))).toBe("claude-haiku-5-5");
  });
  it("sees a /model switch after the last assistant message, in both row shapes", () => {
    expect(
      latestModelOf(
        [assistant("claude-opus-5-5"), stdout("Set model to `haiku (claude-haiku-5-5)`")].join(
          "\n",
        ),
      ),
    ).toBe("claude-haiku-5-5");
    const system = JSON.stringify({
      type: "system",
      subtype: "local_command",
      commandRun: { command: "model", args: "haiku" },
      content: "Set model to `Haiku 5.5` for this session only",
    });
    expect(latestModelOf([assistant("claude-opus-5-5"), system].join("\n"))).toBe("Haiku 5.5");
  });
  it("ignores a cut first line and returns null when there is no model", () => {
    expect(latestModelOf(`{"type":"assis\n${assistant("m1")}`)).toBe("m1");
    expect(latestModelOf("")).toBeNull();
  });
  it("parseSetModelText reads the id in the parentheses", () => {
    expect(parseSetModelText("Set model to `haiku (claude-haiku-5-5)`")).toBe("claude-haiku-5-5");
    expect(parseSetModelText("something else")).toBeNull();
  });
});

describe("setting rows in the conversation", () => {
  it("maps the /model group to one item with from and to, and /effort the same", () => {
    const rows = [
      {
        type: "assistant",
        uuid: "a",
        message: { model: "claude-opus-5-5", content: [{ type: "text", text: "x" }] },
      },
      {
        type: "user",
        uuid: "cv",
        message: { content: "<local-command-caveat>Caveat</local-command-caveat>" },
      },
      {
        type: "user",
        uuid: "cm",
        message: {
          content: "<command-name>/model</command-name><command-args>haiku</command-args>",
        },
      },
      {
        type: "user",
        uuid: "o1",
        timestamp: "2026-12-15T10:00:00.000Z",
        message: {
          content:
            "<local-command-stdout>Set model to `haiku (claude-haiku-5-5)`</local-command-stdout>",
        },
      },
      {
        type: "system",
        uuid: "o2",
        subtype: "local_command",
        timestamp: "2026-12-15T10:01:00.000Z",
        commandRun: { command: "effort", args: "low" },
        content: "Set effort level to low (this session only)",
      },
    ];
    const items = flatItems(mapMessages(rows));
    expect(items.map((item) => item.kind)).toEqual([
      "assistant_text",
      "setting_change",
      "setting_change",
    ]);
    expect(items[1]?.setting).toEqual({
      axis: "model",
      from: "claude-opus-5-5",
      to: "claude-haiku-5-5",
      source: "elsewhere",
      deviceId: null,
    });
    expect(items[2]?.setting).toMatchObject({ axis: "effort", from: null, to: "low" });
  });
});

describe("latestEffortOf", () => {
  it("takes the effort of the latest non-synthetic assistant row", () => {
    const row = (model: string, effort?: string) =>
      JSON.stringify({ type: "assistant", message: { model }, ...(effort ? { effort } : {}) });
    const text = [row("a", "low"), row("b", "high"), row("<synthetic>", "max")].join("\n");
    expect(latestEffortOf(text)).toBe("high");
    expect(latestEffortOf(row("a"))).toBeNull();
    expect(latestEffortOf("")).toBeNull();
  });
});
