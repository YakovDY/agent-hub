/**
 * The Swttch adapter (story 1.8, criteria 2–6, 8) on a fake file system, a fake `fetch` and
 * fake timers. Entries are synthetic, built to the 0.39.1 schema, with fake tokens.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Timers } from "@agent-hub/core/internal/domain/clock";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { createLogger } from "@agent-hub/core/internal/log";
import { describe, expect, it, vi } from "vitest";
import type { RegistrySignal } from "../signals.ts";
import {
  CAPABILITIES_TIMEOUT_MS,
  CapabilitiesReply,
  callCapabilities,
  parseCapabilitiesReply,
} from "./capabilities.ts";
import { parseEntry } from "./entry.ts";
import {
  type BackendCapabilities,
  CAPABILITIES_RETRY_MS,
  type HolderPin,
  REGISTRY_RESCAN_MS,
  RELEASE_TIMEOUT_MS,
  type RegistryFs,
  SwttchRegistry,
} from "./registry.ts";

const DIR = "/reg";
const ROOT = "/w/a";
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const FOREIGN = "99999999-9999-4999-8999-999999999999";
const FOREIGN_DIR = "/elsewhere/client-project";
const TOKEN = "tok-SECRET-0123456789";
const OWNER = 900;
const ACTIONS = [
  "interrupt",
  "send_message",
  "answer_tool",
  "activity",
  "set_model",
  "set_permission_mode",
  "rename",
  "start_session",
  "await_turn_end",
  "release",
];

function enoent(): NodeJS.ErrnoException {
  return Object.assign(new Error("ENOENT"), { code: "ENOENT" });
}

class FakeFs implements RegistryFs {
  dirExists = true;
  dirError: string | null = null;
  files = new Map<string, string>();
  readDirCalls = 0;
  readFileCalls: string[] = [];
  watchCalls = 0;
  watchers: Array<{ onChange: () => void; closed: boolean }> = [];

  async readDir(dir: string): Promise<string[]> {
    expect(dir).toBe(DIR);
    this.readDirCalls += 1;
    if (this.dirError) throw Object.assign(new Error(this.dirError), { code: this.dirError });
    if (!this.dirExists) throw enoent();
    return [...this.files.keys()];
  }
  async readFile(path: string): Promise<string> {
    this.readFileCalls.push(path);
    const name = path.slice(DIR.length + 1);
    const text = this.files.get(name);
    if (text === undefined) throw enoent();
    return text;
  }
  watch(dir: string, onChange: () => void) {
    expect(dir).toBe(DIR);
    this.watchCalls += 1;
    if (!this.dirExists) throw enoent();
    const watcher = { onChange, closed: false };
    this.watchers.push(watcher);
    return {
      close() {
        watcher.closed = true;
      },
    };
  }
  fire(): void {
    for (const watcher of this.watchers) if (!watcher.closed) watcher.onChange();
  }
}

class FakeTimers implements Timers {
  now = 0;
  private next = 1;
  private readonly pending = new Map<number, { at: number; fn: () => void }>();
  set(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.pending.set(id, { at: this.now + ms, fn });
    return id;
  }
  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  /** Fires every timer due within `ms`, in order. */
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.pending.entries()]
        .filter(([, t]) => t.at <= until)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.pending.delete(due[0]);
      this.now = due[1].at;
      due[1].fn();
    }
    this.now = until;
  }
  get size(): number {
    return this.pending.size;
  }
}

interface Call {
  url: string;
  method: string;
  token: string | null;
  body: string;
}

type Reply = { status: number; body: string } | "refused" | "timeout";

function entryText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    pid: 4242,
    sessionId: S1,
    workingDir: `${ROOT}/sub`,
    startedAt: 1796153078939,
    owner: { pid: OWNER, argv1: "/path/to/backend.js" },
    control: { port: 51234, token: TOKEN },
    extra: "ignored",
    ...overrides,
  });
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(
  options: { enabled?: boolean; roots?: string[]; initialPin?: HolderPin | null } = {},
) {
  const fs = new FakeFs();
  const timers = new FakeTimers();
  const clock = { wall: () => 1_796_000_000_000 + timers.now, mono: () => timers.now };
  const signals: RegistrySignal[] = [];
  const stored: BackendCapabilities[][] = [];
  const pins: HolderPin[] = [];
  const calls: Call[] = [];
  const logLines: string[] = [];
  const dead = new Set<number>();
  let reply: Reply = { status: 200, body: JSON.stringify({ ok: true, actions: ACTIONS }) };
  /** The answer to `send_message` / `interrupt` (E02 story 5). */
  let controlReply: Reply = { status: 200, body: JSON.stringify({ ok: true }) };
  const roots = (options.roots ?? [ROOT]).map((rootPath, i) => ({
    projectId: `prj_${i}`,
    rootPath,
  }));
  const registry = new SwttchRegistry({
    enabled: options.enabled ?? true,
    dir: DIR,
    roots: () => roots,
    onSignal: (signal) => signals.push(signal),
    onCapabilities: (backends) => stored.push(backends),
    onPin: (pin) => pins.push(pin),
    initialPin: options.initialPin ?? null,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
    fs,
    isAlive: (pid) => !dead.has(pid),
    fetch: async (url, init) => {
      const headers = new Headers(init.headers);
      calls.push({
        url,
        method: String(init.method),
        token: headers.get("x-ccg-token"),
        body: String(init.body),
      });
      const action = (JSON.parse(String(init.body)) as { action?: string }).action;
      const current = action === "capabilities" ? reply : controlReply;
      if (current === "refused") throw new TypeError("fetch failed");
      if (current === "timeout") throw new DOMException("timed out", "TimeoutError");
      return new Response(current.body, { status: current.status });
    },
    clock,
    timers,
    membership: new Membership({ realpath: (path) => path }),
  });
  return {
    fs,
    timers,
    signals,
    stored,
    pins,
    calls,
    logLines,
    dead,
    roots,
    registry,
    setReply(next: Reply) {
      reply = next;
    },
    setControlReply(next: Reply) {
      controlReply = next;
    },
    last(): RegistrySignal {
      const signal = signals.at(-1);
      if (!signal) throw new Error("no signal");
      return signal;
    },
  };
}

