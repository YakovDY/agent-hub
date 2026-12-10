/**
 * npm run meadow:bench (AD-84, AD-95, AD-98): builds the bench page with the client's chunk
 * grouping, serves it with the exact core `CONTENT_SECURITY_POLICY`, drives the installed Google
 * Chrome headless over the DevTools protocol (Node's built-in WebSocket, no new dependency) and
 * gates: no policy violation, init succeeds, uncapped ≥120 fps, frame p95 ≤8 ms, JS p95 ≤4 ms,
 * atlas bake ≤30 ms at 500 main slimes plus 500 subagents, one selected session and unseen dots. Also prints 500 × 6 CPU throttle and 1000 × 1 for
 * information. Skips with a notice when Chrome is missing.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { build } from "vite";
import { CONTENT_SECURITY_POLICY } from "../../../core/src/api/csp.ts";
import type { BenchResult } from "./violations.ts";

const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

interface Run {
  label: string;
  n: number;
  throttle: number;
  gate: boolean;
}

const RUNS: Run[] = [
  { label: "gate: 500 slimes + 500 subagents", n: 500, throttle: 1, gate: true },
  { label: "info: 500 + 500, 6x CPU throttle", n: 500, throttle: 6, gate: false },
  { label: "info: 1000 + 1000", n: 1000, throttle: 1, gate: false },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  #ws: WebSocket;
  #next = 1;
  #pending = new Map<number, (value: { result?: unknown; error?: { message: string } }) => void>();
  readonly events: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }> =
    [];

  private constructor(ws: WebSocket) {
    this.#ws = ws;
    ws.addEventListener("message", (message) => {
      const data = JSON.parse(String(message.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        sessionId?: string;
        result?: unknown;
        error?: { message: string };
      };
      if (data.id !== undefined) this.#pending.get(data.id)?.(data);
      else if (data.method) {
        this.events.push({
          method: data.method,
          params: data.params ?? {},
          sessionId: data.sessionId,
        });
      }
    });
  }

  static async connect(url: string): Promise<Cdp> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("CDP connect failed")));
    });
    return new Cdp(ws);
  }

  send<T = unknown>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, (reply) => {
        this.#pending.delete(id);
        if (reply.error) reject(new Error(`${method}: ${reply.error.message}`));
        else resolve(reply.result as T);
      });
      this.#ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  close(): void {
    this.#ws.close();
  }
}

function startChrome(profile: string): Promise<{ child: ChildProcess; wsUrl: string }> {
  const child = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--use-angle=metal",
      "--enable-gpu",
      "--ignore-gpu-blocklist",
      "--disable-gpu-vsync",
      "--disable-frame-rate-limit",
      "--window-size=1700,1100",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("Chrome did not start")), 20_000);
    child.stderr?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
      if (match) {
        clearTimeout(timer);
        resolve({ child, wsUrl: match[1] as string });
      }
    });
    child.on("exit", () => reject(new Error("Chrome exited early")));
  });
}

async function runOnce(cdp: Cdp, base: string, run: Run): Promise<BenchResult> {
  const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const mark = cdp.events.length;
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Log.enable", {}, sessionId);
  await cdp.send("Page.enable", {}, sessionId);
  if (run.throttle > 1) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: run.throttle }, sessionId);
  }
  await cdp.send(
    "Page.navigate",
    {
      url: `${base}/bench.html?n=${run.n}${process.env.MEADOW_BENCH_SHOT && run.gate ? "&shot=1" : ""}`,
    },
    sessionId,
  );
  let result: BenchResult | null = null;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await sleep(500);
    const evaluated = await cdp.send<{ result: { value: string | null } }>(
      "Runtime.evaluate",
      {
        expression: "JSON.stringify(window.__meadowBench || null)",
        returnByValue: true,
      },
      sessionId,
    );
    const parsed = evaluated.result.value
      ? (JSON.parse(evaluated.result.value) as BenchResult | null)
      : null;
    if (parsed?.done) {
      result = parsed;
      break;
    }
  }
  if (process.env.MEADOW_BENCH_EVAL) {
    const out = await cdp.send<{ result: { value: unknown } }>(
      "Runtime.evaluate",
      { expression: process.env.MEADOW_BENCH_EVAL, returnByValue: true },
      sessionId,
    );
    console.log(`  eval: ${JSON.stringify(out.result.value)}`);
  }
  if (process.env.MEADOW_BENCH_DEBUG) {
    for (const e of cdp.events.slice(mark)) {
      if (e.method === "Runtime.consoleAPICalled" || e.method === "Log.entryAdded") {
        console.log(`  [${e.method}] ${JSON.stringify(e.params).slice(0, 400)}`);
      }
    }
  }
  const logged = cdp.events
    .slice(mark)
    .filter((e) => e.sessionId === sessionId)
    .flatMap((e) => {
      if (e.method === "Log.entryAdded") {
        const entry = e.params.entry as { level: string; text: string };
        return /Content Security Policy|Refused/i.test(entry.text) ? [entry.text] : [];
      }
      if (e.method === "Runtime.exceptionThrown") {
        const details = e.params.exceptionDetails as { text: string };
        return [`exception: ${details.text}`];
      }
      return [];
    });
  await cdp.send("Target.closeTarget", { targetId });
  if (result === null || !result.done) {
    return {
      done: false,
      error: "timed out",
      count: run.n,
      drawn: 0,
      live: 0,
      frames: 0,
      fps: 0,
      frameP95: 0,
      jsP95: 0,
      bakeMax: 0,
      bakeCount: 0,
      bakeTop: [],
      baseCount: 0,
      extraCount: 0,
      atlasMB: 0,
      appears: 0,
      flinches: 0,
      idleTurns: 0,
      lifts: 0,
      slams: 0,
      violations: logged,
    };
  }
  if (result.shot && process.env.MEADOW_BENCH_SHOT) {
    writeFileSync(
      process.env.MEADOW_BENCH_SHOT,
      Buffer.from(result.shot.replace(/^data:image\/png;base64,/, ""), "base64"),
    );
  }
  result.violations = [...result.violations, ...logged];
  return result;
}

async function main(): Promise<void> {
  if (!existsSync(CHROME)) {
    console.log(`meadow:bench: skipped, Chrome not found at ${CHROME} (set CHROME_PATH)`);
    return;
  }
  const work = mkdtempSync(join(tmpdir(), "meadow-bench-"));
  const out = join(work, "dist");
  const profile = join(work, "profile");
  let chrome: ChildProcess | null = null;
  let failed = false;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const file = normalize(join(out, decodeURIComponent(url.pathname)));
    if (!file.startsWith(out) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404, { "content-security-policy": CONTENT_SECURITY_POLICY });
      response.end("not found");
      return;
    }
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "content-security-policy": CONTENT_SECURITY_POLICY,
    });
    response.end(readFileSync(file));
  });
  try {
    await build({
      configFile: join(import.meta.dirname, "vite.bench.config.ts"),
      build: { outDir: out },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const started = await startChrome(profile);
    chrome = started.child;
    const cdp = await Cdp.connect(started.wsUrl);
    for (const run of RUNS) {
      const r = await runOnce(cdp, `http://127.0.0.1:${port}`, run);
      console.log(
        `meadow:bench ${run.label}: ${r.error ? `ERROR ${r.error}` : ""} drawn ${r.drawn}/${r.count}, fps ${r.fps.toFixed(0)}, frame p95 ${r.frameP95.toFixed(1)} ms, js p95 ${r.jsP95.toFixed(2)} ms, bake max ${r.bakeMax.toFixed(1)} ms (top ${r.bakeTop.map((t) => t.toFixed(1)).join("/")}; ${r.bakeCount} slots: ${r.baseCount} base and ${r.extraCount} extra atlases, ${r.atlasMB.toFixed(0)} MB held), appears ${r.appears}, flinches ${r.flinches}, idle turns ${r.idleTurns}, violations ${r.violations.length}, lifts ${r.lifts}, slams ${r.slams}`,
      );
      for (const v of r.violations) console.log(`  violation: ${v}`);
      if (run.gate) {
        const problems: string[] = [];
        if (r.violations.length > 0) problems.push("policy violations");
        if (r.error) problems.push("init error");
        if (r.drawn !== r.live || r.live < r.count)
          problems.push(`drawn ${r.drawn} of ${r.live} slimes in the scene (${r.count} sessions)`);
        if (r.lifts < 1) problems.push("the scripted hand lifted nothing");
        if (r.fps < 120) problems.push(`fps ${r.fps.toFixed(0)} < 120`);
        if (r.frameP95 > 8) problems.push(`frame p95 ${r.frameP95.toFixed(1)} > 8 ms`);
        if (r.jsP95 > 4) problems.push(`js p95 ${r.jsP95.toFixed(2)} > 4 ms`);
        if (r.bakeMax > 30) problems.push(`bake ${r.bakeMax.toFixed(1)} > 30 ms`);
        if (problems.length > 0) {
          failed = true;
          console.error(`meadow:bench FAIL: ${problems.join("; ")}`);
        } else console.log("meadow:bench PASS");
      } else if (r.violations.length > 0) failed = true;
    }
    cdp.close();
  } catch (error) {
    failed = true;
    console.error(`meadow:bench: ${(error as Error).message}`);
  } finally {
    chrome?.kill();
    server.close();
    await sleep(300);
    rmSync(work, { recursive: true, force: true });
  }
  if (failed) process.exit(1);
}

await main();
