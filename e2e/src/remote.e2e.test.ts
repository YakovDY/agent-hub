/**
 * Harness check for E06 story 1 (gated: `AGENT_HUB_E2E=1`, run with `--no-file-parallelism`),
 * steps 1-4, 6 and 7 of the arch-epic's end-to-end plan without Tailscale: a dev core with
 * `remoteOrigin: https://desk.e2e-tailnet.ts.net` behind a TLS proxy on 127.0.0.1 with a
 * throwaway certificate, in variant A (the proxy keeps `Host: desk…`) and variant B (it rewrites
 * `Host` to `127.0.0.1:<port>` and adds `X-Forwarded-Host`). Step 6 runs a real `claude` (haiku)
 * in `<repo>/sandbox/e2e/proj-remote-<variant>` and approves its permission request from the
 * remote client. Nothing listens beyond 127.0.0.1 and no system setting changes.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AttentionAnswerAccepted,
  type AttentionEventData,
  DevicesCreatePairingCodeAccepted,
  DevicesList,
  ErrorEnvelope,
  type EventEnvelope,
  Meta,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { type EventStream, HubClient, newCommandId } from "./support/hub-client.ts";
import { claudeBin, e2eDir } from "./support/paths.ts";
import {
  makeCertificate,
  proxyRequest,
  proxyUpgrade,
  startTlsProxy,
  type TlsProxy,
  trustProxyCa,
} from "./support/tls-proxy.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const REMOTE_HOST = "desk.e2e-tailnet.ts.net";
const REMOTE = `https://${REMOTE_HOST}`;
const TURN_MS = 120_000;

/** One throwaway certificate for the whole file, trusted once (the HTTP client caches it). */
const CERTIFICATE = ENABLED ? makeCertificate(REMOTE_HOST) : null;
if (CERTIFICATE) trustProxyCa(CERTIFICATE.cert);

async function until<T>(what: string, ms: number, check: () => T | null | Promise<T | null>) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function errorCode(body: unknown): string {
  return ErrorEnvelope.parse(typeof body === "string" ? JSON.parse(body) : body).error.code;
}

function noCors(headers: Record<string, unknown>): void {
  expect(Object.keys(headers).filter((name) => name.startsWith("access-control-"))).toEqual([]);
}

