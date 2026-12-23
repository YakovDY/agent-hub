/** FB-94: the `hub` argument of a conversation read holds hashes and ids, never a message's text. */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubRecords } from "@agent-hub/contract/provider/v2";
import { describe, expect, it, vi } from "vitest";
import { openStore } from "../store/db.ts";
import { hubRecords } from "./hub-records.ts";
import { AnswerLedger } from "./metrics/answers.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("hub records (FB-94)", () => {
  it("names sends under way and recorded ones by hash, and no text", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ah-hr-"));
    try {
      const db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
      const answers = new AnswerLedger({ db });
      answers.begin("s1", sha("secret words"));
      db.prepare(
        `INSERT INTO uploads (id, session_id, device_id, safe_name, kind, mime, bytes, created_at, expires_at)
         VALUES ('upl_1', 's1', 'dev', 'a.txt', 'text', 'text/plain', 3, 0, 1000)`,
      ).run();
      writeFileSync(join(dir, "a.txt"), "abc");
      const records = hubRecords(
        { db, answers, uploads: { pathOf: () => join(dir, "a.txt") } },
        "s1",
      );
      expect(HubRecords.parse(records)).toEqual({
        messages: { hashes: [sha("secret words")], ids: [] },
        answers: {},
        uploads: {
          upl_1: { kind: "text", bytes: 3, expiresAt: "1970-01-01T00:00:01.000Z", gone: false },
        },
      });
      expect(JSON.stringify(records)).not.toContain("secret");
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is absent when a lookup fails, so the read goes on with the old origins", () => {
    const onError = vi.fn();
    const broken = {
      prepare: () => {
        throw new Error("store down");
      },
    } as never;
    const answers = { hubUuids: () => new Set<string>(), hubHashes: () => new Set<string>() };
    const uploads = { pathOf: () => "" };
    expect(hubRecords({ db: broken, answers, uploads, onError }, "s1")).toBeUndefined();
    expect(onError).toHaveBeenCalledOnce();
  });
});
