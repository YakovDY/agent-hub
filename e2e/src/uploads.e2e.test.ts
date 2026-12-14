/**
 * FB-62 S5 harness check (gated: `AGENT_HUB_E2E=1`, run with `--no-file-parallelism`): files
 * uploaded through the hub reach a real `claude` (model haiku). A dev core on a `/tmp` home
 * takes a text file and a PNG as staged uploads, launches a hub session with them, and the agent
 * reads the text file with no permission card (the session's uploads folder is an added
 * directory). A second text file is uploaded bound to the session and sent with a message.
 * Then: the chat shows the attachment chips on hub-origin messages, the sent uploads cannot be
 * deleted, a staged one can, the sweep removes an expired file at the next core start, and
 * neither a file name nor a byte of content reached the core's log.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  ConversationPage,
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
  Upload,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 120_000;
const TOKEN_ONE = "ZEBRA-4417";
const TOKEN_TWO = "LEMUR-9052";
const TEXT_NAME = "secret-notes-xq7.txt";
const PNG_NAME = "pixel-xq7.png";
const SECOND_NAME = "second-notes-xq7.txt";
const SHORT_NAME = "short-lived-xq7.txt";
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a8f50000000049454e44ae426082",
  "hex",
);

async function until<T>(
  what: string,
  ms: number,
  check: () => Promise<T | null> | T | null,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe.skipIf(!ENABLED)(
  "uploads into a hub agent (real claude, haiku)",
  { timeout: 900_000 },
  () => {
    let core: DevCore | undefined;
    let client: HubClient;
    let events: EventStream | undefined;
    let projectId: string;
    let project: string;
    let home = "";
    let sessionId = "";
    let textUpload: Upload;
    let pngUpload: Upload;
    let secondUpload: Upload;
    let stagedExtra: Upload;

    async function upload(name: string, body: Buffer | string, bindTo?: string) {
      const response = await fetch(
        `${client.baseUrl}/api/v1/uploads${bindTo === undefined ? "" : `?sessionId=${bindTo}`}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${client.token}`,
            "content-type": "application/octet-stream",
            "x-upload-name": encodeURIComponent(name),
          },
          body: typeof body === "string" ? body : new Uint8Array(body),
        },
      );
      const json = (await response.json()) as unknown;
      return { status: response.status, json };
    }

    function remove(uploadId: string) {
      return fetch(`${client.baseUrl}/api/v1/uploads/${uploadId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${client.token}` },
      });
    }

    function content(uploadId: string) {
      return fetch(`${client.baseUrl}/api/v1/uploads/${uploadId}/content`, {
        headers: { authorization: `Bearer ${client.token}` },
      });
    }

    async function snapshotSession(): Promise<Session | undefined> {
      return (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    }

    async function conversation() {
      const answer = await client.http(
        "GET",
        `/api/v1/sessions/${sessionId}/conversation?limit=500`,
      );
      if (answer.status !== 200) return null;
      return ConversationPage.parse(answer.body).items;
    }

    async function replyContaining(token: string) {
      return until(`a reply with ${token}`, TURN_MS, async () => {
        const items = await conversation();
        return items?.some((i) => i.kind === "assistant_text" && (i.text ?? "").includes(token))
          ? items
          : null;
      });
    }

    function hostPids(): number[] {
      return (core?.logs() ?? []).flatMap((line) =>
        line.event === "host_spawned" && typeof line.hostPid === "number" ? [line.hostPid] : [],
      );
    }

    beforeAll(async () => {
      project = e2eDir("uploads-a");
      writeFileSync(
        join(project, "CLAUDE.md"),
        "# uploads-a (agent-hub e2e sandbox)\n\nBe brief.\n",
      );
      home = mkdtempSync("/tmp/ah-e2e-");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify(hookSettings(home), null, 2)}\n`,
      );
      core = await startDevCore(
        { claudeBin: claudeBin(), pollIdleMs: 2000, pollBusyMs: 2000 },
        { home },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
      events = await client.events();
    });

    afterAll(async () => {
      if (sessionId !== "") await client.command("sessions.stop", { sessionId }).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 1000));
      for (const pid of hostPids()) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          // gone
        }
      }
      events?.close();
      await core?.dispose();
    });

    it("stages a text file and a PNG, launches with them, and the agent reads the file with no card", async () => {
      const text = await upload(TEXT_NAME, `The token is ${TOKEN_ONE}.\n`);
      expect(text.status).toBe(201);
      textUpload = Upload.parse(text.json);
      expect(textUpload).toMatchObject({ name: TEXT_NAME, kind: "text", sessionId: null });
      const png = await upload(PNG_NAME, PNG);
      expect(png.status).toBe(201);
      pngUpload = Upload.parse(png.json);
      expect(pngUpload).toMatchObject({ kind: "image", mime: "image/png" });
      const extra = await upload("to-delete-xq7.txt", "x");
      stagedExtra = Upload.parse(extra.json);

      const answer = await client.command("sessions.launch", {
        projectId,
        prompt: "Read the attached text file and reply with only the token it contains.",
        attachments: [textUpload.uploadId, pngUpload.uploadId],
        title: "E2E uploads",
        permissionMode: "default",
        model: "haiku",
      });
      expect(answer.status).toBe(200);
      const launched = SessionsLaunchAccepted.parse(answer.body).result;
      sessionId = launched.sessionId;
      expect(launched.session).toMatchObject({ origin: "hub", holder: "host", live: true });

      await replyContaining(TOKEN_ONE);
      await until("idle", TURN_MS, async () =>
        (await snapshotSession())?.state === "idle" ? true : null,
      );
      // The session's uploads folder is an added directory: no read approval was raised.
      expect(events?.events.filter((e) => e.type.startsWith("attention."))).toEqual([]);
      expect((await client.snapshot()).attention).toEqual([]);
      // The files sit in the session's own folder, owner-only.
      const dir = join(home, "uploads", sessionId);
      expect(existsSync(dir)).toBe(true);
    });

    it("shows the chips on the hub-origin message and the ledger matches", async () => {
      const items = await conversation();
      const message = items?.find((i) => i.kind === "user_text" && i.attachments !== undefined);
      expect(message?.origin).toBe("hub");
      expect(message?.text).not.toContain("hub-attachments");
      expect(message?.attachments).toHaveLength(2);
      expect(message?.attachments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            uploadId: textUpload.uploadId,
            name: TEXT_NAME,
            kind: "text",
            expired: false,
          }),
          expect.objectContaining({
            uploadId: pngUpload.uploadId,
            name: PNG_NAME,
            kind: "image",
            expired: false,
            preview: true,
          }),
        ]),
      );
      const image = await content(pngUpload.uploadId);
      expect(image.status).toBe(200);
      expect(image.headers.get("content-type")).toContain("image/png");
      expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true);
    });

    it("sends a second file bound to the session with a message; the agent reads it", async () => {
      const second = await upload(SECOND_NAME, `Second token: ${TOKEN_TWO}\n`, sessionId);
      expect(second.status).toBe(201);
      secondUpload = Upload.parse(second.json);
      expect(secondUpload.sessionId).toBe(sessionId);
      const answer = await client.command("sessions.sendMessage", {
        sessionId,
        text: "Read the attached file and reply with only the token in it.",
        attachments: [secondUpload.uploadId],
      });
      expect(answer.status).toBe(200);
      const items = await replyContaining(TOKEN_TWO);
      const sent = items.filter((i) => i.kind === "user_text" && i.attachments?.length === 1);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.origin).toBe("hub");
      expect(sent[0]?.attachments?.[0]).toMatchObject({ name: SECOND_NAME, kind: "text" });
      await until("idle", TURN_MS, async () =>
        (await snapshotSession())?.state === "idle" ? true : null,
      );
      expect((await client.snapshot()).attention).toEqual([]);
    });

    it("refuses to delete a sent upload, deletes a staged one, and keeps no name or content in the log", async () => {
      for (const sent of [textUpload, pngUpload, secondUpload]) {
        const refused = await remove(sent.uploadId);
        expect(refused.status).toBe(409);
        expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
          "upload_sent",
        );
      }
      const stagedFile = readdirSync(join(home, "uploads", "staged"));
      expect(stagedFile.some((name) => name.includes(stagedExtra.uploadId.slice(4)))).toBe(true);
      expect((await remove(stagedExtra.uploadId)).status).toBe(204);
      expect((await remove(stagedExtra.uploadId)).status).toBe(204);
      expect(
        readdirSync(join(home, "uploads", "staged")).some((name) =>
          name.includes(stagedExtra.uploadId.slice(4)),
        ),
      ).toBe(false);

      const log = core?.stderr() ?? "";
      expect(log.length).toBeGreaterThan(0);
      for (const secret of [
        TEXT_NAME,
        PNG_NAME,
        SECOND_NAME,
        "xq7",
        TOKEN_ONE,
        TOKEN_TWO,
        "The token is",
      ]) {
        expect(log).not.toContain(secret);
      }
    });

    it("sweeps an expired upload at the next core start (ttlHours lowered by config)", async () => {
      await client.command("sessions.stop", { sessionId }).catch(() => {});
      await until("session not live", 30_000, async () =>
        (await snapshotSession())?.live === false ? true : null,
      );
      events?.close();
      events = undefined;
      const current = core as DevCore;
      await current.stop();
      const configPath = join(current.home, "config.json");
      const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      writeFileSync(configPath, JSON.stringify({ ...config, uploads: { ttlHours: 0.0003 } }));
      core = await startDevCore({}, { reuse: { home: current.home, offset: current.offset } });
      await client.signIn();
      const short = await upload(SHORT_NAME, "short lived");
      expect(short.status).toBe(201);
      const shortUpload = Upload.parse(short.json);
      expect(Date.parse(shortUpload.expiresAt) - Date.now()).toBeLessThan(5000);
      const stagedDir = join(current.home, "uploads", "staged");
      const onDisk = () =>
        existsSync(join(stagedDir, `${shortUpload.uploadId.slice(4)}-${shortUpload.name}`));
      expect(onDisk()).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await core.stop();
      core = await startDevCore({}, { reuse: { home: current.home, offset: current.offset } });
      await client.signIn();
      await until("the expired file swept", 20_000, () => (onDisk() ? null : true));
      expect((await content(shortUpload.uploadId)).status).toBeGreaterThanOrEqual(404);
      // The sent uploads are on a 12 h lifetime and survive the sweep.
      expect(
        existsSync(
          join(current.home, "uploads", sessionId, `${textUpload.uploadId.slice(4)}-${TEXT_NAME}`),
        ),
      ).toBe(true);
      // Still no name in the log of the second and third start.
      expect(core.stderr()).not.toContain("xq7");
    });
  },
);
