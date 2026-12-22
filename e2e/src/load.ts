/**
 * The E01 load gate (`npm run load`; story 10, criterion 7; OQ-E01-1). A non-dev core on a
 * fresh temp home and offset ports polls a fake `claudeBin` that burns about 0.12 s CPU per
 * call and lists 10 busy sessions under `sandbox/e2e/load-a`, while this script replays hooks
 * for those 10 sessions at one event every 2 s each (one POST every 200 ms) and keeps one
 * event stream open. After the run plus one sample period it reads the weekly metrics and
 * exits 1 when any hour's `cpuSelfPct + cpuPollPct` is above 5 % of one core, RSS is above
 * 300 MB, or no load sample was written. Both CPU parts are printed.
 *
 * Env: `AGENT_HUB_LOAD_MS` (run length, default 600 000), `AGENT_HUB_PORT_OFFSET` (else a free
 * offset). Never touches 47800/47801,
 * `~/.agent-hub` or `~/.claude/settings.json`; no real `claude` runs.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WeeklyMetrics } from "@agent-hub/contract";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const SESSIONS = 10;
const HOOK_EVERY_MS = 200;
const SAMPLE_PERIOD_MS = 60_000;
const CPU_LIMIT_PCT = 5;
const RSS_LIMIT_BYTES = 300 * 1_000_000;
const BURN_CPU_MS = 120;

function durationMs(): number {
  const raw = process.env.AGENT_HUB_LOAD_MS;
  if (raw === undefined || raw === "") return 600_000;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1000) {
    throw new Error("AGENT_HUB_LOAD_MS must be an integer of at least 1000");
  }
  return value;
}

function portOffset(): number | undefined {
  const raw = process.env.AGENT_HUB_PORT_OFFSET;
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0 || value > 17_000) {
    throw new Error("AGENT_HUB_PORT_OFFSET must be a positive integer (never 0: 47800/47801)");
  }
  return value;
}

/** A Node script that burns `BURN_CPU_MS` of CPU, then prints the 10 rows (mode 0755). */
function writeFakeClaude(dir: string, cwd: string, sessionIds: string[]): string {
  const startedAt = Date.now();
  const rows = sessionIds.map((sessionId, index) => ({
    pid: process.pid,
    cwd,
    kind: "interactive",
    startedAt,
    sessionId,
    name: `load-${index + 1}`,
    status: "busy",
  }));
  const path = join(dir, "fake-claude.mjs");
  writeFileSync(
    path,
    `#!${process.execPath}
if (process.argv[2] !== "agents" || process.argv[3] !== "--json") process.exit(9);
const spent = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
let x = 0;
while (spent() < ${BURN_CPU_MS}) for (let i = 0; i < 10000; i += 1) x += i;
process.stdout.write(${JSON.stringify(JSON.stringify(rows))} + (x < 0 ? " " : "") + "\\n");
`,
  );
  chmodSync(path, 0o755);
  return path;
}

interface HookTarget {
  socketPath: string;
  authorization: string;
}

function hookTarget(home: string): HookTarget {
  const line = readFileSync(join(home, "hook.token"), "utf8").trim();
  const match = /^Authorization:\s*(.+)$/i.exec(line);
  if (!match?.[1]) throw new Error("hook.token holds no Authorization header line");
  return { socketPath: join(home, "hook.sock"), authorization: match[1] };
}

/** Per session: one `UserPromptSubmit`, then `PreToolUse`/`PostToolUse` (Bash) in turn. */
class HookReplay {
  private readonly target: HookTarget;
  private readonly cwd: string;
  private readonly sessions: Array<{ id: string; promptId: string; step: number; tool: string }>;
  private next = 0;
  sent = 0;
  failed = 0;

  constructor(target: HookTarget, cwd: string, sessionIds: string[]) {
    this.target = target;
    this.cwd = cwd;
    this.sessions = sessionIds.map((id) => ({ id, promptId: randomUUID(), step: 0, tool: "" }));
  }

