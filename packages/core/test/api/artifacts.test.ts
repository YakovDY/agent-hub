/**
 * The artifact routes (E02 story 6, criteria 4, 5 and 6 at API level):
 * `GET /api/v1/sessions/{id}/artifacts`, `GET /api/v1/artifacts/{id}/content` and
 * `GET /api/v1/sessions/{id}/file?path=`. Bytes come through `app.inject` (the JSON helper
 * would parse them); every 200 carries `nosniff`, the sandbox CSP and `no-store`; errors keep
 * the E01 envelope.
 */
import { renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ArtifactEventData,
  ArtifactList,
  ErrorEnvelope,
  type EventEnvelope,
  ProjectsRegisterAccepted,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HookEventName } from "../../src/providers/claude/hook-ingress/meta.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
const UNKNOWN = "22222222-2222-4222-8222-222222222222";
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a8f50000000049454e44ae426082",
  "hex",
);
const SAFE_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox; default-src 'none'",
  "cache-control": "no-store",
};

describe("artifact routes", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;
  let outside: string;
  let events: EventEnvelope[];
  let seq = 0;

  beforeEach(async () => {
    sandbox = createSandbox("api-artifacts");
    api = await createTestApi({ homeDir: sandbox.dir("home"), artifactMaxBytes: 64 * 1024 });
    client = await pairedDevice(api);
    root = sandbox.dir("home/proj-a");
    outside = sandbox.dir("outside");
    ProjectsRegisterAccepted.parse(
      (await client.command("projects.register", { commandId: newCommandId(), path: root })).body,
    );
    events = [];
    api.bus.subscribe((event) => events.push(event));
    await hook("SessionStart", {});
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  async function hook(event: HookEventName, meta: Record<string, string>, share?: object) {
    seq += 1;
    const now = Date.now();
    await api.hook({
      kind: "hook",
      event,
      meta: { hook_event_name: event, session_id: S1, cwd: root, ...meta },
      fields: [],
      pid: process.pid,
      at: { wall: now, mono: performance.now() },
      ...(share ? { share: share as never } : {}),
    });
  }

  /** Writes `name` in the project and shares it; returns its artifact id. */
  async function shared(name: string, bytes: string | Buffer, title = name): Promise<string> {
    writeFileSync(join(root, name), bytes);
    const toolUseId = `toolu_${seq}_${name}`;
    await hook(
      "PostToolUse",
      { tool_name: "mcp__agent-hub__share_artifact", tool_use_id: toolUseId },
      { toolUseId, path: name, title, note: null },
    );
    const event = events
      .filter((e) => e.type === "artifact.shared")
      .map((e) => ArtifactEventData.parse(e.data).artifact)
      .find((artifact) => artifact.toolUseId === toolUseId);
    if (!event) throw new Error(`not shared: ${name}`);
    return event.artifactId;
  }

  function get(url: string, token: string | null = client.token) {
    return api.app.inject({
      method: "GET",
      url,
      headers: { host: api.host, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  }

  function expectError(
    response: Awaited<ReturnType<typeof get>>,
    status: number,
    code: string,
  ): void {
    expect(response.statusCode, response.body).toBe(status);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(ErrorEnvelope.parse(response.json()).error.code).toBe(code);
  }

  function rows(): number {
    return Number((api.db.prepare("SELECT COUNT(*) AS n FROM artifacts").get() as { n: number }).n);
  }

  it("serves Markdown, PNG and PDF with their types, HTML as text/plain and SVG as an attachment (criterion 4)", async () => {
    const md = await shared("report.md", "# Title\n\n<script>alert(1)</script>\n");
    const png = await shared("pixel.png", PNG);
    const pdf = await shared("doc.pdf", "%PDF-1.4\n%%EOF\n");
    const html = await shared("page.html", "<html><script>alert(1)</script></html>");
    const svg = await shared("pic.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');

    const cases: Array<[string, string, boolean]> = [
      [md, "text/markdown; charset=utf-8", false],
      [png, "image/png", false],
      [pdf, "application/pdf", false],
      [html, "text/plain; charset=utf-8", false],
      [svg, "application/octet-stream", true],
    ];
    for (const [id, type, attachment] of cases) {
      const response = await get(`/api/v1/artifacts/${id}/content`);
      expect(response.statusCode).toBe(200);
      expect(response.headers).toMatchObject({
        ...SAFE_HEADERS,
        "content-type": type,
        "x-agent-hub-changed": "0",
      });
      if (attachment) {
        expect(response.headers["content-disposition"]).toBe(
          "attachment; filename*=UTF-8''pic.svg",
        );
      } else {
        expect(response.headers["content-disposition"]).toBeUndefined();
      }
    }
    const image = await get(`/api/v1/artifacts/${png}/content`);
    expect(image.rawPayload.equals(PNG)).toBe(true);
    const page = await get(`/api/v1/artifacts/${html}/content`);
    expect(page.body).toBe("<html><script>alert(1)</script></html>");

    const download = await get(`/api/v1/artifacts/${md}/content?download=1`);
    expect(download.headers["content-disposition"]).toBe("attachment; filename*=UTF-8''report.md");
    expectError(await get(`/api/v1/artifacts/${md}/content?download=yes`), 400, "bad_request");
  });

  it("encodes the download file name", async () => {
    const id = await shared("звіт 1.md", "x");
    const response = await get(`/api/v1/artifacts/${id}/content?download=1`);
    expect(response.headers["content-disposition"]).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent("звіт 1.md")}`,
    );
  });

  it("lists the session's artifacts newest first; unknown session and artifact are 404", async () => {
    await shared("a.md", "a", "First");
    await shared("b.md", "b", "Second");
    const list = await get(`/api/v1/sessions/${S1}/artifacts`);
    expect(list.statusCode).toBe(200);
    expect(ArtifactList.parse(list.json()).items.map((a) => a.title)).toEqual(["Second", "First"]);
    expectError(await get(`/api/v1/sessions/${UNKNOWN}/artifacts`), 404, "session_not_found");
    expectError(
      await get("/api/v1/artifacts/art_01J9Z3K5V7X8Y9Z0A1B2C3D4E5/content"),
      404,
      "artifact_not_found",
    );
    expectError(await get("/api/v1/artifacts/nope/content"), 404, "artifact_not_found");
  });

  it("needs a paired-device token on every route", async () => {
    const id = await shared("a.md", "a");
    for (const url of [
      `/api/v1/sessions/${S1}/artifacts`,
      `/api/v1/artifacts/${id}/content`,
      `/api/v1/sessions/${S1}/file?path=a.md`,
    ]) {
      expectError(await get(url, null), 401, "unauthenticated");
      expectError(await get(url, "not-a-token"), 401, "unauthenticated");
    }
  });

  it("flags an edited file, 404s a deleted one, 403s one moved out (criterion 5)", async () => {
    const edited = await shared("edited.md", "v1");
    const deleted = await shared("deleted.md", "gone soon");
    const moved = await shared("moved.md", "moved");
    writeFileSync(join(root, "edited.md"), "v2 is longer");
    unlinkSync(join(root, "deleted.md"));
    writeFileSync(join(outside, "elsewhere.md"), "outside");
    renameSync(join(root, "moved.md"), join(outside, "moved.md"));
    symlinkSync(join(outside, "moved.md"), join(root, "moved.md"));

    const changed = await get(`/api/v1/artifacts/${edited}/content`);
    expect(changed.statusCode).toBe(200);
    expect(changed.headers["x-agent-hub-changed"]).toBe("1");
    expect(changed.body).toBe("v2 is longer");
    expectError(await get(`/api/v1/artifacts/${deleted}/content`), 404, "artifact_missing");
    expectError(await get(`/api/v1/artifacts/${moved}/content`), 403, "path_outside_project");

    const updated = () =>
      events
        .filter((e) => e.type === "artifact.updated")
        .map((e) => ArtifactEventData.parse(e.data).artifact);
    expect(updated().map((a) => [a.title, a.state])).toEqual([
      ["edited.md", "changed"],
      ["deleted.md", "missing"],
    ]);
    // Opened and listed again: no second event per transition.
    await get(`/api/v1/artifacts/${edited}/content`);
    await get(`/api/v1/artifacts/${deleted}/content`);
    const list = ArtifactList.parse((await get(`/api/v1/sessions/${S1}/artifacts`)).json());
    expect(list.items.map((a) => [a.title, a.state])).toEqual([
      ["moved.md", "ok"],
      ["deleted.md", "missing"],
      ["edited.md", "changed"],
    ]);
    expect(updated()).toHaveLength(2);
  });

  it("answers 413 when the file grew over the cap", async () => {
    const id = await shared("grow.log", "small");
    writeFileSync(join(root, "grow.log"), Buffer.alloc(64 * 1024 + 1));
    expectError(await get(`/api/v1/artifacts/${id}/content`), 413, "artifact_too_large");
  });

  it("opens a mentioned file inside the project and records nothing; outside is 403 (criterion 6)", async () => {
    writeFileSync(join(root, "notes.md"), "notes");
    writeFileSync(join(outside, "secret.md"), "secret");
    symlinkSync(join(outside, "secret.md"), join(root, "secret-link.md"));
    const file = (path: string, extra = "") =>
      get(`/api/v1/sessions/${S1}/file?path=${encodeURIComponent(path)}${extra}`);

    for (const path of ["notes.md", join(root, "notes.md"), "./sub/../notes.md"]) {
      const inside = await file(path);
      expect(inside.statusCode, path).toBe(200);
      expect(inside.headers).toMatchObject({
        ...SAFE_HEADERS,
        "content-type": "text/markdown; charset=utf-8",
      });
      expect(inside.headers["x-agent-hub-changed"]).toBeUndefined();
      expect(inside.body).toBe("notes");
    }
    expect((await file("notes.md", "&download=1")).headers["content-disposition"]).toBe(
      "attachment; filename*=UTF-8''notes.md",
    );
    expect(rows()).toBe(0);
    expect(events.filter((e) => e.type.startsWith("artifact."))).toEqual([]);

    for (const path of [
      join(outside, "secret.md"),
      "../outside/secret.md",
      "../../outside/secret.md",
      "secret-link.md",
      "/etc/hosts",
    ]) {
      expectError(await file(path), 403, "path_outside_project");
    }
    expectError(await file("missing.md"), 404, "file_not_found");
    expectError(await file("."), 404, "file_not_found");
    expectError(await get(`/api/v1/sessions/${UNKNOWN}/file?path=x.md`), 404, "session_not_found");
    expectError(await get(`/api/v1/sessions/${S1}/file`), 400, "bad_request");
    rmSync(join(root, "secret-link.md"));
  });
});
