import { describe, expect, it } from "vitest";
import {
  createProcessLifecycle,
  type ExecResult,
  parseLstart,
  parseProcStartTicks,
} from "./lifecycle.ts";

type Call = { file: string; args: readonly string[] };

function make(
  platform: string,
  opts: {
    exec?: (c: Call) => ExecResult;
    alive?: Set<number>;
    files?: Record<string, string>;
  } = {},
) {
  const calls: Call[] = [];
  const kills: Array<[number, unknown]> = [];
  const alive = opts.alive ?? new Set<number>();
  const lc = createProcessLifecycle({
    platform,
    kill: (pid, signal) => {
      kills.push([pid, signal]);
      if (signal === 0 && !alive.has(pid)) throw Object.assign(new Error("x"), { code: "ESRCH" });
      if (typeof signal === "string" && pid < 0 && !alive.has(-pid))
        throw Object.assign(new Error("x"), { code: "ESRCH" });
    },
    exec: async (file, args) => {
      const c = { file, args };
      calls.push(c);
      return opts.exec ? opts.exec(c) : { ok: true, stdout: "" };
    },
    readText: async (p) => {
      const v = opts.files?.[p];
      if (v === undefined) throw Object.assign(new Error("x"), { code: "ENOENT" });
      return v;
    },
  });
  return { lc, calls, kills };
}

describe("parsers", () => {
  it("parses lstart to an ISO second", () => {
    expect(parseLstart("Thu Dec 18 10:00:05 2026\n")).toBe("2026-12-18T10:00:05Z");
    expect(parseLstart("Thu Dec  8 10:00:05 2026")).toBe("2026-12-08T10:00:05Z");
    expect(parseLstart("garbage")).toBeNull();
    expect(parseLstart("Thu Xyz 18 10:00:05 2026")).toBeNull();
  });
  it("reads field 22 of a proc stat line", () => {
    const stat = `42 (a) b) S ${Array.from({ length: 30 }, (_, i) => i + 1).join(" ")}`;
    // after ")": field 3 is "S", so index 19 is the 20th token after it
    expect(parseProcStartTicks(stat)).toBe("19");
    expect(parseProcStartTicks("nope")).toBeNull();
  });
});

describe("startTimeOf", () => {
  it("darwin: ps lstart", async () => {
    const { lc, calls } = make("darwin", {
      exec: () => ({ ok: true, stdout: "Thu Dec 18 10:00:05 2026\n" }),
    });
    expect(await lc.startTimeOf(7)).toBe("2026-12-18T10:00:05Z");
    expect(calls[0]).toEqual({ file: "/bin/ps", args: ["-o", "lstart=", "-p", "7"] });
  });
  it("darwin: null on failure or odd text, never throws", async () => {
    expect(
      await make("darwin", { exec: () => ({ ok: false, code: "x" }) }).lc.startTimeOf(7),
    ).toBeNull();
    expect(
      await make("darwin", { exec: () => ({ ok: true, stdout: "hmm" }) }).lc.startTimeOf(7),
    ).toBeNull();
    expect(await make("darwin").lc.startTimeOf(Number.NaN)).toBeNull();
    expect(await make("darwin").lc.startTimeOf(-3)).toBeNull();
  });
  it("linux: boot id and ticks", async () => {
    const stat = `7 (x) S ${Array.from({ length: 30 }, (_, i) => i).join(" ")}`;
    const { lc } = make("linux", {
      files: { "/proc/sys/kernel/random/boot_id": "abc\n", "/proc/7/stat": stat },
    });
    expect(await lc.startTimeOf(7)).toBe("abc:18");
    expect(await lc.startTimeOf(8)).toBeNull();
  });
  it("win32: file time from PowerShell", async () => {
    const { lc, calls } = make("win32", {
      exec: () => ({ ok: true, stdout: "133800000000000000\r\n" }),
    });
    expect(await lc.startTimeOf(7)).toBe("133800000000000000");
    expect(calls[0]?.file).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(calls[0]?.args.join(" ")).toContain("Get-Process -Id 7");
    expect(
      await make("win32", { exec: () => ({ ok: true, stdout: "err" }) }).lc.startTimeOf(7),
    ).toBeNull();
  });
});

