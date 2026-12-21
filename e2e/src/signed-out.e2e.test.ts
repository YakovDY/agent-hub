/**
 * FB-95 with a real `claude` that is not signed in (gated: `AGENT_HUB_E2E=1`). The dev core and
 * the agents it launches use an empty temporary profile (`CLAUDE_CONFIG_DIR`, no API key in the
 * environment), so no sign-in exists and no model request is ever made: the launch form says so
 * and asks about the new folder, a launch without the answer is refused, the failed turn marks
 * the session `signed_out`, and the fake push service gets exactly one `account` push for both
 * sessions. The profile's `.claude.json` must hold no trust record the hub wrote. The profile and
 * the project live in a temporary folder and the repo's sandbox; the user's own sign-in and
 * `~/.claude.json` are never touched.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CommandRejected,
  type EventEnvelope,
  ProjectLaunch,
  ProjectsRegisterAccepted,
  PushPayload,
  type Session,
  SessionsLaunchAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import {
  decryptPush,
  type FakePush,
  makeSubscription,
  startFakePush,
  subscriptionBody,
  type TestSubscription,
} from "./support/fake-push.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir } from "./support/paths.ts";
import { makeCertificate } from "./support/tls-proxy.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const DELAY_MS = 3000;
/** A signed-in environment would make the test meaningless (and could spend tokens). */
const SIGN_IN_VARIABLES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] as const;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, ms: number, check: () => T | null): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(100);
  }
}

