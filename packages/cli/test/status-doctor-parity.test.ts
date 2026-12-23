/**
 * FB-94 A5: `agent-hub status` and `agent-hub doctor` print the same whichever side of the
 * provider protocol health, logs, the census and `hook.url` live on. A real core from sources
 * with a fake `claude`, in four states; what differs from run to run is replaced. The fixture was
 * recorded on the code before A5. `AGENT_HUB_RECORD_PARITY=1` records it again; do that only for
 * an intended change of the output.
 */
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { AdminPairingCode, Snapshot } from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import {
  adminRequest,
  BASE_API,
  type CoreProcess,
  freeOffset,
  startCore,
  stopCore,
  waitForMeta,
} from "../../core/test/support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "../../core/test/support/device-client.ts";
import { run } from "../src/main.ts";
import { createTempHome, fakeIo, type TempHome, testContext } from "./install-support.ts";
import { runCli } from "./support.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/status-doctor-parity.txt", import.meta.url));
const SESSION = "11111111-1111-4111-8111-111111111111";

interface Scenario {
  name: string;
  /** `claude agents --json` fails. */
  pollFails?: true;
  /** No Swttch registry folder. */
  noSwttch?: true;
  /** `providers: []`: Claude is not connected. */
  off?: true;
}

const SCENARIOS: Scenario[] = [
  { name: "healthy" },
  { name: "failing agents poll", pollFails: true },
  { name: "without Swttch", noSwttch: true },
  { name: "Claude switched off", off: true },
];

