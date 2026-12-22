/**
 * FB-83 R6: the file routes as a `core` device (another hub) gets them. It reaches the files of
 * sessions it may see and its own uploads; anything else answers exactly as something that does
 * not exist. A person's device keeps its answers. Requests go over a real socket.
 */
import { renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { join } from "node:path";
import {
  ArtifactEventData,
  ArtifactList,
  CommandNames,
  type EventEnvelope,
  PairResponse,
  ProjectsRegisterAccepted,
  Upload,
} from "@agent-hub/contract";
import type { HookEventName } from "@agent-hub/provider-claude/hook-ingress/meta";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Foreign } from "../../src/api/depth.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, fetchHttp, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
/** A session of this computer's own that a test declares to be a third hub's. */
const S3 = "33333333-3333-4333-8333-333333333333";
const OLD = "44444444-4444-4444-8444-444444444444";
const UNKNOWN = "22222222-2222-4222-8222-222222222222";
const NO_ARTIFACT = "art_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const NO_UPLOAD = "upl_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a8f50000000049454e44ae426082",
  "hex",
);
const BIG = 32 * 1024 * 1024;

interface Answer {
  status: number;
  body: string;
}

let foreignSessions: Set<string>;
const FOREIGN: Foreign = {
  provider: () => false,
  session: (id) => foreignSessions.has(id),
  project: () => false,
};

