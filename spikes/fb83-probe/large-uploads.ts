/**
 * FB-83 R6: uploads to another hub behind a real `tailscale serve`. Two temporary cores on this
 * Mac; B (reference plugin, fake agent) turns its own address on, on a spare HTTPS port, and A
 * pairs by that address. A 60 MB non-video file (B refuses it by its type) is sent several
 * times, then a 200 MB video while the link is watched. `tailscale serve status --json` must be
 * the same before and after. Never Funnel; never the hub on 47800.
 * Run: node --conditions=development spikes/fb83-probe/large-uploads.ts [refusals]
 */
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DevCore, startDevCore } from "../../e2e/src/support/dev-core.ts";
import { HubClient } from "../../e2e/src/support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "../../e2e/src/support/paths.ts";

const MB = 1024 * 1024;
const REFUSALS = Number(process.argv[2] ?? 10);
const t0 = Date.now();
const say = (what: string, value: unknown = "") =>
  console.log(`${String(Date.now() - t0).padStart(6)} ms  ${what}`, JSON.stringify(value));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const serveStatus = () => execFileSync("tailscale", ["serve", "status", "--json"]).toString();

const before = serveStatus();
say("serve status before", JSON.parse(before));

const dir = mkdtempSync(join(tmpdir(), "ah-probe-"));
const claudeBin = join(dir, "claude");
writeFileSync(claudeBin, "#!/bin/sh\necho '[]'\n");
chmodSync(claudeBin, 0o755);
const reference = join(REPO_ROOT, "examples", "provider-reference");
const socket = join(dir, "a.sock");
const agent = spawn(
  process.execPath,
  [join(reference, "fake-agent.ts"), "--socket", socket, "--exit-with-parent"],
  { stdio: ["pipe", "pipe", "inherit"] },
);
await new Promise((resolve) => agent.stdout.once("data", resolve));
const emit = async (event: Record<string, unknown>) => {
  const c = createConnection(socket);
  await new Promise((resolve) => c.once("connect", resolve));
  c.write(`${JSON.stringify({ rid: 1, cmd: "script.emit", event })}\n`);
  await new Promise((resolve) => c.once("data", resolve));
  c.destroy();
};

const env = { CLAUDE_CONFIG_DIR: join(dir, "claude-config") };
const cores: DevCore[] = [];
let b: HubClient | undefined;
let enabled = false;
try {
  cores.push(await startDevCore({ claudeBin }, { env }));
  cores.push(
    await startDevCore(
      {
        configVersion: 2,
        providers: [join(reference, "plugin.ts")],
        providerOptions: { reference: { agentSocket: socket }, claude: { claudeBin } },
      },
      { env },
    ),
  );
  const [coreA, coreB] = cores as [DevCore, DevCore];
  const a = await HubClient.pair(coreA.baseUrl, coreA.adminSock);
  b = await HubClient.pair(coreB.baseUrl, coreB.adminSock);
  const shared = e2eDir("fb83-large");
  await b.command("projects.register", { path: shared });
  await emit({ ev: "session", id: "s1", cwd: shared, status: "idle", title: "probe" });

  const on = await b.command("remote.enable", {});
  enabled = on.status === 200;
  const { origin } = (await b.http("GET", "/api/v1/remote")).body as { origin: string | null };
  if (!enabled || !origin) throw new Error(`no address: ${JSON.stringify(on.body)}`);
  say("B address", origin);
  await a.command("machines.pair", { origin, label: "Temp" });
  const { items } = (await b.http("GET", "/api/v1/pair/requests")).body as {
    items: Array<{ requestId: string }>;
  };
  await b.command("devices.answerPairRequest", { requestId: items[0]?.requestId, accept: true });
  const machine = async () =>
    ((await a.http("GET", "/api/v1/machines")).body as { items: Array<{ id: string; link: string }> })
      .items[0];
  const session = async () =>
    (await a.snapshot()).sessions.find((one) => one.sessionId.endsWith(":p.reference.s1"));
  const until = async (ok: () => Promise<unknown>) => {
    const end = Date.now() + 60_000;
    while (!(await ok())) {
      if (Date.now() > end) throw new Error("timed out");
      await sleep(200);
    }
  };
  await until(async () => (await machine())?.link === "online" && (await session()));
  const sessionId = (await session())?.sessionId as string;
  say("linked", (await machine())?.link);

  /** A browser's upload to A: the file in pieces, the answer read while it still sends. */
  const upload = (name: string, size: number, head: Buffer) =>
    new Promise<{ status: number; code: string | undefined; sent: number; ms: number }>(
      (resolve) => {
        const started = Date.now();
        let sent = 0;
        let answered = false;
        const made = httpRequest(
          `${coreA.baseUrl}/api/v1/uploads?sessionId=${encodeURIComponent(sessionId)}`,
          {
            method: "POST",
            agent: false,
            headers: {
              authorization: `Bearer ${a.token}`,
              "x-upload-name": name,
              "content-length": size,
            },
          },
        );
        const done = (status: number, code: string | undefined) =>
          resolve({ status, code, sent, ms: Date.now() - started });
        made.on("response", (response) => {
          answered = true;
          let text = "";
          response.on("data", (chunk) => {
            text += chunk;
          });
          response.on("end", () => {
            done(response.statusCode ?? 0, JSON.parse(text).error?.code);
            made.destroy();
          });
        });
        made.on("error", (error) => {
          if (!answered) done(0, (error as NodeJS.ErrnoException).code);
        });
        const piece = Buffer.alloc(MB, 7);
        const more = () => {
          while (sent < size && !made.destroyed) {
            const next = Buffer.from(piece.subarray(0, Math.min(MB, size - sent)));
            if (sent === 0) head.copy(next);
            sent += next.length;
            if (!made.write(next)) {
              made.once("drain", more);
              return;
            }
          }
          if (sent === size) made.end();
        };
        more();
      },
    );

  const tally: Record<string, number> = {};
  for (let i = 0; i < REFUSALS; i += 1) {
    await until(async () => (await machine())?.link === "online");
    const got = await upload("data.bin", 60 * MB, Buffer.from("plain text"));
    const key = `${got.status} ${got.code}`;
    tally[key] = (tally[key] ?? 0) + 1;
    say(`60 MB non-video #${i + 1}`, got);
    // B counts a cut upload for a moment.
    await sleep(1200);
  }
  say("60 MB non-video, answers", tally);

  await until(async () => (await machine())?.link === "online");
  const links = new Set<string>();
  let samples = 0;
  let watching = true;
  const watch = (async () => {
    while (watching) {
      links.add((await machine())?.link ?? "none");
      samples += 1;
      await sleep(100);
    }
  })();
  const video = Buffer.from("00000018667479706d70343200000000", "hex");
  const large = await upload("film.mp4", 200 * MB, video);
  watching = false;
  await watch;
  say("200 MB video", large);
  say("link during it", { states: [...links], samples });
} finally {
  if (enabled && b) say("B remote.disable", (await b.command("remote.disable", {})).status);
  await Promise.all(cores.map((core) => core.dispose()));
  agent.kill();
  rmSync(dir, { recursive: true, force: true });
  const after = serveStatus();
  say("serve status after", JSON.parse(after));
  say("serve status unchanged", after === before);
}
