// FB-95 probe 2: (a) a login the API rejects, and the other account errors, against a local fake API;
// (b) whether `.mcp.json` and project hooks start in a folder with no trust record; (c) the KEYS (never values)
// of accountInfo for the signed-in account and for an API key. Empty temporary profile for a and b; no model request.
import { mkdirSync, mkdtempSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const base = realpathSync(mkdtempSync("/tmp/fb95-"));
const claudeBin = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
const clean = () => { const env = { ...process.env }; for (const key of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$)/.test(key)) delete env[key]; return env; };
function input(texts) {
  let release; const gate = new Promise((r) => (release = r));
  return { release: () => release(), async *[Symbol.asyncIterator]() { for (const t of texts) yield { type: "user", message: { role: "user", content: t }, parent_tool_use_id: null }; await gate; } };
}
const cases = [
  [401, { type: "authentication_error", message: "OAuth token has expired." }],
  [401, { type: "authentication_error", message: "invalid x-api-key" }],
  [403, { type: "permission_error", message: "OAuth authentication is currently not allowed for this organization." }],
  [400, { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." }],
];
let answer = cases[0];
const server = createServer((req, res) => { req.resume(); req.on("end", () => { res.writeHead(answer[0], { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: answer[1] })); }); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;
let n = 0;
for (const c of cases) for (const cred of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]) {
  answer = c;
  const profile = join(base, `p${n++}`); const cwd = join(base, `w${n}`);
  mkdirSync(profile); mkdirSync(join(cwd, ".claude"), { recursive: true });
  const log = join(base, `h${n}`);
  writeFileSync(join(cwd, ".claude/settings.json"), JSON.stringify({ hooks: { StopFailure: [{ hooks: [{ type: "command", command: `cat > "${log}"` }] }] } }));
  const env = { ...clean(), CLAUDE_CONFIG_DIR: profile, ANTHROPIC_BASE_URL: url, [cred]: "sk-ant-fake", CLAUDE_CODE_MAX_RETRIES: "0" };
  const feed = input(["hello"]); const q = query({ prompt: feed, options: { cwd, pathToClaudeCodeExecutable: claudeBin, env, settingSources: ["project"] } });
  const info = await q.accountInfo(); const seen = [];
  for await (const m of q) {
    if (m.type === "assistant") seen.push(`assistant.error=${m.error}`);
    if (m.type === "result") { seen.push(`result ${m.subtype} is_error=${m.is_error} api_error=${m.api_error} status=${m.api_error_status} text=${String(m.result).slice(0, 110)}`); feed.release(); break; }
  }
  q.close(); await new Promise((r) => setTimeout(r, 600));
  console.log(cred, c[0], c[1].type, "|", seen.join(" | "), "| hook error=", existsSync(log) ? JSON.parse(readFileSync(log, "utf8")).error : "none", "| account", JSON.stringify(info));
}
server.close();
{
  const profile = join(base, "t"); const cwd = join(base, "trust"); mkdirSync(profile); mkdirSync(join(cwd, ".claude"), { recursive: true });
  const mark = join(base, "mcp-started"); const hook = join(base, "hook-ran");
  writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { probe: { command: "/bin/sh", args: ["-c", `touch "${mark}"; cat >/dev/null`] } } }));
  writeFileSync(join(cwd, ".claude/settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `touch "${hook}"` }] }] } }));
  const feed = input(["hello"]); const q = query({ prompt: feed, options: { cwd, pathToClaudeCodeExecutable: claudeBin, env: { ...clean(), CLAUDE_CONFIG_DIR: profile }, settingSources: ["user", "project", "local"] } });
  for await (const m of q) { if (m.type === "system" && m.subtype === "init") console.log("untrusted folder: mcp_servers", JSON.stringify(m.mcp_servers)); if (m.type === "result") { feed.release(); break; } }
  q.close(); await new Promise((r) => setTimeout(r, 800));
  const j = JSON.parse(readFileSync(join(profile, ".claude.json"), "utf8"));
  console.log("untrusted folder: hook ran", existsSync(hook), "mcp process started", existsSync(mark), "trust record written", j.projects ?? "none");
}
{
  const feed = input([]); const q = query({ prompt: feed, options: { cwd: base, persistSession: false, settingSources: [], pathToClaudeCodeExecutable: claudeBin, env: clean() } });
  const info = await q.accountInfo(); feed.release(); q.close();
  console.log("signed-in account: keys", Object.keys(info).join(","), "| tokenSource", info.tokenSource, "| apiProvider", info.apiProvider);
}
rmSync(base, { recursive: true, force: true });
