/**
 * Shared files in the web client (E02 story 6, criterion 9): the sidebar row's count, the
 * panel's list (newest first as the core sends it, title and note as text, state badges), the
 * viewer (Markdown without raw HTML, text and HTML in `<pre>`, images and PDF from an object
 * URL, the PDF in a sandboxed iframe, a download action), the routes, tool-call file links
 * and the content fetch (Bearer header, error envelope).
 */
import type { Artifact, Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchContent, listArtifacts, sessionFileUrl } from "../api/artifacts.ts";
import { ApiError } from "../api/client.ts";
import { SessionRow } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { artifactPath, parseViewerPath, sessionFilePath } from "../router.ts";
import {
  ArtifactListView,
  ArtifactView,
  artifactFailureText,
  type Display,
  displayOf,
  type ViewerMeta,
} from "./ArtifactPage.tsx";
import { ConversationItems } from "./ConversationPage.tsx";

const T = "2026-12-01T10:00:00.000Z";
const SESSION = "11111111-1111-4111-8111-111111111111";

function artifact(id: string, extra: Partial<Artifact> = {}): Artifact {
  return {
    artifactId: `art_01J9Z3K5V7X8Y9Z0A1B2C3D4${id}`,
    sessionId: SESSION,
    projectId: "prj_A",
    path: `/w/a/${id}.md`,
    relativePath: `${id}.md`,
    title: `Title ${id}`,
    note: null,
    mime: "text/markdown",
    size: 3,
    sha256: "a".repeat(64),
    sharedAt: T,
    toolUseId: `toolu_${id}`,
    state: "ok",
    ...extra,
  };
}

function session(extra: Partial<Session> = {}): Session {
  return {
    sessionId: SESSION,
    projectId: "prj_A",
    title: "Agent",
    cwd: "/w/a",
    relativeCwd: "",
    origin: "hub",
    holder: "host",
    state: "idle",
    stateSince: T,
    waitingFor: null,
    activity: { kind: "idle", since: T, tool: null },
    live: true,
    pid: 1,
    backgroundId: null,
    backgroundState: null,
    startedAt: T,
    lastActivityAt: T,
    endReason: null,
    steer: { message: true, interrupt: false, continue: false, stop: true, reason: null },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
    ...extra,
  };
}

const META: ViewerMeta = {
  title: "Weekly report",
  note: "Look at <b>part 2</b>",
  path: "docs/report.md",
  sharedAt: T,
  state: "changed",
};

