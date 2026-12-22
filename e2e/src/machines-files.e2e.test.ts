/**
 * FB-83 R6: files of another hub's sessions. Two real cores from source on loopback, each with
 * its own home, and a TCP proxy between them that can cut a transfer in the middle; B has the
 * reference plugin and its fake agent. NO real `claude` runs, no tunnel, never the user's hub.
 *
 * The rules under test: a file passes through this hub and nothing of it stays on its disk, its
 * memory does not grow with the size of the file, and a cut file never looks whole.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ArtifactList,
  MachineList,
  MachinesPairAccepted,
  PairRequestList,
  type Session,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CutProxy, startCutProxy } from "./support/cut-proxy.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { HubClient } from "./support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "./support/paths.ts";

const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");
const MB = 1024 * 1024;
/**
 * How far this hub's resident size may rise while a file passes. Freed pieces wait for the
 * garbage collector, about 150 MB at most whatever the size; a hub that held the 600 MB file
 * would be far past this.
 */
const MEMORY_ROOM = 256 * MB;

/** Text that passes through this hub and must never be kept by it. */
const MARK = {
  title: "MARK-TITLE-1f0d",
  bytes: "MARK-BYTES-77b2",
  name: "MARK-NAME-c4a1",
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

  stop(): void {
    this.child?.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Every file under `dir`; sockets are not files. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) =>
    statSync(join(dir, name), { throwIfNoEntry: false })?.isFile(),
  );
}

function filesWith(dir: string, marker: string): string[] {
  return filesUnder(dir).filter(
    (name) => name.includes(marker) || readFileSync(join(dir, name)).includes(marker),
  );
}

function rssOf(pid: number): number {
  return (
    Number(
      execFileSync("ps", ["-o", "rss=", "-p", String(pid)])
        .toString()
        .trim(),
    ) * 1024
  );
}

/** The highest resident size of a process while `run` goes on, and its size before. */
async function watched<T>(pid: number, run: () => Promise<T>) {
  const before = rssOf(pid);
  let peak = before;
  const timer = setInterval(() => {
    peak = Math.max(peak, rssOf(pid));
  }, 50);
  try {
    const value = await run();
    return { value, before, peak };
  } finally {
    clearInterval(timer);
  }
}

function report(what: string, before: number, peak: number): void {
  const mb = (bytes: number) => Math.round(bytes / MB);
  process.stdout.write(`memory: ${what}: before ${mb(before)} MB, peak ${mb(peak)} MB\n`);
}

/** A body read piece by piece, so that the test itself holds nothing. */
async function digest(response: Response): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const piece of response.body as unknown as AsyncIterable<Uint8Array>) {
    bytes += piece.length;
    hash.update(piece);
  }
  return { bytes, sha256: hash.digest("hex") };
}

interface Hub {
  core: DevCore;
  client: HubClient;
}

