import { createHash } from "node:crypto";
import { ConversationItem } from "@agent-hub/contract";
import type { UploadRow } from "@agent-hub/core/internal/store/uploads";
import { describe, expect, it } from "vitest";
import { composeMessageText } from "../control/attachment-text.ts";
import { parseAttachmentBlock } from "./attachments.ts";
import { flatItems, mapMessages } from "./conversation.ts";

const SESSION = "11111111-2222-4333-8444-555555555555";
const ULID_A = "01JABCDEFGHJKMNPQRSTVWXYZ0";
const ULID_B = "01JABCDEFGHJKMNPQRSTVWXYZ1";
const NOW = Date.parse("2026-12-14T10:00:00Z");
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function row(ulid: string, name: string, kind: UploadRow["kind"], mime: string, bytes: number) {
  const r: UploadRow = {
    id: `upl_${ulid}`,
    sessionId: SESSION,
    deviceId: "dev_x",
    safeName: name,
    kind,
    mime,
    bytes,
    createdAt: NOW,
    expiresAt: NOW + 12 * 3_600_000,
    sentAt: null,
    messageId: null,
    deletedAt: null,
  };
  return { path: `/h/.agent-hub/uploads/${SESSION}/${ulid}-${name}`, row: r };
}

const files = [
  row(ULID_A, "shot (1).png", "image", "image/png", 421_000),
  row(ULID_B, "clip.mp4", "video", "video/mp4", 38 * 1024 * 1024),
];
/** The files as the hub's op carries them. */
const delivered = files.map(({ path, row: file }) => ({
  uploadId: file.id,
  name: file.safeName,
  kind: file.kind,
  mime: file.mime,
  bytes: file.bytes,
  path,
  expiresAt: new Date(file.expiresAt).toISOString(),
}));
const composed = composeMessageText("look at these", delivered, 12);

const msg = (uuid: string, content: unknown) => ({
  type: "user",
  uuid,
  session_id: SESSION,
  message: { role: "user", content },
  parent_tool_use_id: null,
});

function map(content: unknown, hub: boolean, extra: Parameters<typeof mapMessages>[1] = {}) {
  const hubOrigin = { uuids: new Set<string>(), hashes: new Set(hub ? [sha(composed)] : []) };
  return flatItems(
    mapMessages([msg("u1", content)], {
      hubOrigin,
      attachments: { sessionId: SESSION, now: () => NOW + 1000 },
      ...extra,
    }),
  );
}