describe("swttch registry entry and capabilities schemas (0.39.1 fixtures)", () => {
  it("parses the synthetic 0.39.1 entry and capabilities reply fixtures", () => {
    const entryFixture = readFileSync(
      new URL("../../../core/fixtures/swttch-0.39.1/registry-entry.json", import.meta.url),
      "utf8",
    );
    const entry = parseEntry(entryFixture);
    expect(entry).toMatchObject({
      pid: expect.any(Number),
      sessionId: expect.any(String),
      workingDir: "$SANDBOX/e2e/swttch-a",
      owner: { pid: expect.any(Number) },
      control: { port: expect.any(Number), token: "<token>" },
    });
    const capsFixture = readFileSync(
      new URL("../../../core/fixtures/swttch-0.39.1/capabilities.json", import.meta.url),
      "utf8",
    );
    expect(CapabilitiesReply.parse(JSON.parse(capsFixture)).actions).toEqual(ACTIONS);
    expect(parseCapabilitiesReply(capsFixture)).toEqual({
      ok: true,
      actions: ACTIONS,
      version: null,
    });
  });

  const recorded = new URL(
    "../../../core/fixtures/swttch-0.39.1/registry-entry.recorded.json",
    import.meta.url,
  );
  it.skipIf(!existsSync(recorded))(
    "the recorded real entry (user's step, story 1.11) parses and has the synthetic fixture's keys",
    () => {
      const keyPaths = (value: unknown, prefix = ""): string[] =>
        value === null || typeof value !== "object" || Array.isArray(value)
          ? []
          : Object.entries(value)
              .flatMap(([key, item]) => {
                const path = prefix === "" ? key : `${prefix}.${key}`;
                const nested = keyPaths(item, path);
                return nested.length > 0 ? nested : [path];
              })
              .sort();
      const root = mkdtempSync(join(tmpdir(), "ah-recorded-"));
      try {
        const text = readFileSync(recorded, "utf8").replaceAll("$REPO", root);
        const entry = parseEntry(text);
        expect(entry).not.toBeNull();
        expect(entry?.control?.token).toBe("<token>");
        expect(entry?.workingDir.startsWith(root)).toBe(true);
        const synthetic = readFileSync(
          new URL("../../../core/fixtures/swttch-0.39.1/registry-entry.json", import.meta.url),
          "utf8",
        );
        expect(keyPaths(JSON.parse(text))).toEqual(keyPaths(JSON.parse(synthetic)));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("rejects entries that break the schema and replies that are not capability lists", () => {
    expect(parseEntry("{")).toBeNull();
    expect(parseEntry(entryText({ pid: 1 }))).toBeNull();
    expect(parseEntry(entryText({ pid: "4242" }))).toBeNull();
    expect(parseEntry(entryText({ sessionId: 7 }))).toBeNull();
    expect(parseEntry(entryText({ owner: null }))).toBeNull();
    expect(parseEntry(entryText({ control: undefined }))?.control).toBeUndefined();
    expect(parseCapabilitiesReply("nope")).toEqual({ ok: false, reason: "bad_reply" });
    expect(parseCapabilitiesReply(JSON.stringify({ ok: false, actions: [] }))).toEqual({
      ok: false,
      reason: "bad_reply",
    });
    expect(parseCapabilitiesReply(JSON.stringify({ actions: ["x".repeat(65)] }))).toEqual({
      ok: false,
      reason: "bad_reply",
    });
    expect(
      parseCapabilitiesReply(JSON.stringify({ actions: Array.from({ length: 65 }, () => "a") })),
    ).toEqual({ ok: false, reason: "bad_reply" });
    expect(parseCapabilitiesReply(JSON.stringify({ actions: ["a"], version: "0.40.0" }))).toEqual({
      ok: true,
      actions: ["a"],
      version: "0.40.0",
    });
  });

  it("callCapabilities: status, refusal and timeout become reason codes", async () => {
    const target = { port: 1, token: TOKEN, sessionId: S1 };
    expect(await callCapabilities(async () => new Response("{}", { status: 403 }), target)).toEqual(
      { ok: false, reason: "status", status: 403 },
    );
    expect(
      await callCapabilities(async () => {
        throw new TypeError("fetch failed");
      }, target),
    ).toEqual({ ok: false, reason: "refused" });
    expect(
      await callCapabilities(
        (_url, init) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
          ),
        target,
        20,
      ),
    ).toEqual({ ok: false, reason: "timeout" });
    expect(CAPABILITIES_TIMEOUT_MS).toBe(2000);
  });
});

describe("swttch registry adapter", () => {
  it("admits an entry under a root: one capabilities call, ok, names stored", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    const signal = await h.registry.rescan();
    expect(signal).toMatchObject({
      kind: "registry",
      entries: [{ pid: 4242, sessionId: S1, ownerPid: OWNER }],
      swttch: "ok",
    });
    await flush();
    expect(h.calls).toEqual([
      {
        url: "http://127.0.0.1:51234/internal/session-control",
        method: "POST",
        token: TOKEN,
        body: JSON.stringify({ sessionId: S1, action: "capabilities" }),
      },
    ]);
    expect(h.stored.at(-1)).toEqual([
      { ownerPid: OWNER, actions: ACTIONS, version: null, checkedAt: expect.any(String) },
    ]);
    // A second scan does not call again.
    await h.registry.rescan();
    await flush();
    expect(h.calls).toHaveLength(1);
  });

  it("two entries of one backend share one call", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    h.fs.files.set("4343.json", entryText({ pid: 4343, sessionId: S2 }));
    const signal = await h.registry.rescan();
    await flush();
    expect(signal.entries.map((e) => e.sessionId).sort()).toEqual([S1, S2]);
    expect(h.calls).toHaveLength(1);
  });

  it("missing dir (ENOENT) and an empty dir are absent", async () => {
    const h = setup();
    h.fs.dirExists = false;
    expect(await h.registry.rescan()).toMatchObject({ entries: [], swttch: "absent" });
    expect(h.fs.watchCalls).toBe(0);
    h.fs.dirExists = true;
    expect(await h.registry.rescan()).toMatchObject({ entries: [], swttch: "absent" });
    // The watch starts once the dir exists.
    expect(h.fs.watchCalls).toBe(1);
    h.fs.files.set("notes.txt", "x");
    expect((await h.registry.rescan()).swttch).toBe("absent");
  });

  it("a dir read error other than ENOENT is failing, logged once by code", async () => {
    const h = setup();
    h.fs.dirError = "EACCES";
    expect((await h.registry.rescan()).swttch).toBe("failing");
    expect((await h.registry.rescan()).swttch).toBe("failing");
    const lines = h.logLines.filter((l) => l.includes("swttch_scan_failed"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"code":"EACCES"');
    expect(lines[0]).not.toContain(DIR);
  });

  it("one bad read is ignored; the same file bad on two scans in a row is failing", async () => {
    const h = setup();
    h.fs.files.set("4242.json", '{"pid": 42');
    expect((await h.registry.rescan()).swttch).toBe("ok");
    expect((await h.registry.rescan()).swttch).toBe("failing");
    h.fs.files.set("4242.json", entryText());
    expect((await h.registry.rescan()).swttch).toBe("ok");
    // Bad, good, bad: never two in a row.
    h.fs.files.set("4242.json", JSON.stringify({ pid: 4242 }));
    expect((await h.registry.rescan()).swttch).toBe("ok");
    h.fs.files.set("4242.json", entryText());
    expect((await h.registry.rescan()).swttch).toBe("ok");
    h.fs.files.set("4242.json", "[]");
    expect((await h.registry.rescan()).swttch).toBe("ok");
  });

  it("an admitted entry without control is failing", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText({ control: undefined }));
    const signal = await h.registry.rescan();
    expect(signal.swttch).toBe("failing");
    // The holder still follows the entry.
    expect(signal.entries).toHaveLength(1);
    await flush();
    expect(h.calls).toEqual([]);
  });

  it("a failing route is failing (entry kept); retried only after 30 s; recovery is ok", async () => {
    const h = setup();
    h.setReply("refused");
    h.fs.files.set("4242.json", entryText());
    expect((await h.registry.rescan()).swttch).toBe("ok"); // pending counts as not failing
    await flush();
    expect(h.last()).toMatchObject({ swttch: "failing", entries: [{ pid: 4242 }] });
    expect(h.logLines.join("")).toContain('"reason":"refused"');
    expect(h.stored.at(-1) ?? []).toEqual([]);

    h.setReply({ status: 200, body: JSON.stringify({ ok: true, actions: ACTIONS }) });
    h.timers.now += CAPABILITIES_RETRY_MS - 1;
    await h.registry.rescan();
    await flush();
    expect(h.calls).toHaveLength(1);
    h.timers.now += 1;
    await h.registry.rescan();
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.last().swttch).toBe("ok");
    expect(h.stored.at(-1)).toHaveLength(1);
  });

  it("non-2xx, bad reply and timeout are failing with their reason", async () => {
    for (const [reply, reason] of [
      [{ status: 500, body: "{}" }, '"reason":"status","status":500'],
      [{ status: 200, body: "not json" }, '"reason":"bad_reply"'],
      ["timeout", '"reason":"timeout"'],
    ] as const) {
      const h = setup();
      h.setReply(reply);
      h.fs.files.set("4242.json", entryText());
      await h.registry.rescan();
      await flush();
      expect(h.last().swttch).toBe("failing");
      expect(h.logLines.join("")).toContain(reason);
    }
  });

  it("a port or token change is a new backend: a new call at once", async () => {
    const h = setup();
    h.setReply("refused");
    h.fs.files.set("4242.json", entryText());
    await h.registry.rescan();
    await flush();
    expect(h.calls).toHaveLength(1);
    h.setReply({ status: 200, body: JSON.stringify({ ok: true, actions: ACTIONS }) });
    h.fs.files.set("4242.json", entryText({ control: { port: 51235, token: TOKEN } }));
    await h.registry.rescan();
    await flush();
    expect(h.calls.map((c) => c.url)).toEqual([
      "http://127.0.0.1:51234/internal/session-control",
      "http://127.0.0.1:51235/internal/session-control",
    ]);
    expect(h.last().swttch).toBe("ok");
    h.fs.files.set("4242.json", entryText({ control: { port: 51235, token: "tok-OTHER" } }));
    await h.registry.rescan();
    await flush();
    expect(h.calls).toHaveLength(3);
  });

  it("a foreign entry is dropped: no signal entry, no call, no log, no stored trace", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    h.fs.files.set(
      "5555.json",
      entryText({
        pid: 5555,
        sessionId: FOREIGN,
        workingDir: FOREIGN_DIR,
        control: { port: 61017, token: "tok-FOREIGN" },
      }),
    );
    const signal = await h.registry.rescan();
    await flush();
    expect(signal.entries.map((e) => e.sessionId)).toEqual([S1]);
    expect(h.calls.map((c) => c.url)).toEqual(["http://127.0.0.1:51234/internal/session-control"]);
    const everything = JSON.stringify([h.signals, h.stored, h.calls, h.logLines]);
    for (const secret of [FOREIGN, FOREIGN_DIR, "tok-FOREIGN", "61017"]) {
      expect(everything).not.toContain(secret);
    }
  });

  it("only the capabilities body is ever sent, and the token is never in a signal, log or store", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    h.fs.files.set("bad.json", "{");
    await h.registry.rescan();
    await flush();
    h.setReply("refused");
    h.fs.files.set("4242.json", entryText({ control: { port: 51299, token: TOKEN } }));
    await h.registry.rescan();
    await flush();
    expect(h.calls.length).toBeGreaterThan(0);
    for (const call of h.calls) {
      expect(call.method).toBe("POST");
      expect(call.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/internal\/session-control$/);
      expect(JSON.parse(call.body)).toEqual({ sessionId: S1, action: "capabilities" });
    }
    const outside = JSON.stringify([h.signals, h.stored, h.logLines]);
    expect(outside).not.toContain(TOKEN);
    expect(outside).not.toContain(`${ROOT}/sub`);
  });

  it("an entry whose CLI or owner PID is dead is dropped", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    h.fs.files.set("4343.json", entryText({ pid: 4343, sessionId: S2, owner: { pid: 901 } }));
    h.dead.add(4242);
    h.dead.add(901);
    const signal = await h.registry.rescan();
    await flush();
    expect(signal.entries).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("disabled: emits disabled at start, never reads or watches the dir", async () => {
    const h = setup({ enabled: false });
    h.registry.start();
    expect(h.signals).toEqual([
      expect.objectContaining({ kind: "registry", entries: [], swttch: "disabled" }),
    ]);
    await h.registry.rescan();
    h.timers.advance(REGISTRY_RESCAN_MS * 5);
    await flush();
    expect(h.fs.readDirCalls).toBe(0);
    expect(h.fs.readFileCalls).toEqual([]);
    expect(h.fs.watchCalls).toBe(0);
    expect(h.timers.size).toBe(0);
    h.registry.stop();
  });

  it("no registered root: the dir is not read and health stays as it was", async () => {
    const h = setup({ roots: [] });
    h.fs.files.set("4242.json", entryText());
    const signal = await h.registry.rescan();
    expect(signal).toMatchObject({ entries: [], swttch: "absent" });
    expect(h.fs.readDirCalls).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it("start scans at once, rescans every 3 s, and a file event rescans after ~100 ms", async () => {
    const h = setup();
    h.registry.start();
    await flush();
    expect(h.fs.readDirCalls).toBe(1);
    expect(h.last().swttch).toBe("absent");
    expect(h.fs.watchCalls).toBe(1);

    // A missed file event: the periodic rescan catches the new entry.
    h.fs.files.set("4242.json", entryText());
    h.timers.advance(REGISTRY_RESCAN_MS);
    await flush();
    expect(h.fs.readDirCalls).toBe(2);
    expect(h.last().entries).toHaveLength(1);
    expect(h.last().eventAt).toBeUndefined();

    // A burst of file events: one scan ~100 ms later, stamped with the first event's time.
    h.fs.files.delete("4242.json");
    const firstEventMono = h.timers.now;
    h.fs.fire();
    h.timers.advance(50);
    h.fs.fire();
    h.fs.fire();
    h.timers.advance(49);
    await flush();
    expect(h.fs.readDirCalls).toBe(2);
    h.timers.advance(1);
    await flush();
    expect(h.fs.readDirCalls).toBe(3);
    expect(h.last()).toMatchObject({
      entries: [],
      swttch: "absent",
      eventAt: { mono: firstEventMono },
      at: { mono: firstEventMono + 100 },
    });
    // Used once: the next periodic scan has no file event behind it.
    h.timers.advance(REGISTRY_RESCAN_MS);
    await flush();
    expect(h.last().eventAt).toBeUndefined();

    h.registry.stop();
    expect(h.fs.watchers.every((w) => w.closed)).toBe(true);
    const count = h.signals.length;
    h.timers.advance(REGISTRY_RESCAN_MS * 3);
    await flush();
    expect(h.signals).toHaveLength(count);
  });

  it("rescan is single-flight: a call during a scan gets one more scan after it", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    const first = h.registry.rescan();
    const second = h.registry.rescan();
    const third = h.registry.rescan();
    expect(second).toBe(third);
    await Promise.all([first, second, third]);
    expect(h.fs.readDirCalls).toBe(2);
  });

  it("a backend that goes away leaves the stored capabilities", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    await h.registry.rescan();
    await flush();
    expect(h.stored.at(-1)).toHaveLength(1);
    h.fs.files.delete("4242.json");
    await h.registry.rescan();
    expect(h.stored.at(-1)).toEqual([]);
    expect(h.last()).toMatchObject({ entries: [], swttch: "absent" });
  });
});

