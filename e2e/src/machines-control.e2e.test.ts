/**
 * FB-83 R5: control of another hub's sessions. Two real cores from source on loopback, each with
 * its own home, and a TCP proxy between them that can lose an answer or a request; B has the
 * reference plugin and its fake agent. NO real `claude` runs, no tunnel, never the user's hub.
 *
 * The rule under test: the agent on the other computer never gets a message twice, and this hub
 * never says "not delivered" when it may have been.
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MachineList,
  MachinesPairAccepted,
  PairRequestList,
  ProjectLaunch,
  type Session,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CutProxy, startCutProxy } from "./support/cut-proxy.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { HubClient, newCommandId } from "./support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "./support/paths.ts";

const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");

/** Text that passes through this hub and must never be kept by it. */
const MARK = {
  launch: "MARK-LAUNCH-51aa",
  message: "MARK-MESSAGE-8c02",
  again: "MARK-CONTINUE-33de",
};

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

/** The fake agent as its own process, plus a script client. */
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

  /** What the plugin sent the agent for one of its commands, with `text` when given. */
  async got(cmd: string, text?: string): Promise<Array<Record<string, unknown>>> {
    const inbox = (await this.script("script.inbox")).inbox as Array<Record<string, unknown>>;
    return inbox.filter(
      (one) => one.cmd === cmd && (text === undefined || one.text === text || one.prompt === text),
    );
  }

  stop(): void {
    this.child?.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Every file under `dir` that holds `marker`, byte for byte; sockets are not files. */
function filesWith(dir: string, marker: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => {
    const path = join(dir, name);
    return statSync(path).isFile() && readFileSync(path).includes(marker);
  });
}

interface Hub {
  core: DevCore;
  client: HubClient;
}

type Answer = { status: number; body: unknown };
interface Body {
  state?: string;
  httpStatus?: number;
  error?: { code: string };
  result?: { sessionId?: string; session?: Session; delivery?: string };
}
const of = (answer: Answer) => answer.body as Body;
const outcomeCode = (answer: Answer) => [answer.status, of(answer).error?.code];

