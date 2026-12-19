/**
 * FB-49 P12 (A6): uploads of a session whose id is not a UUID (a plugin's `provider:id`). The id
 * never reaches the file system: a UUID keeps its own folder, any other id gets `p-` + a hash.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSandbox, type Sandbox } from "../../test/support/sandbox.ts";
import { createLogger } from "../log.ts";
import { type Db, openStore } from "../store/db.ts";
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
