import { UPLOAD_LIMITS, type Upload } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { composerAction, SteerControls } from "../pages/ConversationPage.tsx";
import { launchRequest } from "../pages/LaunchPage.tsx";
import { saveDraft } from "../state/drafts.ts";
import { memoryStorage, throwingStorage } from "../state/drafts-test-storage.ts";
import { AttachButton, AttachmentStripView } from "./AttachmentStrip.tsx";
import { AttachmentController, type UploadDeps } from "./attachments-controller.ts";
import {
  type AttachmentItem,
  AttachmentsFailed,
  attachmentsReducer,
  checkFiles,
  dragHasFiles,
  pastedFiles,
  progressPercent,
  uploadFailureText,
} from "./attachments-model.ts";

const MB = 1024 * 1024;

function item(extra: Partial<AttachmentItem> = {}): AttachmentItem {
  return {
    localId: "local-1",
    name: "shot.png",
    bytes: 1000,
    mime: "image/png",
    status: "uploading",
    loaded: 0,
    ...extra,
  };
}

function file(name: string, size: number, type = "application/pdf"): File {
  // A sparse stand-in: only `name`, `size` and `type` are read by the logic.
  return { name, size, type } as File;
}

describe("attachments reducer", () => {
  it("goes uploading -> done with the upload id", () => {
    let state = attachmentsReducer([], { type: "add", items: [item()] });
    state = attachmentsReducer(state, { type: "progress", localId: "local-1", loaded: 400 });
    expect(progressPercent(state[0] as AttachmentItem)).toBe(40);
    state = attachmentsReducer(state, { type: "done", localId: "local-1", uploadId: "upl_X" });
    expect(state[0]).toMatchObject({ status: "done", uploadId: "upl_X" });
    expect(progressPercent(state[0] as AttachmentItem)).toBe(100);
  });

  it("fails with a text, ignores late events for a finished or removed item", () => {
    let state = attachmentsReducer([item()], { type: "fail", localId: "local-1", error: "бум" });
    expect(state[0]).toMatchObject({ status: "failed", error: "бум" });
    const same = attachmentsReducer(state, { type: "progress", localId: "local-1", loaded: 5 });
    expect(same).toBe(state);
    state = attachmentsReducer(state, { type: "remove", localId: "local-1" });
    expect(state).toEqual([]);
    expect(attachmentsReducer(state, { type: "done", localId: "local-1", uploadId: "u" })).toBe(
      state,
    );
  });

  it("clears everything", () => {
    expect(attachmentsReducer([item(), item({ localId: "local-2" })], { type: "clear" })).toEqual(
      [],
    );
  });
});

