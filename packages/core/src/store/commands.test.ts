/** FB-115: a stored command answer holds no proposed message of its session. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsSetPermissionModeAccepted } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WATCH_ONLY } from "../domain/roster.ts";
import { findCommand, insertCommand } from "./commands.ts";
import { type Db, openStore } from "./db.ts";
import { toWireSession } from "./sessions.ts";

const T = Date.parse("2026-12-28T10:00:00.000Z");
const SECRET = "SECRET-NEXT add a test";

let dir = "";
let db: Db;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ah-cmd-"));
  db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const session = {
  ...toWireSession({
    sessionId: "11111111-1111-4111-8111-111111111111",
    projectId: "prj_A",
    cwd: "/w/a",
    relativeCwd: "",
    title: null,
    hubTitle: null,
    origin: "hub",
    kind: "interactive",
    state: "idle",
    stateSince: T,
    waitingFor: null,
    activityKind: "idle",
    currentTool: null,
    activitySince: T,
    live: true,
    pid: null,
    backgroundId: null,
    backgroundState: null,
    startedAt: T,
    lastActivityAt: T,
    lastTurnEndAt: null,
    seenTurnEndAt: null,
    alert: null,
    alertAt: null,
    warning: null,
    holder: "none",
    endReason: null,
    provider: "claude",
  } as never),
  steer: WATCH_ONLY,
  warning: null,
  attentionCount: 0,
  artifactCount: 0,
  subagentCounts: { running: 0, finished: 0, silent: 0, flagged: 0 },
  alert: null,
  alertAt: null,
  suggestion: { text: SECRET, at: "2026-12-28T10:00:00.000Z" },
};

describe("insertCommand", () => {
  it("drops the session's suggestion from the stored answer only", () => {
    const response = {
      commandId: "cmd_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      status: "accepted",
      result: { permissionMode: "plan", session },
    };
    insertCommand(db, {
      commandId: response.commandId,
      name: "sessions.setPermissionMode",
      bodyHash: "h",
      httpStatus: 200,
      response,
      deviceId: null,
      createdAt: T,
    });
    const row = db.prepare("SELECT response_json FROM commands").get() as { response_json: string };
    expect(row.response_json).not.toContain("SECRET-NEXT");
    expect(row.response_json).not.toContain('"suggestion"');
    const replay = findCommand(db, response.commandId, T)?.response;
    expect(SessionsSetPermissionModeAccepted.parse(replay)).toBeTruthy();
    expect(response.result.session.suggestion.text).toBe(SECRET);
  });

  it("leaves a key of that name elsewhere", () => {
    insertCommand(db, {
      commandId: "c2",
      name: "other",
      bodyHash: "h",
      httpStatus: 200,
      response: { result: { suggestion: "kept" } },
      deviceId: null,
      createdAt: T,
    });
    expect(findCommand(db, "c2", T)?.response).toEqual({ result: { suggestion: "kept" } });
  });
});
