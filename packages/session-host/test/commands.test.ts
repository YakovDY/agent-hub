/**
 * FB-24: the host reports the session's command list (synthetic names only): after the SDK
 * init, replaced on `commands_changed`, replayed to a new connection, and never logged.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type HostClient, startHost, type TestHost } from "./support.ts";

const LIST = [
  {
    name: "synthetic-skill",
    description: "Does a synthetic thing (project)",
    descriptionEnding: " (project)",
    argumentHint: "<x>",
  },
  { name: "synthetic-builtin", description: "A built-in", argumentHint: "", builtin: true },
];

const hosts: TestHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const target of hosts.splice(0)) await target.dispose();
});

async function open(env: Record<string, string>): Promise<{ h: TestHost; client: HostClient }> {
  const h = await startHost({ env });
  hosts.push(h);
  const client = await h.connect();
  clients.push(client);
  await client.waitFor((f) => f.t === "ready");
  return { h, client };
}

/** The full suite runs many fake hosts at once; the default 10 s wait flaked under that load. */
const SLOW_MS = 25_000;

describe("session host command list (FB-24)", { timeout: 60_000 }, () => {
  it("reports the list after init and replays it to a new connection", async () => {
    const { h, client } = await open({ FAKE_CLAUDE_COMMANDS: JSON.stringify(LIST) });
    const frame = await client.waitFor((f) => f.t === "commands", SLOW_MS);
    expect(frame.commands).toEqual([
      {
        name: "synthetic-skill",
        description: "Does a synthetic thing (project)",
        descriptionEnding: " (project)",
        argumentHint: "<x>",
      },
      { name: "synthetic-builtin", description: "A built-in", builtin: true },
    ]);
    expect(frame.terminalOnly).toBeNull();
    await client.close();
    const again = await h.connect();
    clients.push(again);
    await again.waitFor((f) => f.t === "ready" || f.t === "error", SLOW_MS);
    const replay = await again.waitFor((f) => f.t === "commands", SLOW_MS);
    expect((replay.commands as unknown[]).length).toBe(2);
  });

  it("replaces the list on commands_changed and takes terminal-only names from init", async () => {
    const { client } = await open({
      FAKE_CLAUDE_COMMANDS: JSON.stringify(LIST),
      FAKE_CLAUDE_TERMINAL: JSON.stringify(["synthetic-builtin"]),
    });
    await client.waitFor((f) => f.t === "commands", SLOW_MS);
    const from = client.frames.length;
    await client.command({ t: "message", text: "go [[cmds]]", msgId: "msg_1" });
    const replaced = await client.waitFor(
      (f) => f.t === "commands" && (f.commands as unknown[]).length === 3,
      10_000,
      from,
    );
    expect((replaced.commands as Array<{ name: string }>).map((c) => c.name)).toContain(
      "late-skill",
    );
    const withTerminal = client.frames
      .slice(from)
      .filter((f) => f.t === "commands" && Array.isArray(f.terminalOnly));
    expect(withTerminal.length).toBeGreaterThan(0);
    expect(withTerminal.at(-1)?.terminalOnly).toEqual(["synthetic-builtin"]);
  });

  it("logs only the count, never a name or a description", async () => {
    const { h, client } = await open({ FAKE_CLAUDE_COMMANDS: JSON.stringify(LIST) });
    await client.waitFor((f) => f.t === "commands", SLOW_MS);
    const dir = join(h.dir, "logs");
    const log = readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .join("\n");
    expect(log).toContain("commands_reported");
    expect(log).not.toContain("synthetic-skill");
    expect(log).not.toContain("synthetic thing");
  });
});
