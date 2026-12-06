/**
 * The E06 part of the pre-ship gate (`npm run e2e`, E06 story 4; arch-epic "End-to-end" AD-81
 * steps 1-8 plus a final clean-up step that always runs). Without Tailscale: a dev core on a
 * `/tmp` home with `remoteOrigin: https://desk.e2e-tailnet.ts.net` sits behind TLS proxies on
 * 127.0.0.1 with one per-run certificate (temp dir): variant A keeps `Host: desk...`, variant B
 * rewrites `Host` to `127.0.0.1:<port>` and adds `X-Forwarded-Host`. A fake push service on
 * 127.0.0.1 (same certificate, trusted by the core through `NODE_EXTRA_CA_CERTS`, host allowed by
 * `pushEndpointHosts`) captures the core's own Web Push. One phone device is paired through each
 * variant's proxy; hub-launched `claude` sessions (model haiku, tiny prompts) run only under
 * `<repo>/sandbox/e2e/proj-e06`. The run never touches `~/.claude`, `~/.agent-hub`, a LaunchAgent,
 * a `tailscale` command or any network setting; only 127.0.0.1 is used.
 *
 * Steps 2-8 each run variant A, then variant B. Imported by `run.ts`; no entry point of its own.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import {
  AttentionAnswerAccepted,
  type AttentionEventData,
  DevicesCreatePairingCodeAccepted,
  DevicesList,
  ErrorEnvelope,
  type EventEnvelope,
  Meta,
  ProjectsRegisterAccepted,
  PushPayload,
  SessionsLaunchAccepted,
  WeeklyMetrics,
} from "@agent-hub/contract";
import { porcelainDiff } from "./gate/checks.ts";
import type { StepDef } from "./gate/report.ts";
import { envOffset } from "./support/cli.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import {
  type CapturedPush,
  decryptPush,
  type FakePush,
  makeSubscription,
  startFakePush,
  subscriptionBody,
  type TestSubscription,
} from "./support/fake-push.ts";
import { type EventStream, HubClient, newCommandId } from "./support/hub-client.ts";
import { claudeBin, e2eDir, REPO_ROOT } from "./support/paths.ts";
import {
  makeCertificate,
  proxyRequest,
  proxyUpgrade,
  startTlsProxy,
  type TlsProxy,
  trustProxyCa,
} from "./support/tls-proxy.ts";

/** Steps 1-9: host guard, unpaired, pairing, streams, push, approve, revoke, weekly, clean. */
export const E06_STEP_COUNT = 9;
/** Per variant two haiku turns: the launch (steps 5-6) and the follow-up message (step 7). */
export const E06_MAX_TURNS = 6;

const REMOTE_HOST = "desk.e2e-tailnet.ts.net";
const REMOTE = `https://${REMOTE_HOST}`;
const PROJECT_NAME = "proj-e06";
const DELAY_MS = 3000;
const TURN_MS = 120_000;
const PUSH_WITHIN_MS = 5000;
const REVOKE_WITHIN_MS = 5000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | null> | T | null) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(200);
  }
}

function errorCode(body: unknown): string {
  return ErrorEnvelope.parse(typeof body === "string" ? JSON.parse(body) : body).error.code;
}

function noCors(headers: Record<string, unknown>): boolean {
  return Object.keys(headers).every((name) => !name.startsWith("access-control-"));
}