function view(display: Display | null, extra: Partial<Parameters<typeof ArtifactView>[0]> = {}) {
  return renderToStaticMarkup(
    <ArtifactView
      meta={META}
      display={display}
      downloadUrl="blob:http://localhost/1234"
      fileName="report.md"
      backHref={`/sessions/${SESSION}`}
      error={null}
      {...extra}
    />,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shared files: the interface (criterion 9)", () => {
  it("shows the artifact count on the sidebar row, none at zero", () => {
    const html = (count: number) =>
      renderToStaticMarkup(
        <ul>
          <SessionRow
            session={session({ artifactCount: count })}
            color="#000"
            now={Date.parse(T)}
          />
        </ul>,
      );
    expect(html(3)).toContain('class="artifact-count"');
    expect(html(3)).toContain(t("session.files", { n: 3 }));
    expect(html(1)).toContain(`${t("session.files", { n: 1 })}<`);
    expect(html(0)).not.toContain("artifact-count");
  });

  it("lists artifacts in the core's order with title, note as text and state badges", () => {
    const html = renderToStaticMarkup(
      <ArtifactListView
        sessionId={SESSION}
        items={[
          artifact("C3", { title: "Newest", note: "<script>alert(1)</script>", state: "changed" }),
          artifact("B2", { title: "Middle", state: "missing" }),
          artifact("A1", { title: "Oldest" }),
        ]}
      />,
    );
    expect(html.indexOf("Newest")).toBeLessThan(html.indexOf("Middle"));
    expect(html.indexOf("Middle")).toBeLessThan(html.indexOf("Oldest"));
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script");
    expect(html).toContain(t("artifacts.state.changed"));
    expect(html).toContain(t("artifacts.state.missing"));
    expect(html).toContain(`href="/artifacts/art_01J9Z3K5V7X8Y9Z0A1B2C3D4C3?session=${SESSION}"`);
    expect(renderToStaticMarkup(<ArtifactListView sessionId={SESSION} items={[]} />)).toContain(
      t("artifacts.none"),
    );
  });

  it("renders Markdown without raw HTML, with title, note, path, shared time, badge and Download", () => {
    const html = view({ kind: "markdown", text: "# Heading\n\n<script>alert(1)</script>" });
    expect(html).toContain("<h1>Heading</h1>");
    expect(html).not.toContain("<script");
    expect(html).toContain("Weekly report");
    expect(html).toContain("Look at &lt;b&gt;part 2&lt;/b&gt;");
    expect(html).toContain("docs/report.md");
    expect(html).toContain(`dateTime="${T}"`);
    expect(html).toContain(t("artifacts.state.changed"));
    expect(html).toContain('href="blob:http://localhost/1234" download="report.md"');
    expect(html).toContain(`>${t("artifacts.download")}<`);
  });

  it("shows text and HTML as text in <pre>: no script runs", () => {
    const html = view({ kind: "text", text: "<html><script>alert(1)</script></html>" });
    expect(html).toContain('<pre class="artifact-text">&lt;html&gt;&lt;script&gt;');
    expect(html).not.toContain("<script");
  });

  it("shows images inline and a PDF in a sandboxed iframe, both from the object URL", () => {
    expect(view({ kind: "image", url: "blob:http://localhost/img" })).toContain(
      '<img class="artifact-image" src="blob:http://localhost/img" alt="Weekly report"/>',
    );
    const pdf = view({ kind: "pdf", url: "blob:http://localhost/pdf" });
    expect(pdf).toContain('sandbox=""');
    expect(pdf).toContain('src="blob:http://localhost/pdf"');
  });

  it("offers other types as a download only", () => {
    const html = view({ kind: "download" });
    expect(html).toContain(t("artifacts.noPreview"));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<iframe");
  });

  it("shows a failure with the core's code", () => {
    const html = view(null, {
      error: artifactFailureText(new ApiError(404, "artifact_missing", "x")),
    });
    expect(html).toContain("Наданого файлу вже немає (artifact_missing).");
    expect(artifactFailureText(new ApiError(403, "path_outside_project", "x"))).toContain(
      "поза проєктом сесії",
    );
  });

  it("maps served types to displays", async () => {
    const of = (type: string, body = "x") =>
      displayOf({ blob: new Blob([body]), type, changed: null }, "blob:u");
    expect(await of("text/markdown", "# a")).toEqual({ kind: "markdown", text: "# a" });
    expect(await of("text/plain", "<b>")).toEqual({ kind: "text", text: "<b>" });
    expect(await of("image/png")).toEqual({ kind: "image", url: "blob:u" });
    expect(await of("application/pdf")).toEqual({ kind: "pdf", url: "blob:u" });
    expect(await of("application/octet-stream")).toEqual({ kind: "download" });
    expect(await of("image/svg+xml")).toEqual({ kind: "download" });
  });

  it("routes the viewer for artifacts and mentioned files", () => {
    expect(artifactPath("art_X", SESSION)).toBe(`/artifacts/art_X?session=${SESSION}`);
    expect(parseViewerPath("/artifacts/art_X", `?session=${SESSION}`)).toEqual({
      kind: "artifact",
      artifactId: "art_X",
      sessionId: SESSION,
    });
    expect(parseViewerPath("/artifacts/art_X", "")).toMatchObject({ sessionId: null });
    const file = sessionFilePath(SESSION, "/w/a/src/x y.ts");
    expect(file).toBe(`/sessions/${SESSION}/file?path=%2Fw%2Fa%2Fsrc%2Fx%20y.ts`);
    const [pathname, search] = file.split("?");
    expect(parseViewerPath(pathname ?? "", `?${search}`)).toEqual({
      kind: "file",
      sessionId: SESSION,
      path: "/w/a/src/x y.ts",
    });
    expect(parseViewerPath(`/sessions/${SESSION}/file`, "")).toBeNull();
    expect(parseViewerPath(`/sessions/${SESSION}`, "")).toBeNull();
  });

  it("links tool-call file paths to the confined file route", () => {
    const html = renderToStaticMarkup(
      <ConversationItems
        sessionId={SESSION}
        hasEarlier={false}
        loadingEarlier={false}
        onLoadEarlier={() => {}}
        items={[
          {
            itemId: "a:0",
            kind: "tool_call",
            at: T,
            agentId: null,
            parentToolUseId: null,
            cut: false,
            tool: { toolUseId: "t1", name: "Write", inputPreview: "{}", filePaths: ["out.md"] },
          },
        ]}
      />,
    );
    expect(html).toContain(`href="/sessions/${SESSION}/file?path=out.md"`);
  });
});

describe("shared files: the API client", () => {
  it("lists a session's artifacts with the device token", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ items: [artifact("A1")] }), { status: 200 });
      }),
    );
    const list = await listArtifacts("tok", SESSION);
    expect(list.items).toHaveLength(1);
    expect(calls[0]?.url).toBe(`/api/v1/sessions/${SESSION}/artifacts`);
    expect(((calls[0]?.init.headers ?? {}) as Record<string, string>).authorization).toBe(
      "Bearer tok",
    );
  });

  it("fetches content as a Blob with the Bearer header and reads the changed header", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response("# hi", {
          status: 200,
          headers: { "content-type": "text/markdown; charset=utf-8", "x-agent-hub-changed": "1" },
        });
      }),
    );
    const content = await fetchContent("tok", sessionFileUrl(SESSION, "a b.md"));
    expect(calls[0]?.url).toBe(`/api/v1/sessions/${SESSION}/file?path=a%20b.md`);
    expect(((calls[0]?.init.headers ?? {}) as Record<string, string>).authorization).toBe(
      "Bearer tok",
    );
    expect(content.type).toBe("text/markdown");
    expect(content.changed).toBe(true);
    expect(await content.blob.text()).toBe("# hi");
  });

  it("maps an error envelope to ApiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { code: "path_outside_project", message: "no" } }), {
            status: 403,
          }),
      ),
    );
    const error = await fetchContent("tok", "/api/v1/artifacts/x/content").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 403, code: "path_outside_project" });
  });
});
