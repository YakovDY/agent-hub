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
 *
 * Permission requests (E03): `[[perm]]` starts a turn that asks one `permission.request` for
 * `Bash` `touch fake-perm.txt` with one session-scope suggestion (`setMode acceptEdits`);
 * `[[perm-all]]` offers one suggestion per destination (session, localSettings,
 * projectSettings, userSettings, cliArg); `[[perm-nosession]]` offers none of destination
 * session; `[[perm-agent]]` asks for a subagent (`agentId` `agent_sub_1`); `[[perm-ask]]` asks
 * for `AskUserQuestion`; `[[marks]]` puts unseen characters into the command and reason; `[[perm-noack]]` leaves the next `permission.answer` unacked (the
 * request stays pending). Every `permission.answer` is appended to
 * `<hostsDir>/<sessionId>.answers.jsonl`; an answered request closes with
 * `permission.closed {answered, core}` before its ack (as the real host), an interrupt closes
 * every pending one with `{interrupted, core}` (so does a stop with `interrupt` while the turn
 * runs), every exit closes the rest `{cancelled, core}` before `exiting` (as the real host),
 * and `ready.pending` lists the open ones.
 *
 * FB-62: `ready.hostVersion` is `FAKE_HOST_VERSION` (default `0.2.0`); a `message` frame's
 * `images` go into the messages log and `set_additional_directories` into `<logDir>/fake-<sessionId>.dirs.jsonl`.
 *
 * At start it writes `<logDir>/fake-<sessionId>.spec.json` = `{spec, cwd, pwd}` (its spec, working
 * directory and `PWD`) so tests can check how the launcher started it.
 */
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const input = readFileSync(0, "utf8");
const spec = JSON.parse(input.split("\n")[0]);
// What it was started with (E02 story 4 checks a continue's spec, cwd and PWD).
writeFileSync(
  join(spec.logDir, `fake-${spec.sessionId}.spec.json`),
  JSON.stringify({ spec, cwd: process.cwd(), pwd: process.env.PWD ?? null }),
);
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
  /** Open permission requests by `requestId`, and the ids already closed. */
  const pending = new Map();
  const closedIds = new Set();
  let skipAcks = 0;
  let requestSeq = 0;
  const answersPath = join(spec.hostsDir, `${spec.sessionId}.answers.jsonl`);
  const messagesPath = join(spec.logDir, `fake-${spec.sessionId}.messages.jsonl`);
  const now = () => new Date().toISOString();
  const send = (frame) => core?.write(`${JSON.stringify(frame)}\n`);
  const setState = (next, waitingFor = null) => {
    state = next;
    send({ t: "state", state: next, waitingFor, at: now() });
  };
  const SUGGESTIONS = {
    session: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
    all: [
      { type: "setMode", mode: "acceptEdits", destination: "session" },
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "touch:*" }],
        behavior: "allow",
        destination: "localSettings",
      },
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "touch:*" }],
        behavior: "allow",
        destination: "projectSettings",
      },
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "touch:*" }],
        behavior: "allow",
        destination: "userSettings",
      },
      { type: "addDirectories", directories: ["/tmp"], destination: "cliArg" },
    ],
    none: [
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "touch:*" }],
        behavior: "allow",
        destination: "localSettings",
      },
      { type: "setMode", mode: "acceptEdits", destination: "projectSettings" },
    ],
  };
  const askPermission = (text) => {
    requestSeq += 1;
    const ask = text.includes("[[perm-ask]]");
    const input = ask
      ? { questions: [{ question: "Pick one?", options: [{ label: "A" }, { label: "B" }] }] }
      : { command: text.includes("[[marks]]") ? "echo \u202e ok" : "touch fake-perm.txt" };
    const request = {
      t: "permission.request",
      requestId: `req_${requestSeq}_${process.pid}`,
      toolUseId: `toolu_fake_${requestSeq}_${process.pid}`,
      toolName: ask ? "AskUserQuestion" : "Bash",
      agentId: text.includes("[[perm-agent]]") ? "agent_sub_1" : null,
      inputPreview: JSON.stringify(input),
      input,
      suggestions: text.includes("[[perm-all]]")
        ? SUGGESTIONS.all
        : text.includes("[[perm-nosession]]")
          ? SUGGESTIONS.none
          : SUGGESTIONS.session,
      decisionReason: text.includes("[[marks]]")
        ? "Runs \u200b it"
        : "The agent wants to run a command",
      at: now(),
    };
    pending.set(request.requestId, request);
    send(request);
    setState("waiting", ask ? "question" : "permission_prompt");
  };
  const closePending = (reason) => {
    for (const requestId of [...pending.keys()]) {
      pending.delete(requestId);
      closedIds.add(requestId);
      send({ t: "permission.closed", requestId, reason, by: "core" });
    }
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
    // As the real host: every pending request closes `cancelled` before `exiting`.
    closePending("cancelled");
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
              hostVersion: process.env.FAKE_HOST_VERSION ?? "0.2.0",
              sessionId: spec.sessionId,
              // `FAKE_HOST_READY_PID`: pose as another host holding the socket (E02 story 4).
              pid: process.env.FAKE_HOST_READY_PID
                ? Number(process.env.FAKE_HOST_READY_PID)
                : process.pid,
              claudePid: null,
              projectRoot: spec.projectRoot,
              cwd: spec.model === "wrong-cwd" ? "/nonexistent/outside-every-root" : spec.cwd,
              origin: spec.mode,
              startedAt: now(),
              state,
              waitingFor: null,
              permissionMode: spec.permissionMode ?? null,
              bypassAllowed: spec.permissionMode === "bypassPermissions",
              model: spec.model ?? null,
              pending: [...pending.values()],
              lastTurn: null,
            });
          if (spec.model === "late-ready") setTimeout(sendReady, 1500);
          else sendReady();
          continue;
        }
        if (frame.t === "ping") send({ t: "pong" });
        if (frame.t === "message") {
          const text = frame.text;
          // Every message is appended to `<logDir>/fake-<sessionId>.messages.jsonl` (E04 story 3).
          // FB-62: `images` (path and media type) are recorded when the frame carries them.
          appendFileSync(
            messagesPath,
            `${JSON.stringify(frame.images ? { text, images: frame.images } : { text })}\n`,
          );
          if (text.includes("[[noack]]")) continue;
          if (text.includes("[[busy]]")) {
            ack(frame.id, false, "not_accepting");
            continue;
          }
          if (text.includes("[[sdkerror]]")) {
            ack(frame.id, false, "sdk_error");
            continue;
          }
          if (text.includes("[[perm-noack]]")) skipAcks += 1;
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
          if (text.includes("[[perm")) {
            setTimeout(() => askPermission(text), 20);
            continue;
          }
          if (!text.includes("[[long]]") && !text.includes("[[fail-interrupt]]"))
            setTimeout(() => endTurn("success"), 50);
        }
        if (frame.t === "permission.answer") {
          appendFileSync(answersPath, `${JSON.stringify(frame)}\n`);
          if (skipAcks > 0) {
            skipAcks -= 1;
            continue;
          }
          if (!pending.has(frame.requestId)) {
            ack(
              frame.id,
              false,
              closedIds.has(frame.requestId) ? "already_closed" : "no_such_request",
            );
            continue;
          }
          pending.delete(frame.requestId);
          closedIds.add(frame.requestId);
          send({
            t: "permission.closed",
            requestId: frame.requestId,
            reason: "answered",
            by: "core",
          });
          ack(frame.id, true);
          if (pending.size === 0) {
            setState("working");
            setTimeout(() => endTurn("success"), 20);
          }
        }
        if (frame.t === "set_additional_directories") {
          // FB-62: recorded in `<logDir>/fake-<sessionId>.dirs.jsonl`; `FAKE_HOST_NO_DIRS` acts as an old host.
          appendFileSync(
            join(spec.logDir, `fake-${spec.sessionId}.dirs.jsonl`),
            `${JSON.stringify({ directories: frame.directories })}\n`,
          );
          if (process.env.FAKE_HOST_NO_DIRS) ack(frame.id, false, "bad_frame");
          else ack(frame.id, true);
        }
        // FB-110: `auto` is refused like a mode the account lacks.
        if (frame.t === "set_permission_mode") {
          if (frame.mode === "auto") ack(frame.id, false, "bad_frame");
          else ack(frame.id, true, null, { permissionMode: frame.mode });
        }
        if (frame.t === "set_model") ack(frame.id, true, null, { model: frame.model });
        if (frame.t === "set_effort") {
          // FB-49 P6b: `FAKE_HOST_NO_EFFORT` refuses the effort frame after the model frame took.
          if (process.env.FAKE_HOST_NO_EFFORT) ack(frame.id, false, "not_accepting");
          else ack(frame.id, true, null, { effort: frame.level });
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
          closePending("interrupted");
          ack(frame.id, true);
          endTurn("error_during_execution");
        }
        if (frame.t === "stop") {
          if (failing.has("stop")) {
            ack(frame.id, false, "sdk_error");
            continue;
          }
          // As the real host: a stop that interrupts a waiting turn closes `interrupted` first.
          if (frame.interrupt && (state === "working" || state === "waiting")) {
            closePending("interrupted");
          }
          ack(frame.id, true);
          setTimeout(() => exit("stop_command", 0), 20);
        }
      }
    });
  });
  server.listen(socketPath);
}
