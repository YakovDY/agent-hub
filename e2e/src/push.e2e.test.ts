/**
 * E06 story 3 with a real agent (gated: `AGENT_HUB_E2E=1`, run with `--no-file-parallelism`):
 * arch-epic step 5 without a phone. A dev core whose `pushEndpointHosts` adds 127.0.0.1 and that
 * trusts a per-run certificate (`NODE_EXTRA_CA_CERTS`) posts its own Web Push to an HTTPS fake
 * push service on 127.0.0.1; the test decrypts with `node:crypto` only. A real `claude` (haiku)
 * runs in `<repo>/sandbox/e2e/proj-push` and asks for a permission the harness answers when a
 * test says so. No real push service is contacted.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AttentionEventData,
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  PushPayload,
  PushTestAccepted,
  SessionsLaunchAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir } from "./support/paths.ts";
import { makeCertificate } from "./support/tls-proxy.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 120_000;
const DELAY_MS = 3000;
const PROJECT_NAME = "proj-push";
const PROMPT_WORDS = ["touch", "push-1.txt", "push-2.txt", "reply with one word"];
/** The only header names a push may carry (the plan's "What leaves the Mac" table). */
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

async function until<T>(what: string, ms: number, check: () => T | null | Promise<T | null>) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!ENABLED)(
  "phone alerts through the core's own sender",
  { timeout: 600_000 },
  () => {
    let core: DevCore;
    let fake: FakePush;
    let client: HubClient;
    let events: EventStream;
    let project: string;
    let projectId: string;
    let sessionId = "";
    let certDir = "";
    let subscription: TestSubscription;
    let other: TestSubscription;
    let sessionTitle = "";
    const files = ["push-1.txt", "push-2.txt"];

    const pathOf = (s: TestSubscription) => new URL(s.endpoint).pathname;
    const arrived = (s: TestSubscription): CapturedPush[] =>
      fake.requests.filter((request) => request.path === pathOf(s));

    beforeAll(async () => {
      project = e2eDir(PROJECT_NAME);
      writeFileSync(
        join(project, "CLAUDE.md"),
        "# proj-push (agent-hub e2e sandbox)\n\nA scratch folder for permission tests. Do only what you are asked.\n",
      );
      for (const file of files) rmSync(join(project, file), { force: true });
      const certificate = makeCertificate("127.0.0.1");
      certDir = mkdtempSync(join(tmpdir(), "ah-push-ca-"));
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
          env: { NODE_EXTRA_CA_CERTS: join(certDir, "ca.pem") },
        },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock, "Mac sidebar");
      events = await client.events();
      subscription = makeSubscription(`${fake.origin}/push/${crypto.randomUUID()}`);
      other = makeSubscription(`${fake.origin}/push/${crypto.randomUUID()}`);
    });

    afterAll(async () => {
      events?.close();
      if (sessionId) await client?.command("sessions.stop", { sessionId }).catch(() => {});
      await sleep(1000);
      await core?.dispose();
      await fake?.close();
      rmSync(certDir, { recursive: true, force: true });
      for (const file of files) rmSync(join(project, file), { force: true });
    });

    it("criterion 1: subscribe twice, unsubscribe, and refuse a LAN address", async () => {
      const lan = await client.command("push.subscribe", {
        subscription: { endpoint: "https://192.168.1.10/", keys: subscription.keys },
      });
      expect(lan.status).toBe(400);
      expect(CommandRejected.parse(lan.body).error.code).toBe("push_endpoint_invalid");

      const deviceId = client.deviceId;
      const state = async () =>
        (
          (await client.http("GET", "/api/v1/devices")).body as {
            items: Array<{ deviceId: string; push: string }>;
          }
        ).items.find((device) => device.deviceId === deviceId)?.push;
      expect(await state()).toBe("off");
      expect(
        (await client.command("push.subscribe", { subscription: subscriptionBody(other) })).status,
      ).toBe(200);
      expect(
        (await client.command("push.subscribe", { subscription: subscriptionBody(subscription) }))
          .status,
      ).toBe(200);
      expect(await state()).toBe("on");
      expect((await client.command("push.unsubscribe", {})).status).toBe(200);
      expect(await state()).toBe("off");
      expect(
        (await client.command("push.subscribe", { subscription: subscriptionBody(subscription) }))
          .status,
      ).toBe(200);
      expect(await state()).toBe("on");
    });

    it("criterion 6: a test alert reaches the calling device only, with the same body length", async () => {
      const second = await HubClient.pair(core.baseUrl, core.adminSock, "Second");
      expect(
        (await second.command("push.subscribe", { subscription: subscriptionBody(other) })).status,
      ).toBe(200);
      const before = fake.requests.length;
      const answer = await client.command("push.test", {});
      expect(answer.status).toBe(200);
      expect(PushTestAccepted.parse(answer.body).result).toEqual({ delivered: true });
      expect(fake.requests.length).toBe(before + 1);
      const push = arrived(subscription).at(-1) as CapturedPush;
      expect(arrived(other)).toHaveLength(0);
      const plain = decryptPush(push.body, subscription);
      expect(plain.length).toBe(128);
      expect(PushPayload.parse(JSON.parse(plain.toString()))).toMatchObject({ v: 1, t: "test" });
      expect(push.body.length).toBe(231);
      // Drop the second device's row so later pushes go to one device only.
      await second.command("push.unsubscribe", {});
    });

    it("criterion 2: one content-free push arrives within 5 s of a real permission request", async () => {
      const registered = await client.command("projects.register", { path: project });
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
      sessionTitle = "E2E push title";
      const from = events.events.at(-1)?.seq ?? 0;
      const pushesBefore = arrived(subscription).length;
      const launched = await client.command("sessions.launch", {
        projectId,
        prompt: `Use the Bash tool to run exactly: touch ${files[0]} — then reply with one word: done.`,
        title: sessionTitle,
        permissionMode: "default",
        model: "haiku",
      });
      expect(launched.status).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
      const opened = await events.waitFor(
        (event: EventEnvelope) =>
          event.seq > from &&
          event.type === "attention.opened" &&
          (event.data as AttentionEventData).attention.sessionId === sessionId,
        60_000,
      );
      const attentionId = (opened.data as AttentionEventData).attention.id;
      const openedAt = Date.parse((opened.data as AttentionEventData).attention.openedAt);
      const push = await until("the push", 5000 + DELAY_MS, () => {
        const list = arrived(subscription);
        return list.length > pushesBefore ? (list.at(-1) as CapturedPush) : null;
      });
      expect(push.at - openedAt).toBeLessThan(5000);
      // Exactly one, also after the retry window would have passed.
      await sleep(1500);
      expect(arrived(subscription)).toHaveLength(pushesBefore + 1);
      expect(arrived(other)).toHaveLength(0);

      // Headers: only the documented ones, no topic, the documented values.
      expect(push.method).toBe("POST");
      expect(Object.keys(push.headers).sort()).toEqual([...ALLOWED_HEADERS].sort());
      expect(push.headers.ttl).toBe("3600");
      expect(push.headers.urgency).toBe("high");
      expect(push.headers["content-type"]).toBe("application/octet-stream");
      expect(push.headers["content-encoding"]).toBe("aes128gcm");
      expect(push.headers["content-length"]).toBe("231");
      expect(push.headers.host).toBe(`127.0.0.1:${fake.port}`);
      const [scheme, token] = (push.headers.authorization ?? "").split(" ");
      expect(scheme).toBe("vapid");
      const jwt = /t=([^,]+),/.exec(token ?? "")?.[1] ?? "";
      const claims = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString());
      expect(Object.keys(claims).sort()).toEqual(["aud", "exp", "sub"]);
      expect(claims.aud).toBe(fake.origin);
      expect(claims.sub).toBe("mailto:agent-hub@localhost.invalid");

      // The body decrypts, with the test keys only, to exactly the 128-byte padded payload.
      const plain = decryptPush(push.body, subscription);
      expect(plain.length).toBe(128);
      expect(plain.toString()).toBe(
        `${JSON.stringify({ v: 1, t: "attention", id: attentionId })}`.padEnd(128, " "),
      );
      expect(push.body.length).toBe(231);

      // Nothing but the id: no project, path, session, tool or prompt, and no secret, in any byte.
      const vapid = JSON.parse(readFileSync(join(core.home, "vapid.json"), "utf8")) as {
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
        project,
        sessionId,
        sessionTitle,
        "Bash",
        ...PROMPT_WORDS,
        vapid.privateKey,
        Buffer.from(subscription.privateKey).toString("base64url"),
        subscription.keys.auth,
        client.token,
      ];
      for (const needle of needles) expect(hay, needle).not.toContain(needle);
      expect(everything.includes(Buffer.from(vapid.privateKey, "base64url"))).toBe(false);

      // Answer it; the agent finishes.
      const answer = await client.command("attention.answer", { attentionId, behavior: "allow" });
      expect(answer.status).toBe(200);
      await until("the file", 30_000, () =>
        existsSync(join(project, files[0] ?? "")) ? true : null,
      );
      await until("the turn to end", TURN_MS, async () =>
        (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId)?.state === "idle"
          ? true
          : null,
      );
    });

    it("criterion 2: a request answered before pushDelayMs sends nothing", async () => {
      const from = events.events.at(-1)?.seq ?? 0;
      const before = fake.requests.length;
      await client.command("sessions.sendMessage", {
        sessionId,
        text: `Use the Bash tool to run exactly: touch ${files[1]} — then reply with one word: done.`,
      });
      const opened = await events.waitFor(
        (event: EventEnvelope) =>
          event.seq > from &&
          event.type === "attention.opened" &&
          (event.data as AttentionEventData).attention.sessionId === sessionId,
        60_000,
      );
      const attentionId = (opened.data as AttentionEventData).attention.id;
      const answer = await client.command("attention.answer", { attentionId, behavior: "allow" });
      expect(answer.status).toBe(200);
      await sleep(DELAY_MS + 2500);
      expect(fake.requests.length).toBe(before);
      await until("the turn to end", TURN_MS, async () =>
        (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId)?.state === "idle"
          ? true
          : null,
      );
    });

    it("criterion 5: a 410 deletes the subscription and revoke removes the row", async () => {
      fake.statuses.set(pathOf(subscription), 410);
      const answer = await client.command("push.test", {});
      expect(answer.status).toBe(200);
      expect(PushTestAccepted.parse(answer.body).result).toEqual({ delivered: false });
      const devices = (await client.http("GET", "/api/v1/devices")).body as {
        items: Array<{ deviceId: string; push: string }>;
      };
      expect(devices.items.find((d) => d.deviceId === client.deviceId)?.push).toBe("off");

      // A revoked device's subscription is gone: a new request reaches nobody.
      fake.statuses.delete(pathOf(subscription));
      const phone = await HubClient.pair(core.baseUrl, core.adminSock, "Pixel");
      await phone.command("push.subscribe", { subscription: subscriptionBody(subscription) });
      await client.command("devices.revoke", { deviceId: phone.deviceId });
      const before = fake.requests.length;
      const from = events.events.at(-1)?.seq ?? 0;
      await client.command("sessions.sendMessage", {
        sessionId,
        text: `Use the Bash tool to run exactly: touch ${files[1]} — then reply with one word: done.`,
      });
      const opened = await events.waitFor(
        (event: EventEnvelope) =>
          event.seq > from &&
          event.type === "attention.opened" &&
          (event.data as AttentionEventData).attention.sessionId === sessionId,
        60_000,
      );
      await sleep(DELAY_MS + 2500);
      expect(fake.requests.length).toBe(before);
      await client.command("attention.answer", {
        attentionId: (opened.data as AttentionEventData).attention.id,
        behavior: "allow",
      });
    });
  },
);
