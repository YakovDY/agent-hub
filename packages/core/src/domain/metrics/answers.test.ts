/** The answer ledger (AD-46): matching, pending lifecycle, rows and lookups. */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../../log.ts";
import { type Db, openStore } from "../../store/db.ts";
import { insertDevice } from "../../store/devices.ts";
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

  it("FB-74: turnEnd writes turn.end with the origin of the session's latest prompt", () => {
    ledger.turnEnd("s1", null, 500); // no prompt seen: elsewhere
    send("s1", "from hub", 1000);
    ledger.turnEnd("s1", null, 2000);
    ledger.prompt("s1", null, sha("typed in terminal"), 3000, "plugin");
    ledger.turnEnd("s1", null, 4000);
    ledger.turnEnd("s2", null, 5000);
    const turns = db
      .prepare(
        "SELECT session_id, started_at, origin FROM metric_events WHERE name = 'turn.end' ORDER BY id",
      )
      .all();
    expect(turns).toEqual([
      { session_id: "s1", started_at: 500, origin: "elsewhere" },
      { session_id: "s1", started_at: 2000, origin: "hub" },
      { session_id: "s1", started_at: 4000, origin: "elsewhere" },
      { session_id: "s2", started_at: 5000, origin: "elsewhere" },
    ]);
  });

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

  it("AD-79: records the device kind at write time; none for no, unknown or elsewhere devices", () => {
    const add = (id: string, origin: "local" | "remote", formFactor: "desktop" | "phone") =>
      insertDevice(db, {
        id,
        name: id,
        publicKeyJwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
        thumbprint: `t-${id}`,
        createdAt: 1,
        lastSeenAt: null,
        origin,
        formFactor,
        push: false,
      });
    add("d_desk", "local", "desktop");
    add("d_remote", "remote", "desktop");
    add("d_phone", "remote", "phone");
    const base = { sessionId: "s1", projectId: null, at: 7, kind: "permission" as const };
    ledger.attention({ ...base, origin: "hub", channel: "host", deviceId: "d_phone" });
    ledger.attention({ ...base, origin: "hub", channel: "host", deviceId: "d_gone" });
    ledger.attention({ ...base, origin: "elsewhere", channel: "poll", deviceId: "d_phone" });
    ledger.interrupt({
      sessionId: "s1",
      projectId: null,
      channel: "host",
      at: 8,
      deviceId: "d_remote",
    });
    const entry = ledger.begin("s1", sha("hi"), 9);
    ledger.commit(entry, {
      kind: "message",
      channel: "host",
      sdkUuid: null,
      projectId: null,
      at: 9,
      deviceId: "d_desk",
    });
    ledger.prompt("s1", null, sha("typed elsewhere"), 10, "plugin");
    send("s1", "no device", 11);
    const kinds = db
      .prepare("SELECT name, origin, device_kind FROM metric_events ORDER BY id")
      .all();
    expect(kinds).toEqual([
      { name: "answer.approval", origin: "hub", device_kind: "phone" },
      { name: "answer.approval", origin: "hub", device_kind: null },
      { name: "answer.approval", origin: "elsewhere", device_kind: null },
      { name: "answer.interrupt", origin: "hub", device_kind: "remote" },
      { name: "answer.message", origin: "hub", device_kind: "desk" },
      { name: "answer.message", origin: "elsewhere", device_kind: null },
      { name: "answer.message", origin: "hub", device_kind: null },
    ]);
  });

  it("AD-79: attentionWait stores open and resolve times with the device kind", () => {
    insertDevice(db, {
      id: "d_phone",
      name: "p",
      publicKeyJwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
      thumbprint: "t",
      createdAt: 1,
      lastSeenAt: null,
      origin: "remote",
      formFactor: "phone",
      push: false,
    });
    const base = { sessionId: "s1", projectId: null, openedAt: 100, resolvedAt: 4100 };
    ledger.attentionWait({ ...base, origin: "hub", deviceId: "d_phone" });
    ledger.attentionWait({ ...base, origin: "elsewhere", deviceId: null });
    expect(
      db
        .prepare(
          "SELECT name, started_at, ended_at, origin, device_kind FROM metric_events ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        name: "attention.wait",
        started_at: 100,
        ended_at: 4100,
        origin: "hub",
        device_kind: "phone",
      },
      {
        name: "attention.wait",
        started_at: 100,
        ended_at: 4100,
        origin: "elsewhere",
        device_kind: null,
      },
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
