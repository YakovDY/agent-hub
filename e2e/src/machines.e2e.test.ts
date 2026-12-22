/**
 * FB-83 R3: the projects and sessions of another hub. Two real cores from source on loopback,
 * each with its own home; B has the reference plugin and its fake agent. NO real `claude` runs,
 * no tunnel, never the user's hub. Both cores are on this Mac, so "the same path on both
 * computers" is one real folder registered twice.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MachineList,
  MachinesPairAccepted,
  PairRequestList,
  type Project,
  type Session,
  type Snapshot,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { HubClient } from "./support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "./support/paths.ts";

const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");
const MANY = 500;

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

/** The fake agent as its own process, plus a script client for `emit`. */
class FakeAgent {
  readonly dir = mkdtempSync(join(tmpdir(), "ah-ag-"));
  readonly socket = join(this.dir, "a.sock");
  private child: ChildProcess | null = null;

  async start(): Promise<void> {
    this.child = spawn(
      process.execPath,
      [FAKE_AGENT, "--socket", this.socket, "--exit-with-parent"],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    await new Promise<void>((resolve) => this.child?.stdout?.once("data", () => resolve()));
  }

  async session(id: string, body: Record<string, unknown> = {}): Promise<void> {
    const socket = createConnection(this.socket);
    await new Promise((resolve) => socket.once("connect", resolve));
    const answer = new Promise((resolve) => socket.once("data", resolve));
    socket.write(
      `${JSON.stringify({ rid: 1, cmd: "script.emit", event: { ev: "session", id, ...body } })}\n`,
    );
    await answer;
    socket.destroy();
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

describe.skipIf(process.platform === "win32")(
  "projects and sessions of another hub",
  { timeout: 150_000 },
  () => {
    const agent = new FakeAgent();
    let bin: string;
    let shared: string;
    let only: string;
    let a: Hub;
    let b: Hub;
    let pc: string;

    async function hub(config: Record<string, unknown>): Promise<Hub> {
      const core = await startDevCore(config);
      return { core, client: await HubClient.pair(core.baseUrl, core.adminSock) };
    }
    const register = async (at: Hub, path: string) => {
      const answer = await at.client.command("projects.register", { path });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    };
    const snap = (at: Hub): Promise<Snapshot> => at.client.snapshot();
    const machines = async () =>
      MachineList.parse((await a.client.http("GET", "/api/v1/machines")).body);
    const theirs = async (): Promise<Project[]> =>
      (await snap(a)).projects.filter((project) => project.provider === pc);
    const session = async (at: Hub, id: string): Promise<Session | undefined> =>
      (await snap(at)).sessions.find((one) => one.sessionId === id);
    const remote = () => `${pc}:p.reference.s1`;

    async function pair(from: Hub, to: Hub, label: string): Promise<string> {
      const asked = await from.client.command("machines.pair", {
        origin: to.core.baseUrl,
        label,
      });
      expect(asked.status, JSON.stringify(asked.body)).toBe(200);
      const { pairing } = MachinesPairAccepted.parse(asked.body).result;
      const waiting = PairRequestList.parse(
        (await to.client.http("GET", "/api/v1/pair/requests")).body,
      ).items;
      expect(waiting[0]?.code).toBe(pairing?.code);
      const answered = await to.client.command("devices.answerPairRequest", {
        requestId: waiting[0]?.requestId,
        accept: true,
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      return until("online", async () => {
        const list = MachineList.parse((await from.client.http("GET", "/api/v1/machines")).body);
        return list.items[0]?.link === "online" ? list.items[0].id : null;
      });
    }

    beforeAll(async () => {
      shared = e2eDir("machines-shared");
      only = e2eDir("machines-b-only");
      bin = mkdtempSync(join(tmpdir(), "ah-bin-"));
      const claudeBin = join(bin, "claude");
      writeFileSync(claudeBin, "#!/bin/sh\necho '[]'\n");
      chmodSync(claudeBin, 0o755);
      await agent.start();
      [a, b] = await Promise.all([
        hub({ claudeBin }),
        hub({
          configVersion: 2,
          providers: [PLUGIN],
          providerOptions: {
            reference: { agentSocket: agent.socket },
            claude: { claudeBin },
          },
        }),
      ]);
      await register(a, shared);
      await register(b, shared);
      await register(b, only);
      await agent.session("s1", { cwd: shared, status: "busy", title: "over there" });
      await until("s1 on B", () => session(b, "reference:s1"));
    }, 90_000);

    afterAll(async () => {
      await Promise.all([a?.core.dispose(), b?.core.dispose()]);
      agent.stop();
      if (bin) rmSync(bin, { recursive: true, force: true });
    });

    it("shows the projects and sessions of the paired hub, the same path twice", async () => {
      const local = (await snap(a)).projects;
      expect(local).toHaveLength(1);
      pc = await pair(a, b, "PC");
      const foreign = await until("their projects", async () => {
        const list = await theirs();
        return list.length === 2 ? list : null;
      });
      expect(foreign.map((project) => project.rootPath).sort()).toEqual([only, shared].sort());
      const twin = foreign.find((project) => project.rootPath === shared);
      expect(twin?.projectId).not.toBe(local[0]?.projectId);
      const seen = await until("their session", () => session(a, remote()));
      expect(seen).toMatchObject({
        provider: pc,
        projectId: twin?.projectId,
        state: "working",
        title: "over there",
        live: true,
        steer: { message: false, stop: false, continue: false, reason: "machine_read_only" },
      });
      expect(Object.values(seen.steer).filter((flag) => flag === true)).toEqual([]);
      // A's own project of the same folder holds nothing of B's.
      expect((await snap(a)).sessions.filter((s) => s.projectId === local[0]?.projectId)).toEqual(
        [],
      );
    });

    it("follows a change there", async () => {
      await agent.session("s1", { status: "blocked" });
      await until("waiting", async () => (await session(a, remote()))?.state === "waiting");
    });

    it("refuses what would act on the other computer's folder", async () => {
      const foreign = (await theirs()).find((project) => project.rootPath === shared);
      const refused = async (name: string, body: Record<string, unknown>) => {
        const answer = await a.client.command(name, body);
        expect(answer.status, `${name} ${JSON.stringify(answer.body)}`).toBeGreaterThanOrEqual(400);
      };
      await refused("projects.remove", { projectId: foreign?.projectId });
      await refused("projects.update", {
        projectId: foreign?.projectId,
        ignoredFolders: ["node_modules"],
      });
      await refused("sessions.sendMessage", { sessionId: remote(), text: "hello" });
      await refused("sessions.stop", { sessionId: remote() });
      await refused("sessions.launch", { projectId: foreign?.projectId, prompt: "hello" });
      const history = await a.client.http("GET", `/api/v1/projects/${foreign?.projectId}/history`);
      expect(history.body).toMatchObject({ items: [] });
      // Claude on this computer was never asked to run anything there.
      expect((await snap(a)).sessions.filter((s) => s.provider !== pc)).toEqual([]);
    });

    it("takes 500 sessions", async () => {
      for (let i = 0; i < MANY; i += 1) {
        await agent.session(`m${i}`, { cwd: only, status: "idle" });
        // B's own runtime switches a plugin off over 1000 events in 10 s.
        if (i % 50 === 49) await new Promise((resolve) => setTimeout(resolve, 1_500));
      }
      await until("all of them", async () => (await snap(a)).sessions.length === MANY + 1, 90_000);
      expect((await machines()).items[0]?.link).toBe("online");
    });

    it("puts them asleep while the other hub is down and restores them", async () => {
      await b.core.kill();
      await until(
        "asleep",
        async () => {
          const one = await session(a, remote());
          return one?.state === "asleep" && !one.live;
        },
        60_000,
      );
      expect(await theirs()).toHaveLength(2);
      const { home, offset } = b.core;
      b.core = await startDevCore({}, { reuse: { home, offset } });
      await b.client.signIn();
      await until(
        "back",
        async () => {
          const one = await session(a, remote());
          return one?.live === true && one.state === "waiting";
        },
        90_000,
      );
    });

    it("pairs the other way round without an echo", async () => {
      await pair(b, a, "Mac");
      const onB = await until("A's project on B", async () => {
        const list = (await snap(b)).projects;
        return list.some((project) => project.provider !== undefined) ? list : null;
      });
      // A's one own project, and nothing of B's that came back.
      expect(onB.filter((project) => project.provider !== undefined)).toHaveLength(1);
      expect(onB.filter((project) => project.provider === undefined)).toHaveLength(2);
      expect(await theirs()).toHaveLength(2);
      expect((await snap(a)).projects).toHaveLength(3);
    });

    it("goes unpaired on a revocation there, and a removal here takes everything", async () => {
      const devices = (await b.client.http("GET", "/api/v1/devices")).body as {
        items: Array<{ deviceId: string; role?: string }>;
      };
      const core = devices.items.find((device) => device.role === "core");
      await b.client.command("devices.revoke", { deviceId: core?.deviceId });
      await until("unpaired", async () => (await machines()).items[0]?.link === "unpaired");
      await until("asleep", async () => (await session(a, remote()))?.live !== true);
      const theirSessions = (await snap(a)).sessions.map((one) => one.sessionId).sort();
      expect(theirSessions).toHaveLength(MANY + 1);
      const stream = await a.client.events();
      const removed = await a.client.command("machines.remove", { id: pc });
      expect(removed.status, JSON.stringify(removed.body)).toBe(200);
      const gone = (event: { type: string; data: unknown }) =>
        event.type === "machines.changed" && (event.data as MachineList).items.length === 0;
      await stream.waitFor(gone, 15_000);
      // Every session and project leaves before the machine does (the web forgets it then).
      const before = stream.events.slice(0, stream.events.findIndex(gone));
      expect(
        before
          .filter((event) => event.type === "session.removed")
          .map((event) => event.data as { sessionId: string; reason: string })
          .filter((data) => data.reason === "project_removed")
          .map((data) => data.sessionId)
          .sort(),
      ).toEqual(theirSessions);
      expect(before.filter((event) => event.type === "project.removed")).toHaveLength(2);
      stream.close();
      const after = await snap(a);
      expect(after.projects.map((project) => project.rootPath)).toEqual([shared]);
      expect(after.projects[0]?.provider).toBeUndefined();
      expect(after.sessions).toEqual([]);
    });
  },
);