describe("swttch registry: control route (E02 story 5)", () => {
  const send = (text = "hi") => ({ action: "send_message", text, messageUuid: "uuid-1" }) as const;
  const controlCalls = (h: ReturnType<typeof setup>) =>
    h.calls.filter((c) => JSON.parse(c.body).action !== "capabilities");

  it("signals carry each entry's route: pending, then ok with the listed actions", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    h.fs.files.set("4343.json", entryText({ pid: 4343, sessionId: S2, control: undefined }));
    const first = await h.registry.rescan();
    expect(first.routes).toEqual([
      { pid: 4242, sessionId: S1, state: "pending", actions: [], version: null },
      { pid: 4343, sessionId: S2, state: "missing", actions: [], version: null },
    ]);
    const count = h.signals.length;
    await flush();
    // Health stays `failing` (an entry without control), but the route changed: a new signal.
    expect(h.signals).toHaveLength(count + 1);
    expect(h.last().routes).toEqual([
      { pid: 4242, sessionId: S1, state: "ok", actions: ACTIONS, version: null },
      { pid: 4343, sessionId: S2, state: "missing", actions: [], version: null },
    ]);
    expect(h.last().entries).toEqual([
      { pid: 4242, sessionId: S1, ownerPid: OWNER },
      { pid: 4343, sessionId: S2, ownerPid: OWNER },
    ]);
  });

  it("a failed capabilities call makes the route failing", async () => {
    const h = setup();
    h.setReply({ status: 500, body: "{}" });
    h.fs.files.set("4242.json", entryText());
    await h.registry.rescan();
    await flush();
    expect(h.last()).toMatchObject({
      swttch: "failing",
      routes: [{ pid: 4242, sessionId: S1, state: "failing", actions: [], version: null }],
    });
  });

  it("send: a listed action posts the exact body with the entry's sessionId and the token", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    await h.registry.rescan();
    await flush();
    const text = 'Привіт 👋\nрядок "два"';
    // Found by PID (the roster's rule when the PID is known), whatever sessionId is asked.
    expect(await h.registry.send({ sessionId: "other", pid: 4242 }, send(text))).toEqual({
      ok: true,
    });
    // Found by sessionId while the PID is unknown.
    expect(await h.registry.send({ sessionId: S1, pid: null }, { action: "interrupt" })).toEqual({
      ok: true,
    });
    expect(controlCalls(h)).toEqual([
      {
        url: "http://127.0.0.1:51234/internal/session-control",
        method: "POST",
        token: TOKEN,
        body: JSON.stringify({
          sessionId: S1,
          action: "send_message",
          text,
          messageUuid: "uuid-1",
        }),
      },
      {
        url: "http://127.0.0.1:51234/internal/session-control",
        method: "POST",
        token: TOKEN,
        body: JSON.stringify({ sessionId: S1, action: "interrupt" }),
      },
    ]);
    expect(JSON.parse(controlCalls(h)[0]?.body ?? "{}").text).toBe(text);
    const logged = h.logLines.filter((l) => l.includes('"swttch_control"'));
    expect(logged).toHaveLength(2);
    expect(JSON.parse(logged[0] ?? "{}")).toMatchObject({
      event: "swttch_control",
      action: "send_message",
      outcome: "accepted",
    });
    const outside = JSON.stringify([h.signals, h.stored, h.logLines]);
    expect(outside).not.toContain(TOKEN);
    expect(outside).not.toContain("Привіт");
  });

  it("send makes no call when the action is not listed, capabilities is pending or failed, or nothing holds", async () => {
    const h = setup();
    h.setReply({ status: 200, body: JSON.stringify({ ok: true, actions: ["interrupt"] }) });
    h.fs.files.set("4242.json", entryText());
    // Pending: the capabilities answer has not arrived yet.
    await h.registry.rescan();
    expect(await h.registry.send({ sessionId: S1, pid: 4242 }, { action: "interrupt" })).toEqual({
      ok: false,
      kind: "missing",
    });
    await flush();
    expect(await h.registry.send({ sessionId: S1, pid: 4242 }, send())).toEqual({
      ok: false,
      kind: "missing",
    });
    // An unknown PID or session id.
    expect(await h.registry.send({ sessionId: S1, pid: 9999 }, { action: "interrupt" })).toEqual({
      ok: false,
      kind: "missing",
    });
    expect(await h.registry.send({ sessionId: S2, pid: null }, { action: "interrupt" })).toEqual({
      ok: false,
      kind: "missing",
    });
    expect(controlCalls(h)).toEqual([]);

    // No control in the entry.
    const bare = setup();
    bare.fs.files.set("4242.json", entryText({ control: undefined }));
    await bare.registry.rescan();
    await flush();
    expect(await bare.registry.send({ sessionId: S1, pid: 4242 }, send())).toEqual({
      ok: false,
      kind: "missing",
    });

    // Failed capabilities.
    const failed = setup();
    failed.setReply("refused");
    failed.fs.files.set("4242.json", entryText());
    await failed.registry.rescan();
    await flush();
    expect(await failed.registry.send({ sessionId: S1, pid: 4242 }, send())).toEqual({
      ok: false,
      kind: "failing",
    });
    expect(controlCalls(bare)).toEqual([]);
    expect(controlCalls(failed)).toEqual([]);
  });

  it("a refused or timed-out send re-runs capabilities before it answers; failing follows", async () => {
    for (const failure of ["refused", "timeout"] as const) {
      const h = setup();
      h.fs.files.set("4242.json", entryText());
      await h.registry.rescan();
      await flush();
      expect(h.calls).toHaveLength(1);
      h.setControlReply(failure);
      h.setReply(failure);
      expect(await h.registry.send({ sessionId: S1, pid: 4242 }, send())).toEqual({
        ok: false,
        kind: failure,
      });
      // The capabilities call ran and its result was applied before `send` resolved.
      expect(h.calls.map((c) => JSON.parse(c.body).action)).toEqual([
        "capabilities",
        "send_message",
        "capabilities",
      ]);
      expect(h.last()).toMatchObject({
        swttch: "failing",
        routes: [{ pid: 4242, state: "failing" }],
      });
      // Now failing: the next send makes no call.
      expect(await h.registry.send({ sessionId: S1, pid: 4242 }, send())).toEqual({
        ok: false,
        kind: "failing",
      });
      expect(h.calls).toHaveLength(3);
    }
  });

  it("busy, not holding and other statuses answer without a recheck", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    await h.registry.rescan();
    await flush();
    for (const [status, kind] of [
      [409, "busy"],
      [404, "not_holding"],
      [500, "status"],
    ] as const) {
      h.setControlReply({ status, body: "{}" });
      expect(await h.registry.send({ sessionId: S1, pid: 4242 }, send())).toEqual({
        ok: false,
        kind,
        status,
      });
    }
    expect(h.calls.filter((c) => JSON.parse(c.body).action === "capabilities")).toHaveLength(1);
    expect(h.last().swttch).toBe("ok");
    const lines = h.logLines.filter((l) => l.includes('"swttch_control"'));
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({ action: "send_message", outcome: "busy", status: 409 }),
      expect.objectContaining({ action: "send_message", outcome: "not_holding", status: 404 }),
      expect.objectContaining({ action: "send_message", outcome: "status", status: 500 }),
    ]);
  });

  it("answer_tool: needs the listed action and an entry path naming Swttch 0.39.x (story 3.4)", async () => {
    const answer = {
      action: "answer_tool",
      toolUseId: "toolu_1",
      approved: true,
      updatedInput: { command: "touch x" },
    } as const;
    const path = (v: string) => `/x/claude-code-gui/${v}/backend/backend.mjs`;
    const h = setup();
    h.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1: path("0.39.2") } }));
    await h.registry.rescan();
    await flush();
    expect(h.last().routes).toEqual([
      { pid: 4242, sessionId: S1, state: "ok", actions: ACTIONS, version: "0.39.2", pinned: true },
    ]);
    expect(await h.registry.send({ sessionId: S1, pid: 4242 }, answer)).toEqual({ ok: true });
    expect(controlCalls(h)).toEqual([
      {
        url: "http://127.0.0.1:51234/internal/session-control",
        method: "POST",
        token: TOKEN,
        body: JSON.stringify({
          sessionId: S1,
          action: "answer_tool",
          toolUseId: "toolu_1",
          approved: true,
          updatedInput: { command: "touch x" },
        }),
      },
    ]);
    // Another series, or a path that names no version: no call is made.
    for (const argv1 of [path("0.40.0"), "<argv1>", undefined]) {
      const other = setup();
      other.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1 } }));
      await other.registry.rescan();
      await flush();
      expect(await other.registry.send({ sessionId: S1, pid: 4242 }, answer)).toEqual({
        ok: false,
        kind: "missing",
      });
      expect(controlCalls(other)).toEqual([]);
      // The other actions are not pinned.
      expect(
        await other.registry.send({ sessionId: S1, pid: 4242 }, { action: "interrupt" }),
      ).toEqual({ ok: true });
    }
    // The listed action is still required.
    const noCap = setup();
    noCap.setReply({ status: 200, body: JSON.stringify({ ok: true, actions: ["interrupt"] }) });
    noCap.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1: path("0.39.2") } }));
    await noCap.registry.rescan();
    await flush();
    expect(await noCap.registry.send({ sessionId: S1, pid: 4242 }, answer)).toEqual({
      ok: false,
      kind: "missing",
    });
  });

  it("only capabilities, send_message and interrupt are ever called", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText());
    await h.registry.rescan();
    await flush();
    await h.registry.send({ sessionId: S1, pid: 4242 }, send());
    await h.registry.send({ sessionId: S1, pid: 4242 }, { action: "interrupt" });
    expect([...new Set(h.calls.map((c) => JSON.parse(c.body).action))].sort()).toEqual([
      "capabilities",
      "interrupt",
      "send_message",
    ]);
  });
});

