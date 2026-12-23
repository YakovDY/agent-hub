import type { UpdateStatus } from "@agent-hub/contract";
import type { ReleaseManifest } from "@agent-hub/platform/release-manifest";
import {
  EMPTY_UPDATE_FILE,
  type UpdateFile,
  type UpdateResult,
  type UpdateRun,
} from "@agent-hub/platform/update-file";
import { describe, expect, it } from "vitest";
import {
  AUTO_GAP_MS,
  AUTO_LOOK_MS,
  AUTO_QUIET_MS,
  AUTO_RETRY_MS,
  CHECK_EVERY_MS,
  FIRST_CHECK_MAX_MS,
  FIRST_CHECK_MIN_MS,
  RUN_POLL_MS,
  RUN_START_GRACE_MS,
  type RunRequest,
  type UpdateDeps,
  UpdateFailure,
  UpdateService,
  WAIT_MAX_MS,
  WAIT_POLL_MS,
} from "./service.ts";

const T0 = Date.parse("2026-12-21T10:00:00.000Z");

function manifest(version: string, settings = "s1"): ReleaseManifest {
  return {
    schema: 1,
    version,
    commit: "abc",
    createdAt: "2026-12-21T09:00:00.000Z",
    notes: "Notes",
    settings,
    files: [{ platform: "linux-x64", name: "a.tar.gz", size: 1, sha256: "0".repeat(64) }],
  };
}

function run(over: Partial<UpdateRun> = {}): UpdateRun {
  return {
    kind: "update",
    from: "1.0.0",
    to: "1.1.0",
    step: "stop",
    pid: 4242,
    pidStartedAt: null,
    startedAt: new Date(T0).toISOString(),
    acceptSettings: false,
    backup: null,
    ...over,
  };
}

function setup(over: Partial<UpdateDeps> = {}, file: Partial<UpdateFile> = {}) {
  const world = {
    now: T0,
    file: { ...EMPTY_UPDATE_FILE, ...file } as UpdateFile,
    manifest: manifest("1.1.0") as ReleaseManifest | UpdateFailure,
    fetched: [] as string[],
    fetchFails: null as UpdateFailure | null,
    held: null as "approval" | "launch" | null,
    /** Held on another computer only. */
    heldAway: null as "approval" | null,
    busy: null as string | null,
    looks: 0,
    saved: [] as boolean[],
    saveFails: false,
    started: [] as RunRequest[],
    startFails: false,
    alive: true,
    plan: "plan text" as string | null,
    planFor: [] as string[],
    published: [] as UpdateStatus[],
    timers: [] as { fn: () => void; at: number; id: number; on: boolean }[],
    versions: new Set(["1.0.0"]),
    schema: 5,
    bundleSettings: "s1" as string | null,
    versionSettings: {} as Record<string, string>,
    holdDownload: null as Promise<void> | null,
  };
  let nextId = 1;
  const deps: UpdateDeps = {
    version: "1.0.0",
    enabled: true,
    config: { auto: true, source: "src", autoInstall: false },
    platform: "linux-x64",
    source: {
      async fetchManifest() {
        if (world.manifest instanceof UpdateFailure) throw world.manifest;
        return world.manifest;
      },
      async fetchBundle(_s, m) {
        if (world.holdDownload) await world.holdDownload;
        if (world.fetchFails) throw world.fetchFails;
        world.fetched.push(m.version);
      },
    },
    files: {
      read: () => world.file,
      setCheckedAt: (iso) => {
        world.file = { ...world.file, checkedAt: iso };
      },
    },
    bundle: {
      installedSettings: () => world.bundleSettings,
      settingsOf: (v) => world.versionSettings[v] ?? null,
      hasVersion: (v) => world.versions.has(v),
    },
    schema: () => world.schema,
    held: (automatic) => world.held ?? (automatic ? null : world.heldAway),
    busy: () => {
      world.looks += 1;
      return world.busy;
    },
    saveAutoInstall(value) {
      if (world.saveFails) throw new Error("no");
      world.saved.push(value);
    },
    async startRun(request) {
      if (world.startFails) throw new Error("no");
      world.started.push(request);
    },
    runAlive: async () => world.alive,
    async settingsPlan(version) {
      world.planFor.push(version);
      return world.plan;
    },
    publish: (status) => world.published.push(status),
    now: () => world.now,
    random: () => 0,
    timers: {
      set(fn, ms) {
        const timer = { fn, at: world.now + ms, id: nextId++, on: true };
        world.timers.push(timer);
        return timer.id;
      },
      clear(id) {
        for (const timer of world.timers) if (timer.id === id) timer.on = false;
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} } as never,
    ...over,
  };
  const service = new UpdateService(deps);
  /** Moves the clock and fires every timer that is due, in order, letting async work settle. */
  const advance = async (ms: number) => {
    const end = world.now + ms;
    for (;;) {
      const due = world.timers
        .filter((t) => t.on && t.at <= end)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      due.on = false;
      world.now = Math.max(world.now, due.at);
      due.fn();
      await settle();
    }
    world.now = end;
  };
  return { service, world, advance };
}