describe.skipIf(process.platform === "win32")(
  "files of another hub's sessions",
  { timeout: 150_000 },
  () => {
    const agent = new FakeAgent();
    let bin: string;
    let shared: string;
    let outside: string;
    let a: Hub;
    let b: Hub;
    let proxy: CutProxy;
    let pc: string;

    async function hub(config: Record<string, unknown>): Promise<Hub> {
      const core = await startDevCore({ ...config, artifactMaxBytes: 700 * MB });
      return { core, client: await HubClient.pair(core.baseUrl, core.adminSock) };
    }
    const session = async (id: string): Promise<Session | undefined> =>
      (await a.client.snapshot()).sessions.find((one) => one.sessionId === id);
    const s1 = () => `${pc}:p.reference.s1`;
    const link = async (): Promise<string | undefined> =>
      MachineList.parse((await a.client.http("GET", "/api/v1/machines")).body).items[0]?.link;
    const online = async () => {
      await until("online", async () => (await link()) === "online", 90_000);
      await until(
        "files",
        async () =>
          (await a.client.snapshot()).providers?.find((one) => one.id === pc)?.capabilities
            .artifacts,
      );
    };
    const get = (path: string) =>
      fetch(`${a.core.baseUrl}${path}`, {
        headers: { authorization: `Bearer ${a.client.token}` },
      });
    const fileUrl = (path: string) =>
      `/api/v1/sessions/${s1()}/file?path=${encodeURIComponent(path)}`;
    const codeOf = async (response: Response) => {
      const body = (await response.json()) as { error: { code: string } };
      return [response.status, body.error.code];
    };
    const share = (name: string, title: string) =>
      agent.script("script.emit", {
        event: { ev: "shared", id: "s1", path: join(shared, name), title },
      });
    const artifacts = async () =>
      ArtifactList.parse((await a.client.http("GET", `/api/v1/sessions/${s1()}/artifacts`)).body)
        .items;

    beforeAll(async () => {
      shared = e2eDir("machines-files");
      mkdirSync(join(shared, "docs"), { recursive: true });
      outside = mkdtempSync(join(tmpdir(), "ah-out-"));
      writeFileSync(join(outside, "secret.txt"), "outside");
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
      await online();
      await until("their session", () => session(s1()));
    }, 90_000);

    afterAll(async () => {
      await Promise.all([a?.core.dispose(), b?.core.dispose()]);
      await proxy?.close();
      agent.stop();
      for (const dir of [bin, outside]) if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it("shows a file the agent shared there, with its bytes", async () => {
      writeFileSync(join(shared, "docs", "plan.md"), `# ${MARK.bytes}\n`);
      await share("docs/plan.md", MARK.title);
      await until("counted", async () => (await session(s1()))?.artifactCount === 1);
      const [item] = await artifacts();
      expect(item).toMatchObject({
        sessionId: s1(),
        title: MARK.title,
        relativePath: "docs/plan.md",
        mime: "text/markdown",
        state: "ok",
      });
      const content = `/api/v1/artifacts/${item?.artifactId}/content?sessionId=${s1()}`;
      const response = await get(content);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(response.headers.get("x-agent-hub-changed")).toBe("0");
      expect(await response.text()).toBe(`# ${MARK.bytes}\n`);

      writeFileSync(join(shared, "docs", "plan.md"), "changed");
      expect((await get(content)).headers.get("x-agent-hub-changed")).toBe("1");
      // Without the session this hub looks only in its own index.
      expect(await codeOf(await get(`/api/v1/artifacts/${item?.artifactId}/content`))).toEqual([
        404,
        "artifact_not_found",
      ]);
    });

    it("opens a file the conversation names, by that computer's rules", async () => {
      const name = `звіт ${MARK.name}.txt`;
      writeFileSync(join(shared, name), MARK.bytes);
      for (const path of [name, join(shared, name)]) {
        expect(await (await get(fileUrl(path))).text()).toBe(MARK.bytes);
      }
      const saved = await get(`${fileUrl(name)}&download=1`);
      expect(saved.headers.get("content-disposition")).toBe(
        `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      );
      for (const path of ["missing.txt", join(outside, "secret.txt"), "../secret.txt"]) {
        expect(await codeOf(await get(fileUrl(path))), path).toEqual([404, "file_not_found"]);
      }
    });

    it("gives a thumbnail of an image uploaded to that session", async () => {
      const png = Buffer.concat([
        Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
        Buffer.from(MARK.bytes),
      ]);
      const stored = await fetch(
        `${b.core.baseUrl}/api/v1/uploads?sessionId=${encodeURIComponent("reference:s1")}`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${b.client.token}`, "x-upload-name": "shot.png" },
          body: png,
        },
      );
      expect(stored.status).toBe(201);
      const { uploadId } = (await stored.json()) as { uploadId: string };
      const response = await get(`/api/v1/uploads/${uploadId}/content?sessionId=${s1()}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await response.arrayBuffer()).equals(png)).toBe(true);
      expect(await codeOf(await get(`/api/v1/uploads/${uploadId}/content`))).toEqual([
        404,
        "upload_not_found",
      ]);
    });

    it("passes a large file down without holding it", async () => {
      const sizes = [200 * MB, 600 * MB];
      for (const size of sizes) {
        const piece = Buffer.alloc(MB, 7);
        const hash = createHash("sha256");
        const file = openSync(join(shared, "big.bin"), "w");
        for (let i = 0; i < size / MB; i += 1) {
          writeSync(file, piece);
          hash.update(piece);
        }
        closeSync(file);
        const { value, before, peak } = await watched(a.core.child.pid as number, async () =>
          digest(await get(fileUrl("big.bin"))),
        );
        rmSync(join(shared, "big.bin"));
        expect(value).toEqual({ bytes: size, sha256: hash.digest("hex") });
        report(`download ${size / MB} MB`, before, peak);
        expect(peak - before).toBeLessThan(MEMORY_ROOM);
      }
    });

    it("never passes off a download cut in the middle as whole", async () => {
      writeFileSync(join(shared, "half.bin"), Buffer.alloc(4 * MB, 1));
      const before = proxy.cuts();
      proxy.cut({ match: "half.bin", lose: "answer", after: 1 * MB, away: true });
      const response = await get(fileUrl("half.bin"));
      expect(response.status).toBe(200);
      await expect(digest(response)).rejects.toThrow();
      expect(proxy.cuts()).toBe(before + 1);
      // While it is away: not reached, or reached the dead tunnel and broke.
      const [status, code] = await codeOf(await get(fileUrl("half.bin")));
      expect(status).toBe(502);
      expect(["machine_unreachable", "transfer_interrupted"]).toContain(code);
      proxy.restore();
      await online();
      expect((await digest(await get(fileUrl("half.bin")))).bytes).toBe(4 * MB);
    });

    it("keeps nothing of those files", () => {
      const log = a.core.stderr();
      // The search finds what a hub does keep.
      expect(filesWith(a.core.home, "over there").join()).toMatch(/hub\.db/);
      for (const marker of Object.values(MARK)) {
        expect(filesWith(a.core.home, marker), marker).toEqual([]);
        expect(log.includes(marker), `log ${marker}`).toBe(false);
      }
      expect(filesUnder(join(a.core.home, "uploads"))).toEqual([]);
    });
  },
);
