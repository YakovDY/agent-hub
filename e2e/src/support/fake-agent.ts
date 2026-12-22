/**
 * A core with the reference plugin and its fake agent, for tests of interfaces (FB-106). No real
 * `claude` runs: the core's `claudeBin` is a stub that lists no agents.
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./paths.ts";

const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");

/** Starts the fake agent as its own process. `config` is the core's `config.json` for it. */
export async function startFakeAgent() {
  const dir = mkdtempSync(join(tmpdir(), "ah-ui-"));
  const socket = join(dir, "a.sock");
  const claudeBin = join(dir, "claude");
  writeFileSync(claudeBin, "#!/bin/sh\necho '[]'\n");
  chmodSync(claudeBin, 0o755);
  const child = spawn(process.execPath, [FAKE_AGENT, "--socket", socket, "--exit-with-parent"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once("data", () => resolve());
    child.once("exit", () => reject(new Error("the fake agent did not start")));
  });
  const script = async (cmd: string, body: Record<string, unknown> = {}) => {
    const connection = createConnection(socket);
    await new Promise((resolve) => connection.once("connect", resolve));
    let text = "";
    const reply = new Promise<Record<string, unknown>>((resolve) =>
      connection.on("data", (chunk) => {
        text += String(chunk);
        if (text.endsWith("\n")) resolve(JSON.parse(text));
      }),
    );
    connection.write(`${JSON.stringify({ rid: 1, cmd, ...body })}\n`);
    const answer = await reply;
    connection.destroy();
    return answer;
  };
  return {
    config: {
      configVersion: 2,
      providers: [PLUGIN],
      providerOptions: { reference: { agentSocket: socket }, claude: { claudeBin } },
    },
    /** As if the agent did it: a session, a request, ... */
    emit: (event: Record<string, unknown>) => script("script.emit", { event }),
    line: (session: string, role: string, text: string, extra: Record<string, unknown> = {}) =>
      script("script.line", { session, role, text, ...extra }),
    /** What the plugin told the agent to do, of one command. */
    async inbox(cmd: string): Promise<Array<Record<string, unknown>>> {
      const { inbox } = await script("script.inbox");
      return (inbox as Array<Record<string, unknown>>).filter((request) => request.cmd === cmd);
    },
    stop() {
      child.kill("SIGTERM");
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Polls `probe` until it gives something. */
export async function until<T>(
  what: string,
  probe: () => T | Promise<T>,
  ms = 20_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