/** A manual check, then the download that follows it, as the user sees it settle. */
const full = async (service: UpdateService) => {
  await service.check(true);
  await settle();
  return service.status();
};

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};

describe("UpdateService", () => {
  it("is off in a checkout and refuses every command", async () => {
    const { service, world } = setup({ enabled: false });
    service.start();
    expect(service.status().state).toBe("off");
    expect(world.timers).toHaveLength(0);
    expect(await service.install({ version: "1.1.0" })).toMatchObject({
      ok: false,
      httpStatus: 422,
    });
    expect(await service.rollback({ version: "0.9.0" })).toMatchObject({
      ok: false,
      httpStatus: 422,
    });
    expect((await full(service)).state).toBe("off");
  });

  it("checks 1 to 10 minutes after the start, then every 24 hours; auto off schedules nothing", async () => {
    const { service, world, advance } = setup();
    service.start();
    const first = world.timers.find((t) => t.on);
    expect(first && first.at - T0).toBeGreaterThanOrEqual(FIRST_CHECK_MIN_MS);
    expect(first && first.at - T0).toBeLessThanOrEqual(FIRST_CHECK_MAX_MS);
    world.manifest = manifest("1.0.0");
    await advance(FIRST_CHECK_MIN_MS);
    expect(service.status().state).toBe("current");
    expect(world.file.checkedAt).toBe(new Date(world.now).toISOString());
    const next = world.timers.find((t) => t.on);
    expect(next?.at).toBe(world.now + CHECK_EVERY_MS);

    const off = setup({ config: { auto: false, source: "src", autoInstall: false } });
    off.world.manifest = manifest("1.0.0");
    off.service.start();
    expect(off.world.timers).toHaveLength(0);
    expect((await full(off.service)).state).toBe("current");
  });

  it("downloads a newer version, offers it and compares the settings fingerprint", async () => {
    const { service, world } = setup();
    const status = await full(service);
    expect(status.state).toBe("ready");
    expect(status.offer).toMatchObject({
      version: "1.1.0",
      settingsChanged: false,
      notes: "Notes",
    });
    expect(world.fetched).toEqual(["1.1.0"]);
    expect(world.planFor).toEqual([]);
    expect(world.published.map((s) => s.state)).toEqual(["checking", "downloading", "ready"]);

    world.manifest = manifest("1.2.0", "s2");
    const changed = await full(service);
    expect(changed.offer).toMatchObject({
      version: "1.2.0",
      settingsChanged: true,
      settingsPlan: "plan text",
    });
    expect(world.planFor).toEqual(["1.2.0"]);

    world.bundleSettings = null; // an older bundle.json without the field counts as changed
    world.manifest = manifest("1.2.0", "s1");
    expect((await full(service)).offer?.settingsChanged).toBe(true);
  });

  it("a failed check is cannot_check with a code, never current", async () => {
    const { service, world } = setup();
    world.manifest = new UpdateFailure("network");
    const status = await full(service);
    expect(status).toMatchObject({ state: "cannot_check", reason: "network", offer: null });
    expect(status.checkedAt).toBeNull();

    world.manifest = manifest("1.1.0");
    world.fetchFails = new UpdateFailure("hash");
    expect(await full(service)).toMatchObject({ state: "cannot_check", reason: "hash" });

    world.fetchFails = null;
    world.manifest = { ...manifest("1.1.0"), files: [] };
    expect(await full(service)).toMatchObject({ state: "cannot_check", reason: "platform" });

    world.manifest = manifest("not-a-version");
    expect(await full(service)).toMatchObject({ state: "cannot_check", reason: "manifest" });
  });

  it("runs one check at a time", async () => {
    const { service, world } = setup();
    const a = service.check(false);
    const b = service.check(true);
    expect(a).toBe(b);
    await a;
    await settle();
    expect(world.fetched).toEqual(["1.1.0"]);
  });

  it("install checks the version and the consent, and starts the run when nothing is held", async () => {
    const { service, world } = setup();
    await full(service);
    expect(await service.install({ version: "9.9.9" })).toMatchObject({
      ok: false,
      httpStatus: 409,
      code: "update_changed",
    });
    const result = await service.install({ version: "1.1.0" });
    expect(result).toMatchObject({ ok: true });
    expect(world.started).toEqual([
      { kind: "update", from: "1.0.0", to: "1.1.0", acceptSettings: false },
    ]);
    expect(service.status().state).toBe("installing");
    expect(await service.install({ version: "1.1.0" })).toMatchObject({ code: "update_busy" });

    const other = setup();
    other.world.manifest = manifest("1.1.0", "s2");
    await full(other.service);
    expect(await other.service.install({ version: "1.1.0" })).toMatchObject({
      ok: false,
      code: "update_settings_consent",
    });
    expect(other.world.started).toEqual([]);
    await other.service.install({ version: "1.1.0", acceptSettings: true });
    expect(other.world.started[0]?.acceptSettings).toBe(true);
  });

  it("waits while an approval is held and goes by itself when it ends", async () => {
    const { service, world, advance } = setup();
    await full(service);
    world.held = "approval";
    await service.install({ version: "1.1.0" });
    expect(service.status()).toMatchObject({ state: "waiting", reason: "approval" });
    await advance(WAIT_POLL_MS * 3);
    expect(world.started).toEqual([]);
    world.held = "launch";
    await advance(WAIT_POLL_MS);
    expect(service.status()).toMatchObject({ state: "waiting", reason: "launch" });
    world.held = null;
    await advance(WAIT_POLL_MS);
    expect(world.started).toHaveLength(1);
    expect(service.status().state).toBe("installing");
  });

  it("goes back to ready after 15 minutes of waiting", async () => {
    const { service, world, advance } = setup();
    await full(service);
    world.held = "approval";
    await service.install({ version: "1.1.0" });
    await advance(WAIT_MAX_MS + WAIT_POLL_MS);
    expect(service.status().state).toBe("ready");
    expect(world.started).toEqual([]);
    world.held = null;
    await advance(WAIT_POLL_MS * 5);
    expect(world.started).toEqual([]);
  });

  it("a run that cannot be started is failed", async () => {
    const { service, world } = setup();
    await full(service);
    world.startFails = true;
    expect(await service.install({ version: "1.1.0" })).toMatchObject({
      ok: false,
      httpStatus: 500,
    });
    expect(service.status()).toMatchObject({ state: "failed", reason: "start" });
  });

  it("follows a run to its result: ok, rolled_back with the version, failed", async () => {
    const last = (result: UpdateResult["result"], reason: string | null): UpdateResult => ({
      at: new Date(T0 + 5_000).toISOString(),
      kind: "update",
      from: "1.0.0",
      to: "1.1.0",
      result,
      reason,
    });
    for (const [result, reason, state] of [
      ["ok", null, "current"],
      ["rolled_back", "start", "rolled_back"],
      ["failed", "return", "failed"],
    ] as const) {
      const { service, world, advance } = setup();
      await full(service);
      await service.install({ version: "1.1.0" });
      await advance(RUN_POLL_MS); // the detached process has not written its record yet
      expect(service.status().state).toBe("installing");
      world.file = { ...world.file, run: run() };
      await advance(RUN_POLL_MS);
      expect(service.status().state).toBe("installing");
      world.file = { ...world.file, run: null, last: last(result, reason) };
      await advance(RUN_POLL_MS);
      expect(service.status()).toMatchObject({
        state,
        reason,
        failedVersion: result === "rolled_back" ? "1.1.0" : null,
      });
    }
  });

  it("FB-112: a resumed run that may not stop the core is resumed once, then shown as failed", async () => {
    const { service, world, advance } = setup({}, { run: run({ blocked: "no Windows" }) });
    world.alive = false;
    service.start();
    await settle();
    expect(world.started).toEqual([expect.objectContaining({ resume: true })]);
    await advance(RUN_START_GRACE_MS + 3 * RUN_POLL_MS);
    expect(world.started).toHaveLength(1);
    expect(service.status()).toMatchObject({ state: "failed", reason: "service_unavailable" });
    await advance(10 * RUN_START_GRACE_MS);
    expect(world.started).toHaveLength(1);
  });

  it("after a start: a live run is installing, a killed one is started again, an old result shows", async () => {
    const alive = setup({}, { run: run() });
    alive.service.start();
    await settle();
    expect(alive.service.status().state).toBe("installing");
    expect(alive.world.started).toEqual([]);

    // A killed run is only resumed: never a new run with --from and --to (it would overwrite the
    // one good database copy), and not judged again before it had its grace.
    const dead = setup({}, { run: run({ kind: "rollback", from: "1.1.0", to: "1.0.0" }) });
    dead.world.alive = false;
    dead.service.start();
    await settle();
    expect(dead.world.started).toEqual([
      { kind: "rollback", from: "1.1.0", to: "1.0.0", acceptSettings: false, resume: true },
    ]);
    expect(dead.service.status().state).toBe("installing");
    await dead.advance(RUN_START_GRACE_MS - 1_000);
    expect(dead.world.started).toHaveLength(1);
    await dead.advance(RUN_POLL_MS + 1_000);
    expect(dead.world.started).toHaveLength(2);
    await dead.advance(RUN_START_GRACE_MS + RUN_POLL_MS);
    expect(dead.service.status()).toMatchObject({ state: "failed", reason: "run" });
    expect(dead.world.started).toHaveLength(2);

    const result: UpdateResult = {
      at: new Date(T0 - 1_000).toISOString(),
      kind: "update",
      from: "1.0.0",
      to: "1.1.0",
      result: "rolled_back",
      reason: "migration",
    };
    const shown = setup({}, { last: result, checkedAt: new Date(T0 - 60_000).toISOString() });
    shown.service.start();
    expect(shown.service.status()).toMatchObject({
      state: "rolled_back",
      reason: "migration",
      failedVersion: "1.1.0",
    });

    const checked = setup({}, { last: result, checkedAt: new Date(T0).toISOString() });
    checked.service.start();
    expect(checked.service.status().state).toBe("unknown");
  });

  it("FB-107: says that the device list could not be compared, only when the run says so", async () => {
    const last: UpdateResult = {
      at: new Date(T0 - 1_000).toISOString(),
      kind: "update",
      from: "1.0.0",
      to: "1.1.0",
      result: "rolled_back",
      reason: "health",
    };
    const checkedAt = new Date(T0 - 60_000).toISOString();
    const plain = setup({}, { last, checkedAt });
    plain.service.start();
    expect(plain.service.status()).not.toHaveProperty("devicesUnchecked");

    const unchecked = setup({}, { last: { ...last, devicesUnchecked: true }, checkedAt });
    unchecked.service.start();
    expect(unchecked.service.status()).toMatchObject({
      state: "rolled_back",
      devicesUnchecked: true,
    });
    // It outlives the state: a later check that answers does not make the devices checked.
    const later = setup({}, { last: { ...last, devicesUnchecked: true }, checkedAt: last.at });
    later.service.start();
    expect(later.service.status().devicesUnchecked).toBe(true);
  });

  it("does not offer a rolled-back version by itself, but shows it on request; a newer one is offered", async () => {
    const last: UpdateResult = {
      at: new Date(T0 - 1_000).toISOString(),
      kind: "update",
      from: "1.0.0",
      to: "1.1.0",
      result: "rolled_back",
      reason: "start",
    };
    const { service, world, advance } = setup(
      {},
      { last, checkedAt: new Date(T0 - 60_000).toISOString() },
    );
    service.start();
    await advance(FIRST_CHECK_MIN_MS);
    expect(world.fetched).toEqual([]);
    expect(service.status().state).toBe("rolled_back");
    world.manifest = manifest("1.2.0");
    await advance(CHECK_EVERY_MS);
    expect(service.status()).toMatchObject({ state: "ready", offer: { version: "1.2.0" } });
    world.manifest = manifest("1.1.0");
    expect((await full(service)).offer?.version).toBe("1.1.0");
  });

  it("rollback needs the previous version, the settings and data-loss consents, and the same quiet moment", async () => {
    const backup = { version: "0.9.0", path: "/b", schema: 4, at: new Date(T0).toISOString() };
    const { service, world } = setup({}, { backups: [backup] });
    expect(service.status().previous).toBeNull(); // 0.9.0 is not on disk
    expect(await service.rollback({ version: "0.9.0" })).toMatchObject({ code: "update_changed" });
    world.versions.add("0.9.0");
    world.versionSettings["0.9.0"] = "s0"; // installed is s1: going back changes the settings
    expect(service.status().previous).toEqual({
      version: "0.9.0",
      losesData: true,
      settingsChanged: true,
    });
    expect(await service.rollback({ version: "0.9.0" })).toMatchObject({
      code: "update_settings_consent",
    });
    expect(await service.rollback({ version: "0.9.0", acceptSettings: true })).toMatchObject({
      code: "update_data_loss",
    });
    world.held = "approval";
    expect(
      await service.rollback({ version: "0.9.0", acceptDataLoss: true, acceptSettings: true }),
    ).toMatchObject({ ok: true });
    expect(service.status().state).toBe("waiting");
    world.held = null;
    world.schema = 4;
    world.versionSettings["0.9.0"] = "s1";
    expect(service.status().previous).toMatchObject({ losesData: false, settingsChanged: false });
  });

  it("rollback starts the run from the running version with kind rollback and the consent", async () => {
    const { service, world } = setup(
      {},
      { backups: [{ version: "0.9.0", path: "/b", schema: 5, at: new Date(T0).toISOString() }] },
    );
    world.versions.add("0.9.0");
    world.versionSettings["0.9.0"] = "s1";
    await service.rollback({ version: "0.9.0" });
    expect(world.started).toEqual([
      { kind: "rollback", from: "1.0.0", to: "0.9.0", acceptSettings: false },
    ]);
  });

  it("after a rollback the user asked for the state is unknown and that version is not offered by itself", async () => {
    const last: UpdateResult = {
      at: new Date(T0 + 1_000).toISOString(),
      kind: "rollback",
      from: "1.1.0",
      to: "1.0.0",
      result: "ok",
      reason: null,
    };
    const { service, world, advance } = setup();
    await service.check(true);
    await settle();
    await service.install({ version: "1.1.0" });
    world.file = { ...world.file, run: null, last };
    await advance(RUN_POLL_MS);
    expect(service.status().state).toBe("unknown");
    await advance(FIRST_CHECK_MIN_MS + CHECK_EVERY_MS);
    expect(service.status().state).toBe("unknown");
    world.fetched.length = 0;
    // The scheduled check found 1.1.0 and kept quiet about it; a request shows it.
    expect(world.fetched).toEqual([]);
    expect((await full(service)).offer?.version).toBe("1.1.0");
  });

  it("a settings change without a plan text cannot be accepted", async () => {
    const { service, world } = setup();
    world.manifest = manifest("1.1.0", "s2");
    world.plan = null;
    const status = await full(service);
    expect(status.offer).toMatchObject({ settingsChanged: true, settingsPlan: null });
    expect(await service.install({ version: "1.1.0", acceptSettings: true })).toMatchObject({
      ok: false,
      code: "update_settings_consent",
      details: { reason: "no_plan" },
    });
    expect(world.started).toEqual([]);
  });

  it("settingsChanged compares with the installed fingerprint; a missing one counts as changed", async () => {
    const { service, world } = setup();
    world.bundleSettings = null;
    world.manifest = manifest("1.1.0", "s1");
    expect((await full(service)).offer?.settingsChanged).toBe(true);
    world.bundleSettings = "s1";
    expect((await full(service)).offer?.settingsChanged).toBe(false);
  });

  it("a check answers when the check is done; the download goes on and ends as an event", async () => {
    const { service, world } = setup();
    let release: () => void = () => {};
    world.holdDownload = new Promise<void>((resolve) => {
      release = resolve;
    });
    const status = await service.check(true);
    expect(status.state).toBe("downloading");
    expect(world.fetched).toEqual([]);
    expect((await service.check(true)).state).toBe("downloading");
    release();
    await settle();
    expect(service.status().state).toBe("ready");
  });

  it("stop clears every timer", () => {
    const { service, world } = setup();
    service.start();
    service.stop();
    expect(world.timers.every((t) => !t.on)).toBe(true);
  });
});

