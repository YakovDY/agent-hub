// FB-95 probe 3, empty temporary profile, no turn, no model request:
// (a) does the no-turn listing run start project hooks and .mcp.json servers in a new folder, per settingSources;
// (b) does accountInfo() see a sign-in configured in the user's settings.json when settings are not loaded.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
const base = realpathSync(mkdtempSync("/tmp/fb95-"));
const bin = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
const env0 = { ...process.env };
for (const k of Object.keys(env0)) if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$)/.test(k)) delete env0[k];
async function run(cwd, profile, settingSources, ask) {
  let release;
  const gate = new Promise((r) => (release = r));
  const prompt = { [Symbol.asyncIterator]: () => ({ next: () => gate.then(() => ({ done: true, value: undefined })) }) };
  const q = query({ prompt, options: { cwd, persistSession: false, settingSources, pathToClaudeCodeExecutable: bin, env: { ...env0, CLAUDE_CONFIG_DIR: profile } } });
  const value = await ask(q);
  await new Promise((r) => setTimeout(r, 2500));
  release();
  q.close();
  return value;
}
const jobs = [["user", "project", "local"], ["user"], []].map(async (sources, i) => {
  const cwd = join(base, `w${i}`), profile = join(base, `p${i}`), hook = join(base, `hook${i}`), mcp = join(base, `mcp${i}`);
  mkdirSync(join(cwd, ".claude"), { recursive: true }); mkdirSync(profile);
  writeFileSync(join(cwd, ".claude/settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `touch "${hook}"` }] }] } }));
  writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { p: { command: "/bin/sh", args: ["-c", `touch "${mcp}"; cat >/dev/null`] } } }));
  const models = await run(cwd, profile, sources, async (q) => (await q.supportedModels()).length);
  return `listing ${JSON.stringify(sources)}: models ${models}, project hook ran ${existsSync(hook)}, .mcp.json server started ${existsSync(mcp)}`;
});
const auth = [["apiKeyHelper", { apiKeyHelper: "echo sk-ant-fake" }], ["env token", { env: { ANTHROPIC_AUTH_TOKEN: "fake" } }], ["bedrock", { env: { CLAUDE_CODE_USE_BEDROCK: "1" } }]];
for (const [name, settings] of auth) for (const sources of [[], ["user"]]) jobs.push((async () => {
  const profile = mkdtempSync(join(base, "a-")); writeFileSync(join(profile, "settings.json"), JSON.stringify(settings));
  return `account, ${name} in settings.json, sources ${JSON.stringify(sources)}: ${JSON.stringify(await run(base, profile, sources, (q) => q.accountInfo()))}`;
})());
for (const line of await Promise.all(jobs)) console.log(line);
rmSync(base, { recursive: true, force: true });