describe("identify", () => {
  const rec = (startTime?: string | null) => ({
    pid: 7,
    ...(startTime === undefined ? {} : { startTime }),
  });
  const psOut = { ok: true, stdout: "Thu Dec 18 10:00:05 2026" } as const;
  it("gone, unknown, same, other", async () => {
    expect(await make("darwin").lc.identify(rec("x"))).toBe("gone");
    const alive = new Set([7]);
    expect(await make("darwin", { alive }).lc.identify(rec())).toBe("unknown");
    expect(await make("darwin", { alive }).lc.identify(rec(null))).toBe("unknown");
    expect(
      await make("darwin", { alive, exec: () => psOut }).lc.identify(rec("2026-12-18T10:00:05Z")),
    ).toBe("same");
    expect(
      await make("darwin", { alive, exec: () => psOut }).lc.identify(rec("2026-12-18T09:00:00Z")),
    ).toBe("other");
  });
  it("probe null: unknown while alive, gone when it died meanwhile", async () => {
    const alive = new Set([7]);
    const fail = () => ({ ok: false, code: "x" }) as const;
    expect(await make("darwin", { alive, exec: fail }).lc.identify(rec("a"))).toBe("unknown");
    const dying = make("darwin", {
      alive,
      exec: () => {
        alive.delete(7);
        return fail();
      },
    });
    expect(await dying.lc.identify(rec("a"))).toBe("gone");
  });
});

describe("commandNameOf", () => {
  it("reads comm on POSIX, null on win32 and failures", async () => {
    expect(
      await make("darwin", {
        exec: () => ({ ok: true, stdout: " /x/agent-hub-core\n" }),
      }).lc.commandNameOf(3),
    ).toBe("/x/agent-hub-core");
    expect(
      await make("darwin", { exec: () => ({ ok: false, code: "1" }) }).lc.commandNameOf(3),
    ).toBeNull();
    expect(await make("win32").lc.commandNameOf(3)).toBeNull();
    expect(await make("darwin").lc.commandNameOf(3)).toBeNull();
  });
});

describe("killTree", () => {
  it("POSIX: signals the group, synchronously", async () => {
    const { lc, kills } = make("darwin", { alive: new Set([9]) });
    const p = lc.killTree(9, "SIGTERM");
    expect(kills).toEqual([[-9, "SIGTERM"]]);
    expect(await p).toBe(true);
    expect(await lc.killTree(10, "SIGKILL")).toBe(false);
  });
  it("refuses bad pids without a call", async () => {
    for (const platform of ["darwin", "win32"]) {
      const { lc, kills, calls } = make(platform);
      for (const pid of [0, 1, -4, Number.NaN, undefined as unknown as number]) {
        expect(await lc.killTree(pid, "SIGKILL")).toBe(false);
      }
      expect(kills).toEqual([]);
      expect(calls).toEqual([]);
    }
  });
  it("win32: taskkill, /F for SIGKILL, nothing when exited, false on failure", async () => {
    const { lc, calls } = make("win32");
    expect(await lc.killTree(9, "SIGTERM")).toBe(true);
    expect(await lc.killTree(9, "SIGKILL")).toBe(true);
    expect(calls.map((c) => [c.file, ...c.args])).toEqual([
      ["C:\\Windows\\System32\\taskkill.exe", "/PID", "9", "/T"],
      ["C:\\Windows\\System32\\taskkill.exe", "/PID", "9", "/T", "/F"],
    ]);
    expect(await lc.killTree(9, "SIGKILL", { exited: () => true })).toBe(false);
    expect(calls).toHaveLength(2);
    expect(
      await make("win32", { exec: () => ({ ok: false, code: "1" }) }).lc.killTree(9, "SIGKILL"),
    ).toBe(false);
  });
});

describe("spawnDetached", () => {
  it("adds detached and windowsHide", () => {
    let seen: unknown;
    const lc = createProcessLifecycle({
      spawn: ((_c: string, _a: string[], o: unknown) => {
        seen = o;
        return {};
      }) as never,
    });
    lc.spawnDetached("x", ["a"], { cwd: "/t", detached: false });
    expect(seen).toEqual({ cwd: "/t", detached: true, windowsHide: true });
  });
});
