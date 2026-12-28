/**
 * FB-83 R8: a really old hub linked with the present one. The old hub is a released bundle,
 * unpacked into a temp folder and run with its own Node, home and ports; the present one runs
 * from the sources. NO real `claude` runs, no tunnel, never the user's hub.
 *
 * The bundles are only read, from `~/.agent-hub-release/releases/<version>/` (darwin-arm64);
 * a version whose file is not there is skipped, so CI needs none. Run it before a release:
 * `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/machines-old.e2e.test.ts`.
 *
 * The rules under test: reading works in both directions, what the older side cannot do is
 * refused with a reason, and neither hub breaks.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AdminStatus,
  MachineList,
  PairRequestList,
  type Session,
  type Snapshot,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { adminRequest, HubClient } from "./support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "./support/paths.ts";

const RELEASES = join(homedir(), ".agent-hub-release", "releases");
const archive = (version: string) =>
  join(RELEASES, version, `agent-hub-${version}-darwin-arm64.tar.gz`);
const available = (version: string) =>
  process.platform === "darwin" && process.arch === "arm64" && existsSync(archive(version));

/**
 * The releases before 0.6.3 were built in the first, private repository, and their manifests name
 * its commits. The same commits here, after the history was rewritten (docs/decisions.md,
 * 2026-12-23).
 */
const REWRITTEN: Readonly<Record<string, string>> = {
  "0.3.1": "27e201e6bf0c9397c33af6fbe8e9da791f78d4fe",
  "0.4.0": "80b06e560ebbb14b756cfa44530b478780f69b65",
  "0.5.0": "57847ae14f03c83c479d0adb5f30412af52f0ee3",
  "0.6.1": "f667c744f04f409af45b21df0bca4546b909d89c",
};

/** `commit` when this repository has it, otherwise the commit it became. */
function commitHere(version: string, commit: string): string {
  try {
    execFileSync("git", ["-C", REPO_ROOT, "cat-file", "-e", `${commit}^{commit}`], {
      stdio: "ignore",
    });
    return commit;
  } catch {
    return REWRITTEN[version] ?? commit;
  }
}

async function until<T>(
  what: string,
  probe: () => Promise<T>,
  ms = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The release unpacked into its own temp folder; the archive is only read. */
function unpack(version: string): { root: string; commit: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "ah-old-"));
  execFileSync("tar", ["-xzf", archive(version), "-C", dir]);
  const [top] = readdirSync(dir);
  // Where an install puts it: there the core reports the release's own version.
  const root = join(dir, "install", "versions", version);
  mkdirSync(join(dir, "install", "versions"), { recursive: true });
  renameSync(join(dir, top as string), root);
  const manifest = JSON.parse(readFileSync(join(RELEASES, version, "manifest.json"), "utf8"));
  return { root, commit: commitHere(version, manifest.commit as string), dir };
}

/**
 * The reference plugin and its fake agent for one hub: as the release had them when `commit`
 * is given (they sit inside the bundle, so their imports find that release's contract).
 */
function reference(old?: { root: string; commit: string }): { plugin: string; agent: string } {
  const source = join("examples", "provider-reference");
  if (!old) {
    return {
      plugin: join(REPO_ROOT, source, "plugin.ts"),
      agent: join(REPO_ROOT, source, "fake-agent.ts"),
    };
  }
  const to = join(old.root, "reference");
  mkdirSync(to, { recursive: true });
  for (const name of ["package.json", "plugin.ts", "fake-agent.ts"]) {
    writeFileSync(
      join(to, name),
      execFileSync("git", ["-C", REPO_ROOT, "show", `${old.commit}:${source}/${name}`]),
    );
  }
  return { plugin: join(to, "plugin.ts"), agent: join(to, "fake-agent.ts") };
}

/** The fake agent as its own process, plus a script client. */
class FakeAgent {
  readonly dir = mkdtempSync(join(tmpdir(), "ah-ag-"));
  readonly socket = join(this.dir, "a.sock");
  private child: ChildProcess | null = null;

