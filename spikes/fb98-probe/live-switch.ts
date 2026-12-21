// FB-98 D0 probe (real claude, haiku, 2 turns): a core started through `current` hosts a session; `current` moves to
// another version while the session host runs; the new core finds the host again and the session goes on.
// Usage: node --conditions=development spikes/fb98-probe/live-switch.ts <install dir with versions/1.0.0>
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HubClient } from "../../e2e/src/support/hub-client.ts";
import { cleanClaudeEnv, claudeBin, e2eDir } from "../../e2e/src/support/paths.ts";
const ROOT = process.argv[2] as string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T>(what: string, ms: number, f: () => Promise<T | null> | T | null): Promise<T> => { const d = Date.now() + ms; for (;;) { try { const v = await f(); if (v) return v; } catch {} if (Date.now() > d) throw new Error(`timeout: ${what}`); await sleep(150); } };
const home = mkdtempSync("/tmp/ahh-");
const offset = 1871, base = `http://127.0.0.1:${47800 + offset}`;
writeFileSync(join(home, "config.json"), JSON.stringify({ claudeBin: claudeBin(), swttch: { registryDir: join(home, "none") } }));
const start = async (version: string) => {
  const child = spawn(join(ROOT, "current/node/bin/node"), [join(ROOT, "current/packages/core/dist/main.js")], { cwd: home, env: { ...cleanClaudeEnv(), AGENT_HUB_HOME: home, AGENT_HUB_PORT_OFFSET: String(offset) }, stdio: ["ignore", "ignore", "inherit"] });
  const t = Date.now();
  await until("core up", 15_000, async () => (await fetch(`${base}/api/meta`)).ok || null);
  console.log(`core of ${version} up in ${Date.now() - t} ms, pid ${child.pid}`);
  return child;
};
const stop = (child: ReturnType<typeof spawn>) => new Promise((r) => { child.once("exit", r); child.kill("SIGTERM"); });
const ps = (_: string) => execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n").filter((l) => id !== "" && l.includes(`agent-hub-host ${id.slice(0, 8)}`)).map((l) => { const pid = l.trim().split(" ")[0] as string; return `${pid} runs ${execFileSync("lsof", ["-p", pid, "-Fn"], { encoding: "utf8" }).split("\n").find((n) => n.endsWith("/bin/node"))?.slice(1)}`; });
let id = "";
const web = async () => { const r = await fetch(`${base}/`); return `${r.status} ${(await r.text()).length} bytes`; };
let core = await start("1.0.0");
try {
  console.log("web client", await web());
  const client = await HubClient.pair(base, join(home, "admin.sock"), "fb98-probe");
  const project = e2eDir("fb98-probe"); mkdirSync(project, { recursive: true });
  const reg: any = await client.command("projects.register", { path: project });
  const launched: any = await client.command("sessions.launch", { projectId: reg.body.result.project.projectId, prompt: "Reply with the single word: one", trustFolder: true });
  console.log("launch", launched.status, launched.body?.error?.code ?? "");
  id = launched.body.result.sessionId;
  const session = async (): Promise<any> => ((await client.snapshot()) as any).sessions.find((s: any) => s.sessionId === id);
  await until("first turn", 90_000, async () => (await session())?.state === "idle" || null);
  console.log("first turn done, alert", (await session()).alert, "| host", ps(ROOT));
  cpSync(join(ROOT, "versions/1.0.0"), join(ROOT, "versions/1.0.1"), { recursive: true, verbatimSymlinks: true });
  await stop(core);
  rmSync(join(ROOT, "next"), { force: true }); symlinkSync("versions/1.0.1", join(ROOT, "next")); renameSync(join(ROOT, "next"), join(ROOT, "current"));
  core = await start("1.0.1");
  await client.signIn();
  console.log("core main", execFileSync("lsof", ["-p", String(core.pid), "-Fn"], { encoding: "utf8" }).split("\n").find((l) => l.includes("/node/bin/node")));
  console.log("after switch", JSON.stringify({ ...(await session()), title: undefined })); await until("relinked", 12_000, async () => (await session())?.steer?.canMessage !== false && (await session())?.live ? true : null);
  const sent: any = await client.command("sessions.sendMessage", { sessionId: id, text: "Reply with the single word: two" });
  console.log("message after the switch", sent.status, sent.body?.result?.delivery ?? sent.body?.error?.code);
  await sleep(500); await until("second turn", 90_000, async () => (await session())?.state === "idle" || null);
  console.log("second turn done, alert", (await session()).alert, "| host", ps(ROOT));
  console.log("stop", (await client.command("sessions.stop", { sessionId: id }) as any).status);
  await until("host gone", 20_000, () => ps(ROOT).length === 0 || null);
} catch (e) { console.log("FAIL", e); } finally { await stop(core); if (existsSync(join(home, "logs"))) console.log("log:", readFileSync(join(home, "logs", execFileSync("ls", [join(home, "logs")], { encoding: "utf8" }).split("\n").find((f) => f.startsWith("core")) as string), "utf8").split("\n").filter((l) => /host|link|launch|error|warn/.test(l)).slice(-25).join("\n")); rmSync(home, { recursive: true, force: true }); }
process.exit(0);
