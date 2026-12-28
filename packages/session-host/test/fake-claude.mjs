#!/usr/bin/env node
/**
 * A fake `claude` speaking the stream-json control protocol the Agent SDK drives, shaped after
 * one real exchange recorded with a logging wrapper (Claude Code 2.1.333, SDK 0.3.333):
 * `control_request initialize` → `control_response`; each pushed `user` message is one turn
 * (`system/init`, `assistant`, `result`); `can_use_tool` goes out as a `control_request` and an
 * interrupt cancels it with `control_cancel_request`, then the turn ends
 * `error_during_execution`.
 *
 * Behaviour by markers in the prompt: `[[long]]` a Bash call that runs until interrupted (30 s
 * cap); `[[wait:N]]` the same call ending after N ms; `[[perm]]` a Bash call that asks
 * `can_use_tool` and waits; `[[ask]]` the same for AskUserQuestion; `[[slow]]` a reply after
 * 1.5 s; `[[silent]]` no output at all; `[[exit-mid-turn]]` exit 1 after `system/init`;
 * `[[self-turn]]` a reply, then a turn the CLI starts on its own; `[[fold]]` (sent mid-turn) is
 * folded into the running turn; `[[late-start:N]]` waits N ms before any output of the turn.
 * By model (argv): `fake-exit-before-init` exits 3 before
 * answering `initialize`. Anything else: a one-line reply.
 *
 * FB-24: `FAKE_CLAUDE_COMMANDS` (JSON) is the command list of the initialize answer;
 * `FAKE_CLAUDE_TERMINAL` (JSON) the init message's `terminal_slash_commands`; `[[cmds]]` makes
 * the turn push `system/commands_changed` with that list plus `late-skill`.
 *
 * FB-49 P8: `[[ratelimit]]` makes the turn push a `rate_limit_event` (fractions, epoch seconds).
 *
 * FB-49 P11: `get_context_usage` answers a synthetic fill (19 210 of 400 000) whose rows carry
 * names, paths and tool lists the host must not pass on; `FAKE_CLAUDE_CONTEXT` = `hang` (no
 * answer), `error` (control error), `bad` (maxTokens 0). `[[long-turn]]` pushes assistant
 * messages 2.2 s apart for 11 s.
 *
 * FB-115: when `initialize` asked for `promptSuggestions`, `[[suggest]]` sends a
 * `prompt_suggestion` 100 ms after the turn (`[[suggest:N]]` after N ms), `[[suggest-long]]` one
 * of 1001 characters.
 *
 * FB-95: `[[err-then-ok]]` puts the error on an earlier message only.
 * FB-95: `[[auth-fail]]` ends the turn `is_error` with `error: authentication_failed` on the message.
 *
 * FB-62: `FAKE_CLAUDE_LOG` names a file that gets each control request and user message content.
 *
 * When `FAKE_CLAUDE_RECORD` names a file, the fake writes its argv, env, pid and cwd there.
 * As a core's `claudeBin`, `agents --json` prints the file `FAKE_CLAUDE_AGENTS` names (the
 * test writes the rows), else `[]`.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
// The core's poll (`claude agents --json`) when the fake is a core's `claudeBin`.
if (argv[0] === "agents") {
  const rows = process.env.FAKE_CLAUDE_AGENTS;
  process.stdout.write(rows && existsSync(rows) ? readFileSync(rows, "utf8") : "[]\n");
  process.exit(0);
}
function flag(name) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === `--${name}`) return argv[i + 1] ?? null;
    if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
  }
  return null;
}

const sessionId = flag("session-id") ?? flag("resume") ?? randomUUID();
let model = flag("model") ?? "fake-model";
// FB-72: the applied effort, changed by `apply_flag_settings` and reported by `get_settings`.
let effort = flag("effort") ?? null;
let permissionMode = flag("permission-mode") ?? "default";

if (process.env.FAKE_CLAUDE_RECORD) {
  writeFileSync(
    process.env.FAKE_CLAUDE_RECORD,
    JSON.stringify({
      argv,
      env: process.env,
      pid: process.pid,
      ppid: process.ppid,
      cwd: process.cwd(),
    }),
  );
}

if (model === "fake-exit-before-init") process.exit(3);

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = () => ({ session_id: sessionId, uuid: randomUUID() });

/** The running turn: `interrupt()` ends it early. */
let current = null;
const turns = [];
let draining = false;
/** Open can_use_tool requests by request id. */
const asked = new Map();