describe("swttch registry: session hosts' own entries and the holder pin (FB-7)", () => {
  const hostEntry = (pid: number, ownerPid = 777) =>
    entryText({
      pid,
      sessionId: S2,
      owner: { pid: ownerPid, argv1: "agent-hub-host 22222222" },
      control: { port: 40000 + pid, token: "host-token" },
    });
  const backendPath = (v: string) => `/x/claude-code-gui/${v}/backend/backend.mjs`;

  it("ignores its own hosts' entries: health stays absent, no call, no capabilities stored", async () => {
    const h = setup();
    h.fs.files.set("5001.json", hostEntry(5001));
    h.fs.files.set("5002.json", hostEntry(5002, 778));
    const signal = await h.registry.rescan();
    await flush();
    expect(signal).toMatchObject({ entries: [], routes: [], swttch: "absent" });
    expect(h.calls).toEqual([]);
    expect(h.stored.at(-1) ?? []).toEqual([]);
    expect(h.pins).toEqual([]);
    expect(h.registry.holderPinned()).toBe(false);
  });

  it("a real backend next to hosts' entries is admitted alone", async () => {
    const h = setup();
    h.fs.files.set("5001.json", hostEntry(5001));
    h.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.4") } }));
    const signal = await h.registry.rescan();
    await flush();
    expect(signal.entries.map((e) => e.pid)).toEqual([4242]);
    expect(h.calls).toHaveLength(1);
  });

  it("capabilities version: the reply's wins, else the entry path's, else null", async () => {
    const path = entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.4") } });
    const none = entryText({ owner: { pid: OWNER, argv1: "<argv1>" } });
    const run = async (text: string, replyBody: Record<string, unknown>) => {
      const h = setup();
      h.setReply({
        status: 200,
        body: JSON.stringify({ ok: true, actions: ACTIONS, ...replyBody }),
      });
      h.fs.files.set("4242.json", text);
      await h.registry.rescan();
      await flush();
      return h.stored.at(-1)?.[0]?.version;
    };
    expect(await run(path, {})).toBe("0.39.4");
    expect(await run(path, { version: "0.40.0" })).toBe("0.40.0");
    expect(await run(none, {})).toBeNull();
  });

  it("pin: 0.39.x with every pinned action passes, and is reported once", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.4") } }));
    await h.registry.rescan();
    await flush();
    expect(h.registry.holderPinned()).toBe(true);
    expect(h.pins).toEqual([{ version: "0.39.4", actions: ACTIONS }]);
    await h.registry.rescan();
    await flush();
    expect(h.pins).toHaveLength(1);
    // A superset of the actions passes too.
    const more = setup();
    more.setReply({
      status: 200,
      body: JSON.stringify({ ok: true, actions: [...ACTIONS, "extra"] }),
    });
    more.fs.files.set(
      "4242.json",
      entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.9") } }),
    );
    await more.registry.rescan();
    await flush();
    expect(more.registry.holderPinned()).toBe(true);
  });

  it("pin: 0.40, a missing action, an unnamed version and no backend with no persisted pin fail", async () => {
    const newer = setup();
    newer.fs.files.set(
      "4242.json",
      entryText({ owner: { pid: OWNER, argv1: backendPath("0.40.0") } }),
    );
    await newer.registry.rescan();
    await flush();
    expect(newer.registry.holderPinned()).toBe(false);

    const missing = setup();
    missing.setReply({
      status: 200,
      body: JSON.stringify({ ok: true, actions: ACTIONS.filter((a) => a !== "release") }),
    });
    missing.fs.files.set(
      "4242.json",
      entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.2") } }),
    );
    await missing.registry.rescan();
    await flush();
    expect(missing.registry.holderPinned()).toBe(false);

    const unnamed = setup();
    unnamed.fs.files.set("4242.json", entryText());
    await unnamed.registry.rescan();
    await flush();
    expect(unnamed.registry.holderPinned()).toBe(false);

    const none = setup();
    await none.registry.rescan();
    expect(none.registry.holderPinned()).toBe(false);
  });

  it("the persisted pin holds while no backend runs; the last backend seen wins", async () => {
    const h = setup({ initialPin: { version: "0.39.2", actions: ACTIONS } });
    await h.registry.rescan();
    expect(h.registry.holderPinned()).toBe(true);
    // A newer Swttch seen later turns it off, and it stays off with no backend.
    h.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1: backendPath("0.40.1") } }));
    await h.registry.rescan();
    await flush();
    expect(h.registry.holderPinned()).toBe(false);
    expect(h.pins.at(-1)).toMatchObject({ version: "0.40.1" });
    h.fs.files.delete("4242.json");
    await h.registry.rescan();
    expect(h.registry.holderPinned()).toBe(false);
  });

  it("own entries outside every root, or next to a file that vanished, still leave health absent", async () => {
    const outside = setup();
    outside.fs.files.set(
      "5001.json",
      entryText({
        pid: 5001,
        workingDir: "/elsewhere/project",
        owner: { pid: 777, argv1: "agent-hub-host 22222222" },
      }),
    );
    expect(await outside.registry.rescan()).toMatchObject({ swttch: "absent" });

    const gone = setup();
    gone.fs.files.set("5001.json", hostEntry(5001));
    gone.fs.readDir = async () => ["5001.json", "5002.json"];
    expect(await gone.registry.rescan()).toMatchObject({ entries: [], swttch: "absent" });
  });

  it("holderPinned: with two current backends, one matching 0.39 is enough even if a 0.40 answered last", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.4") } }));
    await h.registry.rescan();
    await flush();
    h.fs.files.set(
      "4343.json",
      entryText({
        pid: 4343,
        sessionId: S2,
        owner: { pid: OWNER + 1, argv1: backendPath("0.40.0") },
        control: { port: 51299, token: "other-token" },
      }),
    );
    await h.registry.rescan();
    await flush();
    expect(h.pins.at(-1)).toMatchObject({ version: "0.40.0" });
    expect(h.registry.holderPinned()).toBe(true);
    // Once the 0.39 backend is gone only the 0.40 one is current: off.
    h.fs.files.delete("4242.json");
    await h.registry.rescan();
    await flush();
    expect(h.registry.holderPinned()).toBe(false);
  });
});