describe("limit checks", () => {
  it("refuses a file above its cap with the limit in the Ukrainian message", () => {
    const [video, other, fine] = checkFiles(
      [],
      [
        file("clip.mov", 201 * MB, "video/quicktime"),
        file("a.pdf", 51 * MB),
        file("b.pdf", 50 * MB),
      ],
    );
    expect(video).toContain("відео");
    expect(video).toContain("200 МБ");
    expect(other).toContain("50 МБ");
    expect(fine).toBeNull();
  });

  it("allows a 200 MB video but not another file of 60 MB", () => {
    expect(checkFiles([], [file("c.mp4", UPLOAD_LIMITS.videoBytes, "video/mp4")])).toEqual([null]);
    expect(checkFiles([], [file("c.zip", 60 * MB, "application/zip")])[0]).not.toBeNull();
  });

  it("allows at most 10 files, counting what the strip holds but not failed ones", () => {
    const held = Array.from({ length: 9 }, (_, i) => item({ localId: `l${i}`, bytes: 1 }));
    const verdicts = checkFiles(held, [file("a", 1), file("b", 1)]);
    expect(verdicts[0]).toBeNull();
    expect(verdicts[1]).toContain("10");
    const withFailed = [...held, item({ localId: "bad", status: "failed", bytes: 1 })];
    expect(checkFiles(withFailed, [file("a", 1)])).toEqual([null]);
  });

  it("allows 300 MB per message", () => {
    const verdicts = checkFiles(
      [],
      [
        file("a", 50 * MB),
        file("b", 50 * MB),
        file("c", 50 * MB),
        file("d", 50 * MB),
        file("e", 50 * MB),
        file("f", 50 * MB),
        file("g", 1 * MB),
      ],
    );
    expect(verdicts.slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(verdicts[6]).toContain("300 МБ");
  });

  it("maps upload failures to Ukrainian texts", () => {
    expect(uploadFailureText(new ApiError(413, "upload_too_large", "x"))).toContain("завеликий");
    expect(uploadFailureText(new ApiError(507, "upload_quota", "x"))).toContain("Сховище");
    expect(uploadFailureText(new ApiError(429, "rate_limited", "x"))).toContain("Забагато");
    expect(uploadFailureText(new NetworkError("x"))).toBe("Ядро недоступне.");
  });

  it("takes a paste of an image only when no text came with it", () => {
    const png = file("image.png", 5, "image/png");
    expect(pastedFiles([png], "")).toEqual([png]);
    expect(pastedFiles([png], "cells")).toEqual([]);
    const pdf = file("a.pdf", 5);
    expect(pastedFiles([pdf], "a.pdf")).toEqual([pdf]);
    expect(pastedFiles([], "")).toEqual([]);
    expect(dragHasFiles(["text/plain"])).toBe(false);
    expect(dragHasFiles(["Files"])).toBe(true);
  });
});

function upload(n: number): Upload {
  return {
    uploadId: `upl_${String(n).padStart(26, "0")}` as Upload["uploadId"],
    name: "x",
    kind: "other",
    mime: "application/pdf",
    bytes: 1,
    sessionId: null,
    expiresAt: "2026-12-15T00:00:00.000Z",
  };
}

interface Pending {
  file: File;
  resolve: (upload: Upload) => void;
  reject: (error: unknown) => void;
  signal: AbortSignal;
  progress: (loaded: number) => void;
}

function fakeDeps() {
  const pending: Pending[] = [];
  const discarded: string[] = [];
  const revoked: string[] = [];
  const deps: UploadDeps = {
    upload: (f, _sessionId, progress, signal) =>
      new Promise<Upload>((resolve, reject) => {
        pending.push({ file: f, resolve, reject, signal, progress });
        signal.addEventListener("abort", () => reject(new Error("abort")));
      }),
    discard: async (id) => {
      discarded.push(id);
    },
    createPreview: (f) => `blob:${(f as File).name ?? "probe"}`,
    revokePreview: (url) => {
      revoked.push(url);
    },
  };
  return { deps, pending, discarded, revoked };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("attachment controller", () => {
  it("uploads two at a time, previews images, and ready() waits for the ids in order", async () => {
    const { deps, pending } = fakeDeps();
    const c = new AttachmentController(deps, "sess");
    c.add([file("a.png", 1, "image/png"), file("b.pdf", 1), file("c.pdf", 1)]);
    expect(pending).toHaveLength(2);
    expect(c.getState()[0]?.previewUrl).toBe("blob:a.png");
    expect(c.getState()[1]?.previewUrl).toBeUndefined();
    pending[0]?.progress(1);
    const ready = c.ready();
    pending[0]?.resolve(upload(1));
    await tick();
    expect(pending).toHaveLength(3);
    pending[1]?.resolve(upload(2));
    pending[2]?.resolve(upload(3));
    expect(await ready).toEqual([upload(1).uploadId, upload(2).uploadId, upload(3).uploadId]);
  });

  it("refused files show as failed and block ready() until removed", async () => {
    const { deps, pending } = fakeDeps();
    const c = new AttachmentController(deps, null);
    c.add([file("big.mp4", 300 * MB, "video/mp4"), file("ok.pdf", 1)]);
    expect(pending).toHaveLength(1);
    pending[0]?.resolve(upload(1));
    await expect(c.ready()).rejects.toBeInstanceOf(AttachmentsFailed);
    const failed = c.getState().find((i) => i.status === "failed");
    c.remove(failed?.localId ?? "");
    expect(await c.ready()).toEqual([upload(1).uploadId]);
  });

  it("a failed upload keeps the strip honest and a removed one never starts", async () => {
    const { deps, pending } = fakeDeps();
    const c = new AttachmentController(deps, "s");
    c.add([file("a", 1), file("b", 1), file("c", 1), file("d", 1)]);
    pending[0]?.reject(new NetworkError("down"));
    await tick();
    expect(c.getState()[0]).toMatchObject({ status: "failed", error: "Ядро недоступне." });
    // The third started in the freed slot; removing the queued fourth means it never starts.
    expect(pending).toHaveLength(3);
    c.remove(c.getState()[3]?.localId ?? "");
    pending[1]?.resolve(upload(2));
    await tick();
    expect(pending).toHaveLength(3);
  });

  it("remove aborts a running upload, deletes a finished one and revokes the preview", async () => {
    const { deps, pending, discarded, revoked } = fakeDeps();
    const c = new AttachmentController(deps, "s");
    c.add([file("a.png", 1, "image/png"), file("b.png", 1, "image/png")]);
    pending[1]?.resolve(upload(2));
    await tick();
    c.remove(c.getState()[0]?.localId ?? "");
    expect(pending[0]?.signal.aborted).toBe(true);
    expect(revoked).toEqual(["blob:a.png"]);
    c.remove(c.getState()[0]?.localId ?? "");
    expect(discarded).toEqual([upload(2).uploadId]);
    expect(c.getState()).toEqual([]);
  });

  it("clear() after a send deletes nothing; a chat's dispose() keeps finished uploads", async () => {
    const { deps, pending, discarded, revoked } = fakeDeps();
    const c = new AttachmentController(deps, "s");
    c.add([file("a.png", 1, "image/png")]);
    pending[0]?.resolve(upload(1));
    await tick();
    c.clear();
    expect(discarded).toEqual([]);
    expect(revoked).toEqual(["blob:a.png"]);
    c.add([file("b.png", 1, "image/png"), file("c.pdf", 1)]);
    pending[1]?.resolve(upload(2));
    await tick();
    c.dispose();
    // FB-79: the finished upload stays for the draft; the one in flight is aborted.
    expect(discarded).toEqual([]);
    expect(pending[2]?.signal.aborted).toBe(true);
    expect(revoked).toEqual(["blob:a.png", "blob:b.png"]);
  });

  it("the launch form's dispose() still deletes finished uploads", async () => {
    const { deps, pending, discarded } = fakeDeps();
    const c = new AttachmentController(deps, null);
    c.add([file("b.png", 1, "image/png")]);
    pending[0]?.resolve(upload(2));
    await tick();
    c.dispose();
    expect(discarded).toEqual([upload(2).uploadId]);
    expect(c.getState()).toEqual([]);
  });

  it("restores draft uploads as done chips, keeps only finished ones for the draft", async () => {
    const { deps, pending } = fakeDeps();
    const c = new AttachmentController(deps, "s", [
      { uploadId: "upl_A", name: "a.pdf", kind: "pdf", bytes: 5, previewable: false },
    ]);
    expect(c.getState()[0]).toMatchObject({ status: "done", uploadId: "upl_A", unverified: true });
    c.add([file("n.png", 1, "image/png")]);
    expect(c.draftUploads().map((u) => u.uploadId)).toEqual(["upl_A"]);
    pending[0]?.resolve(upload(1));
    await tick();
    expect(c.draftUploads()).toEqual([
      { uploadId: "upl_A", name: "a.pdf", kind: "pdf", bytes: 5, previewable: false },
      {
        uploadId: upload(1).uploadId,
        name: "n.png",
        kind: upload(1).kind,
        bytes: 1,
        previewable: upload(1).kind === "image",
      },
    ]);
    expect(await c.ready()).toEqual(["upl_A", upload(1).uploadId]);
  });

  it("verifies restored images: a thumbnail when present, expired when the core lost it", async () => {
    const { deps } = fakeDeps();
    deps.probeImage = async (id) => {
      if (id === "upl_gone") throw new ApiError(404, "upload_not_found", "gone");
      return new Blob(["x"]);
    };
    const c = new AttachmentController(deps, "s", [
      { uploadId: "upl_ok", name: "ok.png", kind: "image", bytes: 1, previewable: true },
      { uploadId: "upl_gone", name: "gone.png", kind: "image", bytes: 1, previewable: true },
    ]);
    c.verifyRestored();
    await tick();
    const [ok, gone] = c.getState();
    expect(ok).toMatchObject({ status: "done", previewUrl: "blob:probe" });
    expect(ok?.unverified).toBeUndefined();
    expect(gone).toMatchObject({ status: "expired", error: "термін минув" });
    expect(c.draftUploads().map((u) => u.uploadId)).toEqual(["upl_ok"]);
    await expect(c.ready()).rejects.toBeInstanceOf(AttachmentsFailed);
    c.remove(gone?.localId ?? "");
    expect(await c.ready()).toEqual(["upl_ok"]);
  });

  it("a network error while verifying keeps the chip; expireUnverified marks the unchecked", async () => {
    const { deps } = fakeDeps();
    deps.probeImage = async () => {
      throw new NetworkError("down");
    };
    const c = new AttachmentController(deps, "s", [
      { uploadId: "upl_A", name: "a.png", kind: "image", bytes: 1, previewable: true },
      { uploadId: "upl_B", name: "b.pdf", kind: "pdf", bytes: 1, previewable: false },
    ]);
    c.verifyRestored();
    await tick();
    expect(c.getState().map((i) => i.status)).toEqual(["done", "done"]);
    c.expireUnverified();
    expect(c.getState().map((i) => i.status)).toEqual(["expired", "expired"]);
  });

  it("notifies subscribers", () => {
    const { deps } = fakeDeps();
    const c = new AttachmentController(deps, "s");
    const listener = vi.fn();
    c.subscribe(listener);
    c.add([file("a", 1)]);
    expect(listener).toHaveBeenCalled();
  });
});

describe("send wiring", () => {
  it("empty text is allowed with attachments, and the ids go as a second argument", async () => {
    const onSend = vi.fn(async () => {});
    expect(composerAction("message", "  ", { onSend })).toBeNull();
    await composerAction("message", "", { onSend }, true)?.(["upl_A"]);
    expect(onSend).toHaveBeenCalledWith("", ["upl_A"]);
    await composerAction("message", "hi", { onSend }, false)?.([]);
    expect(onSend).toHaveBeenLastCalledWith("hi");
  });

  it("the launch request carries staged ids and an empty prompt", () => {
    const values = { prompt: "", title: "", permissionMode: "", model: "", effort: "" } as const;
    expect(launchRequest("prj_A", values, ["upl_A"])).toEqual({
      projectId: "prj_A",
      prompt: "",
      attachments: ["upl_A"],
    });
    expect(launchRequest("prj_A", values)).not.toHaveProperty("attachments");
  });
});

describe("markup", () => {
  it("the attach control is an icon button with a label and tooltip, and a file input without capture", () => {
    const html = renderToStaticMarkup(<AttachButton onFiles={() => {}} />);
    expect(html).toContain('aria-label="Прикріпити файли"');
    expect(html).toContain('data-tip="Прикріпити файли"');
    expect(html).toMatch(/<input[^>]*type="file"[^>]*multiple/);
    expect(html).not.toContain("capture");
    expect(html).not.toMatch(/<button[^>]*>[^<]*[А-Яа-я]/);
  });

  it("the strip shows preview, name, size, progress, error and a remove button", () => {
    const html = renderToStaticMarkup(
      <AttachmentStripView
        onRemove={() => {}}
        items={[
          item({ previewUrl: "blob:http://hub/1", loaded: 500 }),
          item({ localId: "l2", name: "big.mp4", status: "failed", error: "завелике" }),
          item({
            localId: "l3",
            name: "n.pdf",
            mime: "application/pdf",
            status: "done",
            uploadId: "u",
          }),
        ]}
      />,
    );
    expect(html).toContain('src="blob:http://hub/1"');
    expect(html).toContain("shot.png");
    expect(html).toContain("<progress");
    expect(html).toContain('value="50"');
    expect(html).toContain("завелике");
    expect(html).toContain('aria-label="Прибрати big.mp4"');
    expect(renderToStaticMarkup(<AttachmentStripView items={[]} onRemove={() => {}} />)).toBe("");
  });
});

describe("composer markup", () => {
  const steer = { message: true, interrupt: false, stop: false, continue: false, reason: null };
  const noop = async () => {};
  it("shows the attach control only with a session id", () => {
    const withId = renderToStaticMarkup(
      <SteerControls
        session={{ steer }}
        sessionId="s"
        onSend={noop}
        onInterrupt={noop}
        onStop={noop}
      />,
    );
    expect(withId).toContain('aria-label="Прикріпити файли"');
    const without = renderToStaticMarkup(
      <SteerControls session={{ steer }} onSend={noop} onInterrupt={noop} onStop={noop} />,
    );
    expect(without).not.toContain("Прикріпити файли");
  });
});

describe("composer drafts", () => {
  const steer = { message: true, interrupt: false, stop: false, continue: false, reason: null };
  const noop = async () => {};
  const markup = (sessionId: string) =>
    renderToStaticMarkup(
      <SteerControls
        session={{ steer }}
        sessionId={sessionId}
        onSend={noop}
        onInterrupt={noop}
        onStop={noop}
      />,
    );

  it("shows the saved text and files when the composer mounts, per session", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      saveDraft("s1", {
        text: "half a prompt",
        uploads: [
          { uploadId: "upl_A", name: "notes.pdf", kind: "pdf", bytes: 5, previewable: false },
        ],
      });
      const html = markup("s1");
      expect(html).toContain("half a prompt");
      expect(html).toContain("notes.pdf");
      const other = markup("s2");
      expect(other).not.toContain("half a prompt");
      expect(other).not.toContain("notes.pdf");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("works when localStorage throws", () => {
    vi.stubGlobal("localStorage", throwingStorage());
    try {
      expect(markup("s1")).toContain("<textarea");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
