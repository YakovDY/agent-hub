/**
 * FB-115: a host's `prompt_suggestion` frame reaches `onSuggestion` and no activity; a `ready`, a
 * started turn and `exiting` tell it that the proposal holds no more.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { createLogger } from "@agent-hub/core/internal/log";
import { afterEach, describe, expect, it } from "vitest";
import { HostLinks } from "./link.ts";

const SESSION = "0b5f6c2e-2222-4222-8222-222222222222";
const T = "2026-12-28T10:00:00.000Z";

let dir = "";
let server: Server | null = null;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("host link prompt suggestion (FB-115)", () => {
  it("hands it on and clears it on ready, a started turn and exiting", async () => {
    dir = mkdtempSync("/tmp/ah-ls-");
    const path = join(dir, "h.sock");
    const ready = {
      t: "ready",
      v: 1,
      hostVersion: "fake",
      sessionId: SESSION,
      pid: process.pid,
      claudePid: null,
      projectRoot: "/p",
      cwd: "/p",
      origin: "launch",
      startedAt: T,
      state: "idle",
      waitingFor: null,
      permissionMode: null,
      model: null,
      pending: [],
      lastTurn: null,
    };
    const proposal = (text: string) => ({ t: "prompt_suggestion", text, at: T });
    const turn = (phase: string) => ({
      t: "turn",
      phase,
      at: T,
      resultSubtype: null,
      isError: null,
      numTurns: null,
    });
    server = createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        if (!String(chunk).includes('"hello"')) return;
        const frames = [
          ready,
          proposal("one"),
          turn("started"),
          turn("ended"),
          proposal("two"),
          ready,
          proposal("three"),
          { t: "exiting", reason: "idle_stop", code: 0, at: T },
        ];
        socket.write(`${frames.map((f) => JSON.stringify(f)).join("\n")}\n`);
      });
    });
    await new Promise<void>((resolve) => server?.listen(path, () => resolve()));
    const lines: string[] = [];
    const activity: string[] = [];
    const received: Array<string | null> = [];
    const links = new HostLinks({
      token: "tok",
      coreEpoch: "ep",
      commandTimeoutMs: 1000,
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) }),
      onSignal: () => {},
      onActivity: (sessionId) => activity.push(sessionId),
      onSuggestion: (_sessionId, frame) => received.push(frame?.text ?? null),
      timings: { pingMs: 60_000 },
    });
    const link = await links.connect(SESSION, path, process.pid);
    for (let i = 0; i < 100 && received.length < 8; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(received).toEqual([null, "one", null, "two", null, "three", null]);
    // `ready` twice, both turns and `exiting`; no proposal.
    expect(activity).toHaveLength(5);
    expect(lines.join("")).not.toContain("three");
    link.close();
  });

  it("clears it on an accepted message, also one sent before the ack", async () => {
    dir = mkdtempSync("/tmp/ah-ls-");
    const path = join(dir, "h.sock");
    server = createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        for (const line of String(chunk).split("\n").filter(Boolean)) {
          const frame = JSON.parse(line) as { t: string; id?: string };
          const send = (...frames: unknown[]) =>
            socket.write(`${frames.map((f) => JSON.stringify(f)).join("\n")}\n`);
          if (frame.t === "hello") {
            send({
              t: "ready",
              v: 1,
              hostVersion: "fake",
              sessionId: SESSION,
              pid: process.pid,
              claudePid: null,
              projectRoot: "/p",
              cwd: "/p",
              origin: "launch",
              startedAt: T,
              state: "idle",
              waitingFor: null,
              permissionMode: null,
              model: null,
              pending: [],
              lastTurn: null,
            });
          } else if (frame.t === "message") {
            send(
              { t: "prompt_suggestion", text: "stale", at: T },
              { t: "ack", id: frame.id, ok: true, code: null, detail: null },
            );
          }
        }
      });
    });
    await new Promise<void>((resolve) => server?.listen(path, () => resolve()));
    const received: Array<string | null> = [];
    const links = new HostLinks({
      token: "tok",
      coreEpoch: "ep",
      commandTimeoutMs: 5000,
      log: createLogger({ dir: null }),
      onSignal: () => {},
      onSuggestion: (_sessionId, frame) => received.push(frame?.text ?? null),
      timings: { pingMs: 60_000 },
    });
    const link = await links.connect(SESSION, path, process.pid);
    const result = await link.command({ t: "message", text: "hi", msgId: "msg_1" });
    expect(result.kind).toBe("ack");
    expect(received).toEqual([null, "stale", null]);
    link.close();
  });
});
