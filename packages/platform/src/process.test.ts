import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  createProcessTable,
  type HelperProcess,
  parseProcStat,
  parsePs,
  parseWinRows,
  WIN_END_MARKER,
  WIN_ERR_MARKER,
} from "./process.ts";

// Trimmed real macOS `ps -A -o pid=,ppid=,time=,etime=` output.
const PS_SAMPLE = `    1     0   7:42.72 10:10:51
  335     1   2:39.61 1-10:10:30
  338     1   0:09.55    10:30
garbage line
`;

describe("darwin", () => {
  it("parses a recorded ps sample", async () => {
    const table = createProcessTable({
      platform: "darwin",
      runPs: async () => ({ ok: true, stdout: PS_SAMPLE }),
    });
    const result = await table.snapshot();
    expect(result).toEqual({ ok: true, rows: parsePs(PS_SAMPLE) });
    expect(result.ok && result.rows).toEqual([
      { pid: 1, ppid: 0, cpuMs: 462_720, elapsedMs: 36_651_000 },
      { pid: 335, ppid: 1, cpuMs: 159_610, elapsedMs: 123_030_000 },
      { pid: 338, ppid: 1, cpuMs: 9550, elapsedMs: 630_000 },
    ]);
  });

  it("passes a ps failure through and never throws", async () => {
    const failing = createProcessTable({
      platform: "darwin",
      runPs: async () => ({ ok: false, code: "timeout" }),
    });
    expect(await failing.snapshot()).toEqual({ ok: false, code: "timeout" });
    const throwing = createProcessTable({
      platform: "darwin",
      runPs: async () => {
        throw Object.assign(new Error("x"), { code: "EBOOM" });
      },
    });
    expect(await throwing.snapshot()).toEqual({ ok: false, code: "EBOOM" });
  });
});

const stat = (
  pid: number,
  comm: string,
  ppid: number,
  utime: number,
  stime: number,
  start: number,
) =>
  `${pid} (${comm}) S ${ppid} 1 1 0 -1 4194560 100 0 0 0 ${utime} ${stime} 0 0 20 0 1 0 ${start} 1000 100 18446744073709551615`;

describe("linux", () => {
  it("parseProcStat handles spaces and ')' in comm", () => {
    expect(parseProcStat(stat(42, "a b) c", 7, 150, 50, 1000), 100, 20_000)).toEqual({
      pid: 42,
      ppid: 7,
      cpuMs: 2000,
      elapsedMs: 10_000,
    });
    expect(parseProcStat("garbage", 100, 0)).toBeNull();
    expect(parseProcStat(stat(1, "x", 0, 0, 0, 999_999), 100, 1000)?.elapsedMs).toBe(0);
  });

  it("reads a fake /proc, skipping vanished pids", async () => {
    const files: Record<string, string> = {
      "/proc/uptime": "200.50 400.00\n",
      "/proc/10/stat": stat(10, "bash", 1, 100, 100, 5000),
      "/proc/11/stat": stat(11, "we ird)", 10, 10, 5, 19_000),
    };
    const table = createProcessTable({
      platform: "linux",
      clockTicks: async () => 100,
      readDir: async () => ["10", "11", "12", "self", "cpuinfo"],
      readText: async (p) => {
        const text = files[p];
        if (text === undefined) throw Object.assign(new Error("gone"), { code: "ENOENT" });
        return text;
      },
    });
    const result = await table.snapshot();
    expect(result.ok && result.rows.sort((a, b) => a.pid - b.pid)).toEqual([
      { pid: 10, ppid: 1, cpuMs: 2000, elapsedMs: 150_500 },
      { pid: 11, ppid: 10, cpuMs: 150, elapsedMs: 10_500 },
    ]);
  });

  it("a pid hidden from us (EACCES, hidepid) is skipped, not a failure", async () => {
    const table = createProcessTable({
      platform: "linux",
      clockTicks: async () => 100,
      readDir: async () => ["1", "11"],
      readText: async (p) => {
        if (p === "/proc/uptime") return "100.00 50.00";
        if (p === "/proc/11/stat") throw Object.assign(new Error("a"), { code: "EACCES" });
        return "1 (init) S 0 1 1 0 -1 0 0 0 0 0 100 50 0 0 20 0 1 0 100 0 0";
      },
    });
    const result = await table.snapshot();
    expect(result.ok && result.rows.map((r) => r.pid)).toEqual([1]);
  });

  it("a non-ENOENT read error (EMFILE) fails the snapshot", async () => {
    const table = createProcessTable({
      platform: "linux",
      clockTicks: async () => 100,
      readDir: async () => ["10", "11"],
      readText: async (p) => {
        if (p === "/proc/uptime") return "100 100";
        if (p === "/proc/11/stat") throw Object.assign(new Error("m"), { code: "EMFILE" });
        return stat(10, "bash", 1, 1, 1, 1);
      },
    });
    expect(await table.snapshot()).toEqual({ ok: false, code: "EMFILE" });
  });

  it("unreadable /proc resolves a failure", async () => {
    const table = createProcessTable({
      platform: "linux",
      clockTicks: async () => 100,
      readText: async () => {
        throw Object.assign(new Error("no"), { code: "ENOENT" });
      },
      readDir: async () => [],
    });
    expect(await table.snapshot()).toEqual({ ok: false, code: "ENOENT" });
  });
});