describe.skipIf(process.platform === "win32")(
  "control of another hub's sessions",
  { timeout: 150_000 },
  () => {
    const agent = new FakeAgent();
    let bin: string;
    let shared: string;
    let a: Hub;
    let b: Hub;
    let proxy: CutProxy;
    let pc: string;
    let project: string;
    /** What A wrote to its error output before a restart. */
    const earlier: string[] = [];

    async function hub(config: Record<string, unknown>): Promise<Hub> {
      const core = await startDevCore(config);
      return { core, client: await HubClient.pair(core.baseUrl, core.adminSock) };
    }
    async function restart(at: Hub): Promise<void> {
      const { home, offset } = at.core;
      at.core = await startDevCore({}, { reuse: { home, offset } });
      await at.client.signIn();
    }
    const session = async (id: string): Promise<Session | undefined> =>
      (await a.client.snapshot()).sessions.find((one) => one.sessionId === id);
    const s1 = () => `${pc}:p.reference.s1`;
    const link = async (): Promise<string | undefined> =>
      MachineList.parse((await a.client.http("GET", "/api/v1/machines")).body).items[0]?.link;
    const online = async () => {
      await until("online", async () => (await link()) === "online", 90_000);
      await until("steerable", async () => (await session(s1()))?.steer.message === true);
    };
    const command = (name: string, commandId: string, body: Record<string, unknown>) =>
      a.client.http("POST", `/api/v1/commands/${name}`, { commandId, ...body });
    const say = (commandId: string, text: string) =>
      command("sessions.sendMessage", commandId, { sessionId: s1(), text });
    const outcome = (commandId: string) =>
      a.client.http("POST", "/api/v1/command-outcomes", { commandId });
    /** The outcome once the other computer can be asked. */
    const settled = (commandId: string) =>
      until(
        "the outcome",
        async () => {
          const answer = await outcome(commandId);
          return answer.status === 200 && of(answer).state !== "running" ? of(answer) : null;
        },
        90_000,
      );
    const accepted = (answer: Answer) => {
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return of(answer).result ?? {};
    };

    beforeAll(async () => {
      shared = e2eDir("machines-control");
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
      const registered = await b.client.command("projects.register", { path: shared });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      await agent.script("script.emit", {
        event: { ev: "session", id: "s1", cwd: shared, status: "idle", title: "over there" },
      });
      proxy = await startCutProxy(b.core.apiPort);
      const asked = await a.client.command("machines.pair", { origin: proxy.origin, label: "PC" });
      expect(asked.status, JSON.stringify(asked.body)).toBe(200);
      MachinesPairAccepted.parse(asked.body);
      const waiting = PairRequestList.parse(
        (await b.client.http("GET", "/api/v1/pair/requests")).body,
      ).items;
      const answered = await b.client.command("devices.answerPairRequest", {
        requestId: waiting[0]?.requestId,
        accept: true,
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      pc = await until("online", async () => {
        const list = MachineList.parse((await a.client.http("GET", "/api/v1/machines")).body);
        return list.items[0]?.link === "online" ? list.items[0].id : null;
      });
      project = await until("their project", async () => {
        const found = (await a.client.snapshot()).projects.find((one) => one.provider === pc);
        return found?.projectId;
      });
    }, 90_000);

    afterAll(async () => {
      await Promise.all([a?.core.dispose(), b?.core.dispose()]);
      await proxy?.close();
      agent.stop();
      if (bin) rmSync(bin, { recursive: true, force: true });
    });

    it("offers what the other hub offers for its session", async () => {
      const seen = await until("their session", () => session(s1()));
      expect(seen.steer).toMatchObject({ message: true, stop: true, model: true, reason: null });
    });

    it("launches there, and the session is here when the command answers", async () => {
      const described = ProjectLaunch.parse(
        (await a.client.http("GET", `/api/v1/projects/${project}/launch`)).body,
      );
      expect(described.providers).toMatchObject([{ provider: pc, available: true }]);
      expect(described.providers[0]?.options.map((option) => option.id)).toEqual(["mode"]);
      const prompt = `${"x".repeat(45)} ${MARK.launch}`;
      const result = accepted(
        await command("sessions.launch", newCommandId(), {
          projectId: project,
          prompt,
          options: { mode: "fast" },
        }),
      );
      // The other hub names a session of the reference plugin itself (`proposedIds`, FB-94 B1).
      expect(result.sessionId).toMatch(new RegExp(`^${pc}:p\\.reference\\.[0-9a-f-]{36}$`));
      expect(result.session).toMatchObject({ projectId: project, provider: pc });
      expect(await agent.got("launch", prompt)).toEqual([
        expect.objectContaining({ cwd: shared, mode: "fast" }),
      ]);
      // Nothing was started on this computer.
      const here = (await a.client.snapshot()).sessions.filter((one) => one.provider !== pc);
      expect(here).toEqual([]);
    });

    it("writes, interrupts, switches model and effort, stops and continues", async () => {
      expect(accepted(await say(newCommandId(), `one ${MARK.message}`)).delivery).toBe("host");
      expect(await agent.got("message", `one ${MARK.message}`)).toHaveLength(1);
      await until("busy", async () => (await session(s1()))?.steer.interrupt === true);
      accepted(await command("sessions.interrupt", newCommandId(), { sessionId: s1() }));
      expect(await agent.got("interrupt")).toHaveLength(1);
      accepted(
        await command("sessions.setModel", newCommandId(), {
          sessionId: s1(),
          model: "smart",
          effort: "high",
        }),
      );
      expect(await session(s1())).toMatchObject({ model: { value: "smart" }, effort: "high" });
      accepted(await command("sessions.stop", newCommandId(), { sessionId: s1() }));
      await until("resting", async () => (await session(s1()))?.live === false);
      const result = accepted(
        await command("sessions.continue", newCommandId(), {
          sessionId: s1(),
          text: `two ${MARK.again}`,
        }),
      );
      expect(result.sessionId).toBe(s1());
      expect(await agent.got("continue", `two ${MARK.again}`)).toHaveLength(1);
      await online();
    });

    it("delivers once when the answer is lost", async () => {
      const before = proxy.cuts();
      proxy.cut({ match: "sessions.sendMessage", lose: "answer" });
      accepted(await say(newCommandId(), "cut once"));
      expect(proxy.cuts()).toBe(before + 1);
      expect(await agent.got("message", "cut once")).toHaveLength(1);
    });

    it("says unknown, never undelivered, and finds the outcome when the link returns", async () => {
      await online();
      const id = newCommandId();
      proxy.cut({ match: "sessions.sendMessage", lose: "answer", away: true });
      expect(outcomeCode(await say(id, "cut and away"))).toEqual([502, "unknown_outcome"]);
      expect(await agent.got("message", "cut and away")).toHaveLength(1);
      // While the computer is away nothing leaves, and the command says so.
      expect(outcomeCode(await say(newCommandId(), "while away"))).toEqual([
        502,
        "machine_unreachable",
      ]);
      expect(outcomeCode(await outcome(id))).toEqual([502, "machine_unreachable"]);
      proxy.restore();
      expect(await settled(id)).toMatchObject({ state: "done", httpStatus: 200 });
      expect(outcomeCode(await say(id, "cut and away"))).toEqual([502, "unknown_outcome"]);
      expect(await agent.got("message", "cut and away")).toHaveLength(1);
      expect(await agent.got("message", "while away")).toHaveLength(0);
    });

    it("says never for a request that did not arrive, and it then never runs", async () => {
      await online();
      const id = newCommandId();
      proxy.cut({ match: "sessions.sendMessage", lose: "request", away: true });
      expect(outcomeCode(await say(id, "lost on the way"))).toEqual([502, "unknown_outcome"]);
      proxy.restore();
      expect(await settled(id)).toEqual({ state: "never" });
      expect(await agent.got("message", "lost on the way")).toHaveLength(0);
    });

    it("does not send again after this hub was killed in the middle", async () => {
      await online();
      const id = newCommandId();
      proxy.cut({ match: "sessions.sendMessage", lose: "hold" });
      const pending = say(id, "killed here").catch(() => null);
      await until("delivered", async () => (await agent.got("message", "killed here")).length);
      earlier.push(a.core.stderr());
      await a.core.kill();
      await pending;
      await restart(a);
      expect(outcomeCode(await say(id, "killed here"))).toEqual([502, "unknown_outcome"]);
      await online();
      expect(await settled(id)).toMatchObject({ state: "done", httpStatus: 200 });
      expect(await agent.got("message", "killed here")).toHaveLength(1);
    });

    it("delivers once when the other hub is killed after the delivery", async () => {
      await online();
      const id = newCommandId();
      await agent.script("script.mute", { of: "message" });
      const pending = say(id, "killed there");
      await until("delivered", async () => (await agent.got("message", "killed there")).length);
      await b.core.kill();
      await restart(b);
      expect(outcomeCode(await pending)).toEqual([502, "unknown_outcome"]);
      // That hub only knows that it started it.
      expect(await settled(id)).toEqual({ state: "unknown" });
      expect(outcomeCode(await say(id, "killed there"))).toEqual([502, "unknown_outcome"]);
      expect(await agent.got("message", "killed there")).toHaveLength(1);
    });

    it("keeps none of the text sent from here", async () => {
      const log = [...earlier, a.core.stderr()].join("");
      // The search finds what a hub does keep.
      expect(filesWith(a.core.home, "over there").join()).toMatch(/hub\.db/);
      for (const marker of Object.values(MARK)) {
        expect(filesWith(a.core.home, marker), marker).toEqual([]);
        expect(log.includes(marker), `log ${marker}`).toBe(false);
      }
    });

    it("stops asking once the computer is removed here", async () => {
      await online();
      const id = newCommandId();
      proxy.cut({ match: "sessions.sendMessage", lose: "answer", away: true });
      expect(outcomeCode(await say(id, "then removed"))).toEqual([502, "unknown_outcome"]);
      const removed = await a.client.command("machines.remove", { id: pc });
      expect(removed.status, JSON.stringify(removed.body)).toBe(200);
      expect((await outcome(id)).body).toEqual({ state: "unknown" });
    });
  },
);