function assistant(content, error) {
  write({
    type: "assistant",
    ...(error ? { error } : {}),
    message: {
      model,
      id: `msg_fake_${randomUUID().slice(0, 8)}`,
      type: "message",
      role: "assistant",
      content,
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    parent_tool_use_id: null,
    ...base(),
  });
}

function userBlocks(content) {
  write({
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    timestamp: new Date().toISOString(),
    ...base(),
  });
}

function result(subtype, text, isError) {
  const error = isError ?? subtype !== "success";
  write({
    type: "result",
    subtype,
    is_error: error,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    ...(error ? { errors: [] } : { result: text }),
    stop_reason: error ? "tool_use" : "end_turn",
    total_cost_usd: 0,
    usage: { input_tokens: 1, output_tokens: 1 },
    modelUsage: {},
    permission_denials: [],
    ...base(),
  });
  // Like the real CLI, a few non-turn messages follow a result.
  write({ type: "command_lifecycle", command_uuid: randomUUID(), state: "completed", ...base() });
  write({ type: "system", subtype: "session_state_changed", state: "idle", ...base() });
}

function init() {
  write({
    type: "system",
    subtype: "init",
    cwd: process.cwd(),
    tools: ["Bash", "AskUserQuestion"],
    mcp_servers: [],
    model,
    permissionMode,
    slash_commands: [],
    ...(process.env.FAKE_CLAUDE_TERMINAL
      ? { terminal_slash_commands: JSON.parse(process.env.FAKE_CLAUDE_TERMINAL) }
      : {}),
    apiKeySource: "none",
    claude_code_version: "fake",
    output_style: "default",
    agents: [],
    skills: [],
    plugins: [],
    ...base(),
  });
}

function interrupted(toolUseId) {
  userBlocks([
    {
      type: "tool_result",
      content: "The user doesn't want to proceed with this tool use.",
      is_error: true,
      tool_use_id: toolUseId,
    },
  ]);
  userBlocks([{ type: "text", text: "[Request interrupted by user for tool use]" }]);
  result("error_during_execution");
}

/** Resolves "interrupt" when the turn is interrupted, else the other promise's value. */
function untilInterrupt(turn, promise) {
  return Promise.race([turn.interrupted, promise]);
}

async function runTurn(text) {
  let interrupt = () => {};
  const turn = {
    interrupted: new Promise((resolve) => {
      interrupt = () => resolve("interrupt");
    }),
    interrupt: () => interrupt(),
  };
  current = turn;
  try {
    const late = /\[\[late-start:(\d+)\]\]/.exec(text);
    if (late) {
      const how = await untilInterrupt(
        turn,
        sleep(Number(late[1])).then(() => "done"),
      );
      if (how !== "done") return;
    }
    if (text.includes("[[silent]]")) {
      await turn.interrupted;
      return;
    }
    init();
    if (text.includes("[[ratelimit]]")) {
      write({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "allowed",
          resetsAt: 1797553200,
          rateLimitType: "five_hour",
          unifiedWindows: {
            five_hour: { utilization: 0.42, resetsAt: 1797553200, status: "allowed" },
            seven_day: { utilization: 0.18, resetsAt: 1798002000, status: "allowed" },
          },
        },
        ...base(),
      });
    }
    if (text.includes("[[cmds]]")) {
      const listed = process.env.FAKE_CLAUDE_COMMANDS
        ? JSON.parse(process.env.FAKE_CLAUDE_COMMANDS)
        : [];
      write({
        type: "system",
        subtype: "commands_changed",
        commands: [
          ...listed,
          { name: "late-skill", description: "Late one (project)", argumentHint: "" },
        ],
        ...base(),
      });
    }
    // FB-80: a background task that starts and ends inside the turn (invented texts).
    if (text.includes("[[bg]]")) {
      const task = { task_id: "bfake1", task_type: "local_bash", description: "invented" };
      const system = (subtype, fields) => write({ type: "system", subtype, ...fields, ...base() });
      system("background_tasks_changed", { tasks: [task] });
      system("task_started", { ...task, is_backgrounded: true });
      system("task_updated", { task_id: task.task_id, patch: { status: "completed" } });
      system("background_tasks_changed", { tasks: [] });
    }
    if (text.includes("[[exit-mid-turn]]")) {
      await sleep(20);
      process.exit(1);
    }
    const wait = /\[\[wait:(\d+)\]\]/.exec(text);
    if (text.includes("[[long]]") || wait) {
      const ms = wait ? Number(wait[1]) : 30_000;
      const toolUseId = `toolu_fake_${randomUUID().slice(0, 8)}`;
      assistant([
        { type: "tool_use", id: toolUseId, name: "Bash", input: { command: "sleep 30" } },
      ]);
      const how = await untilInterrupt(
        turn,
        sleep(ms).then(() => "done"),
      );
      if (how === "interrupt") return interrupted(toolUseId);
      userBlocks([
        { type: "tool_result", content: "slept", is_error: false, tool_use_id: toolUseId },
      ]);
      assistant([{ type: "text", text: "finished" }]);
      return result("success", "finished");
    }
    if (text.includes("[[perm]]") || text.includes("[[ask]]")) {
      const ask = text.includes("[[ask]]");
      const toolUseId = `toolu_fake_${randomUUID().slice(0, 8)}`;
      const toolName = ask ? "AskUserQuestion" : "Bash";
      const input = ask
        ? { questions: [{ question: "Pick one?", options: [{ label: "A" }, { label: "B" }] }] }
        : { command: "touch fake-perm.txt" };
      assistant([{ type: "tool_use", id: toolUseId, name: toolName, input }]);
      const requestId = randomUUID();
      const answered = new Promise((resolve) => asked.set(requestId, resolve));
      write({
        type: "control_request",
        request_id: requestId,
        request: {
          subtype: "can_use_tool",
          tool_name: toolName,
          display_name: toolName,
          input,
          permission_suggestions: [
            { type: "setMode", mode: "acceptEdits", destination: "session" },
          ],
          tool_use_id: toolUseId,
        },
      });
      const answer = await untilInterrupt(turn, answered);
      asked.delete(requestId);
      if (process.env.FAKE_CLAUDE_RECORD) {
        appendFileSync(
          `${process.env.FAKE_CLAUDE_RECORD}.answers`,
          `${JSON.stringify(answer === "interrupt" ? { interrupted: true, toolUseId } : { ...answer, toolUseId })}\n`,
        );
      }
      if (answer === "interrupt") {
        write({ type: "control_cancel_request", request_id: requestId });
        return interrupted(toolUseId);
      }
      if (answer.behavior === "allow") {
        userBlocks([
          {
            type: "tool_result",
            content: `allowed ${JSON.stringify(answer.updatedInput ?? {})}`,
            is_error: false,
            tool_use_id: toolUseId,
          },
        ]);
        assistant([{ type: "text", text: "allowed" }]);
        return result("success", "allowed");
      }
      userBlocks([
        {
          type: "tool_result",
          content: answer.message ?? "denied",
          is_error: true,
          tool_use_id: toolUseId,
        },
      ]);
      assistant([{ type: "text", text: "denied" }]);
      return result("success", "denied");
    }
    if (text.includes("[[auth-fail]]")) {
      // FB-95: a signed-out turn is a `success` result with `is_error` and the cause on the message.
      assistant([{ type: "text", text: "Not logged in" }], "authentication_failed");
      return result("success", "Not logged in", true);
    }
    if (text.includes("[[err-then-ok]]")) {
      // FB-95: the error was on an earlier message; a later one without it ends the memory of it.
      assistant([{ type: "text", text: "Not logged in" }], "authentication_failed");
      assistant([{ type: "text", text: "went on" }]);
      return result("success", "went on", true);
    }
    if (text.includes("[[slow]]")) {
      const how = await untilInterrupt(
        turn,
        sleep(1500).then(() => "done"),
      );
      if (how === "interrupt") {
        userBlocks([{ type: "text", text: "[Request interrupted by user]" }]);
        return result("error_during_execution");
      }
    }
    if (text.includes("[[long-turn]]")) {
      for (let i = 0; i < 5; i += 1) {
        assistant([{ type: "text", text: `step ${i}` }]);
        await sleep(2200);
      }
    }
    // FB-110: the agent changes the mode itself (leaving plan mode).
    if (text.includes("[[mode-change]]")) {
      write({ type: "system", subtype: "status", status: null, permissionMode: "plan", ...base() });
    }
    const reply = `fake reply (${text.length} chars)`;
    assistant([{ type: "text", text: reply }]);
    result("success", reply);
  } finally {
    current = null;
  }
}