  fire(): void {
    const session = this.sessions[this.next % this.sessions.length];
    this.next += 1;
    if (!session) return;
    let event: string;
    const body: Record<string, unknown> = {
      session_id: session.id,
      cwd: this.cwd,
      prompt_id: session.promptId,
    };
    if (session.step === 0) {
      event = "UserPromptSubmit";
    } else if (session.step % 2 === 1) {
      event = "PreToolUse";
      session.tool = `toolu_${randomUUID().replaceAll("-", "")}`;
      Object.assign(body, { tool_name: "Bash", tool_use_id: session.tool });
    } else {
      event = "PostToolUse";
      Object.assign(body, { tool_name: "Bash", tool_use_id: session.tool });
    }
    session.step += 1;
    body.hook_event_name = event;
    this.sent += 1;
    const failed = (): void => {
      this.failed += 1;
    };
    const request = httpRequest(
      {
        socketPath: this.target.socketPath,
        method: "POST",
        path: `/hook/v1/${event}`,
        headers: {
          authorization: this.target.authorization,
          "content-type": "application/json",
          "x-agent-hub-pid": String(process.pid),
        },
      },
      (response) => {
        response.resume();
        if (response.statusCode !== 204) failed();
      },
    );
    request.on("error", failed);
    request.end(JSON.stringify(body));
  }
}

async function main(): Promise<number> {
  const runMs = durationMs();
  const offset = portOffset();
  const cwd = e2eDir("load-a");
  const binDir = mkdtempSync(join(tmpdir(), "ah-load-bin-"));
  const sessionIds = Array.from({ length: SESSIONS }, () => randomUUID());
  const claudeBin = writeFakeClaude(binDir, cwd, sessionIds);
  let core: DevCore | null = null;
  let stream: EventStream | null = null;
  let timer: NodeJS.Timeout | null = null;
  try {
    core = await startDevCore(
      { claudeBin },
      { env: { AGENT_HUB_DEV: "" }, ...(offset === undefined ? {} : { offset }) },
    );
    const client = await HubClient.pair(core.baseUrl, core.adminSock, "load");
    const registered = await client.command("projects.register", { path: cwd });
    if (registered.status !== 200) throw new Error(`register answered ${registered.status}`);
    const snapshot = await client.snapshot();
    stream = await client.events({ epoch: snapshot.epoch, seq: snapshot.seq });
    const replay = new HookReplay(hookTarget(core.home), cwd, sessionIds);
    process.stderr.write(
      `load: core on port ${core.apiPort}, ${SESSIONS} sessions, ${runMs} ms + one sample period\n`,
    );
    timer = setInterval(() => replay.fire(), HOOK_EVERY_MS);
    await new Promise((resolve) => setTimeout(resolve, runMs));
    clearInterval(timer);
    timer = null;
    // The last minute of load is written by the next sample.
    await new Promise((resolve) => setTimeout(resolve, SAMPLE_PERIOD_MS + 2000));
    const answer = await client.http("GET", "/api/v1/metrics/weekly");
    if (answer.status !== 200) throw new Error(`weekly read answered ${answer.status}`);
    const weekly = WeeklyMetrics.parse(answer.body);
    const events = stream.events.length;
    stream.close();
    stream = null;
    await core.stop();
    // Every number below is the core's weekly read (OKR numbers come only from it).
    const { hourly, summary } = weekly.load;
    const pass =
      hourly.length > 0 &&
      summary.cpuTotalPctMaxHour <= CPU_LIMIT_PCT &&
      summary.rssMaxBytes <= RSS_LIMIT_BYTES;
    const result = {
      pass,
      runMs,
      sessions: SESSIONS,
      hooksSent: replay.sent,
      hookFailures: replay.failed,
      eventsReceived: events,
      limits: { cpuTotalPctPerHour: CPU_LIMIT_PCT, rssBytes: RSS_LIMIT_BYTES },
      summary,
      hourly,
    };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return pass ? 0 : 1;
  } finally {
    if (timer) clearInterval(timer);
    stream?.close();
    await core?.dispose();
    rmSync(binDir, { recursive: true, force: true });
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`load: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