describe.skipIf(!ENABLED).each(["A", "B"] as const)(
  "remote origin through a TLS proxy, variant %s",
  { timeout: 900_000 },
  (variant) => {
    let core: DevCore;
    let proxy: TlsProxy;
    let raw: TlsProxy;
    let local: HubClient;
    let remote: HubClient;
    let remoteEvents: EventStream;
    let project: string;
    let projectId: string;
    let sessionId = "";
    const file = `rem-${variant}.txt`;

    beforeAll(async () => {
      project = e2eDir(`proj-remote-${variant}`);
      writeFileSync(
        join(project, "CLAUDE.md"),
        "# proj-remote (agent-hub e2e sandbox)\n\nA scratch folder for permission tests. Do only what you are asked.\n",
      );
      rmSync(join(project, file), { force: true });
      core = await startDevCore(
        { claudeBin: claudeBin(), pollIdleMs: 2000, pollBusyMs: 2000, remoteOrigin: REMOTE },
        { home: mkdtempSync("/tmp/ah-e2e-") },
      );
      proxy = await startTlsProxy({
        corePort: core.apiPort,
        remoteHost: REMOTE_HOST,
        mode: variant,
        ...(CERTIFICATE ? { certificate: CERTIFICATE } : {}),
      });
      raw = await startTlsProxy({
        corePort: core.apiPort,
        remoteHost: REMOTE_HOST,
        mode: "raw",
        ...(CERTIFICATE ? { certificate: CERTIFICATE } : {}),
      });
      local = await HubClient.pair(core.baseUrl, core.adminSock, "Mac sidebar");
    });

    afterAll(async () => {
      remoteEvents?.close();
      if (sessionId) await local?.command("sessions.stop", { sessionId }).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await proxy?.close();
      await raw?.close();
      await core?.dispose();
      rmSync(join(project, file), { force: true });
    });

    it("step 1: the host guard answers the I/O matrix through the proxy", async () => {
      const loop = `127.0.0.1:${core.apiPort}`;
      const get = (headers: Record<string, string | string[]>) =>
        proxyRequest(raw, { path: "/api/meta", headers });
      const served: Array<Record<string, string | string[]>> = [
        { host: REMOTE_HOST },
        { host: REMOTE_HOST, "x-forwarded-host": REMOTE_HOST },
        { host: loop, "x-forwarded-host": REMOTE_HOST },
      ];
      for (const headers of served) {
        const answer = await get(headers);
        expect(answer.status, JSON.stringify(headers)).toBe(200);
        expect(Meta.parse(JSON.parse(answer.body)).remoteOrigin).toBe(REMOTE);
        noCors(answer.headers);
      }
      const refused: Array<Record<string, string | string[]>> = [
        { host: "evil.example" },
        { host: "evil.example", "x-forwarded-host": REMOTE_HOST },
        { host: REMOTE_HOST, "x-forwarded-host": "other.example" },
        { host: loop, "x-forwarded-host": `localhost:${core.apiPort}` },
        { host: loop, "x-forwarded-host": "evil.example" },
        { host: loop, "x-forwarded-host": [REMOTE_HOST, REMOTE_HOST] },
        { host: loop, "x-forwarded-host": `${REMOTE_HOST},evil.example` },
      ];
      for (const headers of refused) {
        const answer = await get(headers);
        expect(answer.status, JSON.stringify(headers)).toBe(421);
        expect(errorCode(answer.body)).toBe("host_not_allowed");
        noCors(answer.headers);
      }
      // A local HTML GET still redirects to localhost; the remote one never does.
      const redirected = await proxyRequest(raw, {
        path: "/pair",
        headers: { host: loop, accept: "text/html" },
      });
      expect(redirected.status).toBe(302);
      const page = await proxyRequest(raw, {
        path: "/pair",
        headers: { host: REMOTE_HOST, accept: "text/html" },
      });
      expect(page.status, "needs `npm run build` for the web client").toBe(200);
      const viaVariant = await proxyRequest(proxy, {
        path: "/pair",
        headers: { accept: "text/html" },
      });
      expect(viaVariant.status).toBe(200);
      expect(viaVariant.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(viaVariant.headers["x-content-type-options"]).toBe("nosniff");
      expect(viaVariant.headers["referrer-policy"]).toBe("no-referrer");

      // Origin: the remote origin is accepted on POST and on the WebSocket, others are 421.
      const post = (origin: string) =>
        proxyRequest(proxy, {
          method: "POST",
          path: "/api/v1/pair",
          headers: { origin },
          body: {},
        });
      expect((await post(REMOTE)).status).not.toBe(421);
      for (const origin of [`http://${REMOTE_HOST}`, "https://evil.example", "null"]) {
        expect((await post(origin)).status, origin).toBe(421);
      }
      expect((await proxyUpgrade(proxy, { origin: REMOTE })).status).toBe(101);
      for (const origin of [`http://${REMOTE_HOST}`, "https://evil.example"]) {
        expect((await proxyUpgrade(proxy, { origin })).status, origin).toBe(421);
      }
    });

    it("step 2: an unpaired client gets 401 and a 4401 socket close, Tailscale headers or not", async () => {
      for (const headers of [
        {} as Record<string, string>,
        { "tailscale-user-login": "me@example.com" },
      ]) {
        for (const path of ["/api/v1/snapshot", "/api/v1/devices"]) {
          const answer = await proxyRequest(proxy, { path, headers });
          expect(answer.status, path).toBe(401);
          noCors(answer.headers);
          expect(answer.headers["cache-control"]).toBe("no-store");
        }
        const command = await proxyRequest(proxy, {
          method: "POST",
          path: "/api/v1/commands/devices.revoke",
          headers,
          body: { commandId: newCommandId(), deviceId: "dev_x" },
        });
        expect(command.status).toBe(401);
      }
      const ws = new WebSocket(`${proxy.url.replace(/^https/, "wss")}/api/v1/events`);
      const closed = new Promise<number>((resolve) =>
        ws.addEventListener("close", (event) => resolve(event.code)),
      );
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve());
        ws.addEventListener("error", () => reject(new Error("socket error")));
      });
      ws.send(JSON.stringify({ op: "auth", token: "not-a-token" }));
      expect(await closed).toBe(4401);
    });

    it("step 3: pairs through the proxy from a remote link; cross-origin codes look wrong", async () => {
      const create = async (body: Record<string, unknown>) => {
        const answer = await local.command("devices.createPairingCode", body);
        expect(answer.status).toBe(200);
        return DevicesCreatePairingCodeAccepted.parse(answer.body).result;
      };
      const phone = await create({ target: "remote", formFactor: "phone" });
      expect(phone.url).toBe(`${REMOTE}/m/pair#code=${phone.code}`);
      const desktop = await create({ target: "remote" });
      expect(desktop.url).toBe(`${REMOTE}/pair#code=${desktop.code}`);
      const localCode = await create({});

      // Cross-origin redemptions answer like a wrong code and are not burned.
      const wrong = await HubClient.tryPair(core.baseUrl, "ZZZZ-ZZZZ");
      const remoteOnLocal = await HubClient.tryPair(core.baseUrl, phone.code);
      const localOnRemote = await HubClient.tryPair(proxy.url, localCode.code);
      for (const attempt of [remoteOnLocal, localOnRemote]) {
        expect(attempt.answer.status).toBe(wrong.answer.status);
        expect(errorCode(attempt.answer.body)).toBe("pairing_code_invalid");
      }

      remote = await HubClient.pairWithCode(proxy.url, phone.code, {
        name: "Pixel",
        formFactor: "phone",
      });
      const listed = DevicesList.parse((await local.http("GET", "/api/v1/devices")).body).items;
      expect(listed.find((d) => d.deviceId === remote.deviceId)).toMatchObject({
        origin: "remote",
        formFactor: "phone",
        kind: "phone",
      });
      // The unused desktop code still works through the proxy; an unrelated local code on
      // localhost is unaffected by the earlier mismatches (fewer than 5 wrong tries).
      const other = await HubClient.pairWithCode(proxy.url, desktop.code, { name: "Remote PC" });
      expect(
        DevicesList.parse((await local.http("GET", "/api/v1/devices")).body).items.find(
          (d) => d.deviceId === other.deviceId,
        ),
      ).toMatchObject({ origin: "remote", formFactor: "desktop", kind: "remote" });
      const onLocal = await HubClient.pairWithCode(core.baseUrl, localCode.code, {
        name: "Second Mac tab",
      });
      expect(onLocal.deviceId).not.toBe("");
    });

    it("step 4: the remote client reads the snapshot and the event stream through the proxy", async () => {
      const snapshot = await remote.snapshot();
      expect(snapshot.projects).toEqual([]);
      const answer = await proxyRequest(proxy, {
        path: "/api/v1/snapshot",
        headers: { authorization: `Bearer ${remote.token}` },
      });
      expect(answer.status).toBe(200);
      expect(answer.headers["cache-control"]).toBe("no-store");
      remoteEvents = await remote.events();
      const registered = await local.command("projects.register", { path: project });
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
      const event = await remoteEvents.waitFor((e) => e.type === "project.registered", 10_000);
      expect(event.type).toBe("project.registered");
    });

    it("step 6: approves a sandbox agent's permission through the proxy; a replay acts once", async () => {
      const from = remoteEvents.events.at(-1)?.seq ?? 0;
      const launched = await local.command("sessions.launch", {
        projectId,
        prompt: `Use the Bash tool to run exactly: touch ${file} — then reply with one word: done.`,
        title: `E2E remote ${variant}`,
        permissionMode: "default",
        model: "haiku",
      });
      expect(launched.status).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
      const opened = await remoteEvents.waitFor(
        (event: EventEnvelope) =>
          event.seq > from &&
          event.type === "attention.opened" &&
          (event.data as AttentionEventData).attention.sessionId === sessionId,
        60_000,
      );
      const { id } = (opened.data as AttentionEventData).attention;
      const commandId = newCommandId();
      const body = { commandId, attentionId: id, behavior: "allow" };
      const first = await remote.http("POST", "/api/v1/commands/attention.answer", body);
      expect(first.status).toBe(200);
      expect(AttentionAnswerAccepted.parse(first.body).result.attention).toMatchObject({
        state: "answered_in_hub",
        decision: "allow",
      });
      await until("the file", 30_000, () => (existsSync(join(project, file)) ? true : null));
      const replay = await remote.http("POST", "/api/v1/commands/attention.answer", body);
      expect(replay.status).toBe(200);
      expect(replay.body).toEqual(first.body);
      await until("the turn to end", TURN_MS, async () =>
        (await remote.snapshot()).sessions.find((s) => s.sessionId === sessionId)?.state === "idle"
          ? true
          : null,
      );
      expect(
        core.logs().filter((line) => line.event === "attention_answered" && line.id === id),
      ).toHaveLength(1);
    });

    it("step 7: revoke closes the remote socket within 5 s and the token is refused", async () => {
      const started = Date.now();
      const revoked = await local.command("devices.revoke", { deviceId: remote.deviceId });
      expect(revoked.status).toBe(200);
      const closed = await Promise.race([
        remoteEvents.closed,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("socket still open after 5 s")), 5000),
        ),
      ]);
      expect(closed.code).toBe(4403);
      expect(Date.now() - started).toBeLessThan(5000);
      expect((await remote.http("GET", "/api/v1/snapshot")).status).toBe(401);
      const challenge = await remote.http("POST", "/api/v1/auth/challenge", {
        deviceId: remote.deviceId,
      });
      expect(errorCode(challenge.body)).toBe("device_unknown");
    });
  },
);
