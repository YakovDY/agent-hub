/**
 * `npm run memory` (FB-46 S4): starts a throwaway dev core with the reference provider's fake
 * agent (no real `claude`), seeds fake sessions, opens the built web client in its own Chrome
 * (fresh temp profile, `--app` window like the FB-44 spike), pairs it, lets the meadow settle and
 * sums `phys_footprint` of every process the Chrome started (`footprint`, the figure Activity
 * Monitor shows; `spikes/fb44-probe/README.md`). Each scenario is measured with the meadow on
 * and off (the S1 `meadowOn` device setting). Exit: 0 within limits, 1 a limit exceeded, 2 an
 * error, 77 skipped (no Chrome or not macOS). Limits: `limits.json` here.
 *
 *   npm run memory [-- --settle 25] [--scenario typical,busy] [--headless] [--chrome <path>] [--json]
 *
 * Never touches ~/.agent-hub or port 47800 (a dev core on a temp home and a claimed port), nor
 * any Chrome profile of the user. Not part of `npm test` or the e2e gate.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { AdminPairingCode } from "@agent-hub/contract";
import { type DevCore, startDevCore } from "../support/dev-core.ts";
import { adminRequest, HubClient } from "../support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "../support/paths.ts";
import { Cdp } from "./cdp.ts";
import {
  breakdown,
  checkLimits,
  descendants,
  formatTable,
  kindOf,
  type Measurement,
  parseFootprint,
  parseLimits,
  parsePs,
  type Sample,
} from "./measure.ts";

const run = promisify(execFile);
const EXIT_SKIP = 77;
const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");
const LIMITS_FILE = join(REPO_ROOT, "e2e", "src", "memory", "limits.json");

/** The spike's two pages: FB-32's "typical hub" and the 12-colour busy hub. */
const SCENARIOS: Record<string, { projects: number; sessions: number }> = {
  typical: { projects: 4, sessions: 4 },
  busy: { projects: 12, sessions: 30 },
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  probe: () => T | Promise<T>,
  ms = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(100);
  }
}