describe("UpdateService: installing by itself (FB-108)", () => {
  /** When the watch installs a version that was ready all along on a free hub. */
  const DUE = AUTO_LOOK_MS + AUTO_QUIET_MS;

  async function ready(
    over: Partial<ReturnType<typeof setup>["world"]> = {},
    file: Partial<UpdateFile> = {},
    autoInstall = true,
  ) {
    const made = setup({ config: { auto: false, source: "src", autoInstall } }, file);
    Object.assign(made.world, over);
    await full(made.service);
    return made;
  }

  const result = (over: Partial<UpdateResult>): UpdateResult => ({
    at: new Date(T0 - 1000).toISOString(),
    kind: "update",
    from: "1.0.0",
    to: "1.1.0",
    result: "ok",
    reason: null,
    ...over,
  });

  it("installs after ten free minutes, as the click does", async () => {
    const { service, world, advance } = await ready();
    expect(service.status()).toMatchObject({ state: "ready", autoInstall: true });
    await advance(DUE - 1);
    expect(world.started).toHaveLength(0);
    await advance(1);
    expect(world.started).toEqual([
      { kind: "update", from: "1.0.0", to: "1.1.0", acceptSettings: false },
    ]);
    expect(service.status().state).toBe("installing");
  });

  it("is off by default: nothing is watched", async () => {
    const { world, advance } = await ready({}, {}, false);
    await advance(3 * DUE);
    expect(world.looks).toBe(0);
    expect(world.started).toHaveLength(0);
  });

  it("any use breaks the ten minutes", async () => {
    const { world, advance } = await ready();
    await advance(DUE - 2 * AUTO_LOOK_MS);
    world.busy = "work";
    await advance(AUTO_LOOK_MS);
    world.busy = null;
    await advance(AUTO_QUIET_MS);
    expect(world.started).toHaveLength(0);
    await advance(AUTO_LOOK_MS);
    expect(world.started).toHaveLength(1);
  });

  it("starts the ten minutes again after the computer slept", async () => {
    const { world, advance } = await ready();
    await advance(5 * AUTO_LOOK_MS);
    // The clock jumps; the timer that was due fires once the computer is awake.
    world.now += AUTO_GAP_MS + 60_000;
    await advance(AUTO_QUIET_MS - AUTO_LOOK_MS);
    expect(world.started).toHaveLength(0);
    await advance(2 * AUTO_LOOK_MS);
    expect(world.started).toHaveLength(1);
  });

  it("never installs a version that changes settings", async () => {
    const { service, world, advance } = await ready({ bundleSettings: "older" });
    await advance(3 * DUE);
    expect(world.looks).toBe(0);
    expect(world.started).toHaveLength(0);
    expect(service.status().autoBlocked).toBeUndefined();
  });

  it.each([
    ["failed", result({ result: "failed", reason: "health" })],
    ["was rolled back", result({ result: "rolled_back", reason: "start" })],
    ["was returned from", result({ kind: "rollback", from: "1.1.0", to: "1.0.0" })],
  ])("never installs a version whose last run %s; a click still does", async (_, last) => {
    const { service, world, advance } = await ready({}, { last });
    expect(service.status()).toMatchObject({ state: "ready", autoBlocked: true });
    await advance(3 * DUE);
    expect(world.started).toHaveLength(0);
    expect((await service.install({ version: "1.1.0" })).ok).toBe(true);
    expect(world.started).toHaveLength(1);
  });

  it("installs a newer version than the one that failed", async () => {
    const { world, advance } = await ready({}, { last: result({ to: "1.0.5", result: "failed" }) });
    await advance(DUE);
    expect(world.started).toHaveLength(1);
  });

  it("tries a version only once: a start that fails is not repeated", async () => {
    const { service, world, advance } = await ready({ startFails: true });
    await advance(DUE);
    expect(service.status()).toMatchObject({ state: "failed", reason: "start" });
    world.startFails = false;
    await full(service);
    expect(service.status()).toMatchObject({ state: "ready", autoBlocked: true });
    await advance(3 * DUE);
    expect(world.started).toHaveLength(0);
  });

  it("applies the switch at once, in both directions, and writes it", async () => {
    const { service, world, advance } = await ready({}, {}, false);
    expect(service.configure(true)).toMatchObject({ ok: true, status: { autoInstall: true } });
    expect(world.published.at(-1)).toMatchObject({ autoInstall: true });
    await advance(DUE - AUTO_LOOK_MS);
    expect(service.configure(false)).toMatchObject({ ok: true });
    await advance(3 * DUE);
    expect(world.started).toHaveLength(0);
    // On again: the ten minutes start over.
    service.configure(true);
    await advance(DUE - 1);
    expect(world.started).toHaveLength(0);
    await advance(1);
    expect(world.started).toHaveLength(1);
    expect(world.saved).toEqual([true, false, true]);
  });

  it("keeps the switch as it was when the file cannot be written; a checkout has none", async () => {
    const { service } = await ready({ saveFails: true }, {}, false);
    expect(service.configure(true)).toMatchObject({ ok: false, httpStatus: 500 });
    expect(service.status().autoInstall).toBe(false);
    const checkout = setup({ enabled: false }).service;
    expect(checkout.configure(true)).toMatchObject({ ok: false, httpStatus: 422 });
    expect(checkout.status().autoInstall).toBeUndefined();
  });

  it("held in the last moment: keeps watching, never waits to start later", async () => {
    const { service, world, advance } = await ready({ held: "launch" });
    await advance(DUE);
    expect(service.status().state).toBe("ready");
    world.held = null;
    // The launch is over: nothing starts until ten more free minutes have passed.
    await advance(WAIT_POLL_MS * 2);
    expect(world.started).toHaveLength(0);
    await advance(AUTO_QUIET_MS);
    expect(world.started).toHaveLength(0);
    await advance(AUTO_LOOK_MS);
    expect(world.started).toHaveLength(1);
  });

  it("does not wait for another computer's request, as a click does", async () => {
    const { world, advance } = await ready({ heldAway: "approval" });
    await advance(DUE);
    expect(world.started).toHaveLength(1);
  });

  const unavailable = result({ result: "failed", reason: "service_unavailable" });

  it("FB-112: a failure of the computer does not block the version for good", async () => {
    const { world, advance } = await ready({}, { last: unavailable });
    await advance(DUE);
    expect(world.started).toHaveLength(1);
  });

  it("FB-112: and is tried again only after a pause, not in a loop", async () => {
    const { service, world, advance } = await ready({}, {});
    await advance(DUE);
    expect(world.started).toHaveLength(1);
    // The run ends having stopped nothing; the next check offers the version again.
    world.file = { ...world.file, last: { ...unavailable, at: new Date(world.now).toISOString() } };
    await advance(RUN_START_GRACE_MS + RUN_POLL_MS);
    await full(service);
    await advance(3 * DUE);
    expect(world.started).toHaveLength(1);
    expect(service.status()).toMatchObject({ state: "ready", autoBlocked: true });
    await advance(AUTO_RETRY_MS);
    await full(service);
    await advance(DUE);
    expect(world.started).toHaveLength(2);
  });

  it("starts nothing by itself over a run that was left behind", async () => {
    const { world, advance } = await ready({}, { run: run() });
    await advance(3 * DUE);
    expect(world.started).toHaveLength(0);
  });

  it("stop ends the watch", async () => {
    const { service, world, advance } = await ready();
    service.stop();
    await advance(3 * DUE);
    expect(world.looks).toBe(0);
  });

  it("tells which update brought the running version", () => {
    const at = new Date(T0 - 1000).toISOString();
    const status = (last: UpdateResult) => setup({}, { last }).service.status();
    expect(status(result({ from: "0.9.0", to: "1.0.0" })).lastInstalled).toEqual({
      from: "0.9.0",
      to: "1.0.0",
      at,
    });
    expect(status(result({ to: "1.0.0", result: "failed" })).lastInstalled).toBeUndefined();
    expect(status(result({ kind: "rollback", to: "1.0.0" })).lastInstalled).toBeUndefined();
    expect(status(result({ to: "1.1.0" })).lastInstalled).toBeUndefined();
  });
});
