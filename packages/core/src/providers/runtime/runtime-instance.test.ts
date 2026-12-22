/**
 * FB-83: instances added and removed while the core runs. The plugin is a first-party package
 * with `transport: "worker"` in a temp hub packages folder.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderInfo } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveProvider } from "./resolve.ts";
import { ProviderRuntime } from "./runtime.ts";
import { type Line, recordingLog, until, V2_PRELUDE } from "./test-support.ts";

describe("ProviderRuntime instances", { timeout: 30_000 }, () => {
  let dir: string;
  let lines: Line[];
  let updates: ProviderInfo[];
  let offs: string[];
  let runtime: ProviderRuntime | null;

  function packageAt(name: string, agentHub: Record<string, unknown>, def: string): string {
    const folder = join(dir, "packages", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module", agentHub }));
    const path = join(folder, "plugin.mjs");
    writeFileSync(path, `${V2_PRELUDE}\nimport { workerData } from "node:worker_threads";\n${def}`);
    return path;
  }

  /** Says hello as its instance, reports a link, and crashes when told to by its options. */
  const LINK = `
const id = workerData.instance;
export default define({
  manifest: manifest(id),
  notes: {
    welcome: (args, ctx) => {
      if (args.options.crash) setTimeout(() => { throw new Error("boom"); }, 20);
      ctx.emit("link.changed", {
        link: "online", since: "2026-12-22T10:00:00.000Z", lastSeenAt: null,
        version: String(args.options.version) + "/" + args.projects.length, os: "windows",
      });
    },
  },
  ops: { start: () => ({}), stop: () => ({}), reconcile: () => ({ poll: "skipped" }) },
});`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-instance-"));
    lines = [];
    updates = [];
    offs = [];
  });
  afterEach(async () => {
    await runtime?.stop();
    runtime = null;
    rmSync(dir, { recursive: true, force: true });
  });

  let current: ProviderRuntime;

  function make(): ProviderRuntime {
    current = new ProviderRuntime({
      specifiers: [],
      providerOptions: {},
      log: recordingLog(lines),
      coreVersion: "0.2.8",
      projects: () => [{ projectId: "p", root: "/w/a", ignoredFolders: [], active: true }],
      onSession: () => {},
      onOff: (id) => offs.push(id),
      onProviderUpdated: (info) => updates.push(info),
      hubPackagesDir: join(dir, "packages"),
      restartDelaysMs: [10, 10, 10],
    });
    runtime = current;
    return current;
  }

  const info = (id: string) => current.info().find((item) => item.id === id);
  const add = (specifier: string, instance: string, options: Record<string, unknown> = {}) =>
    current.addInstance({
      specifier,
      instance,
      label: instance.toUpperCase(),
      options: { version: 1, ...options },
    });

  it("honours the package flags only for a first-party package", () => {
    const flags = { firstParty: true, transport: "worker", machine: true, ownsProjects: true };
    const path = packageAt("link", flags, LINK);
    expect(resolveProvider(path, { hubPackagesDir: join(dir, "packages") }).meta).toEqual(flags);
    expect(resolveProvider(path, { hubPackagesDir: join(dir, "elsewhere") }).meta).toEqual({});
  });

  it("adds a machine while running, renames it and removes it", async () => {
    const path = packageAt("link", { firstParty: true, transport: "worker", machine: true }, LINK);
    make().startWorkers();
    expect(add(path, "pc")).toBe(true);
    expect(info("pc")).toMatchObject({
      state: "starting",
      machine: { label: "PC", link: "connecting" },
    });
    await until(
      "online",
      () => info("pc")?.machine?.link === "online" && info("pc")?.state === "on",
    );
    // It hears of no local project.
    expect(info("pc")?.machine).toMatchObject({ version: "1/0", os: "windows" });
    expect(add(path, "pc")).toBe(false);
    expect(add(path, "claude")).toBe(false);
    current.setInstanceLabel("pc", "Desk");
    expect(updates.at(-1)?.machine?.label).toBe("Desk");
    expect(await current.removeInstance("pc")).toBe(true);
    expect(info("pc")).toBeUndefined();
    expect(offs).toEqual(["pc"]);
    expect(add(path, "pc")).toBe(true);
    await until("online again", () => info("pc")?.state === "on");
  });

  it("starts an instance added before the workers", async () => {
    const path = packageAt("link", { firstParty: true, transport: "worker", machine: true }, LINK);
    make();
    add(path, "pc");
    current.startWorkers();
    await until("online", () => info("pc")?.machine?.link === "online");
  });

  it("shows a crash loop as offline and starts it again on reconnect", async () => {
    const path = packageAt("link", { firstParty: true, transport: "worker", machine: true }, LINK);
    make().startWorkers();
    add(path, "pc", { crash: true });
    await until("off", () => info("pc")?.state === "off");
    expect(info("pc")?.machine?.link).toBe("offline");
    expect(await current.reconnectInstance("pc")).toBe(true);
    expect(info("pc")?.state).toBe("starting");
    expect(await current.reconnectInstance("nobody")).toBe(false);
  });

  /** Answers `stop` late and goes on talking meanwhile. */
  const CHATTY = `
const id = workerData.instance;
const status = (n) => ({ link: n % 2 ? "online" : "connecting", since: "2026-12-22T10:00:00.000Z", lastSeenAt: null, version: null, os: null });
export default define({
  manifest: manifest(id),
  ops: {
    start: () => ({}),
    stop: (_, ctx) => new Promise((resolve) => {
      let n = 0;
      const timer = setInterval(() => { ctx.emit("link.changed", status(n += 1)); }, 10);
      setTimeout(() => { clearInterval(timer); resolve({}); }, 300);
    }),
  },
});`;

  it("hears nothing more from an instance that is being removed", async () => {
    const path = packageAt(
      "chatty",
      { firstParty: true, transport: "worker", machine: true },
      CHATTY,
    );
    make().startWorkers();
    add(path, "pc");
    await until("on", () => info("pc")?.state === "on");
    const before = updates.length;
    const removed = current.removeInstance("pc");
    // Its sessions went asleep at once: a new instance of this name is not hit by it later.
    expect(offs).toEqual(["pc"]);
    expect(add(path, "pc")).toBe(true);
    await removed;
    expect(offs).toEqual(["pc"]);
    expect(updates.slice(before).every((item) => item.machine?.link === "connecting")).toBe(true);
    await until("on again", () => info("pc")?.state === "on");
  });

  it("removes an instance while it starts and while it waits to restart", async () => {
    const path = packageAt("link", { firstParty: true, transport: "worker", machine: true }, LINK);
    make().startWorkers();
    add(path, "pc");
    expect(await current.removeInstance("pc")).toBe(true);
    add(path, "pc", { crash: true });
    await until("restarting", () => info("pc")?.state === "restarting");
    expect(await current.removeInstance("pc")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(current.info()).toEqual([]);
    expect(updates.at(-1)?.state).toBe("restarting");
  });

  it("does not bring an instance back when it is removed during a reconnect", async () => {
    const path = packageAt("link", { firstParty: true, transport: "worker", machine: true }, LINK);
    make().startWorkers();
    add(path, "pc", { crash: true });
    await until("off", () => info("pc")?.state === "off");
    const again = current.reconnectInstance("pc");
    expect(await current.removeInstance("pc")).toBe(true);
    await again;
    expect(info("pc")).toBeUndefined();
  });

  it("switches off an instance that says hello under another name", async () => {
    const path = packageAt(
      "other",
      { firstParty: true, transport: "worker", machine: true },
      `export default define({ manifest: manifest("someone") });`,
    );
    make().startWorkers();
    add(path, "pc");
    await until("off", () => info("pc")?.state === "off");
    expect(lines.some((line) => line.fields.reason === "bad_hello")).toBe(true);
  });

  const TEXTS = `
const id = workerData.instance;
export default define({
  manifest: manifest(id, { texts: { old: { en: "Old" } } }),
  notes: { welcome: (_, ctx) => ctx.emit("texts.changed", { texts: { fresh: { en: "Fresh" } } }) },
  ops: { start: () => ({}), stop: () => ({}), "session.message": () => new Promise(() => {}) },
});`;

  it("takes a machine's texts in place of its hello's, and no other package's", async () => {
    const machine = { firstParty: true, transport: "worker", machine: true };
    const path = packageAt("texts", machine, TEXTS);
    const plain = packageAt("plain-texts", { firstParty: true, transport: "worker" }, TEXTS);
    make().startWorkers();
    add(path, "pc");
    add(plain, "other");
    await until("replaced", () => info("pc")?.texts.fresh !== undefined);
    expect(info("pc")?.texts).toEqual({ fresh: { en: "Fresh" } });
    await until("refused", () => lines.some((line) => line.event === "provider_event_invalid"));
    expect(info("other")?.texts).not.toHaveProperty("fresh");
    expect(current.isMachine("pc")).toBe(true);
    expect(current.isMachine("other")).toBe(false);
  });

  it("says that nothing was sent to an instance that is off", async () => {
    const path = packageAt("link", { firstParty: true, transport: "worker", machine: true }, LINK);
    make().startWorkers();
    add(path, "pc", { crash: true });
    await until("off", () => info("pc")?.state === "off");
    await expect(
      current.call("pc", "session.stop", { sessionId: "s", interrupt: true }),
    ).rejects.toMatchObject({ code: "gone", details: { sent: false } });
  });

  it("drops link.changed of a package that is no machine", async () => {
    const path = packageAt("plain", { firstParty: true, transport: "worker" }, LINK);
    make().startWorkers();
    add(path, "pc");
    await until("refused", () => lines.some((line) => line.event === "provider_event_invalid"));
    expect(info("pc")?.machine).toBeUndefined();
  });
});
