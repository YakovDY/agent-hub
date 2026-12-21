// FB-95 probe: what a signed-out Claude Code says to the SDK, to the hooks and to a no-turn run.
// Uses an empty temporary profile (CLAUDE_CONFIG_DIR); never touches the user's login. No model request.
// Usage: node spikes/fb95-probe/signed-out.mjs
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const base = realpathSync(mkdtempSync("/tmp/fb95-"));
const profile = join(base, "profile");
const cwd = join(base, "project");
mkdirSync(profile);
mkdirSync(join(cwd, ".claude"), { recursive: true });
const hookLog = join(base, "hooks.jsonl");
const script = join(base, "hook.sh");
writeFileSync(script, `#!/bin/sh\ncat >> "${hookLog}"; echo >> "${hookLog}"\n`);
chmodSync(script, 0o755);
const events = ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "Notification", "SessionEnd"];
writeFileSync(
  join(cwd, ".claude/settings.json"),
  JSON.stringify({ hooks: Object.fromEntries(events.map((e) => [e, [{ hooks: [{ type: "command", command: script }] }]])) }),
);
const claudeBin = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
const env = { ...process.env, CLAUDE_CONFIG_DIR: profile };
for (const key of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$)/.test(key)) delete env[key];

function input(texts) {
  let release;
  const gate = new Promise((r) => (release = r));
  return {
    release: () => release(),
    async *[Symbol.asyncIterator]() {
      for (const t of texts) yield { type: "user", message: { role: "user", content: t }, parent_tool_use_id: null };
      await gate;
    },
  };
}
const shape = (o) => (o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, /mail|organi/i.test(k) ? `<${typeof v}>` : v])) : o);

console.log("version", execFileSync(claudeBin, ["--version"], { encoding: "utf8" }).trim());
{
  const feed = input([]);
  const t = Date.now();
  const q = query({ prompt: feed, options: { cwd: base, persistSession: false, settingSources: [], pathToClaudeCodeExecutable: claudeBin, env } });
  console.log("signed out, no turn: accountInfo", JSON.stringify(shape(await q.accountInfo().catch((e) => ({ threw: e.message })))));
  const usage = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }).catch((e) => ({ threw: e.message }));
  console.log("signed out, no turn: usage", JSON.stringify(shape(usage)).slice(0, 600), `${Date.now() - t} ms`);
  feed.release();
  q.close();
}
{
  const feed = input(["hello"]);
  const q = query({ prompt: feed, options: { cwd, pathToClaudeCodeExecutable: claudeBin, env, settingSources: ["user", "project", "local"] } });
  for await (const m of q) {
    if (m.type === "system" && m.subtype === "init") console.log("init", JSON.stringify({ apiKeySource: m.apiKeySource, model: m.model }));
    else console.log(m.type, JSON.stringify({ ...m, session_id: undefined, uuid: undefined, usage: undefined, modelUsage: undefined }).slice(0, 900));
    if (m.type === "result") { feed.release(); break; }
  }
  q.close();
  await new Promise((r) => setTimeout(r, 1500));
}
if (existsSync(hookLog)) for (const line of readFileSync(hookLog, "utf8").split("\n").filter(Boolean)) {
  const p = JSON.parse(line);
  if (p.hook_event_name !== "SessionStart") console.log("hook", JSON.stringify(p));
  else console.log("hook SessionStart keys", Object.keys(p).join(","));
}
const claudeJson = join(profile, ".claude.json");
if (existsSync(claudeJson)) {
  const j = JSON.parse(readFileSync(claudeJson, "utf8"));
  console.log(".claude.json keys", Object.keys(j).join(","));
  console.log("projects", JSON.stringify(j.projects));
}
const files = execFileSync("find", [join(profile, "projects"), "-name", "*.jsonl"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
for (const f of files) for (const line of readFileSync(f, "utf8").split("\n").filter(Boolean)) {
  const r = JSON.parse(line);
  if (r.type === "assistant") console.log("transcript assistant", JSON.stringify({ ...r, cwd: undefined, sessionId: undefined }).slice(0, 900));
}
rmSync(base, { recursive: true, force: true });
