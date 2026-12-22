/** FB-83 R6: the files of another computer's sessions in the composer, the chat and the viewer. */
import {
  CORE_BYTES_FEATURE,
  type ProviderInfo,
  type ProviderMachine,
  type Session,
  type Upload,
} from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { artifactContentUrl, CutDownload, fetchContent } from "../api/artifacts.ts";
import { ApiError, NetworkError } from "../api/client.ts";
import { uploadContentUrl, uploadUrl } from "../api/uploads.ts";
import { t } from "../i18n/uk.ts";
import { artifactFailureText } from "../pages/ArtifactPage.tsx";
import { ConversationItemView, SteerControls } from "../pages/ConversationPage.tsx";
import { LaunchForm, type TrackedLaunch } from "../pages/LaunchPage.tsx";
import { effectiveProviders, type WebProvider } from "../providers/capabilities.ts";
import { ProviderContext } from "../providers/context.ts";
import { holdDraft, loadDraft, releaseDraft, saveDraft } from "../state/drafts.ts";
import { memoryStorage } from "../state/drafts-test-storage.ts";
import { OutcomeStore } from "../state/outcomes.ts";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import { AttachmentStripView } from "./AttachmentStrip.tsx";
import { AttachmentController, type UploadDeps } from "./attachments-controller.ts";
import { uploadFailureText } from "./attachments-model.ts";
import { sendFileText } from "./file-failure.ts";
import { noFilesText, tooOldForFiles } from "./no-files.ts";

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const status = (
  link: ProviderMachine["link"] = "online",
  features: string[] = [CORE_BYTES_FEATURE],
): ProviderMachine => ({
  label: "Windows",
  link,
  since: new Date(Date.now() - 120_000).toISOString(),
  lastSeenAt: null,
  version: "0.4.0",
  os: "windows",
  features,
});

/** The other computer as its provider: with files, or as an old hub declares itself. */
function pc(machine: ProviderMachine = status(), files = true): WebProvider {
  const info: ProviderInfo = {
    ...BARE_INFO,
    id: "pc",
    name: "Remote",
    capabilities: {
      sessions: true,
      continue: true,
      launch: true,
      ...(files ? { artifacts: true, uploads: { images: true, files: true } } : {}),
    },
    machine,
  };
  return effectiveProviders([FULL_INFO, info])[1] as WebProvider;
}

const STEER: Session["steer"] = {
  message: true,
  interrupt: false,
  continue: false,
  stop: false,
  reason: null,
};
const AWAY: Session["steer"] = { ...STEER, message: false, reason: "machine_offline" };

const composer = (sessionId: string, provider: WebProvider, steer = STEER) =>
  renderToStaticMarkup(
    <SteerControls
      session={{ steer }}
      sessionId={sessionId}
      provider={provider}
      onSend={async () => {}}
      onContinue={async () => {}}
      onInterrupt={async () => {}}
      onStop={async () => {}}
    />,
  );

const FILE = { uploadId: "upl_1", name: "знімок.png", kind: "image", bytes: 9, previewable: true };
const attachButton = (html: string) => /<button[^>]*attach-button[^>]*>/.exec(html)?.[0] ?? "";
const removeButton = (html: string) => /<button[^>]*attach-remove[^>]*>/.exec(html)?.[0] ?? "";

describe("addresses", () => {
  it("name the owner, which only this computer's core reads", () => {
    expect(uploadUrl("pc:s 1")).toBe("/api/v1/uploads?sessionId=pc%3As%201");
    expect(uploadUrl(null, "prj_1")).toBe("/api/v1/uploads?projectId=prj_1");
    expect(uploadUrl(null)).toBe("/api/v1/uploads");
    expect(uploadContentUrl("upl_1", { sessionId: "s" })).toBe(
      "/api/v1/uploads/upl_1/content?sessionId=s",
    );
    expect(artifactContentUrl("art_1", "s")).toBe("/api/v1/artifacts/art_1/content?sessionId=s");
  });
});

