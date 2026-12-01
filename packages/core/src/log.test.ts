import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger, logFileName } from "./log.ts";

describe("JSON-line logger", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-hub-log-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("switches file at UTC midnight", () => {
    let now = Date.parse("2026-12-01T23:59:59.900Z");
    const log = createLogger({ dir, now: () => now });
    log.info("before_midnight", { n: 1 });
    now = Date.parse("2026-12-02T00:00:00.100Z");
    log.warn("after_midnight", { state: "idle" });

    expect(readdirSync(dir).sort()).toEqual(["core-2026-12-01.jsonl", "core-2026-12-02.jsonl"]);
    const first = JSON.parse(readFileSync(join(dir, "core-2026-12-01.jsonl"), "utf8"));
    expect(first).toEqual({
      at: "2026-12-01T23:59:59.900Z",
      level: "info",
      event: "before_midnight",
      n: 1,
    });
    const second = JSON.parse(readFileSync(join(dir, "core-2026-12-02.jsonl"), "utf8"));
    expect(second).toMatchObject({ level: "warn", event: "after_midnight", state: "idle" });
  });

  it("names files by the UTC date", () => {
    expect(logFileName(Date.parse("2026-01-05T12:00:00Z"))).toBe("core-2026-01-05.jsonl");
  });

  it("sends warnings and errors to stderr when there is no logs dir", () => {
    const lines: string[] = [];
    const log = createLogger({ dir: null, stderr: (line) => lines.push(line) });
    log.info("quiet");
    log.error("loud", { code: "x" });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ level: "error", event: "loud", code: "x" });
  });

  it("writes stderr-only lines without touching the logs dir", () => {
    const lines: string[] = [];
    const log = createLogger({ dir, stderr: (line) => lines.push(line) });
    log.stderrOnly("warn", "another_core_running", { pid: 1 });
    expect(lines).toHaveLength(1);
    expect(readdirSync(dir)).toEqual([]);
  });
});
