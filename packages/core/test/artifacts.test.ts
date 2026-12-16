/**
 * Artifacts through the real hook ingress and the artifact service (E02 story 6, criteria 2,
 * 3, 5 and 7): recorded `PostToolUse` hooks of `mcp__agent-hub__share_artifact`
 * (`fixtures/claude-2.1.333/share-hooks.json`, `tool_input.path` substituted) record one index
 * row and `artifact.shared`; a repeat records nothing; paths outside the session's project
 * (absolute, `..`, a symlink, a symlinked parent, another registered project) are refused and
 * logged by code only; edited and deleted files change state once each; `hub.db` holds no file
 * bytes. The mime table is pinned here too.
 */
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Artifact,
  ArtifactEventData,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionUpdatedData,
} from "@agent-hub/contract";
import { buildHookIngress } from "@agent-hub/provider-claude/hook-ingress/ingress";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mimeOf } from "../src/domain/artifacts.ts";
import { createTestApi, pairedDevice, type TestApi } from "./support/api.ts";
import { type DeviceClient, newCommandId } from "./support/device-client.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const TOKEN = "dGVzdHRva2VudGVzdHRva2VudGVzdHRva2VudGVzdHQ";
const S1 = "11111111-1111-4111-8111-111111111111";
const S_OUT = "99999999-9999-4999-8999-999999999999";
const SHARE_TOOL = "mcp__agent-hub__share_artifact";
const MARKER = "ARTIFACT-BYTES-MARKER-5c1d";
const FIXTURE = fileURLToPath(
  new URL("../fixtures/claude-2.1.333/share-hooks.json", import.meta.url),
);

interface FixtureHook {
  offsetMs: number;
  payload: Record<string, unknown>;
}

/** The recorded share `PostToolUse` payloads (the e2e records them from a real session). */
function recordedShareHook(): Record<string, unknown> {
  const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
    sequences: Array<{ hooks: FixtureHook[] }>;
  };
  const hooks = fixture.sequences.flatMap((sequence) => sequence.hooks);
  const share = hooks.find(
    (hook) =>
      hook.payload.hook_event_name === "PostToolUse" && hook.payload.tool_name === SHARE_TOOL,
  );
  if (!share) throw new Error("no share PostToolUse in the fixture");
  return share.payload;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