class FakeHelper extends EventEmitter {
  requests = 0;
  killed = false;
  stdinHandlers: ((error: unknown) => void)[] = [];
  stdoutHandlers: ((chunk: string) => void)[] = [];
  stdout = { on: (_e: "data", fn: (chunk: string) => void) => void this.stdoutHandlers.push(fn) };
  stdin = {
    on: (_e: "error", fn: (error: unknown) => void) => void this.stdinHandlers.push(fn),
    write: (_: string) => {
      this.requests++;
      this.onRequest?.(this);
    },
  };
  onRequest?: (h: FakeHelper) => void;
  say(text: string) {
    for (const fn of this.stdoutHandlers) fn(text);
  }
  kill() {
    this.killed = true;
  }
}

const asHelper = (h: FakeHelper) => h as unknown as HelperProcess;

describe("win32", () => {
  it("parseWinRows maps -1 to null elapsed", () => {
    expect(parseWinRows(["4 0 100 -1", "bad", "8 4 5 1000"])).toEqual([
      { pid: 4, ppid: 0, cpuMs: 100, elapsedMs: null },
      { pid: 8, ppid: 4, cpuMs: 5, elapsedMs: 1000 },
    ]);
  });

  it("starts once lazily, reuses the helper, handles chunked CRLF output", async () => {
    const helpers: FakeHelper[] = [];
    const table = createProcessTable({
      platform: "win32",
      spawnHelper: () => {
        const h = new FakeHelper();
        h.onRequest = (x) => {
          x.say("4 0 100 -1\r\n8 4");
          x.say(` 5 1000\r\n${WIN_END_MARKER}\r\n`);
        };
        helpers.push(h);
        return asHelper(h);
      },
    });
    expect(helpers).toHaveLength(0);
    const [a, b] = await Promise.all([table.snapshot(), table.snapshot()]);
    expect(a).toEqual({
      ok: true,
      rows: [
        { pid: 4, ppid: 0, cpuMs: 100, elapsedMs: null },
        { pid: 8, ppid: 4, cpuMs: 5, elapsedMs: 1000 },
      ],
    });
    expect(b).toEqual(a);
    expect(helpers).toHaveLength(1);
    expect(helpers[0]?.requests).toBe(2);
    table.close();
    expect(helpers[0]?.killed).toBe(true);
    expect(await table.snapshot()).toEqual({ ok: false, code: "closed" });
  });

  it("error marker -> query_failed", async () => {
    const table = createProcessTable({
      platform: "win32",
      spawnHelper: () => {
        const h = new FakeHelper();
        h.onRequest = (x) => x.say(`${WIN_ERR_MARKER}\n`);
        return asHelper(h);
      },
    });
    expect(await table.snapshot()).toEqual({ ok: false, code: "query_failed" });
    table.close();
  });

  it("a hung helper times out, is killed, and the next call restarts", async () => {
    const helpers: FakeHelper[] = [];
    const table = createProcessTable({
      platform: "win32",
      timeoutMs: 30,
      spawnHelper: () => {
        const h = new FakeHelper();
        if (helpers.length > 0) h.onRequest = (x) => x.say(`1 0 1 1\n${WIN_END_MARKER}\n`);
        helpers.push(h);
        return asHelper(h);
      },
    });
    expect(await table.snapshot()).toEqual({ ok: false, code: "timeout" });
    expect(helpers[0]?.killed).toBe(true);
    const next = await table.snapshot();
    expect(next.ok).toBe(true);
    expect(helpers).toHaveLength(2);
    table.close();
  });

  it("an exiting helper fails the pending call and restarts next time", async () => {
    const helpers: FakeHelper[] = [];
    const table = createProcessTable({
      platform: "win32",
      spawnHelper: () => {
        const h = new FakeHelper();
        h.onRequest =
          helpers.length === 0 ? (x) => x.emit("exit", 1) : (x) => x.say(`${WIN_END_MARKER}\n`);
        helpers.push(h);
        return asHelper(h);
      },
    });
    expect(await table.snapshot()).toEqual({ ok: false, code: "exit_1" });
    expect(await table.snapshot()).toEqual({ ok: true, rows: [] });
    expect(helpers).toHaveLength(2);
    table.close();
  });

  it("a stdin error (EPIPE) resolves a failure instead of throwing", async () => {
    const table = createProcessTable({
      platform: "win32",
      spawnHelper: () => {
        const h = new FakeHelper();
        h.onRequest = (x) => {
          for (const fn of x.stdinHandlers) fn(Object.assign(new Error("x"), { code: "EPIPE" }));
        };
        return asHelper(h);
      },
    });
    expect(await table.snapshot()).toEqual({ ok: false, code: "EPIPE" });
    table.close();
  });

  it("a spawn error event or a throwing spawn resolves a failure", async () => {
    const evented = createProcessTable({
      platform: "win32",
      spawnHelper: () => {
        const h = new FakeHelper();
        h.onRequest = (x) => x.emit("error", Object.assign(new Error("x"), { code: "ENOENT" }));
        return asHelper(h);
      },
    });
    expect(await evented.snapshot()).toEqual({ ok: false, code: "ENOENT" });
    const throwing = createProcessTable({
      platform: "win32",
      spawnHelper: () => {
        throw Object.assign(new Error("x"), { code: "EACCES" });
      },
    });
    expect(await throwing.snapshot()).toEqual({ ok: false, code: "EACCES" });
  });
});