function argValue(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

function findChrome(): string | null {
  const wanted = argValue("--chrome") ?? process.env.AGENT_HUB_CHROME;
  const candidates = [
    ...(wanted ? [wanted] : []),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  ];
  return candidates.find((path) => existsSync(path)) ?? null;
}

/** The fake agent as its own process; `emit` pushes an agent event over its socket. */
async function startFakeAgent(dir: string) {
  const socket = join(dir, "a.sock");
  const child = spawn(process.execPath, [FAKE_AGENT, "--socket", socket, "--exit-with-parent"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once("data", () => resolve());
    child.once("exit", () => reject(new Error("the fake agent exited before it was ready")));
    setTimeout(() => reject(new Error("the fake agent did not start in 10 s")), 10_000).unref();
  }).catch((error) => {
    child.kill("SIGKILL");
    throw error;
  });
  return {
    socket,
    async emit(event: Record<string, unknown>): Promise<void> {
      const conn = createConnection(socket);
      await new Promise((resolve) => conn.once("connect", resolve));
      const answered = new Promise((resolve) => conn.once("data", resolve));
      conn.write(`${JSON.stringify({ rid: 1, cmd: "script.emit", event })}\n`);
      await answered;
      conn.destroy();
    },
    stop: () => child.kill("SIGTERM"),
  };
}

/** Launches Chrome with a fresh profile and attaches a CDP session to its page. */
async function openChrome(chrome: string, url: string, headless: boolean) {
  const profile = mkdtempSync(join(tmpdir(), "ah-mem-chrome-"));
  const child: ChildProcess = spawn(
    chrome,
    [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1600,1000",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-component-update",
      ...(headless ? ["--headless=new"] : []),
      `--app=${url}`,
    ],
    { stdio: "ignore" },
  );
  const portFile = join(profile, "DevToolsActivePort");
  const abort = () => {
    child.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true });
  };
  let cdp: Cdp;
  try {
    const port = await until("Chrome DevTools port", () => {
      try {
        return Number(readFileSync(portFile, "utf8").split("\n")[0]) || null;
      } catch {
        return null;
      }
    });
    const page = await until("Chrome page target", async () => {
      try {
        const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
          type: string;
          webSocketDebuggerUrl: string;
        }>;
        return list.find((target) => target.type === "page") ?? null;
      } catch {
        return null;
      }
    });
    cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  } catch (error) {
    abort();
    throw error;
  }
  const pid = child.pid as number;
  return {
    cdp,
    pid,
    async close() {
      // The tree as it is now: helpers re-parent to launchd once the browser is gone, so only
      // these pids (started by this run) are swept after the SIGTERM.
      const tree = descendants(
        parsePs((await run("ps", ["-axo", "pid=,ppid=,args="])).stdout),
        pid,
      );
      cdp.close();
      child.kill("SIGTERM");
      await sleep(1500);
      for (const row of tree) {
        try {
          process.kill(row.pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

/** `phys_footprint` of every process in the browser's tree. */
async function sampleTree(root: number): Promise<Sample[]> {
  const ps = parsePs((await run("ps", ["-axo", "pid=,ppid=,args="])).stdout);
  const samples = await Promise.all(
    descendants(ps, root).map(async (row) => {
      try {
        const out = (
          await run("footprint", ["-p", String(row.pid), "--noCategories", "-f", "bytes"])
        ).stdout;
        const bytes = parseFootprint(out);
        return bytes === null ? null : { pid: row.pid, kind: kindOf(row.args), bytes };
      } catch {
        return null; // exited between ps and footprint
      }
    }),
  );
  return samples.filter((sample): sample is Sample => sample !== null);
}

async function main(): Promise<number> {
  if (process.platform !== "darwin") {
    console.log("memory: skipped, needs macOS `footprint`");
    return EXIT_SKIP;
  }
  const chrome = findChrome();
  if (!chrome) {
    console.log(
      "memory: skipped, no Chrome or Chromium found (set AGENT_HUB_CHROME or --chrome <path>)",
    );
    return EXIT_SKIP;
  }
  if (!existsSync(join(REPO_ROOT, "packages", "web", "dist", "index.html"))) {
    console.error("memory: the web client is not built; run `npm run build` first");
    return 2;
  }
  const settleSec = Number(argValue("--settle") ?? "25");
  if (!Number.isFinite(settleSec) || settleSec < 10) {
    console.error("memory: --settle must be a number of at least 10 seconds");
    return 2;
  }
  const headless = process.argv.includes("--headless");
  const names = [
    ...new Set((argValue("--scenario") ?? Object.keys(SCENARIOS).join(",")).split(",")),
  ];
  for (const name of names) {
    if (!SCENARIOS[name]) {
      console.error(
        `memory: unknown scenario ${name} (known: ${Object.keys(SCENARIOS).join(", ")})`,
      );
      return 2;
    }
  }
  const limits = parseLimits(readFileSync(LIMITS_FILE, "utf8"));

  const dir = mkdtempSync(join(tmpdir(), "ah-mem-"));
  const stub = join(dir, "claude");
  writeFileSync(stub, "#!/bin/sh\necho '[]'\n"); // no real `claude`: lists no agents
  chmodSync(stub, 0o755);
  const agent = await startFakeAgent(dir);
  let core: DevCore | null = null;
  const measurements: Measurement[] = [];
  try {
    core = await startDevCore({
      configVersion: 2,
      providers: [PLUGIN],
      providerOptions: { reference: { agentSocket: agent.socket }, claude: { claudeBin: stub } },
    });
    const client = await HubClient.pair(core.baseUrl, core.adminSock, "memory-check");
    const projects = Math.max(...names.map((n) => SCENARIOS[n]?.projects ?? 0));
    const roots: string[] = [];
    for (let i = 0; i < projects; i += 1) {
      const root = e2eDir(`memory-${i}`);
      roots.push(root);
      const answer = await client.command("projects.register", { path: root });
      if (answer.status !== 200) throw new Error(`projects.register ${answer.status}`);
    }
    const sessions = Math.max(...names.map((n) => SCENARIOS[n]?.sessions ?? 0));
    const statuses = ["busy", "idle", "blocked", "idle"];
    for (let i = 0; i < sessions; i += 1) {
      await agent.emit({
        ev: "session",
        id: `m${i}`,
        cwd: roots[i % roots.length],
        title: `memory check ${i}`,
        status: statuses[i % statuses.length],
      });
    }
    await until("seeded sessions", async () => {
      return (await client.snapshot()).sessions.length >= sessions;
    });

    for (const name of names) {
      const scenario = SCENARIOS[name] as { projects: number; sessions: number };
      for (const meadow of ["on", "off"] as const) {
        const { code } = AdminPairingCode.parse(
          (await adminRequest(core.adminSock, "POST", "/admin/v1/pairing-codes")).body,
        );
        const browser = await openChrome(chrome, `${core.baseUrl}/pair#code=${code}`, headless);
        try {
          const { cdp } = browser;
          await until("pairing form", () =>
            cdp.evaluate<boolean>(`!!document.querySelector("form button")`),
          );
          await cdp.evaluate(`document.querySelector("form button").click()`);
          await until("paired", () => cdp.evaluate<boolean>(`location.pathname === "/"`));
          if (meadow === "off") {
            // The S1 setting, as the settings page saves it: a record in the device store.
            await cdp.evaluate(`new Promise((resolve, reject) => {
              const open = indexedDB.open("agent-hub", 1);
              open.onerror = () => reject(open.error);
              open.onsuccess = () => {
                const tx = open.result.transaction("device", "readwrite");
                tx.objectStore("device").put({ meadowOn: 0 }, "meadow-settings");
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => reject(tx.error);
              };
            })`);
            const before = await cdp.evaluate<number>("performance.timeOrigin");
            await cdp.send("Page.reload");
            await until("reloaded", async () => {
              try {
                return (await cdp.evaluate<number>("performance.timeOrigin")) !== before;
              } catch {
                return false;
              }
            });
          }
          await until("roster", () =>
            cdp.evaluate<boolean>(`(document.body?.innerText ?? "").includes("memory check")`),
          );
          const canvases = () => cdp.evaluate<number>(`document.querySelectorAll("canvas").length`);
          if (meadow === "on") await until("meadow canvas", async () => (await canvases()) > 0);
          else if ((await canvases()) > 0) throw new Error("meadow off, but a canvas is mounted");
          await sleep(settleSec * 1000);
          const result = breakdown(await sampleTree(browser.pid));
          measurements.push({
            scenario: name,
            meadow,
            totalMb: result.totalMb,
            byKindMb: result.byKindMb,
          });
          console.error(
            `measured ${name} (${scenario.sessions} sessions, ${scenario.projects} projects), meadow ${meadow}: ${result.totalMb} MB in ${result.processes} processes`,
          );
        } finally {
          await browser.close();
        }
      }
    }
  } finally {
    agent.stop();
    await core?.dispose();
    rmSync(dir, { recursive: true, force: true });
  }

  const violations = checkLimits(measurements, limits);
  const comparable = !headless && settleSec >= 25 && chrome.includes("Google Chrome.app");
  if (process.argv.includes("--json")) console.log(JSON.stringify({ measurements, violations }));
  else {
    console.log(formatTable(measurements, limits));
    for (const v of violations) {
      console.log(`FAIL ${v.scenario}: ${v.what}: ${v.measuredMb} MB (limit ${v.limitMb} MB)`);
    }
    if (!comparable) {
      console.log(
        "memory: note, the limits were set with headed Google Chrome and --settle 25 or more; this run is not comparable",
      );
    }
    console.log(violations.length === 0 ? "memory: within limits" : "memory: LIMIT EXCEEDED");
  }
  return violations.length === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`memory: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  },
);
