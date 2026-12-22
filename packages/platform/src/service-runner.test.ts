import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRunnerArgs, runnerEnv } from "./service-runner.ts";
import { tempDir } from "./service-test-support.ts";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "service-runner.ts");

function runRunner(args: string[]): Promise<number | null> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [RUNNER, ...args], { stdio: "ignore" });
    child.once("exit", (code) => done(code));
  });
}

describe("service runner", () => {
  it("parses its arguments and refuses a missing command", () => {
    const parsed = parseRunnerArgs([
      "--home",
      "/h",
      "--offset",
      "4",
      "--out",
      "/o",
      "--err",
      "/e",
      "--",
      "node",
      "core.js",
    ]);
    expect(parsed).toMatchObject({
      home: "/h",
      offset: 4,
      command: ["node", "core.js"],
      retryMs: 10_000,
    });
    expect(parseRunnerArgs(["--out", "/o", "--err", "/e"])).toBe("no command after --");
    expect(parseRunnerArgs(["--bogus", "1", "--", "x"])).toBe("unknown option --bogus");
  });

  it("sets the home, the offset and a PATH led by the binary's folder (key matched case-insensitively)", () => {
    const options = parseRunnerArgs([
      "--home",
      "/h",
      "--offset",
      "9",
      "--path-bin",
      "/b/bin/claude",
      "--out",
      "/o",
      "--err",
      "/e",
      "--",
      "n",
    ]);
    if (typeof options === "string") throw new Error(options);
    const env = runnerEnv({ Path: "/usr/bin", X: "1" }, options);
    expect(env.AGENT_HUB_HOME).toBe("/h");
    expect(env.AGENT_HUB_PORT_OFFSET).toBe("9");
    expect(env.Path).toBe(`/b/bin${process.platform === "win32" ? ";" : ":"}/usr/bin`);
    expect(env.PATH).toBeUndefined();
  });

  it("starts the core again after exit 1, ends with 0 after exit 0, and logs the output", async () => {
    const dir = tempDir();
    const script = join(dir, "core.js");
    const counter = join(dir, "runs");
    writeFileSync(
      script,
      `const fs = require("node:fs");
const n = fs.existsSync(${JSON.stringify(counter)}) ? Number(fs.readFileSync(${JSON.stringify(counter)}, "utf8")) : 0;
fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1));
console.log("out " + (n + 1) + " " + process.env.AGENT_HUB_HOME);
console.error("err " + (n + 1));
process.exit(n === 0 ? 1 : 0);
`,
    );
    const taskFile = join(dir, "task.xml");
    writeFileSync(taskFile, "x");
    const out = join(dir, "logs", "service.out.log");
    const err = join(dir, "logs", "service.err.log");
    const code = await runRunner([
      "--home",
      dir,
      "--offset",
      "0",
      "--out",
      out,
      "--err",
      err,
      "--while",
      taskFile,
      "--retry-ms",
      "50",
      "--",
      process.execPath,
      script,
    ]);
    expect(code).toBe(0);
    expect(readFileSync(counter, "utf8")).toBe("2");
    expect(readFileSync(out, "utf8")).toBe(`out 1 ${dir}\nout 2 ${dir}\n`);
    expect(readFileSync(err, "utf8")).toMatch(
      /^err 1\n\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z service-runner: the core ended \(1\); next start in 50 ms\nerr 2\n$/,
    );
  });

  it("does not start again once the task file is gone", async () => {
    const dir = tempDir();
    const script = join(dir, "core.js");
    writeFileSync(script, "process.exit(3)");
    const code = await runRunner([
      "--out",
      join(dir, "o"),
      "--err",
      join(dir, "e"),
      "--while",
      join(dir, "missing.xml"),
      "--retry-ms",
      "50",
      "--",
      process.execPath,
      script,
    ]);
    expect(code).toBe(0);
    expect(existsSync(join(dir, "o"))).toBe(false);
  });

  it("SIGTERM goes on to the core and ends the runner without a restart", async () => {
    const dir = tempDir();
    const script = join(dir, "core.js");
    const marker = join(dir, "term");
    writeFileSync(
      script,
      `const fs = require("node:fs");
process.on("SIGTERM", () => { fs.writeFileSync(${JSON.stringify(marker)}, "t"); process.exit(1); });
fs.writeFileSync(${JSON.stringify(join(dir, "up"))}, "1");
setInterval(() => {}, 1000);`,
    );
    const child = spawn(
      process.execPath,
      [
        RUNNER,
        "--out",
        join(dir, "o"),
        "--err",
        join(dir, "e"),
        "--retry-ms",
        "50",
        "--",
        process.execPath,
        script,
      ],
      { stdio: "ignore" },
    );
    const exited = new Promise<number | null>((done) => child.once("exit", (c) => done(c)));
    for (let i = 0; i < 100 && !existsSync(join(dir, "up")); i += 1) {
      await new Promise((r) => setTimeout(r, 50));
    }
    child.kill("SIGTERM");
    expect(await exited).toBe(0);
    expect(readFileSync(marker, "utf8")).toBe("t");
  });
});