describe("artifacts: share hooks through the ingress", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let ingress: FastifyInstance;
  let root: string;
  let otherRoot: string;
  let outside: string;
  let events: EventEnvelope[];
  let pending: Promise<void>[];
  let toolUse = 0;

  beforeEach(async () => {
    sandbox = createSandbox("artifacts");
    api = await createTestApi({ homeDir: sandbox.dir("home"), artifactMaxBytes: 4096 });
    client = await pairedDevice(api);
    root = sandbox.dir("home/proj-a");
    otherRoot = sandbox.dir("home/proj-b");
    outside = sandbox.dir("outside");
    for (const path of [root, otherRoot]) {
      ProjectsRegisterAccepted.parse(
        (await client.command("projects.register", { commandId: newCommandId(), path })).body,
      );
    }
    events = [];
    api.bus.subscribe((event) => events.push(event));
    pending = [];
    // As the core's `onHook`: the roster first; an admitted share hook goes to the service.
    ingress = buildHookIngress({
      token: TOKEN,
      onHook: (signal) => {
        const admitted = api.apply(signal).some((change) => change.kind === "hookSeen");
        if (admitted && signal.share) pending.push(api.artifacts.onHook(signal));
        return admitted;
      },
      log: api.log,
    });
    await post({ hook_event_name: "SessionStart", session_id: S1, cwd: root, source: "startup" });
  });
  afterEach(async () => {
    await ingress.close();
    await api.close();
    sandbox.remove();
  });

  async function post(body: Record<string, unknown>): Promise<void> {
    const response = await ingress.inject({
      method: "POST",
      url: `/hook/v1/${String(body.hook_event_name)}`,
      headers: { authorization: `Bearer ${TOKEN}`, "x-agent-hub-pid": String(process.pid) },
      payload: JSON.stringify(body),
    });
    expect(response.statusCode).toBe(204);
    await settle();
    await Promise.all(pending.splice(0));
  }

  /** The recorded share hook with this test's session, cwd, path and a fresh tool_use_id. */
  async function share(
    path: string,
    options: {
      title?: string;
      note?: string;
      toolUseId?: string;
      sessionId?: string;
      cwd?: string;
    } = {},
  ): Promise<string> {
    toolUse += 1;
    const toolUseId = options.toolUseId ?? `toolu_test_${toolUse}`;
    const recorded = recordedShareHook();
    await post({
      ...recorded,
      session_id: options.sessionId ?? S1,
      cwd: options.cwd ?? root,
      tool_use_id: toolUseId,
      tool_input: {
        path,
        title: options.title ?? "Report",
        ...(options.note === undefined ? {} : { note: options.note }),
      },
      tool_response: [{ type: "text", text: `Shared ${MARKER}` }],
    });
    return toolUseId;
  }

  function ofType(type: string): EventEnvelope[] {
    return events.filter((event) => event.type === type);
  }

  function refusals(): Array<Record<string, unknown>> {
    return api.logLines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.event === "artifact_refused");
  }

  function rowCount(): number {
    return Number((api.db.prepare("SELECT COUNT(*) AS n FROM artifacts").get() as { n: number }).n);
  }

  it("records a share from the recorded hook with realpath, hash and mime; a repeat adds nothing (criterion 2)", async () => {
    const text = `# Report\n\n${MARKER}\n`;
    writeFileSync(join(root, "out.md"), text);
    const toolUseId = await share("out.md", { title: "Weekly report", note: "See part 2" });

    const shared = ofType("artifact.shared");
    expect(shared).toHaveLength(1);
    const { artifact } = ArtifactEventData.parse(shared[0]?.data);
    expect(artifact).toMatchObject({
      sessionId: S1,
      path: join(root, "out.md"),
      relativePath: "out.md",
      title: "Weekly report",
      note: "See part 2",
      mime: "text/markdown",
      size: Buffer.byteLength(text),
      sha256: sha256(text),
      toolUseId,
      state: "ok",
    });
    expect(artifact.artifactId).toMatch(/^art_[0-9A-HJKMNP-TV-Z]{26}$/);
    const updated = ofType("session.updated").map((e) => SessionUpdatedData.parse(e.data).session);
    expect(updated.at(-1)).toMatchObject({ sessionId: S1, artifactCount: 1 });
    expect(api.roster.wireSession(S1)?.artifactCount).toBe(1);

    // The roster still applies the hook (activity); the artifact index does not change.
    await share("out.md", { title: "Weekly report", toolUseId });
    expect(rowCount()).toBe(1);
    expect(ofType("artifact.shared")).toHaveLength(1);
    const counts = ofType("session.updated").map(
      (e) => SessionUpdatedData.parse(e.data).session.artifactCount,
    );
    expect(counts.at(-1)).toBe(1);
  });

  it("records a plugin's artifact.shared once per key and keeps it confined (FB-49 P5)", async () => {
    writeFileSync(join(root, "plugin.md"), "# From a plugin\n");
    writeFileSync(join(outside, "leak.md"), "secret\n");
    const first = { sessionId: S1, path: "plugin.md", title: "Plugin report", key: "evt-1" };
    await api.artifacts.onShared(first);
    await api.artifacts.onShared(first);
    expect(rowCount()).toBe(1);
    expect(ofType("artifact.shared")).toHaveLength(1);
    // No key: each share is its own artifact.
    await api.artifacts.onShared({ sessionId: S1, path: "plugin.md", title: "Again" });
    expect(rowCount()).toBe(2);
    await api.artifacts.onShared({
      sessionId: S1,
      path: join(outside, "leak.md"),
      title: "Leak",
      key: "evt-2",
    });
    expect(rowCount()).toBe(2);
    expect(refusals()).toHaveLength(1);
  });

  it("resolves `..` and absolute paths inside the project", async () => {
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs", "plan.txt"), "plan");
    await share("docs/../docs/plan.txt");
    await share(join(root, "docs", "plan.txt"));
    const items = ofType("artifact.shared").map((e) => ArtifactEventData.parse(e.data).artifact);
    expect(items.map((item) => [item.relativePath, item.mime])).toEqual([
      ["docs/plan.txt", "text/plain"],
      ["docs/plan.txt", "text/plain"],
    ]);
  });

  it("refuses every path outside the session's project and logs the code only (criterion 3)", async () => {
    const secret = `${MARKER}-secret`;
    writeFileSync(join(outside, "secret.md"), secret);
    writeFileSync(join(otherRoot, "file.md"), secret);
    symlinkSync(join(outside, "secret.md"), join(root, "link.md"));
    symlinkSync(outside, join(root, "linkdir"));

    const ids = [
      await share("/etc/hosts"),
      await share("../proj-b/file.md"),
      await share(join(otherRoot, "file.md")),
      await share("link.md"),
      await share("linkdir/secret.md"),
      await share("../outside-missing/x.md"),
    ];
    expect(rowCount()).toBe(0);
    expect(ofType("artifact.shared")).toHaveLength(0);
    expect(refusals()).toEqual(
      ids.map((toolUseId) => ({
        at: expect.any(String),
        level: "info",
        event: "artifact_refused",
        code: "path_outside_project",
        sessionId: S1,
        toolUseId,
      })),
    );
    const logs = api.logLines.join("\n");
    for (const word of [MARKER, "secret.md", "file.md", "/etc/hosts", "Report"]) {
      expect(logs).not.toContain(word);
    }
  });

  it("refuses a missing file, a directory and a file over the cap", async () => {
    mkdirSync(join(root, "dir"));
    writeFileSync(join(root, "big.bin"), Buffer.alloc(4097));
    await share("nope.md");
    await share("dir");
    await share("big.bin");
    expect(rowCount()).toBe(0);
    expect(refusals().map((line) => line.code)).toEqual(["not_found", "not_regular", "too_large"]);
  });

  it("drops a share of a session outside every registered root like any hook", async () => {
    writeFileSync(join(outside, "x.md"), "x");
    await share("x.md", { sessionId: S_OUT, cwd: outside });
    expect(api.roster.entry(S_OUT)).toBeUndefined();
    expect(rowCount()).toBe(0);
    expect(refusals()).toEqual([]);
  });

  it("keeps a share only from the share tool's PostToolUse", async () => {
    writeFileSync(join(root, "out.md"), "x");
    const recorded = recordedShareHook();
    await post({
      ...recorded,
      session_id: S1,
      cwd: root,
      hook_event_name: "PostToolUse",
      tool_name: "Write",
      tool_use_id: "toolu_w",
      tool_input: { path: "out.md", title: "W" },
    });
    await post({
      ...recorded,
      session_id: S1,
      cwd: root,
      hook_event_name: "PreToolUse",
      tool_use_id: "toolu_p",
      tool_input: { path: "out.md", title: "P" },
    });
    await post({
      ...recorded,
      session_id: S1,
      cwd: root,
      tool_use_id: "toolu_t",
      tool_input: { path: "out.md", title: "x".repeat(201) },
    });
    expect(rowCount()).toBe(0);
  });

  it("marks an edited file changed and a deleted one missing, one artifact.updated each (criterion 5)", async () => {
    writeFileSync(join(root, "a.md"), "first");
    writeFileSync(join(root, "b.md"), "second");
    await share("a.md", { title: "A" });
    await share("b.md", { title: "B" });
    const updatedOf = () =>
      ofType("artifact.updated").map((e) => ArtifactEventData.parse(e.data).artifact);

    expect((await api.artifacts.list(S1)).map((a) => [a.title, a.state])).toEqual([
      ["B", "ok"],
      ["A", "ok"],
    ]);
    expect(updatedOf()).toEqual([]);

    writeFileSync(join(root, "a.md"), "first, edited");
    unlinkSync(join(root, "b.md"));
    const listed = await api.artifacts.list(S1);
    for (const item of listed) Artifact.parse(item);
    expect(listed.map((a) => [a.title, a.state])).toEqual([
      ["B", "missing"],
      ["A", "changed"],
    ]);
    expect(
      updatedOf()
        .map((a) => [a.title, a.state])
        .sort(),
    ).toEqual([
      ["A", "changed"],
      ["B", "missing"],
    ]);
    // Listed again: no second event.
    await api.artifacts.list(S1);
    expect(updatedOf()).toHaveLength(2);

    // Same bytes back with a new mtime: ok again (one more event); B reappears unchanged.
    writeFileSync(join(root, "a.md"), "first");
    utimesSync(join(root, "a.md"), new Date(), new Date(Date.now() + 5000));
    writeFileSync(join(root, "b.md"), "second");
    expect((await api.artifacts.list(S1)).map((a) => [a.title, a.state])).toEqual([
      ["B", "ok"],
      ["A", "ok"],
    ]);
    expect(updatedOf()).toHaveLength(4);
  });

  it("keeps index rows only: no file bytes in hub.db (criterion 7)", async () => {
    writeFileSync(join(root, "out.md"), `${MARKER}\n`.repeat(20));
    await share("out.md", { title: "Bytes" });
    await api.artifacts.list(S1);
    const [artifact] = await api.artifacts.list(S1);
    if (!artifact) throw new Error("no artifact");
    await api.artifacts.open(artifact.artifactId);
    const store = readdirSync(api.dir)
      .filter((name) => name.startsWith("hub.db"))
      .map((name) => readFileSync(join(api.dir, name)).toString("latin1"))
      .join("");
    expect(store).toContain("Bytes");
    expect(store).not.toContain(MARKER);
  });

  it("cascades the rows when the session is removed from the store", async () => {
    writeFileSync(join(root, "out.md"), "x");
    await share("out.md");
    expect(rowCount()).toBe(1);
    api.db.prepare("DELETE FROM sessions WHERE session_id = ?").run(S1);
    expect(rowCount()).toBe(0);
    rmSync(join(root, "out.md"));
  });
});

describe("artifacts: the mime table", () => {
  it.each([
    ["a.md", "text/markdown", "text/markdown; charset=utf-8", true],
    ["a.MARKDOWN", "text/markdown", "text/markdown; charset=utf-8", true],
    ["a.html", "text/plain", "text/plain; charset=utf-8", true],
    ["a.htm", "text/plain", "text/plain; charset=utf-8", true],
    ["a.json", "text/plain", "text/plain; charset=utf-8", true],
    ["a.png", "image/png", "image/png", true],
    ["a.jpeg", "image/jpeg", "image/jpeg", true],
    ["a.webp", "image/webp", "image/webp", true],
    ["a.pdf", "application/pdf", "application/pdf", true],
    ["a.svg", "application/octet-stream", "application/octet-stream", false],
    ["Makefile", "application/octet-stream", "application/octet-stream", false],
    [".md", "application/octet-stream", "application/octet-stream", false],
  ])("%s → %s", (path, mime, contentType, inline) => {
    expect(mimeOf(path)).toEqual({ mime, contentType, inline });
  });
});