/** FB-115: set by `initialize`. */
let suggestions = false;

function suggest(text) {
  if (!suggestions) return;
  const marker = /\[\[suggest(-long)?(?::(\d+))?\]\]/.exec(text);
  if (!marker) return;
  const suggestion = marker[1] ? "x".repeat(1001) : "  SECRET-NEXT add a test  ";
  setTimeout(
    () => write({ type: "prompt_suggestion", suggestion, ...base() }),
    Number(marker[2] ?? 100),
  );
}

async function drain() {
  if (draining) return;
  draining = true;
  while (turns.length > 0) {
    const text = turns.shift();
    await runTurn(text);
    suggest(text);
    // `[[self-turn]]`: the CLI starts one more turn on its own (e.g. a task notification).
    if (text.includes("[[self-turn]]")) {
      await sleep(300);
      await runTurn("(background task finished)");
    }
  }
  draining = false;
}

function respond(requestId, response) {
  write({
    type: "control_response",
    response: { subtype: "success", request_id: requestId, response },
  });
}

function onLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  // FB-62: `FAKE_CLAUDE_LOG` names a file; every control request (but `initialize`) and every
  // user message's content is appended to it as one JSON line.
  if (process.env.FAKE_CLAUDE_LOG) {
    if (message.type === "control_request" && message.request?.subtype !== "initialize") {
      appendFileSync(
        process.env.FAKE_CLAUDE_LOG,
        `${JSON.stringify({ control: message.request })}\n`,
      );
    } else if (message.type === "user") {
      appendFileSync(
        process.env.FAKE_CLAUDE_LOG,
        `${JSON.stringify({ user: message.message?.content })}\n`,
      );
    }
  }
  if (message.type === "control_request") {
    const request = message.request ?? {};
    if (request.subtype === "initialize") {
      suggestions = request.promptSuggestions === true;
      if (typeof request.title === "string") {
        write({
          type: "system",
          subtype: "session_title_changed",
          title: request.title,
          ...base(),
        });
      }
      respond(message.request_id, {
        commands: process.env.FAKE_CLAUDE_COMMANDS
          ? JSON.parse(process.env.FAKE_CLAUDE_COMMANDS)
          : [],
        agents: [],
        output_style: "default",
        available_output_styles: ["default"],
        models: [],
        account: {},
        pid: process.pid,
      });
      return;
    }
    // FB-72: `set_model` (a value starting with `bad` is refused like an unknown model),
    // `apply_flag_settings` ({effortLevel}) and `get_settings` ({applied}).
    if (request.subtype === "set_model") {
      if (typeof request.model === "string" && request.model.startsWith("bad")) {
        write({
          type: "control_response",
          response: {
            subtype: "error",
            request_id: message.request_id,
            error: `Model '${request.model}' not found`,
          },
        });
        return;
      }
      model = request.model ?? "fake-default-model";
      respond(message.request_id, {});
      return;
    }
    // FB-110: `set_permission_mode`. `auto` is refused like a mode the account lacks;
    // `FAKE_CLAUDE_MODE_ANSWER` answers with another mode than the asked one.
    if (request.subtype === "set_permission_mode") {
      if (request.mode === "auto") {
        write({
          type: "control_response",
          response: {
            subtype: "error",
            request_id: message.request_id,
            error: "Cannot set permission mode to auto",
          },
        });
        return;
      }
      // `none`: the answer names no mode and the old one stays. `stream`: the stream names the
      // new mode before an answer that names none.
      if (process.env.FAKE_CLAUDE_MODE_ANSWER === "stream") {
        permissionMode = request.mode;
        write({ type: "system", subtype: "status", status: null, permissionMode, ...base() });
        respond(message.request_id, {});
        return;
      }
      if (process.env.FAKE_CLAUDE_MODE_ANSWER === "none") {
        respond(message.request_id, {});
        return;
      }
      permissionMode = process.env.FAKE_CLAUDE_MODE_ANSWER ?? request.mode;
      respond(message.request_id, { mode: permissionMode });
      return;
    }
    if (request.subtype === "apply_flag_settings") {
      if (request.settings && "effortLevel" in request.settings) {
        effort = request.settings.effortLevel;
      }
      respond(message.request_id, {});
      return;
    }
    if (request.subtype === "get_settings") {
      respond(message.request_id, { effective: {}, sources: [], applied: { model, effort } });
      return;
    }
    if (request.subtype === "get_context_usage") {
      const mode = process.env.FAKE_CLAUDE_CONTEXT;
      if (mode === "hang") return;
      if (mode === "error") {
        write({
          type: "control_response",
          response: { subtype: "error", request_id: message.request_id, error: "boom SECRET-NAME" },
        });
        return;
      }
      respond(message.request_id, {
        totalTokens: 19210,
        maxTokens: mode === "bad" ? 0 : 400000,
        rawMaxTokens: 1000000,
        percentage: 5,
        model,
        categories: [
          {
            id: "system_prompt",
            name: "SECRET-NAME prompt",
            tokens: 5000,
            color: "x",
            kind: "used",
          },
          { id: "messages", name: "Messages", tokens: 14210, color: "x", kind: "used" },
          { id: "future_id", name: "SECRET-NAME other", tokens: 4, color: "x", kind: "used" },
          { name: "SECRET-NAME no id", tokens: 6, color: "x", kind: "used" },
          { id: "mcp_tools", name: "mcp", tokens: 900, color: "x", kind: "deferred" },
          { id: "free_space", name: "Free space", tokens: 380790, color: "x", kind: "free" },
          { id: "autocompact_buffer", name: "Buffer", tokens: 20000, color: "x", kind: "buffer" },
        ],
        memoryFiles: [{ path: "/Users/secret/SECRET-NAME/CLAUDE.md", type: "p", tokens: 5 }],
        mcpTools: [{ name: "SECRET-NAME__tool", serverName: "SECRET-NAME", tokens: 3 }],
      });
      return;
    }
    if (request.subtype === "interrupt") {
      current?.interrupt();
      respond(message.request_id, { still_queued: [] });
      return;
    }
    respond(message.request_id, {});
    return;
  }
  if (message.type === "control_response") {
    const response = message.response ?? {};
    const resolve = asked.get(response.request_id);
    if (resolve) resolve(response.response ?? {});
    return;
  }
  if (message.type === "user") {
    const content = message.message?.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((block) => block.text ?? "").join("")
          : "";
    // `[[fold]]`: a message sent mid-turn that the CLI folds into the running turn.
    if (text.includes("[[fold]]") && current !== null) return;
    turns.push(text);
    void drain();
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.trim()) onLine(line);
  }
});
process.stdin.on("end", () => {
  setTimeout(() => process.exit(0), 20);
});