describe("swttch registry: activity and release (FB-7 part 2)", () => {
  const backendPath = (v: string) => `/x/claude-code-gui/${v}/backend/backend.mjs`;
  const release = { action: "release", interrupt: false } as const;
  const controlCalls = (h: ReturnType<typeof setup>) =>
    h.calls.filter((c) => JSON.parse(c.body).action !== "capabilities");

  it("calls activity (reply kept) and release {interrupt:false} on a pinned 0.39.x backend", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.4") } }));
    await h.registry.rescan();
    await flush();
    expect(h.last().routes).toEqual([
      { pid: 4242, sessionId: S1, state: "ok", actions: ACTIONS, version: "0.39.4", pinned: true },
    ]);
    expect(h.registry.entryPid(S1)).toBe(4242);
    expect(h.registry.entryPid(S2)).toBeNull();

    h.setControlReply({ status: 200, body: JSON.stringify({ ok: true, activity: "idle" }) });
    expect(await h.registry.send({ sessionId: S1, pid: 4242 }, { action: "activity" })).toEqual({
      ok: true,
      activity: "idle",
    });
    h.setControlReply({ status: 200, body: JSON.stringify({ ok: true }) });
    expect(await h.registry.send({ sessionId: S1, pid: 4242 }, release)).toEqual({ ok: true });
    expect(controlCalls(h).map((c) => c.body)).toEqual([
      JSON.stringify({ sessionId: S1, action: "activity" }),
      JSON.stringify({ sessionId: S1, action: "release", interrupt: false }),
    ]);
    expect(controlCalls(h).every((c) => c.token === TOKEN)).toBe(true);
    // No token or text in the log (AD-18).
    expect(h.logLines.join("\n")).not.toContain(TOKEN);
  });

  it("makes no call for another series, an unnamed version or a missing action", async () => {
    for (const argv1 of [backendPath("0.40.0"), "<argv1>", undefined]) {
      const h = setup();
      h.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1 } }));
      await h.registry.rescan();
      await flush();
      for (const request of [release, { action: "activity" } as const]) {
        expect(await h.registry.send({ sessionId: S1, pid: 4242 }, request)).toEqual({
          ok: false,
          kind: "missing",
        });
      }
      expect(controlCalls(h)).toEqual([]);
      expect(h.last().routes?.[0]?.pinned).toBeUndefined();
    }
    const noRelease = setup();
    noRelease.setReply({
      status: 200,
      body: JSON.stringify({ ok: true, actions: ACTIONS.filter((a) => a !== "release") }),
    });
    noRelease.fs.files.set(
      "4242.json",
      entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.4") } }),
    );
    await noRelease.registry.rescan();
    await flush();
    expect(await noRelease.registry.send({ sessionId: S1, pid: 4242 }, release)).toEqual({
      ok: false,
      kind: "missing",
    });
  });

  it("maps a refused release to busy / status and a timeout to timeout", async () => {
    const h = setup();
    h.fs.files.set("4242.json", entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.4") } }));
    await h.registry.rescan();
    await flush();
    h.setControlReply({ status: 409, body: "{}" });
    expect(await h.registry.send({ sessionId: S1, pid: 4242 }, release)).toEqual({
      ok: false,
      kind: "busy",
      status: 409,
    });
    h.setControlReply({ status: 500, body: "{}" });
    expect(await h.registry.send({ sessionId: S1, pid: 4242 }, release)).toEqual({
      ok: false,
      kind: "status",
      status: 500,
    });
    h.setControlReply("timeout");
    expect(await h.registry.send({ sessionId: S1, pid: 4242 }, release)).toMatchObject({
      ok: false,
      kind: "timeout",
    });
  });

  it("release uses its own 30 s timeout (injectable), other actions 5 s", async () => {
    expect(RELEASE_TIMEOUT_MS).toBe(30_000);
    const timeouts: number[] = [];
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      timeouts.push(ms);
      return new AbortController().signal;
    });
    try {
      const h = setup();
      h.fs.files.set(
        "4242.json",
        entryText({ owner: { pid: OWNER, argv1: backendPath("0.39.4") } }),
      );
      await h.registry.rescan();
      await flush();
      timeouts.length = 0;
      await h.registry.send({ sessionId: S1, pid: 4242 }, release);
      await h.registry.send({ sessionId: S1, pid: 4242 }, { action: "activity" });
      expect(timeouts).toEqual([30_000, 5_000]);
    } finally {
      spy.mockRestore();
    }
  });
});