describe("hub attachments in the conversation", () => {
  it("strips the block of a hub message and lists the files", () => {
    const [item] = map(composed, true);
    expect(ConversationItem.parse(item)).toMatchObject({
      origin: "hub",
      text: "look at these",
      attachments: [
        { uploadId: `upl_${ULID_A}`, name: "shot (1).png", kind: "image", preview: true },
        { uploadId: `upl_${ULID_B}`, name: "clip.mp4", kind: "video", preview: false },
      ],
    });
    expect(item?.attachments?.[0]).toMatchObject({ bytes: 420_864 });
  });

  it("uses the upload rows for size, expiry and gone state", () => {
    const [item] = map(composed, true, {
      attachments: {
        sessionId: SESSION,
        now: () => NOW + 13 * 3_600_000,
        uploads: (id) =>
          id === `upl_${ULID_A}`
            ? { kind: "image", bytes: 421_000, expiresAt: NOW + 12 * 3_600_000, gone: false }
            : { kind: "video", bytes: 1, expiresAt: NOW + 12 * 3_600_000, gone: true },
      },
    });
    expect(item?.attachments?.[0]).toMatchObject({ expired: true, preview: false, bytes: 421_000 });
    expect(item?.attachments?.[1]).toMatchObject({ expired: true });
    const [early] = map(composed, true, {
      attachments: {
        sessionId: SESSION,
        now: () => NOW,
        uploads: () => ({ kind: "image", bytes: 5, expiresAt: NOW + 1000, gone: true }),
      },
    });
    expect(early?.attachments?.[0]).toMatchObject({ expired: true, bytes: 5 });
  });

  it("keeps expiry from the block when no row lookup is given, and flips by time", () => {
    const [fresh] = map(composed, true);
    expect(fresh?.attachments?.[0]).toMatchObject({
      expired: false,
      expiresAt: "2026-12-14T22:00:00.000Z",
    });
    const [late] = map(composed, true, { attachments: { now: () => NOW + 13 * 3_600_000 } });
    expect(late?.attachments?.every((a) => a.expired)).toBe(true);
  });

  it("ignores a lookalike block typed by the user (not hub origin)", () => {
    const [item] = map(composed, false);
    expect(item?.origin).toBe("elsewhere");
    expect(item?.attachments).toBeUndefined();
    expect(item?.text).toContain("<hub-attachments");
  });

  it("renders a hand-written block in a hub-sent text as typed (no row of this session)", () => {
    const [item] = map(composed, true, {
      attachments: { sessionId: SESSION, uploads: () => null },
    });
    expect(item).toMatchObject({ origin: "hub", text: composed });
    expect(item?.attachments).toBeUndefined();
    const [partial] = map(composed, true, {
      attachments: {
        sessionId: SESSION,
        uploads: (id) =>
          id === `upl_${ULID_A}`
            ? { kind: "image", bytes: 1, expiresAt: NOW + 1e7, gone: false }
            : null,
      },
    });
    expect(partial?.attachments).toBeUndefined();
  });

  it("shows entries of purged rows under this session's folder as expired chips", () => {
    const [item] = map(composed, true, {
      attachments: { sessionId: SESSION, root: "/h/.agent-hub/uploads", uploads: () => null },
    });
    expect(item?.text).toBe("look at these");
    expect(item?.attachments).toHaveLength(2);
    expect(item?.attachments?.every((a) => a.expired && !a.preview)).toBe(true);
    expect(item?.attachments?.[0]).toMatchObject({ name: "shot (1).png" });
    const [elsewhere] = map(composed, true, {
      attachments: { sessionId: SESSION, root: "/other/root", uploads: () => null },
    });
    expect(elsewhere?.attachments).toBeUndefined();
    expect(elsewhere?.text).toBe(composed);
  });

  it("ignores paths under another session's folder", () => {
    const [item] = map(composed, true, { attachments: { sessionId: "other" } });
    expect(item?.attachments).toBeUndefined();
    expect(item?.text).toContain("<hub-attachments");
  });

  it("leaves a malformed block as plain text", () => {
    const bad = `hi\n\n<hub-attachments expires="x">\nno lines here\n</hub-attachments>`;
    const hubOrigin = { uuids: new Set<string>(), hashes: new Set([sha(bad)]) };
    const [item] = flatItems(
      mapMessages([msg("u1", bad)], { hubOrigin, attachments: { sessionId: SESSION } }),
    );
    expect(item).toMatchObject({ origin: "hub", text: bad });
    expect(item?.attachments).toBeUndefined();
    const noClose = composed.replace("</hub-attachments>", "");
    const hub2 = { uuids: new Set<string>(), hashes: new Set([sha(noClose)]) };
    const [open] = flatItems(
      mapMessages([msg("u2", noClose)], { hubOrigin: hub2, attachments: { sessionId: SESSION } }),
    );
    expect(open?.attachments).toBeUndefined();
  });

  it("handles an attachments-only message and folds the inline images", () => {
    const only = composeMessageText("", delivered.slice(0, 1), 12);
    const hubOrigin = { uuids: new Set<string>(), hashes: new Set([sha(only)]) };
    const items = flatItems(
      mapMessages(
        [
          msg("u1", [
            { type: "text", text: only },
            { type: "image", source: {} },
          ]),
        ],
        { hubOrigin, attachments: { sessionId: SESSION } },
      ),
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ text: "", attachments: [{ name: "shot (1).png" }] });
  });
});

describe("X6 F4: Windows attachment lines", () => {
  const block = (dir: string, sep: string) =>
    `hi\n\n<hub-attachments expires="2026-12-15T10:00:00Z">\n- ${dir}${sep}${SESSION}${sep}${ULID_A}-a.png (image/png, 1.0 KB)\n</hub-attachments>`;
  const opts = { sessionId: SESSION, uploads: () => null, now: () => NOW };

  it("win32 reads a drive path with either separator and compares the root case-insensitively", () => {
    for (const sep of ["\\", "/"]) {
      const parsed = parseAttachmentBlock(block("C:\\Users\\Me\\.agent-hub\\uploads", sep), {
        ...opts,
        platform: "win32",
        root: "c:\\users\\me\\.agent-hub\\uploads",
      });
      expect(parsed?.attachments[0]?.expired, sep).toBe(true);
    }
  });

  it("POSIX reads exactly what it read before", () => {
    const text = block("/h/.agent-hub/uploads", "/");
    expect(
      parseAttachmentBlock(text, { ...opts, platform: "darwin", root: "/h/.agent-hub/uploads" })
        ?.attachments,
    ).toHaveLength(1);
    expect(
      parseAttachmentBlock(text, { ...opts, platform: "darwin", root: "/H/.agent-hub/uploads" }),
    ).toBeNull();
    expect(
      parseAttachmentBlock(block("C:\\u", "\\"), { ...opts, platform: "darwin", root: "C:\\u" }),
    ).toBeNull();
  });
});
