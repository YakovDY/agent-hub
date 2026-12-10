/** E03 story 1 schemas: attention summaries, detail, the answer command, events, snapshot field. */
import { describe, expect, it } from "vitest";
import {
  Attention,
  AttentionAnswer,
  AttentionAnswerAccepted,
  AttentionDetail,
  AttentionEventData,
  AttentionSummary,
  CommandNames,
  ErrorCodes,
  EventTypes,
  Session,
  SessionAlert,
  Snapshot,
  v1Schemas,
} from "../src/index.ts";

const ID = "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const ATT = "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const T = "2026-12-01T10:00:00.000Z";

const summary = {
  id: ATT,
  sessionId: "s1",
  projectId: "prj_1",
  agentId: null,
  kind: "permission",
  toolName: "Bash",
  toolUseId: "toolu_1",
  state: "open",
  channel: "host",
  answerable: true,
  answerAt: null,
  openedAt: T,
  resolvedAt: null,
  resolvedBy: null,
  decision: null,
  deviceName: null,
};

describe("attention schemas", () => {
  it("names the command, the events and the error codes", () => {
    expect(CommandNames.attentionAnswer).toBe("attention.answer");
    expect([
      EventTypes.attentionOpened,
      EventTypes.attentionUpdated,
      EventTypes.attentionResolved,
    ]).toEqual(["attention.opened", "attention.updated", "attention.resolved"]);
    for (const code of [
      "attention_not_found",
      "already_resolved",
      "not_answerable",
      "invalid_answers",
      "channel_failed",
    ]) {
      expect(Object.values(ErrorCodes)).toContain(code);
    }
  });

  it("validates a summary and refuses ids without the att_ prefix", () => {
    expect(AttentionSummary.parse(summary)).toEqual(summary);
    expect(AttentionSummary.safeParse({ ...summary, id: "x_1" }).success).toBe(false);
    expect(AttentionSummary.safeParse({ ...summary, state: "answering" }).success).toBe(false);
  });

  it("events carry the summary only, never the detail", () => {
    const parsed = AttentionEventData.parse({
      attention: { ...summary, inputText: "touch secret.txt" },
    });
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });

  it("validates the detail and the Attention read with a null detail", () => {
    const detail = {
      title: null,
      description: "Bash wants to run",
      inputText: "touch x",
      cut: false,
      questions: [],
      suggestions: [
        {
          suggestionId: "sug_0",
          label: "Allow all edits for this session",
          scope: "edits",
          subject: null,
        },
      ],
    };
    expect(AttentionDetail.parse(detail)).toEqual(detail);
    // A detail stored by an older core run has no scope or subject: it reads as `other`.
    const old = { ...detail, suggestions: [{ suggestionId: "sug_0", label: "Allow x" }] };
    expect(AttentionDetail.parse(old).suggestions).toEqual([
      { suggestionId: "sug_0", label: "Allow x", scope: "other", subject: null },
    ]);
    expect(Attention.parse({ summary, detail: null }).detail).toBeNull();
    expect(Attention.parse({ summary, detail }).detail?.suggestions).toHaveLength(1);
  });

  it("validates attention.answer bodies and its accepted result", () => {
    const base = { commandId: ID, attentionId: ATT };
    expect(AttentionAnswer.safeParse({ ...base, behavior: "allow" }).success).toBe(true);
    expect(
      AttentionAnswer.safeParse({ ...base, behavior: "deny", message: "use the tmp folder" })
        .success,
    ).toBe(true);
    expect(
      AttentionAnswer.safeParse({ ...base, behavior: "allow", suggestionId: "sug_0" }).success,
    ).toBe(true);
    expect(AttentionAnswer.safeParse({ ...base, behavior: "maybe" }).success).toBe(false);
    expect(
      AttentionAnswer.safeParse({ ...base, behavior: "deny", message: "x".repeat(4001) }).success,
    ).toBe(false);
    expect(
      AttentionAnswerAccepted.parse({
        commandId: ID,
        status: "accepted",
        result: { attention: { ...summary, state: "answered_in_hub", decision: "allow" } },
      }).result.attention.state,
    ).toBe("answered_in_hub");
  });

  it("adds attention to the snapshot and attentionCount to the session", () => {
    expect(Object.keys(Snapshot.shape)).toContain("attention");
    expect(Object.keys(Session.shape)).toContain("attentionCount");
    expect(Session.shape.attentionCount.safeParse(-1).success).toBe(false);
  });

  it("adds alert and alertAt to the session, alert an open enum (AD-58)", () => {
    expect(SessionAlert.turnError).toBe("turn_error");
    const alertOf = Session.pick({ alert: true, alertAt: true });
    expect(alertOf.parse({ alert: "turn_error", alertAt: T })).toEqual({
      alert: "turn_error",
      alertAt: T,
    });
    expect(alertOf.safeParse({ alert: "some_future_alert", alertAt: T }).success).toBe(true);
    expect(alertOf.safeParse({ alert: null, alertAt: null }).success).toBe(true);
    expect(alertOf.safeParse({ alert: "turn_error" }).success).toBe(false);
  });

  it("registers every new schema for schema/v1.json", () => {
    for (const name of [
      "AttentionSummary",
      "AttentionDetail",
      "Attention",
      "AttentionList",
      "AttentionAnswer",
      "AttentionAnswerAccepted",
      "AttentionEventData",
    ]) {
      expect(name in v1Schemas).toBe(true);
    }
  });
});