function fakeClaude(t: TempHome, project: string, fails: boolean): string {
  const path = join(t.root, "stub", "claude-parity");
  const rows = [
    {
      pid: process.pid,
      cwd: project,
      kind: "interactive",
      startedAt: 1,
      sessionId: SESSION,
      name: "A title",
      status: "idle",
    },
  ];
  writeFileSync(
    path,
    `#!/bin/sh\ncase "$1" in\n--version) echo "2.1.333 (Claude Code)" ;;\n` +
      (fails ? "agents) exit 1 ;;\n" : `agents) echo '${JSON.stringify(rows)}' ;;\n`) +
      `mcp) exit 1 ;;\nesac\nexit 0\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

/** A fake Swttch backend: answers `capabilities`, and its registry entry names the session. */
async function swttchBackend(registry: string, project: string): Promise<Server> {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.setHeader("content-type", "application/json");
      const actions = ["interrupt", "send_message", "answer_tool", "activity", "set_model"];
      response.end(JSON.stringify({ ok: true, actions, version: "0.39.1" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  writeFileSync(
    join(registry, `${process.pid}.json`),
    JSON.stringify({
      pid: process.pid,
      sessionId: SESSION,
      workingDir: project,
      startedAt: 1,
      owner: { pid: process.pid, argv1: "/fake/backend.js" },
      control: { port: typeof address === "object" ? address?.port : 0, token: "parity" },
    }),
  );
  return server;
}

function postHook(home: string, cwd: string): Promise<void> {
  const token = readFileSync(join(home, "hook.token"), "utf8").trim().split(" ").at(-1);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        socketPath: join(home, "hook.sock"),
        method: "POST",
        path: "/hook/v1/SessionStart",
        headers: { authorization: `Bearer ${token}`, "x-agent-hub-pid": `${process.pid}` },
      },
      (response) => {
        response.resume();
        response.on("end", resolve);
      },
    );
    request.on("error", reject);
    request.end(
      JSON.stringify({
        hook_event_name: "SessionStart",
        session_id: SESSION,
        cwd,
        source: "startup",
      }),
    );
  });
}

async function until(what: string, check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function normalize(text: string, t: TempHome, api: number, hook: number): string {
  return text
    .replaceAll(t.root, "<root>")
    .replace(/\bep_[0-9A-HJKMNP-TV-Z]{26}\b/g, "<epoch>")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>")
    .replace(/\b\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?\b/g, "<version>")
    .replace(/pid +\d+,/g, "pid <pid>,")
    .replace(new RegExp(`\\b${api}\\b`, "g"), "<api>")
    .replace(new RegExp(`\\b${hook}\\b`, "g"), "<hook>");
}

/** Every distinct log line shape of the run, with the values of the health lines. */
function logShapes(stateDir: string): string[] {
  const shapes = new Set<string>();
  const dir = join(stateDir, "logs");
  for (const name of readdirSync(dir).filter((file) => file.startsWith("core-"))) {
    for (const line of readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean)) {
      const { at: _at, level, event, ...fields } = JSON.parse(line) as Record<string, unknown>;
      const values =
        event === "health_changed" ? JSON.stringify(fields) : Object.keys(fields).join(",");
      shapes.add(`${String(level)} ${String(event)} ${values}`);
    }
  }
  return [...shapes].sort();
}

/** The fixture's part for one scenario: from its heading to the next. */
function recorded(name: string): string {
  const parts = readFileSync(FIXTURE, "utf8").split(/^(?==== )/m);
  return parts.find((part) => part.startsWith(`=== ${name}\n`)) ?? "";
}

const records = new Map<string, string>();

// The recorded output is macOS's: the service words, Swttch and the path forms differ elsewhere.
describe.runIf(process.platform === "darwin")(
  "status and doctor print the same (FB-94 A5)",
  { timeout: 90_000 },
  () => {
    let t: TempHome | null = null;
    let core: CoreProcess | null = null;
    let backend: Server | null = null;

    afterEach(async () => {
      if (core && core.child.exitCode === null && core.child.signalCode === null) {
        core.child.kill("SIGKILL");
        await core.exit;
      }
      core = null;
      backend?.closeAllConnections();
      backend?.close();
      backend = null;
      t?.cleanup();
      t = null;
    });

    for (const scenario of SCENARIOS) {
      it(scenario.name, async () => {
        t = createTempHome();
        const home = t.stateDir;
        const project = join(t.home, "proj");
        mkdirSync(project);
        mkdirSync(home, { recursive: true, mode: 0o700 });
        const registry = join(t.root, "registry");
        if (!scenario.noSwttch) {
          mkdirSync(registry);
          backend = await swttchBackend(registry, project);
        }
        const claudeBin = fakeClaude(t, project, scenario.pollFails === true);
        writeFileSync(
          join(home, "config.json"),
          JSON.stringify({
            claudeBin,
            swttch: { registryDir: registry },
            pollBusyMs: 500,
            pollIdleMs: 500,
            pollMinGapMs: 200,
            loginShellPath: false,
            updates: { check: false },
            ...(scenario.off ? { configVersion: 2, providers: [] } : {}),
          }),
        );
        const offset = await freeOffset();
        const api = BASE_API + offset;
        core = startCore(home, offset, { env: { HOME: t.home, CLAUDECODE: "" } });
        await waitForMeta(api, core);
        const code = AdminPairingCode.parse(
          (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
        );
        const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${api}`));
        await client.pair(code.code, "Test");
        await client.signIn();
        const registered = await client.command("projects.register", {
          commandId: newCommandId(),
          path: project,
        });
        expect(registered.status, JSON.stringify(registered.body)).toBe(200);
        const snapshot = async () => {
          const answer = await client.http({
            method: "GET",
            url: "/api/v1/snapshot",
            token: client.token ?? "",
          });
          return Snapshot.parse(answer.body);
        };
        if (!scenario.off) {
          await postHook(home, project);
          let seen = "";
          await until("the sources settled", async () => {
            const { health, sessions } = await snapshot();
            seen = JSON.stringify({ health, titles: sessions.map((s) => s.title) });
            if (health.swttch !== (scenario.noSwttch ? "absent" : "ok")) return false;
            if (health.lastHookAt === null) return false;
            if (scenario.pollFails) return health.agentsPoll === "failing";
            return health.lastPollAt !== null && sessions.length === 1;
          }).catch((error: unknown) => {
            throw new Error(`${String(error)} ${seen}`);
          });
        }

        const ctx = testContext(t, offset);
        const doctor = async (args: string[]) => {
          const io = fakeIo();
          const exit = await run(["doctor", ...args], io.io, ctx);
          return `exit ${exit}\n${io.out.join("")}${io.err.join("")}`;
        };
        const status = await runCli(["status"], { home, tty: false });
        const census = await adminRequest(join(home, "admin.sock"), "GET", "/admin/v1/census");
        const text = await doctor([]);
        const json = await doctor(["--json"]);
        const health = (await snapshot()).health;
        expect(await stopCore(core)).toBe(0);
        const hookUrl = scenario.off ? "" : readFileSync(join(home, "hook.url"), "utf8");
        if (scenario.name === "healthy") {
          // What Swttch told is in the plugin's storage, and in `meta` for an older release.
          const db = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
          const value = (sql: string) => (db.prepare(sql).get() as { v: string } | undefined)?.v;
          const own = value(
            "SELECT value_json AS v FROM provider_state WHERE provider = 'claude' AND key = 'swttchCapabilities'",
          );
          const meta = value("SELECT value AS v FROM meta WHERE key = 'swttch_capabilities'");
          db.close();
          expect(JSON.parse(own ?? "null")).toEqual(JSON.parse(meta ?? "{}"));
        }

        const record = normalize(
          [
            `=== ${scenario.name}`,
            "--- status",
            `exit ${status.status}`,
            status.stdout + status.stderr,
            "--- doctor",
            text,
            "--- doctor --json",
            json,
            "--- census",
            `${census.status} ${census.status === 200 ? JSON.stringify(census.body, null, 1) : ""}`,
            "--- health",
            JSON.stringify(health),
            "--- hook.url",
            hookUrl.trim(),
            "--- log",
            ...logShapes(home),
            "",
          ].join("\n"),
          t,
          api,
          BASE_API + 1 + offset,
        );
        records.set(scenario.name, record);
        if (process.env.AGENT_HUB_RECORD_PARITY === "1") {
          writeFileSync(FIXTURE, SCENARIOS.map((s) => records.get(s.name) ?? "").join(""));
        } else {
          expect(record).toBe(recorded(scenario.name));
        }
      });
    }
  },
);
