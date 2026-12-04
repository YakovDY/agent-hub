/** The answer ledger (AD-46): matching, pending lifecycle, rows and lookups. */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../../log.ts";
import { type Db, openStore } from "../../store/db.ts";
import { AnswerLedger, MATCH_WINDOW_MS, readAnswers } from "./answers.ts";

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

describe("AnswerLedger", () => {
  let dir: string;
  let db: Db;
  let ledger: AnswerLedger;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-answers-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    ledger = new AnswerLedger({ db, log: createLogger({ dir: null }) });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const rows = () => db.prepare("SELECT * FROM hub_messages ORDER BY sent_at").all();
  const metrics = () =>
    db.prepare("SELECT name, origin, detail FROM metric_events ORDER BY id").all();
  const send = (session: string, text: string, at: number, uuid: string | null = "u1") => {
    const entry = ledger.begin(session, sha(text), at);
    ledger.commit(entry, { kind: "message", channel: "host", sdkUuid: uuid, projectId: null, at });
    return entry;
  };

  it("a watchdog ask writes the hub_messages row (so its prompt matches as hub) but no answer.* metric (E04 AD-66)", () => {
    const entry = ledger.begin("s1", sha("status ask"), 1000);
    ledger.commit(entry, {
      kind: "watchdog",
      channel: "host",
      sdkUuid: "u9",
      projectId: null,
      at: 1000,
    });
    expect(rows()).toEqual([
      expect.objectContaining({ kind: "watchdog", prompt_sha256: sha("status ask") }),
    ]);
    expect(metrics()).toEqual([]);
    expect(ledger.prompt("s1", null, sha("status ask"), 2000, "plugin")).toBe("hub");
    expect(metrics()).toEqual([]);
    expect(ledger.hubUuids("s1")).toEqual(new Set(["u9"]));
  });

  it("commits a row with the hash only and a hub metric; the later prompt matches it", () => {
    send("s1", "secret text", 1000);
    expect(rows()).toEqual([
      expect.objectContaining({
        session_id: "s1",
        kind: "message",
        channel: "host",
        sdk_uuid: "u1",
        prompt_sha256: sha("secret text"),
        sent_at: 1000,
        matched_at: null,
      }),
    ]);
    expect(JSON.stringify(rows())).not.toContain("secret text");
    expect(ledger.prompt("s1", null, sha("secret text"), 1500, "plugin")).toBe("hub");
    expect(rows()).toEqual([expect.objectContaining({ matched_at: 1500 })]);
    expect(metrics()).toEqual([{ name: "answer.message", origin: "hub", detail: "host" }]);
  });

  it("matches a prompt that beats the commit and records matched_at at commit", () => {
    const entry = ledger.begin("s1", sha("hi"), 1000);
    expect(ledger.prompt("s1", null, sha("hi"), 1001, "plugin")).toBe("hub");
    expect(metrics()).toEqual([]);
    ledger.commit(entry, {
      kind: "message",
      channel: "plugin",
      sdkUuid: "m",
      projectId: null,
      at: 1002,
    });
    expect(rows()).toEqual([expect.objectContaining({ matched_at: 1001, channel: "plugin" })]);
    expect(metrics()).toEqual([{ name: "answer.message", origin: "hub", detail: "plugin" }]);
  });

  it("drops an aborted send: no row, no metric, and the hash counts elsewhere", () => {
    const entry = ledger.begin("s1", sha("hi"), 1000);
    ledger.abort(entry);
    expect(rows()).toEqual([]);
    expect(ledger.prompt("s1", null, sha("hi"), 1100, "none")).toBe("elsewhere");
    expect(metrics()).toEqual([{ name: "answer.message", origin: "elsewhere", detail: null }]);
  });

  it("counts elsewhere after 60 s, for a different hash or a plugin/none holder; nothing for host", () => {
    send("s1", "a", 0);
    expect(ledger.prompt("s1", null, sha("a"), MATCH_WINDOW_MS + 1, "plugin")).toBe("elsewhere");
    send("s1", "b", 100_000);
    expect(ledger.prompt("s1", null, sha("other"), 100_001, "none")).toBe("elsewhere");
    expect(ledger.prompt("s1", null, sha("other"), 100_002, "host")).toBe("none");
    expect(ledger.prompt("s2", null, sha("x"), 100_003, undefined)).toBe("elsewhere");
    const elsewhere = metrics().filter((m) => (m as { origin: string }).origin === "elsewhere");
    expect(elsewhere).toHaveLength(3);
  });

  it("consumes the oldest unmatched identical hash per prompt", () => {
    send("s1", "same", 1000, "u1");
    send("s1", "same", 2000, "u2");
    expect(ledger.prompt("s1", null, sha("same"), 3000, "plugin")).toBe("hub");
    expect(ledger.prompt("s1", null, sha("same"), 3001, "plugin")).toBe("hub");
    expect(ledger.prompt("s1", null, sha("same"), 3002, "plugin")).toBe("elsewhere");
    expect(rows().map((r) => (r as { matched_at: number }).matched_at)).toEqual([3000, 3001]);
  });

  it("writes the interrupt metric without a row", () => {
    ledger.interrupt({ sessionId: "s1", projectId: null, channel: "plugin", at: 5 });
    expect(rows()).toEqual([]);
    expect(metrics()).toEqual([{ name: "answer.interrupt", origin: "hub", detail: "plugin" }]);
  });

  it("req 1: writes answer.approval / answer.question with the origin and channel, no row", () => {
    const base = { sessionId: "s1", projectId: null, at: 7 };
    ledger.attention({ ...base, kind: "permission", origin: "hub", channel: "host" });
    ledger.attention({ ...base, kind: "question", origin: "elsewhere", channel: "poll" });
    expect(rows()).toEqual([]);
    expect(metrics()).toEqual([
      { name: "answer.approval", origin: "hub", detail: "host" },
      { name: "answer.question", origin: "elsewhere", detail: "poll" },
    ]);
  });

  it("looks up the session's uuids and hashes, and reads the week", () => {
    send("s1", "one", 1000, "u1");
    send("s1", "two", 2000, null);
    send("s2", "three", 3000, "u3");
    expect([...ledger.hubUuids("s1")]).toEqual(["u1"]);
    expect(ledger.hubHashes("s1")).toEqual(new Set([sha("one"), sha("two")]));
    expect(readAnswers(db, 0, 10_000)).toMatchObject({ hub: 3, elsewhere: 0, hubSharePct: 100 });
  });
});
