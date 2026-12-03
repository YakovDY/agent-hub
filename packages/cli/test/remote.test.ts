import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/main.ts";
import { createTempHome, fakeIo, type TempHome, testContext } from "./install-support.ts";

describe("agent-hub remote set-origin", () => {
  let t: TempHome;
  let config: string;
  beforeEach(() => {
    t = createTempHome();
    config = join(t.stateDir, "config.json");
  });
  afterEach(() => t.cleanup());

  function setOrigin(...args: string[]) {
    const io = fakeIo();
    const ctx = testContext(t, 0);
    return run(["remote", "set-origin", ...args], io.io, ctx).then((status) => ({ status, io }));
  }

  it("refuses http, paths, queries, IP literals, localhost and non-URLs, changing nothing", async () => {
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(config, '{"apiPort":47800}\n');
    for (const bad of [
      "http://desk.ts.net",
      "https://desk.ts.net/",
      "https://desk.ts.net/path",
      "https://desk.ts.net?x=1",
      "https://user@desk.ts.net",
      "https://127.0.0.1",
      "https://[::1]",
      "https://localhost",
      "desk.ts.net",
    ]) {
      const { status, io } = await setOrigin(bad);
      expect(status, bad).toBe(2);
      expect(io.err.join(""), bad).toContain("must");
      expect(readFileSync(config, "utf8"), bad).toBe('{"apiPort":47800}\n');
    }
    expect((await setOrigin()).status).toBe(2);
    expect((await setOrigin("https://desk.ts.net", "extra")).status).toBe(2);
  });

  it("writes only remoteOrigin, keeps the other keys and prints the restart command", async () => {
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(
      config,
      '{"apiPort":47800,"allowedHosts":["a.example"],"swttch":{"enabled":false}}\n',
    );
    const { status, io } = await setOrigin("https://desk.e2e-tailnet.ts.net");
    expect(status).toBe(0);
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
      apiPort: 47800,
      allowedHosts: ["a.example"],
      swttch: { enabled: false },
      remoteOrigin: "https://desk.e2e-tailnet.ts.net",
    });
    expect(io.out.join("")).toContain("launchctl kickstart -k");
    // A second run with the same value changes nothing and still succeeds.
    expect((await setOrigin("https://desk.e2e-tailnet.ts.net")).status).toBe(0);
    // A new value replaces it.
    expect((await setOrigin("https://other.ts.net")).status).toBe(0);
    expect(JSON.parse(readFileSync(config, "utf8")).remoteOrigin).toBe("https://other.ts.net");
  });

  it("creates config.json (mode 0600) when absent and refuses an unusable one", async () => {
    expect((await setOrigin("https://desk.ts.net")).status).toBe(0);
    expect(existsSync(config)).toBe(true);
    expect(statSync(config).mode & 0o777).toBe(0o600);
    writeFileSync(config, "not json");
    const { status, io } = await setOrigin("https://desk.ts.net");
    expect(status).toBe(1);
    expect(io.err.join("")).toContain("not valid JSON");
    expect(readFileSync(config, "utf8")).toBe("not json");
  });
});