describe("the composer", () => {
  it("online: the paperclip works as for this computer", () => {
    const button = attachButton(composer("s", pc()));
    expect(button).not.toBe("");
    expect(button).not.toContain("aria-disabled");
  });

  it("an old hub: the button looks off, and the words say to update it", () => {
    const old = status("online", []);
    expect(tooOldForFiles(old)).toBe(true);
    expect(attachButton(composer("s", pc(old, false)))).toContain('aria-disabled="true"');
    expect(noFilesText(old)).toBe("Щоб надсилати файли, оновіть хаб на «Windows».");
  });

  it("an agent that takes no files is not an old hub", () => {
    expect(tooOldForFiles(status())).toBe(false);
    expect(attachButton(composer("s", pc(status(), false)))).toBe("");
    expect(noFilesText(status())).toContain("не приймає файлів");
    expect(noFilesText(status("offline"))).toBe("«Windows» не в мережі.");
  });

  it("offline: the files of the draft stay in sight", () => {
    saveDraft("s", { text: "глянь", uploads: [FILE] });
    const html = composer("s", pc(status("offline")), AWAY);
    expect(html).toContain("знімок.png");
    expect(attachButton(html)).toBe("");
  });

  it("a reload with a pending command keeps its files, and none can be taken back", () => {
    holdDraft("s", "", "cmd_1", undefined, undefined, [FILE]);
    const html = composer("s", pc());
    expect(html).toContain("знімок.png");
    expect(removeButton(html)).toContain("disabled");
    expect(attachButton(html)).toContain("disabled");
  });

  it("an unknown end of a message of files alone keeps them and says so", () => {
    holdDraft("u", "", "cmd_1", undefined, undefined, [FILE]);
    releaseDraft("u", "unknown");
    const html = composer("u", pc());
    expect(html).toContain("знімок.png");
    expect(html).toContain(t("outcome.unknown"));
  });
});

describe("the files of a command", () => {
  it("stay in the draft while it is unsettled and after never; delivered removes them", async () => {
    let answer = "never";
    const store = new OutcomeStore({
      query: async () =>
        answer === "never" ? { state: "never" } : { state: "done", httpStatus: 200, response: {} },
      newId: () => "cmd_1",
    });
    const lost = () => Promise.reject(new NetworkError("down"));
    await store.send("s", "", lost, [FILE]);
    expect(loadDraft("s")?.uploads).toEqual([FILE]);
    await store.check("s");
    expect(loadDraft("s")).toMatchObject({ uploads: [FILE], notice: "never" });
    answer = "done";
    await store.send("s", "", lost, [FILE]);
    await store.check("s");
    expect(loadDraft("s")).toBeNull();
  });
});

describe("the launch form", () => {
  const launch = (machine: ProviderMachine, provider: WebProvider, held = false) =>
    renderToStaticMarkup(
      <LaunchForm
        projectName="Shop"
        busy={false}
        error={null}
        onSubmit={() => {}}
        choices={[{ provider, options: [], markersMatch: false }]}
        tracked={
          {
            draftKey: "launch:p",
            projectId: "p",
            machine,
            held,
            delivered: null,
            state: null,
            onDrop: () => {},
            onDismiss: () => {},
            stateLine: null,
          } satisfies TrackedLaunch
        }
      />,
    );

  it("names the computer beside the project", () => {
    expect(launch(status(), pc())).toContain(
      'Shop<span class="machine-label"> · <!-- -->Windows</span>',
    );
  });

  it("restores its files from the draft, locked while the launch is unsettled", () => {
    holdDraft("launch:p", "привіт", "cmd_1", undefined, undefined, [FILE]);
    const html = launch(status(), pc(), true);
    expect(html).toContain("знімок.png");
    expect(removeButton(html)).toContain("disabled");
  });

  it("an old hub: the button looks off", () => {
    const old = status("online", []);
    expect(attachButton(launch(old, pc(old, false)))).toContain('aria-disabled="true"');
  });
});

