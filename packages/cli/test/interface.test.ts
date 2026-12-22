import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { interfaceChecks } from "../src/doctor/checks.ts";
import { interfaceGuards } from "../src/install/context.ts";
import { run } from "../src/main.ts";
import { createTempHome, fakeIo, type TempHome, testContext } from "./install-support.ts";

describe("agent-hub interface", () => {
  let t: TempHome;
  let config: string;
  let ui: string;
  beforeEach(() => {
    t = createTempHome();
    config = join(t.stateDir, "config.json");
    ui = join(t.home, "my ui", "dist");
    mkdirSync(ui, { recursive: true });
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(join(ui, "index.html"), "<!doctype html>");
  });
  afterEach(() => t.cleanup());

  async function cli(...args: string[]) {
    const io = fakeIo();
    const status = await run(["interface", ...args], io.io, testContext(t, 0));
    return { status, out: io.out.join(""), err: io.err.join("") };
  }
  const saved = () => JSON.parse(readFileSync(config, "utf8")) as Record<string, unknown>;

  it("show, and no argument, tell the state, the address and the way back", async () => {
    for (const args of [[], ["show"]]) {
      const { status, out } = await cli(...args);
      expect(status).toBe(0);
      expect(out).toContain("none (the standard interface)");
      expect(out).toContain("http://localhost:47800/own/");
      expect(out).toContain("http://localhost:47800/?ui=standard");
    }
    expect(existsSync(config)).toBe(false);
  });

  it("set writes only interfaceDir, warns and prints the restart command", async () => {
    writeFileSync(config, '{"apiPort":48000,"remoteOrigin":"https://desk.ts.net","x":[1]}\n');
    const { status, out } = await cli("set", ui);
    expect(status).toBe(0);
    expect(saved()).toEqual({
      apiPort: 48000,
      remoteOrigin: "https://desk.ts.net",
      x: [1],
      interfaceDir: ui,
    });
    expect(out).toContain("acts in the hub with your rights");
    expect(out).toContain("launchctl kickstart -k");
    expect(out).toContain("http://localhost:48000/?ui=standard");
    const shown = (await cli("show")).out;
    expect(shown).toContain(ui);
    expect(shown).toContain("State:   usable");
    expect(shown).toContain("https://desk.ts.net/own/");
  });

  it("set takes a relative path and ~ and stores the absolute one", async () => {
    expect((await cli("set", relative(process.cwd(), ui))).status).toBe(0);
    expect(saved().interfaceDir).toBe(resolve(ui));
    expect((await cli("reset")).status).toBe(0);
    // `~` is the home of the context; the test's temp home is the hub's home too.
    expect((await cli("set", "~/my ui/dist")).status).toBe(0);
    expect(saved().interfaceDir).toBe(ui);
  });

  it("set refuses with what to do and changes nothing", async () => {
    writeFileSync(config, '{"apiPort":47800}\n');
    writeFileSync(join(t.home, "index.html"), "x");
    writeFileSync(join(t.stateDir, "index.html"), "x");
    const source = join(t.home, "src");
    mkdirSync(source);
    writeFileSync(join(source, "index.html"), "x");
    writeFileSync(join(source, "package.json"), "{}");
    const empty = join(t.home, "empty");
    mkdirSync(empty);
    for (const [dir, why] of [
      [join(t.home, "none"), "does not exist"],
      [empty, "no readable index.html"],
      [t.home, "home folder"],
      [t.stateDir, "hub's own state"],
      [source, "give the built folder"],
    ] as const) {
      const { status, err } = await cli("set", dir);
      expect(status, dir).toBe(1);
      expect(err, dir).toContain(why);
      expect(err, dir).toContain("Nothing was changed");
      expect(readFileSync(config, "utf8"), dir).toBe('{"apiPort":47800}\n');
    }
    for (const args of [
      ["set"],
      ["set", ui, "more"],
      ["create"],
      ["create", ui, "more"],
      ["reset", "x"],
    ]) {
      expect((await cli(...args)).status, args.join(" ")).toBe(2);
    }
  });

  /** A checkout whose kit is a few files, so the test needs no build. */
  function kitContext() {
    const root = join(t.home, "checkout");
    const kit = join(root, "packages", "client", "dist", "kit");
    mkdirSync(join(kit, "site"), { recursive: true });
    writeFileSync(join(kit, "site", "index.html"), "<!doctype html>");
    writeFileSync(join(kit, "README.md"), "guide");
    return testContext(t, 0, {
      layout: {
        kind: "checkout",
        root,
        packagesDir: join(root, "packages"),
        version: null,
      },
    });
  }
  async function create(dir: string, ctx = kitContext()) {
    const io = fakeIo();
    const status = await run(["interface", "create", dir], io.io, ctx);
    return { status, out: io.out.join(""), err: io.err.join("") };
  }

  it("create copies the kit into a new or empty folder, and set takes its site", async () => {
    mkdirSync(join(t.home, "empty"));
    for (const name of ["empty", "new/deeper"]) {
      const dir = join(t.home, name);
      const { status, out } = await create(dir);
      expect(status, name).toBe(0);
      expect(out).toContain(`agent-hub interface set "${join(dir, "site")}"`);
      expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("guide");
      expect((await cli("set", join(dir, "site"))).status, name).toBe(0);
    }
    // It writes no setting of its own.
    expect((await create(join(t.home, "third"))).status).toBe(0);
    expect(saved().interfaceDir).toBe(join(t.home, "new/deeper", "site"));
  });

  it("create refuses what is taken or forbidden and writes nothing", async () => {
    const ctx = kitContext();
    const taken = join(t.home, "taken");
    mkdirSync(taken);
    writeFileSync(join(taken, "README.md"), "mine");
    for (const [dir, why] of [
      [taken, "not empty"],
      [join(taken, "README.md"), "not a folder"],
      [t.home, "home folder"],
      [join(t.stateDir, "kit"), "hub's own state"],
      [join(t.home, "checkout", ".."), "home folder"],
    ] as const) {
      const { status, err } = await create(dir, ctx);
      expect(status, dir).toBe(1);
      expect(err, dir).toContain(why);
      expect(err, dir).toContain("Nothing was written");
    }
    expect(readFileSync(join(taken, "README.md"), "utf8")).toBe("mine");
    expect(existsSync(join(taken, "site"))).toBe(false);
    expect(existsSync(join(t.stateDir, "kit"))).toBe(false);
  });

  it("create says so when the install has no kit", async () => {
    const ctx = kitContext();
    rmSync(join(t.home, "checkout", "packages"), { recursive: true });
    const { status, err } = await create(join(t.home, "new"), ctx);
    expect(status).toBe(1);
    expect(err).toContain("npm run build");
    expect(existsSync(join(t.home, "new"))).toBe(false);
  });

  it("reset removes only the key, and says so when there is none", async () => {
    writeFileSync(config, JSON.stringify({ apiPort: 47800, interfaceDir: ui }));
    const { status, out } = await cli("reset");
    expect(status).toBe(0);
    expect(saved()).toEqual({ apiPort: 47800 });
    expect(out).toContain("launchctl kickstart -k");
    expect((await cli("reset")).out).toContain("nothing was changed");
  });

  it("show reports a broken folder and a wrong value; an unreadable config stays as it is", async () => {
    writeFileSync(config, JSON.stringify({ interfaceDir: join(t.home, "gone") }));
    expect((await cli("show")).out).toContain("not usable: the folder does not exist");
    // A Windows path on this system (and a relative one on Windows) means none.
    const foreign = process.platform === "win32" ? "ui\\dist" : "C:\\ui\\dist";
    writeFileSync(config, JSON.stringify({ interfaceDir: foreign }));
    expect((await cli("show")).out).toContain("not usable: the path is not absolute");
    writeFileSync(config, "not json");
    const { status, err } = await cli("set", ui);
    expect(status).toBe(1);
    expect(err).toContain("not valid JSON");
    // Not "no interfaceDir is set": nobody knows, and the core will not start with this file.
    const reset = await cli("reset");
    expect(reset.status).toBe(1);
    expect(reset.err).toContain("not valid JSON");
    expect(readFileSync(config, "utf8")).toBe("not json");
  });

  it("doctor has the check only when the key is set, with no path in it", () => {
    const ctx = testContext(t, 0);
    const check = (raw: unknown) => interfaceChecks(raw, interfaceGuards(ctx), ctx.env);
    expect(check(undefined)).toEqual([]);
    expect(check(null)).toEqual([]);
    expect(check(ui)).toMatchObject([{ id: "interface.folder", status: "pass" }]);
    for (const raw of [join(t.home, "gone"), "relative", 7]) {
      const [result] = check(raw);
      expect(result?.status, String(raw)).toBe("warn");
      expect(result?.details.join(" ")).not.toContain(t.home);
    }
  });
});