async function porcelain(): Promise<string> {
  return execFileSync("git", ["-C", REPO_ROOT, "status", "--porcelain"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

type VariantName = "A" | "B";
const VARIANTS: readonly VariantName[] = ["A", "B"];

/** What one Host variant holds between steps. */
interface Variant {
  name: VariantName;
  proxy: TlsProxy;
  phone: HubClient | null;
  stream: EventStream | null;
  subscription: TestSubscription;
  sessionId: string;
  /** The request of step 5, approved by the phone in step 6. */
  attentionId: string;
  file: string;
  file2: string;
}

const attentionOf = (event: EventEnvelope) => (event.data as AttentionEventData).attention;

/** What the E06 steps hold between steps (memory only). */
export class E06Run {
  core: DevCore | null = null;
  home = "";
  certDir = "";
  fake: FakePush | null = null;
  raw: TlsProxy | null = null;
  desk: HubClient | null = null;
  deskEvents: EventStream | null = null;
  variants: Variant[] = [];
  project = "";
  projectId = "";
  porcelainBefore: string | null = null;
  /** Model turns: each hub launch and each follow-up message. */
  turns = 0;
  sessions: string[] = [];
  /** Session-host pids from the core log; kept after the core stops (hosts outlive it). */
  private readonly hosts = new Set<number>();

  get liveCore(): DevCore {
    check(this.core, "no dev core");
    return this.core;
  }

  get hub(): HubClient {
    check(this.desk, "no desk client");
    return this.desk;
  }

  get push(): FakePush {
    check(this.fake, "no fake push service");
    return this.fake;
  }

  get events(): EventStream {
    check(this.deskEvents, "no desk event stream");
    return this.deskEvents;
  }

  variant(name: VariantName): Variant {
    const found = this.variants.find((v) => v.name === name);
    check(found, `no variant ${name}`);
    return found;
  }

  phoneOf(v: Variant): HubClient {
    check(v.phone, `variant ${v.name} has no paired phone`);
    return v.phone;
  }

  streamOf(v: Variant): EventStream {
    check(v.stream, `variant ${v.name} has no event stream`);
    return v.stream;
  }

  pathOf(s: TestSubscription): string {
    return new URL(s.endpoint).pathname;
  }

  arrived(s: TestSubscription): CapturedPush[] {
    return this.push.requests.filter((request) => request.path === this.pathOf(s));
  }

  /** The `attention.opened` event of a session after event `from`. */
  async opened(sessionId: string, from: number): Promise<EventEnvelope> {
    return this.events.waitFor(
      (e) =>
        e.seq > from && e.type === "attention.opened" && attentionOf(e).sessionId === sessionId,
      60_000,
    );
  }

  async idle(sessionId: string): Promise<void> {
    await until("the turn to end", TURN_MS, async () =>
      (await this.hub.snapshot()).sessions.find((s) => s.sessionId === sessionId)?.state === "idle"
        ? true
        : null,
    );
  }

  /** One `attention.wait` / `answer.*` row source: the core's database, read only. */
  rows<T>(sql: string): T[] {
    const db = new Database(join(this.home, "hub.db"), { readOnly: true });
    try {
      return db.prepare(sql).all() as unknown as T[];
    } finally {
      db.close();
    }
  }

  /** Records and returns every `host_spawned` pid the core has logged so far. */
  hostPids(): number[] {
    for (const line of this.core?.logs() ?? []) {
      if (line.event === "host_spawned" && typeof line.hostPid === "number") {
        this.hosts.add(line.hostPid);
      }
    }
    return [...this.hosts];
  }

  /** SIGTERMs each collected host's process group. */
  killHosts(): void {
    for (const pid of this.hostPids()) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        // gone
      }
    }
  }

  async cleanup(): Promise<void> {
    for (const v of this.variants) {
      v.stream?.close();
    }
    this.deskEvents?.close();
    if (this.core && this.desk) {
      for (const sessionId of this.sessions) {
        await this.desk.command("sessions.stop", { sessionId }).catch(() => {});
      }
      if (this.sessions.length > 0) await sleep(1000);
    }
    this.killHosts();
    for (const v of this.variants) await v.proxy.close().catch(() => undefined);
    await this.raw?.close().catch(() => undefined);
    await this.core?.dispose().catch(() => undefined);
    await this.fake?.close().catch(() => undefined);
    if (this.certDir !== "") rmSync(this.certDir, { recursive: true, force: true });
    if (this.project !== "") {
      rmSync(join(this.project, "CLAUDE.md"), { force: true });
      for (const v of this.variants) {
        rmSync(join(this.project, v.file), { force: true });
        rmSync(join(this.project, v.file2), { force: true });
      }
    }
  }
}

/** The only header names a push may carry. */
const ALLOWED_HEADERS = [
  "authorization",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "host",
  "ttl",
  "urgency",
];
const PROMPT_WORDS = ["touch", "e06-A.txt", "e06-B.txt", "reply with one word"];

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Steps 1-9 (step 9 always runs). */
export function e06Steps(g: E06Run): StepDef[] {
  return [
    {
      n: 1,
      name: "E06 host guard: unknown Host, a forwarded host outside the remote set and a mismatched Origin are 421 through the TLS proxy",
      async run(step) {
        g.porcelainBefore = await porcelain();
        g.project = e2eDir(PROJECT_NAME);
        writeFileSync(
          join(g.project, "CLAUDE.md"),
          "# proj-e06 (agent-hub e2e sandbox)\n\nA scratch folder for permission tests. Do only what you are asked.\n",
        );
        g.home = mkdtempSync("/tmp/ah-e2e-");
        g.certDir = mkdtempSync(join(tmpdir(), "ah-e06-ca-"));
        const certificate = makeCertificate(REMOTE_HOST);
        writeFileSync(join(g.certDir, "ca.pem"), certificate.cert);
        trustProxyCa(certificate.cert);
        g.fake = await startFakePush(certificate);
        g.core = await startDevCore(
          {
            claudeBin: claudeBin(),
            pollIdleMs: 2000,
            pollBusyMs: 2000,
            remoteOrigin: REMOTE,
            pushDelayMs: DELAY_MS,
            pushEndpointHosts: ["127.0.0.1"],
          },
          {
            home: g.home,
            ...(envOffset() === undefined ? {} : { offset: envOffset() }),
            env: { NODE_EXTRA_CA_CERTS: join(g.certDir, "ca.pem") },
          },
        );
        const common = { corePort: g.core.apiPort, remoteHost: REMOTE_HOST, certificate };
        g.raw = await startTlsProxy({ ...common, mode: "raw" });
        for (const name of VARIANTS) {
          g.variants.push({
            name,
            proxy: await startTlsProxy({ ...common, mode: name }),
            phone: null,
            stream: null,
            subscription: makeSubscription(`${g.fake.origin}/push/${crypto.randomUUID()}`),
            sessionId: "",
            attentionId: "",
            file: `e06-${name}.txt`,
            file2: `e06-${name}-2.txt`,
          });
        }
        for (const v of g.variants) {
          rmSync(join(g.project, v.file), { force: true });
          rmSync(join(g.project, v.file2), { force: true });
        }
        g.desk = await HubClient.pair(g.core.baseUrl, g.core.adminSock, "e2e gate E06 desk");
        g.deskEvents = await g.desk.events();

        const raw = g.raw;
        const loop = `127.0.0.1:${g.core.apiPort}`;
        const get = (headers: Record<string, string | string[]>) =>
          proxyRequest(raw, { path: "/api/meta", headers });
        const served: Array<Record<string, string | string[]>> = [
          { host: REMOTE_HOST },
          { host: REMOTE_HOST, "x-forwarded-host": REMOTE_HOST },
          { host: loop, "x-forwarded-host": REMOTE_HOST },
        ];
        for (const headers of served) {
          const answer = await get(headers);
          check(answer.status === 200, `${JSON.stringify(headers)} answered ${answer.status}`);
          check(Meta.parse(JSON.parse(answer.body)).remoteOrigin === REMOTE, "meta remoteOrigin");
          check(noCors(answer.headers), "CORS headers were sent");
        }
        const refused: Array<Record<string, string | string[]>> = [
          { host: "evil.example" },
          { host: "evil.example", "x-forwarded-host": REMOTE_HOST },
          { host: REMOTE_HOST, "x-forwarded-host": "other.example" },
          { host: loop, "x-forwarded-host": "evil.example" },
          { host: loop, "x-forwarded-host": `localhost:${g.core.apiPort}` },
        ];
        for (const headers of refused) {
          const answer = await get(headers);
          check(answer.status === 421, `${JSON.stringify(headers)} answered ${answer.status}`);
          check(errorCode(answer.body) === "host_not_allowed", "421 without host_not_allowed");
        }
        for (const v of g.variants) {
          const meta = await proxyRequest(v.proxy, { path: "/api/meta" });
          check(meta.status === 200, `variant ${v.name} /api/meta answered ${meta.status}`);
          // `POST /pair` shares a 10 per minute bucket: the Origin matrix runs on variant A only.
          if (v.name === "A") {
            for (const origin of [`http://${REMOTE_HOST}`, "https://evil.example"]) {
              const post = await proxyRequest(v.proxy, {
                method: "POST",
                path: "/api/v1/pair",
                headers: { origin },
                body: {},
              });
              check(post.status === 421, `variant A POST with Origin ${origin}: ${post.status}`);
            }
            const same = await proxyRequest(v.proxy, {
              method: "POST",
              path: "/api/v1/pair",
              headers: { origin: REMOTE },
              body: {},
            });
            check(same.status !== 421, "variant A: the remote Origin was refused");
          }
          const upgrade = await proxyUpgrade(v.proxy, { origin: REMOTE });
          check(upgrade.status === 101, `variant ${v.name}: upgrade answered ${upgrade.status}`);
          const wrong = await proxyUpgrade(v.proxy, { origin: "https://evil.example" });
          check(wrong.status === 421, `variant ${v.name}: foreign Origin upgrade ${wrong.status}`);
        }
        step.note(
          "unknown Host, foreign X-Forwarded-Host and foreign Origin are 421; remote host served",
        );
      },
    },
    {
      n: 2,
      name: "E06 unpaired: requests through the proxy get 401 and the event socket closes 4401, in both variants",
      async run(step) {
        for (const v of g.variants) {
          for (const path of ["/api/v1/snapshot", "/api/v1/devices"]) {
            const answer = await proxyRequest(v.proxy, {
              path,
              headers: { "tailscale-user-login": "me@example.com" },
            });
            check(answer.status === 401, `variant ${v.name} ${path} answered ${answer.status}`);
            check(answer.headers["cache-control"] === "no-store", "401 without no-store");
          }
          const ws = new WebSocket(`${v.proxy.url.replace(/^https/, "wss")}/api/v1/events`);
          const closed = new Promise<number>((resolve) =>
            ws.addEventListener("close", (event) => resolve(event.code)),
          );
          await new Promise<void>((resolve, reject) => {
            ws.addEventListener("open", () => resolve());
            ws.addEventListener("error", () => reject(new Error("socket error")));
          });
          ws.send(JSON.stringify({ op: "auth", token: "not-a-token" }));
          const code = await Promise.race([closed, sleep(5000).then(() => -1)]);
          check(code === 4401, `variant ${v.name} socket closed ${code}, not 4401`);
        }
        step.note("401 on snapshot and devices, 4401 on the socket, both variants");
      },
    },
    {
      n: 3,
      name: "E06 pairing: a remote phone code redeems through each proxy (origin remote, phone); cross-origin codes look wrong",
      async run(step) {
        for (const v of g.variants) {
          const create = async (body: Record<string, unknown>) => {
            const answer = await g.hub.command("devices.createPairingCode", body);
            check(answer.status === 200, `createPairingCode answered ${answer.status}`);
            return DevicesCreatePairingCodeAccepted.parse(answer.body).result;
          };
          const phone = await create({ target: "remote", formFactor: "phone" });
          check(phone.url === `${REMOTE}/m/pair#code=${phone.code}`, `link ${phone.url}`);
          const local = v.name === "A" ? await create({}) : phone;
          // Pairing shares a 10 per minute bucket: the cross-origin checks run on variant A only.
          if (v.name === "A") {
            const remoteOnLocal = await HubClient.tryPair(g.liveCore.baseUrl, phone.code);
            const localOnRemote = await HubClient.tryPair(v.proxy.url, local.code);
            for (const attempt of [remoteOnLocal, localOnRemote]) {
              check(
                attempt.answer.status === 401 &&
                  errorCode(attempt.answer.body) === "pairing_code_invalid",
                `a cross-origin code answered ${attempt.answer.status}`,
              );
            }
          }
          v.phone = await HubClient.pairWithCode(v.proxy.url, phone.code, {
            name: `Pixel ${v.name}`,
            formFactor: "phone",
          });
          const listed = DevicesList.parse((await g.hub.http("GET", "/api/v1/devices")).body).items;
          const stored = listed.find((d) => d.deviceId === v.phone?.deviceId);
          check(
            stored?.origin === "remote" && stored.formFactor === "phone" && stored.kind === "phone",
            `variant ${v.name}: stored ${JSON.stringify(stored)}`,
          );
        }
        step.note("two phones paired remotely; cross-origin codes answer pairing_code_invalid");
      },
    },
    {
      n: 4,
      name: "E06 stream: each phone reads the snapshot and the event stream through its proxy",
      async run(step) {
        const registered = await g.hub.command("projects.register", { path: g.project });
        check(registered.status === 200, `register answered ${registered.status}`);
        g.projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
        for (const v of g.variants) {
          const phone = g.phoneOf(v);
          const snapshot = await phone.snapshot();
          check(
            snapshot.projects.some((p) => p.projectId === g.projectId),
            "no project in snapshot",
          );
          const answer = await proxyRequest(v.proxy, {
            path: "/api/v1/snapshot",
            headers: { authorization: `Bearer ${phone.token}` },
          });
          check(answer.status === 200, `variant ${v.name} raw snapshot ${answer.status}`);
          check(answer.headers["cache-control"] === "no-store", "snapshot without no-store");
          v.stream = await phone.events();
        }
        step.note("snapshot and event stream through both proxies");
      },
    },
    {
      n: 5,
      name: "E06 push: one content-free push per subscribed device within 5 s of a real permission request, in both variants",
      async run(step) {
        for (const v of g.variants) {
          const phone = g.phoneOf(v);
          const subscribed = await phone.command("push.subscribe", {
            subscription: subscriptionBody(v.subscription),
          });
          check(
            subscribed.status === 200,
            `variant ${v.name} subscribe answered ${subscribed.status}`,
          );
          // Devices already subscribed (variant A's phone, in B's round) get this request's push too.
          const live = g.variants.filter((x) => x.name <= v.name).map((x) => x.subscription);
          const before = new Map(live.map((s) => [s, g.arrived(s).length] as const));
          const from = g.events.events.at(-1)?.seq ?? 0;
          const title = `E2E E06 ${v.name}`;
          const launched = await g.hub.command("sessions.launch", {
            projectId: g.projectId,
            prompt: `Use the Bash tool to run exactly: touch ${v.file} — then reply with one word: done.`,
            title,
            permissionMode: "default",
            model: "haiku",
          });
          check(
            launched.status === 200,
            `launch answered ${launched.status}: ${JSON.stringify(launched.body)}`,
          );
          g.turns += 1;
          v.sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
          g.sessions.push(v.sessionId);
          const opened = await g.opened(v.sessionId, from);
          const attention = attentionOf(opened);
          v.attentionId = attention.id;
          const openedAt = Date.parse(attention.openedAt);
          for (const s of live) {
            const push = await until("a push", PUSH_WITHIN_MS + DELAY_MS, () => {
              const list = g.arrived(s);
              return list.length > (before.get(s) ?? 0) ? (list.at(-1) as CapturedPush) : null;
            });
            check(push.at - openedAt < PUSH_WITHIN_MS, `push ${push.at - openedAt} ms after open`);
            await check5(g, v, s, push, attention.id, title);
          }
          await sleep(1500);
          for (const s of live) {
            check(
              g.arrived(s).length === (before.get(s) ?? 0) + 1,
              `variant ${v.name}: ${g.arrived(s).length - (before.get(s) ?? 0)} pushes for one request`,
            );
          }
          // Not subscribed yet: nothing for the other variant's endpoint.
          for (const other of g.variants.filter((x) => x.name > v.name)) {
            check(
              g.arrived(other.subscription).length === 0,
              "a push reached an unsubscribed device",
            );
          }
        }
        step.note(
          "one 128-byte {v,t,id} push per subscribed device, no content bytes, both variants",
        );
      },
    },
    {
      n: 6,
      name: "E06 approve: the phone approves through its proxy, the agent proceeds, a replayed approve acts once, in both variants",
      async run(step) {
        for (const v of g.variants) {
          const phone = g.phoneOf(v);
          const body = { commandId: newCommandId(), attentionId: v.attentionId, behavior: "allow" };
          const first = await phone.http("POST", "/api/v1/commands/attention.answer", body);
          check(first.status === 200, `variant ${v.name} approve answered ${first.status}`);
          const result = AttentionAnswerAccepted.parse(first.body).result.attention;
          check(
            result.state === "answered_in_hub" && result.decision === "allow",
            `variant ${v.name}: attention ${result.state}/${result.decision}`,
          );
          await until("the file", 60_000, () =>
            existsSync(join(g.project, v.file)) ? true : null,
          );
          const replay = await phone.http("POST", "/api/v1/commands/attention.answer", body);
          check(
            replay.status === 200 && JSON.stringify(replay.body) === JSON.stringify(first.body),
            `variant ${v.name}: the replay differs`,
          );
          await g.idle(v.sessionId);
          const acted = g.liveCore
            .logs()
            .filter((line) => line.event === "attention_answered" && line.id === v.attentionId);
          check(acted.length === 1, `variant ${v.name}: the approve acted ${acted.length} times`);
        }
        step.note("approved through both proxies; replay acted once");
      },
    },
    {
      n: 7,
      name: "E06 revoke: the phone's socket closes within 5 s and the next attention, approved at the desk, sends it no push, in both variants",
      async run(step) {
        for (const v of g.variants) {
          const phone = g.phoneOf(v);
          const stream = g.streamOf(v);
          const started = Date.now();
          const revoked = await g.hub.command("devices.revoke", { deviceId: phone.deviceId });
          check(revoked.status === 200, `revoke answered ${revoked.status}`);
          const closed = await Promise.race([
            stream.closed,
            sleep(REVOKE_WITHIN_MS).then(() => null),
          ]);
          check(
            closed !== null,
            `variant ${v.name}: socket still open ${REVOKE_WITHIN_MS} ms after revoke`,
          );
          check(closed.code === 4403, `variant ${v.name}: closed ${closed.code}, not 4403`);
          check(Date.now() - started < REVOKE_WITHIN_MS, "the socket closed too late");
          const after = await phone.http("GET", "/api/v1/snapshot");
          check(after.status === 401, `variant ${v.name}: revoked token answered ${after.status}`);

          const pushes = g.arrived(v.subscription).length;
          const from = g.events.events.at(-1)?.seq ?? 0;
          const sent = await g.hub.command("sessions.sendMessage", {
            sessionId: v.sessionId,
            text: `Use the Bash tool to run exactly: touch ${v.file2} — then reply with one word: done.`,
          });
          check(sent.status === 200, `sendMessage answered ${sent.status}`);
          g.turns += 1;
          const opened = await g.opened(v.sessionId, from);
          await sleep(DELAY_MS + 2500);
          check(
            g.arrived(v.subscription).length === pushes,
            `variant ${v.name}: the revoked device got a push`,
          );
          const answer = await g.hub.command("attention.answer", {
            attentionId: attentionOf(opened).id,
            behavior: "allow",
          });
          check(answer.status === 200, `desk approve answered ${answer.status}`);
          await until("the second file", 60_000, () =>
            existsSync(join(g.project, v.file2)) ? true : null,
          );
          await g.idle(v.sessionId);
        }
        step.note("revoke closed both sockets (4403) within 5 s; no push to a revoked device");
      },
    },
    {
      n: 8,
      name: "E06 weekly: phone and desk answers counted by device kind, both waits present, attention.wait rows agree",
      async run(step) {
        const answer = await g.hub.http("GET", "/api/v1/metrics/weekly");
        check(answer.status === 200, `weekly answered ${answer.status}`);
        const weekly = WeeklyMetrics.parse(answer.body).byDeviceKind;
        check(weekly.answers.phone >= 2, `phone answers ${weekly.answers.phone}`);
        check(weekly.answers.desk >= 2, `desk answers ${weekly.answers.desk}`);
        check(weekly.waitMedianMs.desk !== null, "no desk wait median");
        check(weekly.waitMedianMs.away !== null, "no away wait median");
        const waits = g.rows<{
          device_kind: string | null;
          origin: string;
          started_at: number;
          ended_at: number;
        }>(
          "SELECT device_kind, origin, started_at, ended_at FROM metric_events WHERE name = 'attention.wait'",
        );
        const count = (kind: string) => waits.filter((w) => w.device_kind === kind).length;
        check(count("phone") === 2, `${count("phone")} phone wait rows, not 2`);
        check(count("desk") === 2, `${count("desk")} desk wait rows, not 2`);
        check(
          waits.every((w) => w.origin === "hub" && w.ended_at >= w.started_at),
          "a wait row has the wrong origin or a negative wait",
        );
        const approvals = g.rows<{ device_kind: string | null }>(
          "SELECT device_kind FROM metric_events WHERE name = 'answer.approval' AND origin = 'hub'",
        );
        check(
          approvals.filter((r) => r.device_kind === "phone").length === 2 &&
            approvals.filter((r) => r.device_kind === "desk").length === 2,
          `approval rows: ${JSON.stringify(approvals)}`,
        );
        step.note(
          `answers ${JSON.stringify(weekly.answers)}, wait median desk ${weekly.waitMedianMs.desk} ms, away ${weekly.waitMedianMs.away} ms`,
        );
      },
    },
    {
      n: 9,
      name: "E06 clean: agent-hub's git status unchanged, turns within budget",
      always: true,
      async run(step) {
        const problems: string[] = [];
        if (g.core) {
          g.hostPids();
          for (const sessionId of g.sessions) {
            await g.hub.command("sessions.stop", { sessionId }).catch(() => {});
          }
          if (g.sessions.length > 0) await sleep(1000);
          g.hostPids();
          const code = await g.core.stop();
          if (code !== 0) problems.push(`final core stop exited ${code}`);
        }
        // Hosts outlive the core by design: end every process group this gate spawned.
        g.killHosts();
        await sleep(1000);
        for (const pid of g.hostPids()) {
          if (pidAlive(pid)) problems.push(`session host ${pid} still alive after the kill`);
        }
        if (g.porcelainBefore === null) problems.push("no porcelain baseline (step 1 failed)");
        else {
          const diff = porcelainDiff(g.porcelainBefore, await porcelain());
          for (const line of diff.added) problems.push(`git status gained: ${line}`);
          for (const line of diff.removed) problems.push(`git status lost: ${line}`);
        }
        step.note(`model turns: ${g.turns} (budget ${E06_MAX_TURNS})`);
        if (g.turns > E06_MAX_TURNS) problems.push(`${g.turns} turns, above ${E06_MAX_TURNS}`);
        check(problems.length === 0, problems.join("; "));
      },
    },
  ];
}

/** Step 5's per-push checks: headers, the 128-byte payload and no content bytes anywhere. */
async function check5(
  g: E06Run,
  v: Variant,
  subscription: TestSubscription,
  push: CapturedPush,
  attentionId: string,
  title: string,
): Promise<void> {
  check(push.method === "POST", `push method ${push.method}`);
  check(
    JSON.stringify(Object.keys(push.headers).sort()) ===
      JSON.stringify([...ALLOWED_HEADERS].sort()),
    `push headers ${Object.keys(push.headers).sort().join(",")}`,
  );
  check(push.headers["content-encoding"] === "aes128gcm", "content-encoding");
  const plain = decryptPush(push.body, subscription);
  check(plain.length === 128, `plaintext ${plain.length} bytes`);
  const payload = PushPayload.parse(JSON.parse(plain.toString()));
  check(
    JSON.stringify(payload) === JSON.stringify({ v: 1, t: "attention", id: attentionId }),
    `payload ${plain.toString().trim()}`,
  );
  const vapid = JSON.parse(readFileSync(join(g.home, "vapid.json"), "utf8")) as {
    privateKey: string;
  };
  const everything = Buffer.concat([
    Buffer.from(push.rawHeaders.join("\n")),
    Buffer.from(push.path),
    push.body,
    Buffer.from(push.body.toString("base64")),
    Buffer.from(push.body.toString("base64url")),
  ]);
  const hay = everything.toString("latin1");
  const needles = [
    PROJECT_NAME,
    g.project,
    v.sessionId,
    title,
    "Bash",
    ...PROMPT_WORDS,
    vapid.privateKey,
    Buffer.from(subscription.privateKey).toString("base64url"),
    subscription.keys.auth,
    g.hub.token,
  ];
  for (const needle of needles) {
    check(!hay.includes(needle), `a push carries ${needle.slice(0, 12)}`);
  }
  for (const other of g.variants) {
    if (other.phone) check(!hay.includes(other.phone.token), "a push carries a device token");
  }
}