describe("files for another hub (FB-83 R6)", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let person: DeviceClient;
  let hub: DeviceClient;
  let root: string;
  let outside: string;
  let projectId: string;
  let events: EventEnvelope[];
  let seq = 0;

  beforeEach(async () => {
    foreignSessions = new Set();
    sandbox = createSandbox("api-core-files");
    api = await createTestApi({
      listen: true,
      homeDir: sandbox.dir("home"),
      artifactMaxBytes: BIG + 1,
      foreign: FOREIGN,
    });
    person = await pairedDevice(api);
    hub = await coreDevice();
    root = sandbox.dir("home/proj-a");
    outside = sandbox.dir("outside");
    const registered = await person.command("projects.register", {
      commandId: newCommandId(),
      path: root,
    });
    projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
    events = [];
    api.bus.subscribe((event) => events.push(event));
    await hook(S1, "SessionStart", {});
    await hook(S3, "SessionStart", {});
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  async function coreDevice(): Promise<DeviceClient> {
    const http = fetchHttp(`http://${api.host}`);
    const client = await DeviceClient.create(http);
    const response = await http({
      method: "POST",
      url: "/api/v1/pair",
      body: {
        code: api.auth.createPairingCode(api.port()).code,
        name: "Other hub",
        publicKey: client.publicKey,
        role: "core",
      },
    });
    client.deviceId = PairResponse.parse(response.body).device.deviceId;
    await client.signIn();
    return client;
  }

  async function hook(
    sessionId: string,
    event: HookEventName,
    meta: Record<string, string>,
    share?: object,
  ) {
    seq += 1;
    await api.hook({
      kind: "hook",
      event,
      meta: { hook_event_name: event, session_id: sessionId, cwd: root, ...meta },
      fields: [],
      pid: process.pid,
      at: { wall: Date.now(), mono: performance.now() },
      ...(share ? { share: share as never } : {}),
    });
  }

  async function shared(sessionId: string, name: string, bytes: string | Buffer): Promise<string> {
    writeFileSync(join(root, name), bytes);
    const toolUseId = `toolu_${seq}_${name}`;
    await hook(
      sessionId,
      "PostToolUse",
      { tool_name: "mcp__agent-hub__share_artifact", tool_use_id: toolUseId },
      { toolUseId, path: name, title: name, note: null },
    );
    const found = events
      .filter((e) => e.type === "artifact.shared")
      .map((e) => ArtifactEventData.parse(e.data).artifact)
      .find((artifact) => artifact.toolUseId === toolUseId);
    if (!found) throw new Error(`not shared: ${name}`);
    return found.artifactId;
  }

  /** One request over the socket, the answer as it came. */
  function call(
    who: DeviceClient,
    method: string,
    path: string,
    body?: Buffer,
    name = "a.png",
  ): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: api.port(),
          method,
          path,
          agent: false,
          headers: {
            host: api.host,
            authorization: `Bearer ${who.token}`,
            ...(body ? { "content-length": body.length, "x-upload-name": name } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("latin1"),
            }),
          );
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }

  async function upload(who: DeviceClient, sessionId?: string, bytes = PNG): Promise<string> {
    const query = sessionId === undefined ? "" : `?sessionId=${sessionId}`;
    const answer = await call(who, "POST", `/api/v1/uploads${query}`, bytes);
    expect(answer.status).toBe(201);
    return Upload.parse(JSON.parse(answer.body)).uploadId;
  }

  const artifactsOf = (sessionId: string) => `/api/v1/sessions/${sessionId}/artifacts`;
  const contentOf = (artifactId: string) => `/api/v1/artifacts/${artifactId}/content`;
  const fileOf = (sessionId: string, path: string) =>
    `/api/v1/sessions/${sessionId}/file?path=${encodeURIComponent(path)}`;
  const uploadOf = (uploadId: string) => `/api/v1/uploads/${uploadId}`;

  /** The six routes, each for something of `sessionId`. */
  async function six(
    who: DeviceClient,
    ids: { sessionId: string; artifactId: string; uploadId: string },
  ): Promise<Answer[]> {
    const { sessionId, artifactId, uploadId } = ids;
    return [
      await call(who, "GET", artifactsOf(sessionId)),
      await call(who, "GET", contentOf(artifactId)),
      await call(who, "GET", fileOf(sessionId, "a.md")),
      await call(who, "POST", `/api/v1/uploads?sessionId=${sessionId}`, PNG),
      await call(who, "GET", `${uploadOf(uploadId)}/content`),
      await call(who, "DELETE", uploadOf(uploadId)),
    ];
  }

  const nothing = { sessionId: UNKNOWN, artifactId: NO_ARTIFACT, uploadId: NO_UPLOAD };

  it("gives the other hub the files of a session it may see, and takes its uploads", async () => {
    const artifactId = await shared(S1, "a.md", "# hello");
    const list = await call(hub, "GET", artifactsOf(S1));
    expect(list.status).toBe(200);
    expect(ArtifactList.parse(JSON.parse(list.body)).items).toHaveLength(1);
    expect(await call(hub, "GET", contentOf(artifactId))).toEqual({
      status: 200,
      body: "# hello",
    });
    expect(await call(hub, "GET", fileOf(S1, "a.md"))).toEqual({ status: 200, body: "# hello" });
    expect((await call(hub, "HEAD", fileOf(S1, "a.md"))).status).toBe(200);

    const bound = await upload(hub, S1);
    const staged = await upload(hub);
    for (const id of [bound, staged]) {
      expect((await call(hub, "GET", `${uploadOf(id)}/content`)).body).toBe(PNG.toString("latin1"));
    }
    // An image the user of this computer attached to the conversation is part of it.
    const theirs = await upload(person, S1);
    expect((await call(hub, "GET", `${uploadOf(theirs)}/content`)).status).toBe(200);
    expect((await call(hub, "HEAD", `${uploadOf(theirs)}/content`)).status).toBe(200);
    // Asked for as part of one conversation, an image of another one is not there.
    const inS1 = await call(hub, "GET", `${uploadOf(theirs)}/content?sessionId=${S1}`);
    expect(inS1.status).toBe(200);
    const inS3 = await call(hub, "GET", `${uploadOf(theirs)}/content?sessionId=${S3}`);
    expect(inS3.status).toBe(404);
    expect((await call(hub, "DELETE", `${uploadOf(staged)}?sessionId=${S1}`)).status).toBe(204);
    expect((await call(hub, "DELETE", uploadOf(theirs))).status).toBe(404);
    expect(api.uploads.get(theirs)?.deletedAt).toBeNull();
  });

  it("answers for a third hub's session as for one that does not exist", async () => {
    const artifactId = await shared(S3, "a.md", "# far");
    const uploadId = await upload(person, S3);
    foreignSessions.add(S3);
    const far = await six(hub, { sessionId: S3, artifactId, uploadId });
    expect(far.map((answer) => answer.status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect(far).toEqual(await six(hub, nothing));
    expect(api.uploads.get(uploadId)?.deletedAt).toBeNull();
    // A prefixed id of a third hub, which no store here knows.
    foreignSessions.add("pc:a");
    expect(await call(hub, "GET", artifactsOf("pc:a"))).toEqual(far[0]);
    expect(await call(hub, "POST", "/api/v1/uploads?sessionId=pc:a", PNG)).toEqual(far[3]);
    expect(await call(hub, "POST", "/api/v1/uploads?sessionId=zz:a", PNG)).toEqual(far[3]);
  });

  it("answers for a removed project's session as for one that does not exist", async () => {
    const artifactId = await shared(S1, "a.md", "# gone");
    const theirs = await upload(person, S1);
    const own = await upload(hub, S1);
    const removed = await person.command(CommandNames.projectsRemove, {
      commandId: newCommandId(),
      projectId,
    });
    expect(removed.status).toBe(200);
    const after = await six(hub, { sessionId: S1, artifactId, uploadId: theirs });
    expect(after.map((answer) => answer.status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect(after).toEqual(await six(hub, nothing));
    // Its own upload is no longer part of anything it may read, but it may still drop it.
    expect(await call(hub, "GET", `${uploadOf(own)}/content`)).toEqual(after[4]);
    expect((await call(hub, "DELETE", uploadOf(own))).status).toBe(204);
  });

  it("serves a session known from the history only", async () => {
    api.reader.set(root, [
      {
        sessionId: OLD,
        title: "Old",
        customTitle: "Old",
        summary: null,
        lastModified: Date.now() - 1000,
        createdAt: Date.now() - 2000,
        gitBranch: "main",
        cwd: root,
      },
    ]);
    writeFileSync(join(root, "a.md"), "# old");
    expect(await call(hub, "GET", fileOf(OLD, "a.md"))).toEqual({ status: 200, body: "# old" });
    expect((await call(hub, "GET", artifactsOf(OLD))).status).toBe(200);
  });

  it("keeps another device's upload to itself, expired or not", async () => {
    const second = await coreDevice();
    for (const who of [person, second]) {
      const uploadId = await upload(who);
      const unknownGet = await call(hub, "GET", `${uploadOf(NO_UPLOAD)}/content`);
      const unknownDelete = await call(hub, "DELETE", uploadOf(NO_UPLOAD));
      expect(await call(hub, "GET", `${uploadOf(uploadId)}/content`)).toEqual(unknownGet);
      expect(await call(hub, "DELETE", uploadOf(uploadId))).toEqual(unknownDelete);
      api.db.prepare("UPDATE uploads SET expires_at = 1 WHERE id = ?").run(uploadId);
      expect(await call(hub, "GET", `${uploadOf(uploadId)}/content`)).toEqual(unknownGet);
      expect(api.uploads.get(uploadId)?.deletedAt).toBeNull();
    }
  });

  it("finds nothing outside the session's project, links resolved", async () => {
    writeFileSync(join(root, "a.md"), "# in");
    writeFileSync(join(outside, "secret.md"), "secret");
    symlinkSync(join(outside, "secret.md"), join(root, "link.md"));
    symlinkSync(outside, join(root, "linked"), "junction");
    const missing = await call(hub, "GET", fileOf(S1, "nothing.md"));
    expect(missing.status).toBe(404);
    for (const path of [
      join(outside, "secret.md"),
      join(outside, "nothing.md"),
      "../../outside/secret.md",
      "link.md",
      "linked/secret.md",
      "linked/nothing.md",
      `/${join(root, "../../outside/secret.md")}`,
      "//server/share/file.md",
      "\\\\server\\share\\file.md",
    ]) {
      expect([path, await call(hub, "GET", fileOf(S1, path))]).toEqual([path, missing]);
    }
    // The person's device is still told why.
    expect((await call(person, "GET", fileOf(S1, "link.md"))).status).toBe(403);

    // A shared file that was replaced by a link out of the project.
    const artifactId = await shared(S1, "b.md", "# shared");
    unlinkSync(join(root, "b.md"));
    symlinkSync(join(outside, "secret.md"), join(root, "b.md"));
    expect(await call(hub, "GET", contentOf(artifactId))).toEqual(
      await call(hub, "GET", contentOf(NO_ARTIFACT)),
    );
    expect((await call(person, "GET", contentOf(artifactId))).status).toBe(403);
    // And one whose whole folder was.
    renameSync(root, `${root}-moved`);
    symlinkSync(outside, root, "junction");
    writeFileSync(join(outside, "a.md"), "secret");
    const through = await call(hub, "GET", fileOf(S1, "a.md"));
    expect(through.body).not.toContain("secret");
    expect(through.status).toBe(404);
    rmSync(root);
    renameSync(`${root}-moved`, root);
  });

  /** A download that stops reading after the first piece until `during` has run. */
  function interrupted(path: string, during: () => void) {
    return new Promise<{ status: number; declared: number; received: number; whole: boolean }>(
      (resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port: api.port(),
            path,
            agent: false,
            headers: { host: api.host, authorization: `Bearer ${hub.token}` },
          },
          (res: IncomingMessage) => {
            let received = 0;
            let first = true;
            const done = () =>
              resolve({
                status: res.statusCode ?? 0,
                declared: Number(res.headers["content-length"]),
                received,
                whole: res.complete,
              });
            res.on("data", (chunk: Buffer) => {
              received += chunk.length;
              if (!first) return;
              first = false;
              res.pause();
              during();
              setTimeout(() => res.resume(), 50);
            });
            res.on("error", () => {});
            res.on("close", done);
          },
        );
        req.on("error", reject);
        req.end();
      },
    );
  }

  it("breaks off a download when the pairing is taken back, and then reads nothing", async () => {
    writeFileSync(join(root, "big.bin"), Buffer.alloc(BIG, 7));
    const image = Buffer.concat([PNG, Buffer.alloc(BIG)]);
    const artifactId = await shared(S1, "big2.bin", Buffer.alloc(BIG, 8));
    for (const path of [fileOf(S1, "big.bin"), contentOf(artifactId), "upload"]) {
      hub = await coreDevice();
      const url = path === "upload" ? `${uploadOf(await upload(hub, S1, image))}/content` : path;
      const cut = await interrupted(url, () => api.auth.revokeDevice(hub.deviceId ?? ""));
      expect([cut.status, cut.whole]).toEqual([200, false]);
      expect(cut.declared).toBeGreaterThanOrEqual(BIG);
      expect(cut.received).toBeLessThan(cut.declared);
      expect((await call(hub, "GET", url)).status).toBe(401);
    }
    // Whole for a hub that stays paired.
    hub = await coreDevice();
    const all = await interrupted(fileOf(S1, "big.bin"), () => {});
    expect([all.received, all.whole]).toEqual([BIG, true]);
  });

  it("keeps nothing of an upload whose pairing was taken back on the way", async () => {
    const image = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]);
    const status = await new Promise<number>((resolve) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: api.port(),
          method: "POST",
          path: `/api/v1/uploads?sessionId=${S1}`,
          agent: false,
          headers: {
            host: api.host,
            authorization: `Bearer ${hub.token}`,
            "content-length": image.length,
            "x-upload-name": "a.png",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", () => resolve(0));
      req.write(image.subarray(0, 64 * 1024));
      setTimeout(() => {
        api.auth.revokeDevice(hub.deviceId ?? "");
        req.end(image.subarray(64 * 1024));
      }, 100);
    });
    expect(status).not.toBe(201);
    const rows = api.db.prepare("SELECT count(*) AS n FROM uploads").get() as { n: number };
    expect(rows.n).toBe(0);
  });
});
