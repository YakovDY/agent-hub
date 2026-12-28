/**
 * FB-116: a hub that sees and controls a computer through another one. Three real cores from
 * source on loopback, each with its own home: A is linked to B, B to C, and A adds C through B.
 * C has the reference plugin and its fake agent. NO real `claude` runs, no tunnel, never the
 * user's hub.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ArtifactList,
  MachineList,
  PairRequestList,
  type Session,
  UPLOAD_NAME_HEADER,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CutProxy, startCutProxy } from "./support/cut-proxy.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { HubClient, newCommandId } from "./support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "./support/paths.ts";

const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");

async function until<T>(
  what: string,
  probe: () => Promise<T>,
  ms = 60_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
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

  /** The messages the plugin passed to the agent with this text. */
  async messages(text: string): Promise<Array<Record<string, unknown>>> {
    const inbox = (await this.script("script.inbox")).inbox as Array<Record<string, unknown>>;
    return inbox.filter((one) => one.cmd === "message" && one.text === text);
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
  "a computer reached through another one",
  { timeout: 200_000 },
  () => {
    const agent = new FakeAgent();
    let bin: string;
    let shared: string;
    let a: Hub;
    let b: Hub;
    let c: Hub;
    let direct: CutProxy;
    /** A's names for B and C. */
    let pc: string;
    let wsl: string;
    let coreC: string;

    async function hub(config: Record<string, unknown>): Promise<Hub> {
      const core = await startDevCore(config);
      return { core, client: await HubClient.pair(core.baseUrl, core.adminSock) };
    }
    const machines = async (at: Hub = a) =>
      MachineList.parse((await at.client.http("GET", "/api/v1/machines")).body);
    const machine = async (id: string) => (await machines()).items.find((one) => one.id === id);
    const s1 = () => `${wsl}:p.reference.s1`;
    const theirs = async (): Promise<Session | undefined> =>
      (await a.client.snapshot()).sessions.find((one) => one.sessionId === s1());
    /** Every state A showed for C while waiting: a road's trouble is never `unpaired`. */
    const seen = new Set<string>();
    const state = async (what: string, ok: (link: string, via: string) => boolean) =>
      until(
        what,
        async () => {
          const found = await machine(wsl);
          if (!found) return false;
          seen.add(found.link);
          return ok(found.link, (found.via ?? []).join()) ? found : false;
        },
        90_000,
      );
    const through = () => state("through B", (link, via) => link === "online" && via === pc);

    /** The pairing waiting on `at`'s screen, answered with these rights. */
    async function accept(at: Hub, rights: string[]): Promise<string[]> {
      const request = await until("a pair request", async () =>
        PairRequestList.parse((await at.client.http("GET", "/api/v1/pair/requests")).body).items.at(
          0,
        ),
      );
      const answered = await at.client.command("devices.answerPairRequest", {
        requestId: request.requestId,
        accept: true,
        rights,
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      return request.rights ?? [];
    }

    /** `from` pairs with `input`; `to`'s user accepts; the machine's id at `from`. */
    async function pair(
      from: Hub,
      to: Hub,
      input: Record<string, unknown>,
      rights: string[],
    ): Promise<string> {
      const before = (await machines(from)).items.length;
      const asked = await from.client.command("machines.pair", input);
      expect(asked.status, JSON.stringify(asked.body)).toBe(200);
      expect(await accept(to, rights)).toEqual(["projects", "gateway"]);
      return until("added", async () => {
        const list = await machines(from);
        return list.pairings.length === 0 && list.items.length > before
          ? list.items.at(-1)?.id
          : null;
      });
    }

    /** B's user sets what A's hub may do there. */
    async function rightsOfA(rights: string[]): Promise<void> {
      const devices = (await b.client.http("GET", "/api/v1/devices")).body as {
        items: Array<{ deviceId: string; role?: string }>;
      };
      const core = devices.items.find((device) => device.role === "core");
      const set = await b.client.command("devices.setRights", {
        deviceId: core?.deviceId,
        rights,
      });
      expect(set.status, JSON.stringify(set.body)).toBe(200);
    }

    const say = async (text: string, extra: Record<string, unknown> = {}) => {
      await until("steerable", async () => (await theirs())?.steer.message === true);
      return a.client.http("POST", "/api/v1/commands/sessions.sendMessage", {
        commandId: newCommandId(),
        sessionId: s1(),
        text,
        ...extra,
      });
    };

    beforeAll(async () => {
      shared = e2eDir("machines-gateway");
      bin = mkdtempSync(join(tmpdir(), "ah-bin-"));
      const claudeBin = join(bin, "claude");
      writeFileSync(claudeBin, "#!/bin/sh\necho '[]'\n");
      chmodSync(claudeBin, 0o755);
      await agent.start();
      [a, b, c] = await Promise.all([
        hub({ claudeBin }),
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
      const registered = await c.client.command("projects.register", { path: shared });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      await agent.script("script.emit", {
        event: { ev: "session", id: "s1", cwd: shared, status: "idle", title: "far away" },
      });
      coreC = (await c.client.snapshot()).core.coreId as string;
      // B is linked to C; then A to B.
      await pair(b, c, { origin: c.core.baseUrl, label: "WSL" }, []);
      pc = await pair(a, b, { origin: b.core.baseUrl, label: "PC" }, ["projects", "gateway"]);
    }, 120_000);

    afterAll(async () => {
      await Promise.all([a?.core.dispose(), b?.core.dispose(), c?.core.dispose()]);
      await direct?.close();
      agent.stop();
      if (bin) rmSync(bin, { recursive: true, force: true });
    });

    it("offers what the gateway is linked to, and adds it through the gateway", async () => {
      const offered = await until("offered", async () => (await machines()).reachable?.[0]);
      expect(offered).toMatchObject({ coreId: coreC, label: "WSL", via: pc });
      expect((await machine(pc))?.gateway).toBe(true);

      wsl = await pair(a, c, { via: pc, coreId: coreC }, ["projects", "gateway"]);
      expect(await through()).toMatchObject({ label: "WSL", origin: "" });
      expect((await machines()).reachable).toEqual([]);
      await until("their session", theirs);
      const snapshot = await a.client.snapshot();
      expect(snapshot.projects.filter((one) => one.provider === wsl)).toHaveLength(1);
      // B passes the connection on, not the data: C's session is there once, under C.
      expect(snapshot.sessions.map((one) => one.sessionId)).toEqual([s1()]);
    });

    it("carries a command and a file both ways", async () => {
      const bytes = randomBytes(3 * 1024 * 1024);
      const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
      const authorization = `Bearer ${a.client.token}`;
      const stored = await fetch(
        `${a.core.baseUrl}/api/v1/uploads?sessionId=${encodeURIComponent(s1())}`,
        {
          method: "POST",
          headers: {
            authorization,
            "content-type": "application/octet-stream",
            [UPLOAD_NAME_HEADER]: "far.bin",
          },
          body: bytes,
        },
      );
      const upload = (await stored.json()) as { uploadId: string };
      expect(stored.status, JSON.stringify(upload)).toBe(201);
      const sent = await say("through the gateway", { attachments: [upload.uploadId] });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      const [got, ...more] = await agent.messages("through the gateway");
      expect(more).toEqual([]);
      const [file] = (got?.attachments ?? []) as Array<{ path: string }>;
      expect(file?.path.startsWith(realpathSync(join(c.core.home, "uploads")))).toBe(true);
      expect(digest(readFileSync(file?.path as string))).toBe(digest(bytes));

      // And back: a file shared there is read here.
      writeFileSync(join(shared, "back.bin"), bytes);
      await agent.script("script.emit", {
        event: { ev: "shared", id: "s1", path: join(shared, "back.bin"), title: "back" },
      });
      const artifact = await until("the shared file", async () =>
        ArtifactList.parse(
          (await a.client.http("GET", `/api/v1/sessions/${s1()}/artifacts`)).body,
        ).items.at(0),
      );
      const back = await fetch(
        `${a.core.baseUrl}/api/v1/artifacts/${artifact.artifactId}/content?sessionId=${s1()}`,
        { headers: { authorization } },
      );
      expect(back.status).toBe(200);
      expect(digest(new Uint8Array(await back.arrayBuffer()))).toBe(digest(bytes));
    });

    it("loses it while the gateway is stopped, and heals when it is back", async () => {
      const { home, offset } = b.core;
      await b.core.stop();
      await state("offline", (link) => link === "offline");
      // Kept, with what was known of it.
      expect(await theirs()).toBeDefined();
      b.core = await startDevCore({}, { reuse: { home, offset } });
      await b.client.signIn();
      await through();
      expect((await say("after the restart")).status).toBe(200);
      expect(seen).not.toContain("unpaired");
    });

    it("is unreachable, not unpaired, once the gateway takes its right back", async () => {
      await rightsOfA(["projects"]);
      await state("offline", (link) => link === "offline");
      expect((await machine(pc))?.gateway).toBe(false);
      expect((await machine(pc))?.link).toBe("online");
      expect(seen).not.toContain("unpaired");
      await rightsOfA(["projects", "gateway"]);
      await through();
    });

    it("prefers an address of its own, and falls back to the gateway with the same ids", async () => {
      direct = await startCutProxy(c.core.apiPort);
      const asked = await a.client.command("machines.pair", { origin: direct.origin });
      expect(asked.status, JSON.stringify(asked.body)).toBe(200);
      await accept(c, []);
      const found = await state("direct", (link, via) => link === "online" && via === "");
      expect(found).toMatchObject({ id: wsl, label: "WSL", origin: direct.origin });
      expect((await machines()).items).toHaveLength(2);
      expect((await say("direct")).status).toBe(200);

      direct.drop();
      await through();
      expect((await theirs())?.title).toBe("far away");
      expect((await say("fallen back")).status).toBe(200);

      direct.restore();
      // A person's "try now" asks its own address again at once.
      expect((await a.client.command("machines.reconnect", { id: wsl })).status).toBe(200);
      await state("direct again", (link, via) => link === "online" && via === "");
      for (const text of ["direct", "fallen back"]) {
        expect(await agent.messages(text)).toHaveLength(1);
      }
      expect(seen).not.toContain("unpaired");
    });

    it("keeps the computer when the gateway is removed, and removes it cleanly", async () => {
      expect((await a.client.command("machines.remove", { id: pc })).body).toMatchObject({
        result: { revoked: true },
      });
      await state("direct", (link, via) => link === "online" && via === "");
      direct.drop();
      await state("offline", (link) => link === "offline");
      direct.restore();
      await state("back", (link) => link === "online");
      expect((await a.client.command("machines.remove", { id: wsl })).body).toMatchObject({
        result: { revoked: true },
      });
      expect((await machines()).items).toEqual([]);
    });
  },
);