  async start(script: string): Promise<void> {
    this.child = spawn(process.execPath, [script, "--socket", this.socket, "--exit-with-parent"], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    await new Promise<void>((resolve) => this.child?.stdout?.once("data", () => resolve()));
  }

  async script(cmd: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const socket = createConnection(this.socket);
    await new Promise((resolve) => socket.once("connect", resolve));
    socket.setEncoding("utf8");
    const answer = new Promise<string>((resolve) => {
      let text = "";
      socket.on("data", (chunk: string) => {
        text += chunk;
        if (text.includes("\n")) resolve(text.slice(0, text.indexOf("\n")));
      });
    });
    socket.write(`${JSON.stringify({ rid: 1, cmd, ...body })}\n`);
    const reply = JSON.parse(await answer) as Record<string, unknown>;
    socket.destroy();
    return reply;
  }

  async got(cmd: string): Promise<Array<Record<string, unknown>>> {
    const inbox = (await this.script("script.inbox")).inbox as Array<Record<string, unknown>>;
    return inbox.filter((one) => one.cmd === cmd);
  }

  stop(): void {
    this.child?.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

interface Hub {
  core: DevCore;
  client: HubClient;
}

/**
 * A (the hub the user looks at) linked to B, which has the reference plugin. `old` names the
 * side that runs the released bundle.
 */
function linked(version: string, old: "a" | "b") {
  const made = {} as {
    a: Hub;
    b: Hub;
    pc: string;
    project: string;
    agent: FakeAgent;
    shared: string;
  };
  const dirs: string[] = [];

  beforeAll(async () => {
    const release = unpack(version);
    dirs.push(release.dir);
    const shared = e2eDir(`machines-old-${version}-${old}`);
    made.shared = shared;
    writeFileSync(join(shared, "notes.txt"), "from the other computer");
    const bin = mkdtempSync(join(tmpdir(), "ah-bin-"));
    const userHome = mkdtempSync(join(tmpdir(), "ah-user-"));
    dirs.push(bin, userHome);
    const claudeBin = join(bin, "claude");
    writeFileSync(claudeBin, "#!/bin/sh\necho '[]'\n");
    chmodSync(claudeBin, 0o755);
    const plugin = reference(old === "b" ? release : undefined);
    made.agent = new FakeAgent();
    await made.agent.start(plugin.agent);
    const hub = async (side: "a" | "b", config: Record<string, unknown>): Promise<Hub> => {
      const core = await startDevCore(config, {
        // No core of this test reads the user's own files.
        env: { HOME: userHome, USERPROFILE: userHome },
        ...(side === old ? { bundle: release.root } : {}),
      });
      return { core, client: await HubClient.pair(core.baseUrl, core.adminSock) };
    };
    [made.a, made.b] = await Promise.all([
      hub("a", { claudeBin }),
      hub("b", {
        configVersion: 2,
        providers: [plugin.plugin],
        providerOptions: {
          reference: { agentSocket: made.agent.socket },
          claude: { claudeBin },
        },
      }),
    ]);
    const { a, b, agent } = made;
    const registered = await b.client.command("projects.register", { path: shared });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    await agent.script("script.emit", {
      event: { ev: "session", id: "s1", cwd: shared, status: "idle", title: "over there" },
    });
    const asked = await a.client.command("machines.pair", { origin: b.core.baseUrl, label: "PC" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const waiting = PairRequestList.parse(
      (await b.client.http("GET", "/api/v1/pair/requests")).body,
    ).items;
    const answered = await b.client.command("devices.answerPairRequest", {
      requestId: waiting[0]?.requestId,
      accept: true,
    });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    made.pc = await until("online", async () => {
      const list = MachineList.parse((await a.client.http("GET", "/api/v1/machines")).body);
      return list.items[0]?.link === "online" ? list.items[0].id : null;
    });
    made.project = await until("their project", async () => {
      const found = (await a.client.snapshot()).projects.find((one) => one.provider === made.pc);
      return found?.projectId;
    });
    await until("their session", () => remote(made));
  }, 120_000);

  afterAll(async () => {
    await Promise.all([made.a?.core.dispose(), made.b?.core.dispose()]);
    made.agent?.stop();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  return made;
}

type World = ReturnType<typeof linked>;
type Answer = { status: number; body: unknown };

const s1 = (world: World) => `${world.pc}:p.reference.s1`;
const snap = (hub: Hub): Promise<Snapshot> => hub.client.snapshot();
const remote = async (world: World): Promise<Session | undefined> =>
  (await snap(world.a)).sessions.find((one) => one.sessionId === s1(world));
const codeOf = (answer: Answer) => [
  answer.status,
  (answer.body as { error?: { code: string } }).error?.code,
];
const get = (hub: Hub, path: string) =>
  fetch(`${hub.core.baseUrl}${path}`, {
    headers: { authorization: `Bearer ${hub.client.token}` },
  });
const upload = async (world: World, sessionId: string): Promise<Answer> => {
  const response = await fetch(
    `${world.a.core.baseUrl}/api/v1/uploads?sessionId=${encodeURIComponent(sessionId)}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${world.a.client.token}`, "x-upload-name": "a.txt" },
      body: "a file",
    },
  );
  return { status: response.status, body: await response.json() };
};

/** Reading, which every version with the link can do. */
function reads(world: World): void {
  it("shows the other hub's session and reads its conversation", async () => {
    expect(await remote(world)).toMatchObject({
      provider: world.pc,
      projectId: world.project,
      title: "over there",
    });
    await world.agent.script("script.line", {
      session: "s1",
      role: "assistant",
      text: "written over there",
    });
    const path = `/api/v1/sessions/${encodeURIComponent(s1(world))}/conversation`;
    await until("the line", async () =>
      (await (await get(world.a, path)).text()).includes("written over there"),
    );
  });
}

/** Both cores still answer, the link is up and no core logged a crash. */
function healthy(world: World): void {
  it("leaves both hubs healthy and linked", async () => {
    // FB-126: an older hub does not know the command, nor the event a newer one sends it.
    for (const hub of [world.a, world.b]) {
      const named = await hub.client.command("hub.configure", { deviceName: "Study" });
      expect([200, 404]).toContain(named.status);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    for (const hub of [world.a, world.b]) {
      expect((await fetch(`${hub.core.baseUrl}/api/meta`)).ok).toBe(true);
      expect(hub.core.child.exitCode).toBeNull();
      const bad = hub.core
        .logs()
        .filter((line) => /uncaught|fatal|provider_crash/i.test(String(line.msg)));
      expect(bad).toEqual([]);
    }
    const list = MachineList.parse((await world.a.client.http("GET", "/api/v1/machines")).body);
    expect(list.items[0]).toMatchObject({ link: "online", label: "PC" });
  });
}

/** R5 commands on a session of the other hub: they arrive once. */
function commands(world: World): void {
  it("sends a message, stops, continues and launches over there", async () => {
    const run = async (name: string, body: Record<string, unknown>) => {
      const answer = await world.a.client.command(name, body);
      expect(answer.status, `${name} ${JSON.stringify(answer.body)}`).toBe(200);
      return (answer.body as { result: { sessionId?: string } }).result;
    };
    await until("steerable", async () => (await remote(world))?.steer.message === true);
    await run("sessions.sendMessage", { sessionId: s1(world), text: "one" });
    expect(await world.agent.got("message")).toHaveLength(1);
    await run("sessions.stop", { sessionId: s1(world) });
    await until("resting", async () => (await remote(world))?.live === false);
    await run("sessions.continue", { sessionId: s1(world), text: "two" });
    expect(await world.agent.got("continue")).toHaveLength(1);
    const launched = await run("sessions.launch", {
      projectId: world.project,
      prompt: "three",
      options: { mode: "fast" },
    });
    expect(launched.sessionId).toMatch(new RegExp(`^${world.pc}:`));
    expect(await world.agent.got("launch")).toHaveLength(1);
  });
}

const OPTIONS = { timeout: 120_000 };

describe.skipIf(!available("0.3.1"))("a 0.3.1 hub as the other computer", OPTIONS, () => {
  const world = linked("0.3.1", "b");
  reads(world);

  it("offers no control and no files, and says which features are missing", async () => {
    expect((await remote(world))?.steer).toMatchObject({ message: false, stop: false });
    const info = (await snap(world.a)).providers?.find((one) => one.id === world.pc);
    expect(info?.capabilities.uploads ?? false).toBe(false);
    expect(info?.capabilities.artifacts ?? false).toBe(false);
    expect(info?.machine?.features).not.toContain("core-bytes-1");
    const said = await world.a.client.command("sessions.sendMessage", {
      sessionId: s1(world),
      text: "no",
    });
    expect(codeOf(said)).toEqual([422, "unsupported"]);
    expect(await world.agent.got("message")).toEqual([]);
  });

  it("tells doctor what the old hub lacks, without address or label", async () => {
    const status = await adminRequest(world.a.core.adminSock, "GET", "/admin/v1/status");
    const { machines } = AdminStatus.parse(status.body);
    expect(machines).toMatchObject([
      {
        id: world.pc,
        link: "online",
        version: "0.3.1",
        missing: ["core-control-1", "core-projects-1", "core-bytes-1"],
      },
    ]);
    expect(Object.keys(machines?.[0] ?? {})).not.toContain("origin");
  });

  it("refuses files and artifacts with a reason", async () => {
    expect(codeOf(await upload(world, s1(world)))).toEqual([409, "machine_outdated"]);
    const file = await get(world.a, `/api/v1/sessions/${s1(world)}/file?path=notes.txt`);
    expect(codeOf({ status: file.status, body: await file.json() })).toEqual([
      409,
      "machine_outdated",
    ]);
  });

  healthy(world);
});

describe.skipIf(!available("0.4.0"))("a 0.4.0 hub as the other computer", OPTIONS, () => {
  const world = linked("0.4.0", "b");
  reads(world);
  commands(world);

  it("refuses files with a reason and sends nothing", async () => {
    const info = (await snap(world.a)).providers?.find((one) => one.id === world.pc);
    expect(info?.capabilities.uploads ?? false).toBe(false);
    expect(info?.capabilities.artifacts ?? false).toBe(false);
    expect(codeOf(await upload(world, s1(world)))).toEqual([409, "machine_outdated"]);
    const before = (await world.agent.got("message")).length;
    const said = await world.a.client.command("sessions.sendMessage", {
      sessionId: s1(world),
      text: "with a file",
      attachments: ["upl_01J0000000000000000000000A"],
    });
    expect(codeOf(said)[0]).toBeGreaterThanOrEqual(400);
    expect((await world.agent.got("message")).length).toBe(before);
    const file = await get(world.a, `/api/v1/sessions/${s1(world)}/file?path=notes.txt`);
    expect(codeOf({ status: file.status, body: await file.json() })).toEqual([
      409,
      "machine_outdated",
    ]);
  });

  healthy(world);
});

describe.skipIf(!available("0.4.0"))("a 0.4.0 hub looking at the present one", OPTIONS, () => {
  const world = linked("0.4.0", "a");
  reads(world);
  commands(world);

  it("still refuses files by its own rule, and the present hub gets nothing", async () => {
    const before = (await world.agent.got("message")).length;
    const sent = await upload(world, s1(world));
    const said = await world.a.client.command("sessions.sendMessage", {
      sessionId: s1(world),
      text: "with a file",
      attachments: [
        (sent.body as { uploadId?: string }).uploadId ?? "upl_01J0000000000000000000000A",
      ],
    });
    expect(codeOf(said)).toEqual([422, "unsupported"]);
    expect((await world.agent.got("message")).length).toBe(before);
    const there = join(world.b.core.home, "uploads");
    const names = existsSync(there)
      ? readdirSync(there, { recursive: true, encoding: "utf8" })
      : [];
    expect(names.filter((name) => statSync(join(there, name)).isFile())).toEqual([]);
  });

  healthy(world);
});

// FB-94 B1: the present core drives every plugin through ops the older ones do not know.
for (const version of ["0.5.0", "0.6.1", "0.8.0", "0.9.0", "0.11.0", "0.12.0", "0.15.0"]) {
  for (const old of ["b", "a"] as const) {
    const name = `a ${version} hub ${old === "b" ? "as the other computer" : "looking at the present one"}`;
    describe.skipIf(!available(version))(name, OPTIONS, () => {
      const world = linked(version, old);
      reads(world);
      commands(world);

      it("carries a file with a message, once", async () => {
        const before = (await world.agent.got("message")).length;
        const sent = await upload(world, s1(world));
        expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
        const said = await world.a.client.command("sessions.sendMessage", {
          sessionId: s1(world),
          text: "with a file",
          attachments: [(sent.body as { uploadId: string }).uploadId],
        });
        expect(codeOf(said)).toEqual([200, undefined]);
        expect((await world.agent.got("message")).length).toBe(before + 1);
      });

      healthy(world);
    });
  }
}

const HOSTS_OF = ["0.5.0", "0.6.1", "0.8.0", "0.11.0", "0.12.0", "0.15.0"];

/**
 * FB-94 B1: an update and a rollback on one home, with Claude (the fake CLI) in hosts that
 * outlive the core: the host of the older release is driven by the present core, and the rows
 * either version wrote are read by the other.
 */
describe.each(HOSTS_OF)("a Claude session started by %s", (version) => {
  describe.skipIf(!available(version))("over an update", OPTIONS, () => {
    const cleanups: Array<() => void | Promise<void>> = [];
    afterAll(async () => {
      for (const cleanup of cleanups.reverse()) await cleanup();
    });

    it("takes messages, files, model and effort from the present core, and from the old one again", async () => {
      const release = unpack(version);
      // An install gets the Agent SDK from npm; here it is this checkout's.
      const sdk = "node_modules/@anthropic-ai/claude-agent-sdk";
      mkdirSync(join(release.root, "node_modules/@anthropic-ai"), { recursive: true });
      if (!existsSync(join(release.root, sdk))) {
        symlinkSync(join(REPO_ROOT, sdk), join(release.root, sdk));
      }
      const userHome = mkdtempSync(join(tmpdir(), "ah-user-"));
      const project = e2eDir(`update-${version}`);
      const cliLog = join(userHome, "cli.jsonl");
      cleanups.push(() => {
        for (const dir of [release.dir, userHome]) rmSync(dir, { recursive: true, force: true });
      });
      const env = { HOME: userHome, USERPROFILE: userHome, FAKE_CLAUDE_LOG: cliLog };
      const claudeBin = join(REPO_ROOT, "packages/session-host/test/fake-claude.mjs");
      let core = await startDevCore(
        { claudeBin },
        // A host's socket path has to stay short.
        { env, bundle: release.root, home: mkdtempSync("/tmp/ah-up-") },
      );
      cleanups.push(() => core.dispose());
      const client = await HubClient.pair(core.baseUrl, core.adminSock);
      const hosts = new Set<number>();
      cleanups.push(() => {
        for (const pid of hosts) {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            // gone
          }
        }
      });
      const run = async (name: string, body: Record<string, unknown>) => {
        const answer = await client.command(name, body);
        for (const line of core.logs()) {
          if (line.event === "host_spawned") hosts.add(line.hostPid as number);
        }
        expect(answer.status, `${name} ${JSON.stringify(answer.body)}`).toBe(200);
        return (answer.body as { result: Record<string, unknown> }).result;
      };
      const file = async (sessionId: string): Promise<string> => {
        const response = await fetch(`${core.baseUrl}/api/v1/uploads?sessionId=${sessionId}`, {
          method: "POST",
          headers: { authorization: `Bearer ${client.token}`, "x-upload-name": "a.txt" },
          body: "a file",
        });
        return ((await response.json()) as { uploadId: string }).uploadId;
      };
      /** What the CLI was told, as text. */
      const told = (): string[] =>
        (existsSync(cliLog) ? readFileSync(cliLog, "utf8").split("\n") : [])
          .filter((line) => line.startsWith('{"user"'))
          .map((line) => {
            const { user } = JSON.parse(line) as { user: string | Array<{ text?: string }> };
            return typeof user === "string" ? user : user.map((one) => one.text ?? "").join("");
          });
      const records = () => {
        const name = readdirSync(core.home).find((one) => /\.(db|sqlite)$/.test(one)) as string;
        const db = new DatabaseSync(join(core.home, name), { readOnly: true });
        try {
          return {
            hashes: (
              db.prepare("SELECT prompt_sha256 AS sha FROM hub_messages ORDER BY rowid").all() as {
                sha: string;
              }[]
            ).map((one) => one.sha),
            unsent: db.prepare("SELECT count(*) AS n FROM uploads WHERE sent_at IS NULL").get(),
          };
        } finally {
          db.close();
        }
      };
      const linkedAgain = (sessionId: string) =>
        until("linked", async () => {
          const one = (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
          return one?.holder === "host" && one.state === "idle" ? one : null;
        });
      /** The database as `update-run` copies it, and how many messages it knows of. */
      const saved = { at: 0, restore: () => {} };
      const copyDatabase = () => {
        const names = readdirSync(core.home).filter((one) =>
          /\.(db|sqlite)(-wal|-shm)?$/.test(one),
        );
        const copy = mkdtempSync(join(userHome, "backup-"));
        for (const name of names) copyFileSync(join(core.home, name), join(copy, name));
        saved.at = told().length;
        saved.restore = () => {
          for (const one of readdirSync(core.home)) {
            if (/\.(db|sqlite)(-wal|-shm)?$/.test(one)) rmSync(join(core.home, one));
          }
          for (const name of names) copyFileSync(join(copy, name), join(core.home, name));
        };
      };
      const swap = async (bundle?: string, whileStopped?: () => void) => {
        const reuse = { home: core.home, offset: core.offset };
        expect(await core.stop()).toBe(0);
        whileStopped?.();
        core = await startDevCore({}, { env, reuse, ...(bundle ? { bundle } : {}) });
        await client.signIn();
      };
      const say = async (sessionId: string, text: string) => {
        await linkedAgain(sessionId);
        await run("sessions.sendMessage", {
          sessionId,
          text,
          attachments: [await file(sessionId)],
        });
        await until(text, async () => told().at(-1)?.startsWith(text));
      };

      const registered = await run("projects.register", { path: project });
      const launched = await run("sessions.launch", {
        projectId: (registered.project as { projectId: string }).projectId,
        prompt: "from the old hub",
        effort: "high",
        trustFolder: true,
      });
      const sessionId = launched.sessionId as string;
      await say(sessionId, "old, with a file");

      await swap(undefined, copyDatabase);
      expect(await linkedAgain(sessionId)).toMatchObject({
        effort: "high",
        effortSource: "chosen",
      });
      await say(sessionId, "present, with a file");
      expect(
        await run("sessions.setModel", { sessionId, model: "fake-other-model", effort: "low" }),
      ).toMatchObject({ model: { value: "fake-other-model" }, effort: "low" });

      // FB-110: a host of 0.8.0 or newer says which mode it applied; the hosts of 0.5.0 and
      // 0.6.1 take the switch and the mode is not known.
      expect(await run("sessions.setPermissionMode", { sessionId, mode: "plan" })).toMatchObject({
        permissionMode: ["0.5.0", "0.6.1"].includes(version) ? null : "plan",
      });

      // Sent between the update and the rollback: the restored database never saw these.
      let lost: [number, number] = [0, 0];
      // 0.5.0 is not rolled back to by itself.
      if (version !== "0.5.0") {
        // The present database is newer, so a rollback brings back the copy the update made.
        lost = [saved.at, told().length];
        await swap(release.root, saved.restore);
        expect(await linkedAgain(sessionId)).toMatchObject({
          effort: "high",
          effortSource: "chosen",
        });
        await say(sessionId, "old again, with a file");
        await swap();
        await say(sessionId, "present again, with a file");
      }
      const { hashes, unsent } = records();
      expect(hashes).toEqual(
        told()
          .filter((_, index) => index < lost[0] || index >= lost[1])
          .map((text) => createHash("sha256").update(text, "utf8").digest("hex")),
      );
      expect(unsent).toEqual({ n: 0 });
      await run("sessions.stop", { sessionId });
    });
  });
});
