/**
 * FB-24: a host's `commands` frame reaches `onCommands` (not the roster, not the conversation
 * hub), a frame that fails the contract is dropped as a bad frame, and nothing of it is logged.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { createLogger } from "@agent-hub/core/internal/log";
import type { CommandsFrame } from "@agent-hub/session-host/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { HostSignal } from "../signals.ts";
import { HostLinks } from "./link.ts";

const SESSION = "0b5f6c2e-2222-4222-8222-222222222222";
const T = "2026-12-09T10:00:00.000Z";

let dir = "";
let server: Server | null = null;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("host link commands frame (FB-24)", () => {
  it("hands the list to onCommands only, and logs no name", async () => {
    dir = mkdtempSync("/tmp/ah-lc-");
    const path = join(dir, "h.sock");
    server = createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        if (!String(chunk).includes('"hello"')) return;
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
        const good = {
          t: "commands",
          commands: [{ name: "synthetic-skill", description: "A synthetic skill" }],
          terminalOnly: null,
          at: T,
        };
        const bad = { t: "commands", commands: "synthetic-not-a-list", terminalOnly: null, at: T };
        socket.write(`${[ready, good, bad].map((f) => JSON.stringify(f)).join("\n")}\n`);
      });
    });
    await new Promise<void>((resolve) => server?.listen(path, () => resolve()));
    const lines: string[] = [];
    const signals: HostSignal[] = [];
    const activity: string[] = [];
    const received: Array<{ sessionId: string; frame: CommandsFrame }> = [];
    const links = new HostLinks({
      token: "tok",
      coreEpoch: "ep",
      commandTimeoutMs: 1000,
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) }),
      onSignal: (signal) => signals.push(signal),
      onActivity: (sessionId) => activity.push(sessionId),
      onCommands: (sessionId, frame) => received.push({ sessionId, frame }),
      timings: { pingMs: 60_000 },
    });
    const link = await links.connect(SESSION, path, process.pid);
    for (let i = 0; i < 50 && received.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(received).toHaveLength(1);
    expect(received[0]?.sessionId).toBe(SESSION);
    expect(received[0]?.frame.commands[0]?.name).toBe("synthetic-skill");
    // The roster sees `ready` only; the hub is told about activity once (for `ready`).
    expect(signals.map((s) => s.frame.t)).toEqual(["ready"]);
    expect(activity).toEqual([SESSION]);
    const log = lines.join("");
    expect(log).toContain("host_bad_frame");
    expect(log).not.toContain("synthetic");
    link.close();
  });
});

describe("host link permission mode (FB-110)", () => {
  /** A host that answers the switch with `frames`, all in one write. */
  async function switched(frames: (id: string) => unknown[]) {
    dir = mkdtempSync("/tmp/ah-lm-");
    const path = join(dir, "h.sock");
    server = createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        const text = String(chunk);
        const id =
          /"t":"set_permission_mode"[^\n]*"id":"([^"]+)"|"id":"([^"]+)"[^\n]*"t":"set_permission_mode"/.exec(
            text,
          );
        const out = id
          ? frames(id[1] ?? (id[2] as string))
          : text.includes('"hello"')
            ? [
                {
                  t: "ready",
                  v: 1,
                  hostVersion: "0.6.0",
                  sessionId: SESSION,
                  pid: process.pid,
                  claudePid: null,
                  projectRoot: "/p",
                  cwd: "/p",
                  origin: "launch",
                  startedAt: T,
                  state: "idle",
                  waitingFor: null,
                  permissionMode: "default",
                  model: null,
                  pending: [],
                  lastTurn: null,
                },
              ]
            : [];
        if (out.length > 0) socket.write(`${out.map((f) => JSON.stringify(f)).join("\n")}\n`);
      });
    });
    await new Promise<void>((resolve) => server?.listen(path, () => resolve()));
    const modes: Array<[string | null, boolean]> = [];
    const links = new HostLinks({
      token: "tok",
      coreEpoch: "ep",
      commandTimeoutMs: 2000,
      log: createLogger({ dir: null, mirrorToStderr: false }),
      onSignal: () => {},
      onActivity: () => {},
      onPermissionMode: (_sessionId, mode, byAck) => modes.push([mode, byAck]),
      timings: { pingMs: 60_000 },
    });
    const link = await links.connect(SESSION, path, process.pid);
    await link.command({ t: "set_permission_mode", mode: "acceptEdits" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    link.close();
    return modes;
  }

  const ack = (id: string, detail: unknown) => ({ t: "ack", id, ok: true, code: null, detail });
  const settings = (mode: string) => ({
    t: "settings",
    model: null,
    effort: null,
    permissionMode: mode,
    at: T,
  });

  it("applies an unconfirmed ack before a settings frame read with it", async () => {
    expect(await switched((id) => [ack(id, { unconfirmed: true }), settings("plan")])).toEqual([
      [null, true],
      ["plan", false],
    ]);
  });

  it("says unknown for an older host that names nothing", async () => {
    expect(await switched((id) => [ack(id, null)])).toEqual([[null, true]]);
  });
});
