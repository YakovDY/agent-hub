/** The host protocol helpers shared by the host and the core (`@agent-hub/contract/host`). */
import {
  CoreToHostFrame,
  encodeFrame,
  HostSpec,
  HostToCoreFrame,
  LineSplitter,
  previewJson,
} from "@agent-hub/contract/host";
import { describe, expect, it } from "vitest";
import { parseSpec, sdkEnv } from "../src/spec.ts";

const T = "2026-12-01T10:00:00.000Z";

describe("host protocol", () => {
  it("splits NDJSON across chunks and drops an oversize line", () => {
    const lines: string[] = [];
    let oversize = 0;
    const splitter = new LineSplitter(
      (line) => lines.push(line),
      () => {
        oversize += 1;
      },
      16,
    );
    splitter.push(Buffer.from('{"t":"pi'));
    splitter.push(Buffer.from('ng"}\n\n{"t":"pong"}\n'));
    splitter.push(Buffer.from(`${"x".repeat(40)}\n{"t":"ping"}\n`));
    expect(lines).toEqual(['{"t":"ping"}', '{"t":"pong"}', '{"t":"ping"}']);
    expect(oversize).toBe(1);
  });

  it("parses every frame kind both ways", () => {
    const hostFrames = [
      {
        t: "ready",
        v: 1,
        hostVersion: "0.1.0",
        sessionId: "s",
        pid: 1,
        claudePid: null,
        projectRoot: "/p",
        cwd: "/p",
        origin: "launch",
        startedAt: T,
        state: "starting",
        waitingFor: null,
        permissionMode: null,
        model: null,
        pending: [],
        lastTurn: null,
      },
      { t: "state", state: "working", waitingFor: null, at: T },
      { t: "turn", phase: "ended", at: T, resultSubtype: "success", isError: false, numTurns: 1 },
      {
        t: "permission.request",
        requestId: "r",
        toolUseId: "toolu_1",
        toolName: "Bash",
        agentId: null,
        inputPreview: "{}",
        input: {},
        suggestions: null,
        decisionReason: null,
        at: T,
      },
      { t: "permission.closed", requestId: "r", reason: "interrupted", by: "core" },
      { t: "ack", id: "1", ok: false, code: "not_accepting", detail: null },
      { t: "exiting", reason: "stop_command", code: 0, at: T },
      { t: "error", code: "busy" },
      { t: "ping" },
      { t: "pong" },
    ];
    for (const frame of hostFrames) {
      expect(HostToCoreFrame.parse(JSON.parse(encodeFrame(frame as HostToCoreFrame)))).toEqual(
        frame,
      );
    }
    const coreFrames = [
      { t: "hello", v: 1, token: "x", coreEpoch: "ep" },
      { t: "message", id: "1", text: "hi", msgId: "msg_1" },
      { t: "interrupt", id: "2" },
      {
        t: "permission.answer",
        id: "3",
        requestId: "r",
        behavior: "allow",
        updatedInput: null,
        interrupt: false,
      },
      { t: "set_permission_mode", id: "4", mode: "plan" },
      { t: "stop", id: "5", interrupt: true },
    ];
    for (const frame of coreFrames) {
      expect(CoreToHostFrame.parse(frame)).toMatchObject(frame);
    }
    expect(CoreToHostFrame.safeParse({ t: "message", id: "1", text: "", msgId: "m" }).success).toBe(
      false,
    );
  });

  it("cuts a preview to 2 KiB on a character boundary", () => {
    const preview = previewJson({ text: "é".repeat(3000) });
    expect(Buffer.byteLength(preview, "utf8")).toBeLessThanOrEqual(2048);
    expect(preview.startsWith('{"text":"éé')).toBe(true);
  });

  it("reads the spec line and refuses a bad one", () => {
    const spec = {
      v: 1,
      sessionId: "0b5f6c2e-1111-4111-8111-111111111111",
      mode: "launch",
      projectRoot: "/p",
      cwd: "/p",
      claudeBin: "/bin/claude",
      hostsDir: "/h",
      tokenPath: "/h/t",
      idleStopMin: 60,
      logDir: "/l",
    };
    expect(parseSpec(`${JSON.stringify(spec)}\n`)).toEqual(HostSpec.parse(spec));
    expect(parseSpec(JSON.stringify({ ...spec, sessionId: "../x" }))).toBeNull();
    expect(parseSpec("nope")).toBeNull();
    expect(parseSpec("")).toBeNull();
  });

  it("keeps CLAUDE_CONFIG_DIR only as an absolute path (FB-95)", () => {
    expect(sdkEnv({ CLAUDE_CONFIG_DIR: "relative/profile", PATH: "/bin" })).toEqual({
      PATH: "/bin",
    });
  });

  it("strips every inherited CLAUDE_*, CLAUDECODE and AGENT_HUB_* variable from the SDK env", () => {
    expect(
      sdkEnv({
        PATH: "/bin",
        CLAUDE_CODE_SESSION_ID: "x",
        CLAUDE_CODE_MESSAGING_SOCKET: "x",
        CLAUDE_CODE_MESSAGING_TOKEN: "x",
        CLAUDECODE: "1",
        AGENT_HUB_HOME: "x",
        CLAUDE_CODE_ENTRYPOINT: "parent",
        CLAUDE_PID: "1",
        CLAUDE_EFFORT: "high",
        CLAUDECODE_X: "kept",
        CLAUDE_CONFIG_DIR: "/profile", // FB-95: the profile folder stays
      }),
    ).toEqual({ PATH: "/bin", CLAUDECODE_X: "kept", CLAUDE_CONFIG_DIR: "/profile" });
  });
});
