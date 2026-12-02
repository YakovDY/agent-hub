#!/usr/bin/env node
/**
 * A fake session host for core API tests: reads the launcher's spec from stdin, serves the
 * host protocol on `<hostsDir>/<sessionId>.sock` and plays scripted behaviour.
 *
 * By model (spec): `never-ready` never listens; `exit-at-once` exits 1 right away;
 * `wrong-cwd` reports a cwd outside every registered root in `ready`; `late-ready` answers hello
 * 1.5 s late. More message markers: `[[lateack]]` acks 1.5 s late; `[[sdkerror]]` acks
 * `sdk_error`; `[[fail-interrupt]]` / `[[fail-stop]]` make later interrupts / stops ack
 * `sdk_error` (`[[fail-interrupt]]` also runs a long turn).
 * By message text: `[[busy]]` acks not ok (`not_accepting`); `[[noack]]` never acks;
 * `[[silent]]` acks but no turn starts; `[[die]]` acks, then exits 1 before the turn;
 * `[[long]]` a turn that runs until interrupted; anything else a turn that ends in 50 ms.
 */
import { readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const input = readFileSync(0, "utf8");
const spec = JSON.parse(input.split("\n")[0]);
if (spec.model === "exit-at-once") process.exit(1);
if (spec.model === "never-ready") {
  process.title = "fake-host-never-ready";
  setInterval(() => {}, 1000);
} else {
  const socketPath = join(spec.hostsDir, `${spec.sessionId}.sock`);
  const token = readFileSync(spec.tokenPath, "utf8").trim();
  let state = "starting";
  /** Commands the script makes fail with `sdk_error`. */
  const failing = new Set();
  let core = null;
  const now = () => new Date().toISOString();
  const send = (frame) => core?.write(`${JSON.stringify(frame)}\n`);
  const setState = (next) => {
    state = next;
    send({ t: "state", state: next, waitingFor: null, at: now() });
  };
  const endTurn = (subtype) => {
    send({
      t: "turn",
      phase: "ended",
      at: now(),
      resultSubtype: subtype,
      isError: subtype !== "success",
      numTurns: 1,
    });
    setState("idle");
  };
  const ack = (id, ok, code = null, detail = null) =>
    send({ t: "ack", id, ok, code: ok ? null : code, detail });
  const exit = (reason, code) => {
    send({ t: "exiting", reason, code, at: now() });
    rmSync(socketPath, { force: true });
    setTimeout(() => process.exit(code), 20);
  };
  setTimeout(() => {
    if (state === "starting") state = "idle";
  }, 10);

  const server = createServer((socket) => {
    if (core) {
      socket.end(`${JSON.stringify({ t: "error", code: "busy" })}\n`);
      return;
    }
    let authed = false;
    let buffer = "";
    socket.on("error", () => {});
    socket.on("close", () => {
      if (core === socket) core = null;
    });
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        const frame = JSON.parse(line);
        if (!authed) {
          if (frame.t !== "hello" || frame.token !== token) {
            socket.end(`${JSON.stringify({ t: "error", code: "unauthenticated" })}\n`);
            return;
          }
          authed = true;
          core = socket;
          const sendReady = () =>
            send({
              t: "ready",
              v: 1,
              hostVersion: "fake",
              sessionId: spec.sessionId,
              pid: process.pid,
              claudePid: null,
              projectRoot: spec.projectRoot,
              cwd: spec.model === "wrong-cwd" ? "/nonexistent/outside-every-root" : spec.cwd,
              origin: spec.mode,
              startedAt: now(),
              state,
              waitingFor: null,
              permissionMode: spec.permissionMode ?? null,
              model: spec.model ?? null,
              pending: [],
              lastTurn: null,
            });
          if (spec.model === "late-ready") setTimeout(sendReady, 1500);
          else sendReady();
          continue;
        }
        if (frame.t === "ping") send({ t: "pong" });
        if (frame.t === "message") {
          const text = frame.text;
          if (text.includes("[[noack]]")) continue;
          if (text.includes("[[busy]]")) {
            ack(frame.id, false, "not_accepting");
            continue;
          }
          if (text.includes("[[sdkerror]]")) {
            ack(frame.id, false, "sdk_error");
            continue;
          }
          if (text.includes("[[fail-interrupt]]")) failing.add("interrupt");
          if (text.includes("[[fail-stop]]")) failing.add("stop");
          const ackIt = () =>
            ack(frame.id, true, null, { uuid: "00000000-0000-4000-8000-000000000000" });
          if (text.includes("[[lateack]]")) {
            setTimeout(ackIt, 1500);
            continue;
          }
          ackIt();
          if (text.includes("[[silent]]")) continue;
          if (text.includes("[[die]]")) {
            setTimeout(() => process.exit(1), 20);
            continue;
          }
          send({
            t: "turn",
            phase: "started",
            at: now(),
            resultSubtype: null,
            isError: null,
            numTurns: null,
          });
          setState("working");
          if (!text.includes("[[long]]") && !text.includes("[[fail-interrupt]]"))
            setTimeout(() => endTurn("success"), 50);
        }
        if (frame.t === "interrupt") {
          if (state !== "working" && state !== "waiting") {
            ack(frame.id, false, "not_accepting");
            continue;
          }
          if (failing.has("interrupt")) {
            ack(frame.id, false, "sdk_error");
            continue;
          }
          ack(frame.id, true);
          endTurn("error_during_execution");
        }
        if (frame.t === "stop") {
          if (failing.has("stop")) {
            ack(frame.id, false, "sdk_error");
            continue;
          }
          ack(frame.id, true);
          setTimeout(() => exit("stop_command", 0), 20);
        }
      }
    });
  });
  server.listen(socketPath);
}
