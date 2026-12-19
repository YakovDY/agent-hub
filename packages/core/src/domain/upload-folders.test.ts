/**
 * FB-49 P12 (A6): uploads of a session whose id is not a UUID (a plugin's `provider:id`). The id
 * never reaches the file system: a UUID keeps its own folder, any other id gets `p-` + a hash.
 */
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSandbox, type Sandbox } from "../../test/support/sandbox.ts";
import { createLogger } from "../log.ts";
import { type Db, openStore } from "../store/db.ts";
import { liveUploadBytes } from "../store/uploads.ts";
import { UploadError, UploadService, uploadFolderOf } from "./uploads.ts";

const UUID_ID = "11111111-1111-4111-8111-111111111111";
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a8f50000000049454e44ae426082",
  "hex",
);

describe("upload folders of non-UUID sessions", () => {
  let sandbox: Sandbox;
  let db: Db;
  let uploads: UploadService;
  let root: string;

  beforeEach(async () => {
    sandbox = createSandbox("upload-folders");
    db = await openStore({ path: join(sandbox.root, "hub.db"), backupDir: sandbox.root });
    root = join(sandbox.root, "uploads");
    uploads = new UploadService({
      db,
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: () => undefined }),
      root,
      sessionExists: () => true,
      isLive: () => false,
      freeBytes: () => Number.MAX_SAFE_INTEGER,
    });
  });

  afterEach(() => {
    db.close();
    sandbox.remove();
  });

  it("a UUID keeps its own folder name; another id is a hash with no colon or path character", () => {
    expect(uploadFolderOf(UUID_ID)).toBe(UUID_ID);
    const hashed = uploadFolderOf("reference:s1");
    expect(hashed).toMatch(/^p-[0-9a-f]{32}$/);
    expect(uploadFolderOf("../../etc:x")).toMatch(/^p-[0-9a-f]{32}$/);
    expect(uploadFolderOf("reference:s1")).toBe(hashed);
    expect(uploadFolderOf("reference:s2")).not.toBe(hashed);
    expect(uploadFolderOf("")).toBeNull();
    expect(uploadFolderOf("a\u0000b")).toBeNull();
    expect(uploads.sessionDir("reference:s1")).toBe(join(realRoot(), hashed ?? ""));
  });

  function realRoot(): string {
    return join(uploads.sessionDir(UUID_ID), "..");
  }

  it("refuses an id that cannot name a folder", () => {
    expect(() => uploads.sessionDir("")).toThrow(UploadError);
  });

  it("receives a file straight into a plugin's session, and refuses a non-UUID id nobody holds", async () => {
    const send = (service: UploadService, sessionId: string) =>
      service.receive({
        deviceId: "d",
        name: "a.png",
        length: PNG.length,
        sessionId,
        body: (async function* () {
          yield PNG;
        })(),
      });
    const upload = await send(uploads, "reference:s1");
    const row = uploads.get(upload.uploadId);
    expect(row?.sessionId).toBe("reference:s1");
    expect(readdirSync(join(root, uploadFolderOf("reference:s1") ?? ""))).toHaveLength(1);
    const strict = new UploadService({
      db,
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: () => undefined }),
      root,
      sessionExists: () => false,
      isLive: () => false,
      freeBytes: () => Number.MAX_SAFE_INTEGER,
    });
    await expect(send(strict, "reference:s9")).rejects.toMatchObject({ code: "bad_request" });
    await expect(send(strict, UUID_ID)).rejects.toMatchObject({ code: "session_not_found" });
  });

  it("binds a staged upload into the hashed folder, and the sweep keeps that folder while used", async () => {
    const body = (async function* () {
      yield PNG;
    })();
    const upload = await uploads.receive({
      deviceId: "d",
      name: "a.png",
      length: PNG.length,
      sessionId: null,
      body,
    });
    const bound = await uploads.bind(upload.uploadId, "reference:s1");
    expect(bound.sessionId).toBe("reference:s1");
    const folder = uploadFolderOf("reference:s1") ?? "";
    expect(readdirSync(join(root, folder))).toHaveLength(1);
    expect(uploads.pathOf(bound).includes(":")).toBe(false);
    expect(existsSync(uploads.pathOf(bound))).toBe(true);
    await uploads.sweep();
    expect(existsSync(uploads.pathOf(bound))).toBe(true);
  });
});