describe("live", () => {
  it("lists this process with its real parent", async () => {
    const table = createProcessTable();
    try {
      const result = await table.snapshot();
      expect(result.ok).toBe(true);
      const row = result.ok ? result.rows.find((r) => r.pid === process.pid) : undefined;
      expect(row?.ppid).toBe(process.ppid);
    } finally {
      table.close();
    }
  }, 30_000);

  it.skipIf(process.env.AGENT_HUB_PROCESS_COST !== "1")(
    "cost: wall ms per snapshot (and the helper's CPU on win32)",
    async () => {
      const table = createProcessTable();
      const n = Number(process.env.AGENT_HUB_PROCESS_COUNT ?? 20);
      try {
        // The helper is this process's child: its CPU before and after the run is its cost.
        const helperCpu = (r: Awaited<ReturnType<typeof table.snapshot>>) =>
          r.ok ? r.rows.find((row) => row.ppid === process.pid)?.cpuMs : undefined;
        const first = await table.snapshot();
        const started = performance.now();
        let last: Awaited<ReturnType<typeof table.snapshot>> = { ok: false, code: "none" };
        for (let i = 0; i < n; i++) last = await table.snapshot();
        const perMs = (performance.now() - started) / n;
        const before = helperCpu(first);
        const after = helperCpu(last);
        const helper =
          process.platform === "win32" && before !== undefined && after !== undefined
            ? `${((after - before) / n).toFixed(1)} ms CPU/snapshot`
            : "n/a";
        console.log(`process table: ${perMs.toFixed(1)} ms/snapshot over ${n}; helper: ${helper}`);
        expect(last.ok).toBe(true);
      } finally {
        table.close();
      }
    },
    120_000,
  );
});