describe("the controller", () => {
  const deps = (upload: UploadDeps["upload"], discard = vi.fn(async () => {})): UploadDeps => ({
    upload,
    discard,
    createPreview: () => "blob:x",
    revokePreview: () => {},
  });
  const file = { name: "a.pdf", size: 1, type: "application/pdf" } as File;
  const stored = { uploadId: "upl_1", kind: "pdf" } as Upload;

  it("a launch form of another computer deletes nothing when it goes away", async () => {
    const discard = vi.fn(async () => {});
    const c = new AttachmentController(
      deps(async () => stored, discard),
      null,
      [],
      { keep: true },
    );
    c.add([file]);
    await c.ready();
    c.dispose();
    expect(discard).not.toHaveBeenCalled();
  });

  it("waits quietly when a cancelled upload still holds its place", async () => {
    vi.useFakeTimers();
    try {
      const upload = vi
        .fn<UploadDeps["upload"]>()
        .mockRejectedValueOnce(new ApiError(429, "rate_limited", "busy"))
        .mockResolvedValue(stored);
      const c = new AttachmentController(deps(upload), "s", [], { machine: () => "Windows" });
      c.add([file]);
      await vi.advanceTimersByTimeAsync(600);
      expect(await c.ready()).toEqual(["upl_1"]);
      expect(upload).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says that the computer is storing a file whose last byte has left", () => {
    const item = {
      localId: "1",
      name: "a.pdf",
      bytes: 5,
      mime: "",
      status: "uploading" as const,
      loaded: 5,
    };
    const html = renderToStaticMarkup(
      <AttachmentStripView items={[item]} machine="Windows" onRemove={() => {}} />,
    );
    expect(html).toContain("Зберігається на «Windows»…");
  });
});

describe("words by code", () => {
  const error = (code: string) => new ApiError(502, code, "x");

  it.each([
    ["machine_unreachable", "«Windows» не в мережі."],
    ["machine_offline", "«Windows» не в мережі."],
    ["transfer_interrupted", "Зв’язок із «Windows» обірвався. Спробуйте ще раз."],
    ["machine_outdated", "Оновіть хаб на «Windows»."],
    ["upload_quota", "На «Windows» немає місця для файлу."],
  ])("%s, attaching and viewing", (code, words) => {
    expect(uploadFailureText(error(code), "Windows")).toBe(words);
    expect(artifactFailureText(error(code), "Windows")).toBe(words);
  });

  it.each([
    "upload_too_large",
    "upload_not_found",
    "upload_expired",
    "upload_sent",
    "transfer_interrupted",
  ])("%s on a send is not a bare code", (code) => {
    expect(sendFileText(error(code), "Windows")).not.toBeNull();
    expect(sendFileText(error(code), "Windows")).not.toContain(code);
  });

  it("this computer's words are as before", () => {
    expect(uploadFailureText(error("upload_quota"))).toBe(t("attach.err.quota"));
    expect(artifactFailureText(new CutDownload("x"))).toBe(t("errors.networkDown"));
  });

  it("a download that breaks off is told from a core that is down", async () => {
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      headers: new Headers(),
      blob: () => Promise.reject(new TypeError("cut")),
    }));
    const failure = await fetchContent("t", "/x").catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(CutDownload);
    expect(artifactFailureText(failure, "Windows")).toContain("обірвався");
  });
});

describe("a file a tool names", () => {
  const item = {
    itemId: "1",
    at: null,
    kind: "tool_call",
    tool: { name: "Write", inputPreview: "", filePaths: ["C:\\shop\\a.md"] },
  } as never;
  const drawn = (provider: WebProvider) =>
    renderToStaticMarkup(
      <ProviderContext.Provider value={provider}>
        <ConversationItemView item={item} sessionId="pc:s" />
      </ProviderContext.Provider>,
    );

  it("is a link when the computer passes files on, else only the name", () => {
    expect(drawn(pc())).toContain("<a href=");
    expect(drawn(pc(status("online", []), false))).not.toContain("<a href=");
  });
});