describe("files of a plugin's launch: linked, not moved (FB-49 P13)", () => {
  let sandbox: Sandbox;
  let db: Db;
  let uploads: UploadService;
  let root: string;
  let clock: number;
  const warnings: Array<{ msg: string; fields: unknown }> = [];

  beforeEach(() => {
    sandbox = createSandbox("upload-linked");
    clock = Date.now();
    warnings.length = 0;
  });
  afterEach(() => {
    db.close();
    sandbox.remove();
  });

  async function setup(maxTotalBytes?: number): Promise<void> {
    db = await openStore({ path: join(sandbox.root, "hub.db"), backupDir: sandbox.root });
    root = join(sandbox.root, "uploads");
    uploads = new UploadService({
      db,
      log: createLogger({
        dir: null,
        mirrorToStderr: true,
        stderr: (line: string) => {
          if (line.includes("upload_link_failed")) warnings.push({ msg: line, fields: null });
        },
      }),
      root,
      now: () => clock,
      sessionExists: () => true,
      isLive: () => false,
      freeBytes: () => Number.MAX_SAFE_INTEGER,
      ...(maxTotalBytes === undefined ? {} : { maxTotalBytes }),
    });
  }

  const stage = (service: UploadService, name = "a.png") =>
    service.receive({
      deviceId: "d",
      name,
      length: PNG.length,
      sessionId: null,
      body: (async function* () {
        yield PNG;
      })(),
    });

  it("links the file into the session folder, keeps the staged name and binds the row", async () => {
    await setup();
    const upload = await stage(uploads);
    const staged = uploads.pathOf(uploads.get(upload.uploadId) as never);
    await uploads.adoptLaunched([upload.uploadId], "reference:s1", "msg_1");
    const row = uploads.get(upload.uploadId);
    expect(row).toMatchObject({ sessionId: "reference:s1", messageId: "msg_1" });
    expect(row?.sentAt).not.toBeNull();
    const linked = uploads.pathOf(row as never);
    expect(linked).not.toBe(staged);
    expect(existsSync(staged)).toBe(true);
    expect(existsSync(linked)).toBe(true);
    // One inode: the quota counts the row once and no bytes are copied.
    expect(statSync(staged).ino).toBe(statSync(linked).ino);
    expect(statSync(staged).nlink).toBe(2);
    expect(liveUploadBytes(db)).toBe(PNG.length);
  });

  it("expiry removes both names, and so does removing a bound, unsent row", async () => {
    await setup();
    const a = await stage(uploads, "a.png");
    await uploads.adoptLaunched([a.uploadId], "reference:s1", "msg_1");
    const rowA = uploads.get(a.uploadId) as never;
    const names = [uploads.pathOf(rowA), join(root, "staged", basename(uploads.pathOf(rowA)))];
    clock += 13 * 3_600_000;
    await uploads.sweep();
    for (const name of names) expect(existsSync(name)).toBe(false);
    expect(uploads.get(a.uploadId)?.deletedAt).not.toBeNull();

    // remove(): bind without marking sent, then drop it.
    const b = await stage(uploads, "b.png");
    await uploads.bindLinked(b.uploadId, "reference:s1");
    const rowB = uploads.get(b.uploadId) as never;
    const namesB = [uploads.pathOf(rowB), join(root, "staged", basename(uploads.pathOf(rowB)))];
    await uploads.remove(b.uploadId);
    for (const name of namesB) expect(existsSync(name)).toBe(false);
  });

  it("the sweep leaves both names of a live row alone", async () => {
    await setup();
    const a = await stage(uploads);
    await uploads.adoptLaunched([a.uploadId], "reference:s1", "msg_1");
    const rowA = uploads.get(a.uploadId) as never;
    const stagedName = join(root, "staged", basename(uploads.pathOf(rowA)));
    await uploads.sweep();
    expect(existsSync(stagedName)).toBe(true);
    expect(existsSync(uploads.pathOf(rowA))).toBe(true);
  });

  it("unbind of a linked file drops the session name and keeps the staged one", async () => {
    await setup();
    const a = await stage(uploads);
    await uploads.bindLinked(a.uploadId, "reference:s1");
    const bound = uploads.get(a.uploadId) as never;
    const linked = uploads.pathOf(bound);
    await uploads.unbind(a.uploadId, "reference:s1");
    const row = uploads.get(a.uploadId);
    expect(row?.sessionId).toBeNull();
    expect(existsSync(linked)).toBe(false);
    expect(existsSync(uploads.pathOf(row as never))).toBe(true);
  });

  it("a link that fails is logged by code only, never fails, and the files are still marked sent", async () => {
    await setup();
    const a = await stage(uploads, "secret-name.png");
    // The staged file is gone: the link cannot be made.
    rmSync(uploads.pathOf(uploads.get(a.uploadId) as never));
    await uploads.adoptLaunched([a.uploadId], "reference:s1", "msg_9");
    const row = uploads.get(a.uploadId);
    expect(row?.sentAt).not.toBeNull();
    expect(row?.messageId).toBe("msg_9");
    expect(row?.sessionId).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.msg).toContain("upload_expired");
    expect(warnings[0]?.msg).not.toContain("secret-name");
  });

  it("an id that cannot name a folder fails the bind, not the adoption", async () => {
    await setup();
    const a = await stage(uploads);
    await expect(uploads.bindLinked(a.uploadId, "")).rejects.toThrow(UploadError);
    await uploads.adoptLaunched([a.uploadId], "", "msg_2");
    expect(uploads.get(a.uploadId)?.sentAt).not.toBeNull();
  });

  it("a removal is refused while a launch or message holds the id, and holds it itself while it runs (FB-49 P13)", async () => {
    await setup();
    const a = await stage(uploads);
    const row = uploads.get(a.uploadId) as never;
    const path = uploads.pathOf(row);
    // A launch is pending: the plugin holds the path; the file stays and can still be bound and sent.
    uploads.reserve([a.uploadId]);
    await expect(uploads.remove(a.uploadId)).rejects.toMatchObject({ code: "upload_sent" });
    expect(existsSync(path)).toBe(true);
    expect(uploads.get(a.uploadId)?.deletedAt).toBeNull();
    await uploads.adoptLaunched([a.uploadId], "reference:s1", "msg_1");
    uploads.unreserve([a.uploadId]);
    expect(uploads.get(a.uploadId)).toMatchObject({
      sessionId: "reference:s1",
      messageId: "msg_1",
    });
    expect(existsSync(path)).toBe(true);
    await expect(uploads.remove(a.uploadId)).rejects.toMatchObject({ code: "upload_sent" });

    // A launch or message that starts during a removal is refused.
    const b = await stage(uploads, "b.png");
    const removing = uploads.remove(b.uploadId);
    expect(() => uploads.reserve([b.uploadId])).toThrow(UploadError);
    await removing;
    expect(uploads.get(b.uploadId)?.deletedAt).not.toBeNull();
    // The reservation is released afterwards.
    expect(() => uploads.reserve([b.uploadId])).not.toThrow();
    uploads.unreserve([b.uploadId]);

    // A failed launch leaves the file staged: it can be removed again.
    const c = await stage(uploads, "c.png");
    uploads.reserve([c.uploadId]);
    uploads.unreserve([c.uploadId]);
    await uploads.remove(c.uploadId);
    expect(uploads.get(c.uploadId)?.deletedAt).not.toBeNull();
  });

  it("a store failure while marking sent does not fail the adoption and is logged by code (FB-49 P13)", async () => {
    await setup();
    const a = await stage(uploads);
    const spy = vi.spyOn(uploads, "markSent").mockImplementation(() => {
      throw new Error("disk I/O error, secret-name.png");
    });
    await expect(
      uploads.adoptLaunched([a.uploadId], "reference:s1", "msg_3"),
    ).resolves.toBeUndefined();
    spy.mockRestore();
    expect(uploads.get(a.uploadId)?.sessionId).toBe("reference:s1");
  });
});