describe.skipIf(!ENABLED)("signed-out agent and folder trust", { timeout: 300_000 }, () => {
  let core: DevCore;
  let fake: FakePush;
  let client: HubClient;
  let events: EventStream;
  let project: string;
  /** Created by the project's own SessionStart hook: it must wait for the user's yes. */
  let hookFile = "";
  let projectId = "";
  let profile = "";
  let certDir = "";
  let subscription: TestSubscription;
  const sessions: string[] = [];
  const saved: Record<string, string | undefined> = {};

  const launch = (extra: Record<string, unknown> = {}) =>
    client.command("sessions.launch", { projectId, prompt: "hello", ...extra });
  const candidate = async () => {
    const answer = await client.http("GET", `/api/v1/projects/${projectId}/launch`);
    expect(answer.status).toBe(200);
    const claude = ProjectLaunch.parse(answer.body).providers.find((p) => p.provider === "claude");
    if (!claude) throw new Error("no claude candidate");
    return claude;
  };
  const signedOut = (event: EventEnvelope, sessionId: string) =>
    event.type === "session.updated" &&
    (event.data as { session: Session }).session.sessionId === sessionId &&
    (event.data as { session: Session }).session.alert === "signed_out";

  beforeAll(async () => {
    for (const name of SIGN_IN_VARIABLES) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
    project = e2eDir("proj-signed-out");
    writeFileSync(join(project, "CLAUDE.md"), "# proj-signed-out (agent-hub e2e sandbox)\n");
    hookFile = join(project, "project-hook-ran.txt");
    rmSync(hookFile, { force: true });
    mkdirSync(join(project, ".claude"), { recursive: true });
    writeFileSync(
      join(project, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: `touch '${hookFile}'` }] }],
        },
      }),
    );
    profile = mkdtempSync("/tmp/ah-prof-");
    const certificate = makeCertificate("127.0.0.1");
    certDir = mkdtempSync("/tmp/ah-push-ca-");
    writeFileSync(join(certDir, "ca.pem"), certificate.cert);
    fake = await startFakePush(certificate);
    core = await startDevCore(
      {
        claudeBin: claudeBin(),
        pollIdleMs: 2000,
        pollBusyMs: 2000,
        pushDelayMs: DELAY_MS,
        pushEndpointHosts: ["127.0.0.1"],
      },
      {
        home: mkdtempSync("/tmp/ah-e2e-"),
        env: { NODE_EXTRA_CA_CERTS: join(certDir, "ca.pem"), CLAUDE_CONFIG_DIR: profile },
      },
    );
    client = await HubClient.pair(core.baseUrl, core.adminSock, "Mac sidebar");
    events = await client.events();
    subscription = makeSubscription(`${fake.origin}/push/${crypto.randomUUID()}`);
    expect(
      (await client.command("push.subscribe", { subscription: subscriptionBody(subscription) }))
        .status,
    ).toBe(200);
    const registered = await client.command("projects.register", { path: project });
    projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
    // Nothing may be launched unless the empty profile really is signed out: a launch would
    // otherwise be a real model request on the user's account.
    expect((await candidate()).warningCode).toBe("signed_out");
  });

  afterAll(async () => {
    events?.close();
    for (const sessionId of sessions) {
      await client?.command("sessions.stop", { sessionId }).catch(() => {});
    }
    await sleep(1000);
    await core?.dispose();
    await fake?.close();
    for (const dir of [certDir, profile]) if (dir) rmSync(dir, { recursive: true, force: true });
    if (hookFile) rmSync(hookFile, { force: true });
    for (const name of SIGN_IN_VARIABLES) {
      if (saved[name] !== undefined) process.env[name] = saved[name];
    }
  });

  it("the launch form is warned about the missing sign-in and asks about the new folder", async () => {
    const claude = await candidate();
    expect(claude).toMatchObject({
      available: true,
      warningCode: "signed_out",
      trustRequired: true,
    });
  });

  it("nothing of the project runs before the question: the form's lists start no hook", async () => {
    const models = await client.http("GET", `/api/v1/projects/${projectId}/models`);
    const commands = await client.http("GET", `/api/v1/projects/${projectId}/commands`);
    expect([models.status, commands.status]).toEqual([200, 200]);
    await sleep(1500);
    expect(existsSync(hookFile)).toBe(false);
  });

  it("a launch without the answer is refused and starts nothing", async () => {
    const answer = await launch();
    expect(answer.status).toBe(409);
    expect(CommandRejected.parse(answer.body).error.code).toBe("folder_trust_required");
    expect((await client.snapshot()).sessions).toHaveLength(0);
  });

  it("with the answer the launch is accepted and the failed turn marks the session signed_out", async () => {
    const from = events.events.at(-1)?.seq ?? 0;
    const answer = await launch({ trustFolder: true });
    expect(answer.status).toBe(200);
    const sessionId = SessionsLaunchAccepted.parse(answer.body).result.sessionId;
    sessions.push(sessionId);
    await events.waitFor((event) => event.seq > from && signedOut(event, sessionId), 60_000);
    // The project's own SessionStart hook runs now that the user said yes.
    await until("the project hook", 15_000, () => (existsSync(hookFile) ? true : null));
    // The question is not asked again, and the form stops asking.
    expect((await candidate()).trustRequired).toBeUndefined();
  });

  it("a second launch needs no answer and ends the same way", async () => {
    const from = events.events.at(-1)?.seq ?? 0;
    const answer = await launch();
    expect(answer.status).toBe(200);
    const sessionId = SessionsLaunchAccepted.parse(answer.body).result.sessionId;
    sessions.push(sessionId);
    await events.waitFor((event) => event.seq > from && signedOut(event, sessionId), 60_000);
  });

  it("the fake push service got exactly one account push for both sessions", async () => {
    await sleep(DELAY_MS + 4000);
    const own = fake.requests.filter((r) => r.path === new URL(subscription.endpoint).pathname);
    expect(own).toHaveLength(1);
    const plain = decryptPush((own[0] ?? fail()).body, subscription);
    expect(plain.length).toBe(128);
    const payload = PushPayload.parse(JSON.parse(plain.toString()));
    expect(payload).toMatchObject({ v: 1, t: "account" });
    expect(Object.keys(payload).sort()).toEqual(["id", "t", "v"]);
  });

  it("the hub wrote no trust record into the profile, and logged no account details", () => {
    const file = join(profile, ".claude.json");
    if (existsSync(file)) {
      const projects = (JSON.parse(readFileSync(file, "utf8")) as { projects?: object }).projects;
      expect(JSON.stringify(projects ?? {})).not.toContain('hasTrustDialogAccepted":true');
    }
    expect(core.stderr()).not.toMatch(/@|\.claude\.json|not logged in/i);
  });
});

function fail(): never {
  throw new Error("no push arrived");
}
