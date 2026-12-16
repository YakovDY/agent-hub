/**
 * FB-72: the per-session model and effort records: the stored effort is re-applied on every
 * start, hub switches become conversation items merged by time, a hub model switch relabels the
 * transcript's `/model` row, and the conversation page holds both items after a reload.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationItem } from "@agent-hub/contract";
import { ClaudeConversation } from "@agent-hub/provider-claude/conversation";
import { mapMessages } from "@agent-hub/provider-claude/transcript/conversation";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pluginGateway } from "../../test/support/plugin-gateway.ts";
import { type Db, openStore } from "../store/db.ts";
import { ConversationService } from "./conversation.ts";
import { mergeSettingItems, SessionSettings } from "./session-settings.ts";
import { flatItems } from "./transcript.ts";

const S = "0b5f6c2e-1111-4111-8111-111111111111";
const T0 = Date.parse("2026-12-15T10:00:00.000Z");

let dir = "";
let db: Db;
let clock = T0;
const changed: string[] = [];
const events: string[] = [];

function service(): SessionSettings {
  return new SessionSettings({
    db,
    now: () => clock,
    onChanged: (id) => changed.push(id),
    onEvent: (id) => events.push(id),
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ah-ss-"));
  mkdirSync(join(dir, "backups"));
  db = await openStore({ path: join(dir, "hub.db"), backupDir: join(dir, "backups") });
  clock = T0;
  changed.length = 0;
  events.length = 0;
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("session settings (FB-72)", () => {
  it("re-applies the stored effort on every start and records a changed explicit choice", () => {
    const settings = service();
    settings.launched(S, "high");
    expect(settings.chosenEffort(S)).toBe("high");
    // A continue without a choice carries the stored effort, and records nothing.
    expect(settings.effortForStart(S, undefined)).toBe("high");
    expect(settings.settingItems(S)).toEqual([]);
    // After a core restart the table still holds it.
    expect(service().effortForStart(S, undefined)).toBe("high");
    // A continue with another effort stores it and records one switch.
    clock += 1000;
    expect(settings.effortForStart(S, "low", "dev_1")).toBe("low");
    const [item, ...rest] = settings.settingItems(S);
    expect(rest).toEqual([]);
    expect(item?.setting).toEqual({
      axis: "effort",
      from: "high",
      to: "low",
      source: "hub",
      deviceId: "dev_1",
    });
    expect(events).toEqual([S]);
  });

  it("wire: the host's applied values first, the stored effort otherwise", () => {
    const settings = service();
    const name = (id: string) => `N:${id}`;
    expect(settings.wire(S, "claude-opus-5-5", null, name)).toEqual({
      model: { value: "claude-opus-5-5", displayName: "N:claude-opus-5-5" },
      effort: null,
      effortSource: "default",
    });
    settings.launched(S, "medium");
    settings.hostReported(S, { model: "claude-sonnet-5-5", effort: "high" });
    expect(settings.wire(S, "claude-opus-5-5", null, name)).toEqual({
      model: { value: "claude-sonnet-5-5", displayName: "N:claude-sonnet-5-5" },
      effort: "high",
      effortSource: "chosen",
    });
    settings.hostEnded(S);
    expect(settings.wire(S, null, null, name)).toMatchObject({ model: null, effort: "medium" });
    expect(changed.length).toBeGreaterThan(1);
  });

  it("wire with no host: a stored effort choice wins over the transcript's effort", () => {
    const settings = service();
    const name = (id: string) => id;
    expect(settings.wire(S, null, "high", name)).toMatchObject({ effort: "high" });
    expect(settings.wire(S, null, "bogus", name)).toMatchObject({ effort: null });
    settings.launched(S, "low");
    expect(settings.wire(S, null, "high", name)).toMatchObject({
      effort: "low",
      effortSource: "chosen",
    });
  });

  it("merges effort records by time and relabels the hub's own model row", () => {
    const rows = [
      {
        type: "user",
        uuid: "u1",
        timestamp: "2026-12-15T10:00:00.000Z",
        message: { content: "hi" },
      },
      {
        type: "assistant",
        uuid: "a1",
        timestamp: "2026-12-15T10:00:05.000Z",
        message: { model: "claude-opus-5-5", content: [{ type: "text", text: "ok" }] },
      },
      {
        type: "user",
        uuid: "m1",
        timestamp: "2026-12-15T10:02:00.000Z",
        message: {
          content:
            "<local-command-stdout>Set model to `sonnet (claude-sonnet-5-5)`</local-command-stdout>",
        },
      },
      {
        type: "assistant",
        uuid: "a2",
        timestamp: "2026-12-15T10:03:00.000Z",
        message: { model: "claude-sonnet-5-5", content: [{ type: "text", text: "again" }] },
      },
    ];
    const settings = service();
    clock = Date.parse("2026-12-15T10:01:00.000Z");
    settings.chooseEffort(S, "low", "high", "dev_1", true);
    clock = Date.parse("2026-12-15T10:02:01.000Z");
    settings.recordModel(S, "claude-opus-5-5", "claude-sonnet-5-5", "dev_2");
    const merged = mergeSettingItems(flatItems(mapMessages(rows)), settings.settingItems(S));
    expect(merged.map((item) => [item.kind, item.setting?.axis ?? null])).toEqual([
      ["user_text", null],
      ["assistant_text", null],
      ["setting_change", "effort"],
      ["setting_change", "model"],
      ["assistant_text", null],
    ]);
    expect(merged[3]?.setting).toEqual({
      axis: "model",
      from: "claude-opus-5-5",
      to: "claude-sonnet-5-5",
      source: "hub",
      deviceId: "dev_2",
    });
  });

  it("the conversation page of a session with a model and an effort switch holds both, in order", async () => {
    const rows = [
      {
        type: "user",
        uuid: "u1",
        timestamp: "2026-12-15T10:00:00.000Z",
        message: { content: "hi" },
      },
      {
        type: "assistant",
        uuid: "a1",
        timestamp: "2026-12-15T10:00:05.000Z",
        message: { model: "claude-opus-5-5", content: [{ type: "text", text: "ok" }] },
      },
      {
        type: "user",
        uuid: "c1",
        timestamp: "2026-12-15T10:02:00.000Z",
        message: {
          content: "<command-name>/model</command-name><command-args>sonnet</command-args>",
        },
      },
      {
        type: "user",
        uuid: "m1",
        timestamp: "2026-12-15T10:02:00.500Z",
        message: {
          content:
            "<local-command-stdout>Set model to `sonnet (claude-sonnet-5-5)`</local-command-stdout>",
        },
      },
    ];
    const settings = service();
    clock = Date.parse("2026-12-15T10:03:00.000Z");
    settings.chooseEffort(S, "low", null, null, true);
    const record = () => ({ provider: "claude", projectId: "prj", cwd: "/p", live: true }) as never;
    const claude = new ClaudeConversation({
      reader: {
        read: async () => mapMessages(rows),
        listSubagents: async () => [],
        readSubagent: async () => [],
      },
      session: record,
      project: () => ({ projectId: "prj", rootPath: "/p" }),
      projects: () => [],
      history: () => null,
    });
    const conversation = new ConversationService({
      gateway: pluginGateway({ conversation: claude, providerOf: () => "claude" }),
      session: record,
      project: () => ({ projectId: "prj", rootPath: "/p" }),
      projects: () => [],
      history: {} as never,
      settingItems: (id) => settings.settingItems(id),
    });
    const page = await conversation.page(S, { before: null, limit: 50 });
    const changes = page.items.filter((item: ConversationItem) => item.kind === "setting_change");
    expect(changes.map((item) => item.setting?.axis)).toEqual(["model", "effort"]);
    expect(changes[0]?.setting).toMatchObject({ from: "claude-opus-5-5", to: "claude-sonnet-5-5" });
    // The raw command and output rows are not shown as text, and the head is the transcript's.
    expect(
      page.items.some((item) => item.kind === "user_text" && /command/.test(item.text ?? "")),
    ).toBe(false);
    expect(page.headItemId).toBe("m1:0");
  });

  it("shows a plugin switch until the transcript's model changes, and the transcript's effort", () => {
    const settings = service();
    settings.pluginModelSent(S, "claude-haiku-5-5");
    expect(settings.wire(S, "claude-opus-5-5", "high", (id) => id)).toMatchObject({
      model: { value: "claude-haiku-5-5" },
      effort: "high",
    });
    // The CLI's own rows (or the next reply) moved the transcript's model: it wins again.
    expect(settings.wire(S, "claude-sonnet-5-5", "bogus", (id) => id)).toMatchObject({
      model: { value: "claude-sonnet-5-5" },
      effort: null,
    });
    expect(settings.wire(S, "claude-opus-5-5", null, (id) => id).model?.value).toBe(
      "claude-opus-5-5",
    );
  });
});
