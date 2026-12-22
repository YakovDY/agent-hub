/**
 * `agent-hub interface try <folder> [--port <n>]` (FB-106): the folder at `/own/` of a second,
 * throwaway hub with invented agents (the reference plugin and its fake agent), so that an
 * interface can be tried without the real hub and real agents. Everything lives in one temporary
 * folder that is removed at the end; the user's `~/.agent-hub` and `~/.claude` are neither read
 * nor written, no real `claude` runs and no network is needed.
 *
 * Triggers make things happen: a name and Enter in the terminal, or a GET on the control address
 * (for a program). That address refuses anything a web page could send.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { AdminPairingCode } from "@agent-hub/contract";
import { checkInterfaceFolder } from "@agent-hub/platform/interface-folder";
import type { Layout } from "@agent-hub/platform/layout";
import { createPaths } from "@agent-hub/platform/paths";
import { adminRequest, adminSocketPath } from "../admin-client.ts";
import { type InstallContext, interfaceGuards } from "../install/context.ts";
import { Exit, type Io } from "../io.ts";

/** The real hub's ports: never taken by a throwaway one. */
const HUB_PORTS = new Set([47800, 47801]);
const LOSE_SECONDS = 30;
const RESTART_PAUSE_MS = 6000;

export function isTryPort(port: number | null): boolean {
  return (
    port !== null && Number.isInteger(port) && port >= 1024 && port <= 65535 && !HUB_PORTS.has(port)
  );
}

/**
 * Why a request to the control address is refused; null when it may pass. A browser names the
 * page's origin (`Origin`, `Sec-Fetch-Site`) on anything a page sends; a program and an address
 * typed by hand do not.
 */
export function controlRefusal(headers: IncomingHttpHeaders, port: number): string | null {
  if (headers.host !== `127.0.0.1:${port}` && headers.host !== `localhost:${port}`) {
    return "unknown host";
  }
  const site = headers["sec-fetch-site"];
  if (headers.origin !== undefined || (site !== undefined && site !== "none")) {
    return "a web page may not use this address";
  }
  return null;
}

/** Where the core, the invented agents and the client library are, for this layout. */
export function tryFiles(layout: Layout) {
  const bundle = layout.kind === "bundle";
  const agents = bundle
    ? join(layout.root, "interface-try-invented-agents")
    : join(layout.root, "examples", "provider-reference");
  const kit = bundle
    ? join(layout.root, "interface-kit")
    : join(layout.root, "packages", "client", "dist", "kit");
  return {
    core: join(layout.packagesDir, "core", "dist", "main.js"),
    plugin: join(agents, "plugin.ts"),
    agent: join(agents, "fake-agent.ts"),
    library: join(kit, "client", "hub-client.js"),
  };
}

interface Library {
  createHub(options: Record<string, unknown>): {
    readonly view: string;
    start(): void;
    stop(): void;
    auth: { pair(code: string, name: string): Promise<unknown> };
    command(name: string, input: unknown): Promise<unknown>;
  };
  memoryStore(): unknown;
}

/** A first start in a fresh Windows profile takes far longer than one on a Mac (about 1 s). */
const START_MS = 90_000;

const PROJECTS = ["garden-shop", "recipe-box", "trail-maps"];
const SESSIONS = [
  ["cart", 0, "Fix the cart total", "idle"],
  ["mail", 0, "Order e-mails in two languages", "busy"],
  ["search", 1, "Search by ingredient", "busy"],
  ["photos", 1, "Smaller photos <img src=x onerror=alert(1)>", "idle"],
  ["gpx", 2, "Import of GPX files", "busy"],
] as const;
const REQUESTS = [
  "npm test -- cart",
  "rm -rf build && npm run build",
  "git push origin main",
  `node scripts/import.js ${"--file data/track.gpx ".repeat(12)}`,
];
const ACTIVITIES = ["read", "run", "write", "search"];
/** What an agent was told that a person did not type: not shown by `log`. */
const TOLD = new Set(["message", "launch", "continue", "answer", "interrupt", "stop", "set_model"]);

const TRIGGERS: ReadonlyArray<readonly [name: string, what: string]> = [
  ["code", "a new pairing code"],
  ["request", "an agent asks for permission"],
  ["question", "an agent asks a question"],
  ["finish", "an agent finishes and says something"],
  ["finish-several", "three agents finish"],
  ["alert", "an agent gets an alert, or loses it"],
  ["sleep", "an agent falls asleep (it can be continued)"],
  ["lost", `answers to commands are lost for ${LOSE_SECONDS} s; "lost off" ends it`],
  ["restart", `the hub stops for ${RESTART_PAUSE_MS / 1000} s and starts again`],
  ["log", "what reached the agents"],
];

interface Row {
  id: string;
  status: string;
}

/** A newline-JSON call of the fake agent: one connection per command. */
function agentCall(socket: string, cmd: string, body: Record<string, unknown> = {}) {
  return new Promise<Record<string, unknown>>((done, fail) => {
    const connection = createConnection(socket);
    let text = "";
    connection.setTimeout(5000, () => connection.destroy(new Error("the invented agent is stuck")));
    connection.once("error", fail);
    connection.once("close", () => fail(new Error("the invented agent closed the connection")));
    connection.on("data", (chunk) => {
      text += String(chunk);
      // A watcher also gets events: the reply is the line with our `rid`.
      for (const line of text.split("\n").slice(0, -1)) {
        const message = JSON.parse(line) as Record<string, unknown>;
        if (message.rid !== 1) continue;
        done(message);
        connection.destroy();
      }
    });
    connection.write(`${JSON.stringify({ rid: 1, cmd, ...body })}\n`);
  });
}

function freePort(wanted: number): Promise<number | null> {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(null));
    server.listen(wanted, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

/** What the system's own programs need; PowerShell hangs in Windows without some of them. */
const SYSTEM_VARIABLES = [
  ...["TMPDIR", "TEMP", "TMP", "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "OS"],
  ...["ProgramData", "ALLUSERSPROFILE", "PUBLIC", "ProgramFiles", "ProgramFiles(x86)"],
  ...["ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432"],
  ...["NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "COMPUTERNAME", "USERNAME", "USERDOMAIN"],
  "PSModuleAnalysisCachePath",
];

/** Nothing of the user's: an own home, and a `PATH` without `claude` or `tailscale`. */
export function coreEnv(
  tmp: string,
  from: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  // Git Bash writes the names of Windows in capitals.
  const given = new Map(Object.entries(from).map(([name, value]) => [name.toLowerCase(), value]));
  const home = join(tmp, "home");
  const root = given.get("systemroot") ?? "C:\\Windows";
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    // The user's own: PowerShell keeps its list of modules there and takes minutes without it. The
    // hub looks there only for its install, which `AGENT_HUB_INSTALL_ROOT` names.
    LOCALAPPDATA: given.get("localappdata") ?? join(home, "AppData", "Local"),
    PATH: platform === "win32" ? `${root}\\System32;${root}` : "/usr/bin:/bin",
    AGENT_HUB_HOME: join(tmp, "s"),
    AGENT_HUB_INSTALL_ROOT: join(tmp, "install"),
    AGENT_HUB_THROWAWAY: "1",
  };
  for (const name of SYSTEM_VARIABLES) {
    const value = given.get(name.toLowerCase());
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export async function tryInterface(
  folder: string,
  wantedPort: number | null,
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  const dir = resolve(createPaths({ env: ctx.env }).expandHome(folder));
  const check = checkInterfaceFolder(dir, interfaceGuards(ctx));
  const fail = (text: string) => {
    io.err(`agent-hub interface try: ${text}\n`);
    return Exit.error;
  };
  if (!check.ok) {
    return fail(
      `${dir}: ${check.problem}.\nGive a folder of its own that holds only the built interface, ` +
        "with index.html in it.",
    );
  }
  const files = tryFiles(ctx.layout);
  const missing = Object.values(files).find((file) => !existsSync(file));
  if (missing !== undefined) {
    const how =
      ctx.layout.kind === "bundle" ? "Reinstall or update the hub." : "Build first: npm run build.";
    return fail(`${missing} is not there. ${how}`);
  }
  const port = await freePort(wantedPort ?? 0);
  if (port === null || HUB_PORTS.has(port)) return fail(`port ${wantedPort} is not free`);

  // Short: a Unix socket path holds at most 103 bytes.
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "ah-try-")));
  const socket =
    process.platform === "win32" ? `\\\\.\\pipe\\ah-try-${process.pid}` : join(tmp, "a.sock");
  const children = new Set<ChildProcess>();
  const remove = () => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  const atExit = () => {
    for (const child of children) child.kill("SIGKILL");
    remove();
  };
  process.once("exit", atExit);
  let stop: (code: Exit) => void = () => {};
  const stopped = new Promise<Exit>((done) => {
    stop = done;
  });
  const onSignal = () => stop(Exit.ok);
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, onSignal);
  const timers: NodeJS.Timeout[] = [];
  const closers: Array<() => void> = [];

  const end = (child: ChildProcess) =>
    new Promise<void>((done) => {
      children.delete(child);
      if (child.exitCode !== null || child.signalCode !== null) return done();
      const force = setTimeout(() => child.kill("SIGKILL"), 5000);
      child.once("exit", () => {
        clearTimeout(force);
        done();
      });
      child.kill("SIGTERM");
    });

  try {
    for (const name of ["home", "s", "install", ...PROJECTS.map((p) => join("projects", p))]) {
      mkdirSync(join(tmp, name), { recursive: true, mode: 0o700 });
    }
    const env = coreEnv(tmp, ctx.env);
    if (env.APPDATA) mkdirSync(env.APPDATA, { recursive: true });

    const agent = spawn(
      process.execPath,
      [files.agent, "--socket", socket, "--auto", "--exit-with-parent"],
      { env, cwd: tmp, stdio: ["pipe", "pipe", "ignore"] },
    );
    children.add(agent);
    await new Promise<void>((done, failed) => {
      agent.stdout?.once("data", () => done());
      agent.once("error", failed);
      agent.once("exit", () => failed(new Error("the invented agent did not start")));
    });

    writeFileSync(
      join(tmp, "s", "config.json"),
      JSON.stringify({
        configVersion: 2,
        providers: [files.plugin],
        providerOptions: { reference: { agentSocket: socket } },
        apiPort: port,
        hookPort: 0,
        interfaceDir: check.root,
        updates: { auto: false, source: join(tmp, "no-updates") },
        pushEnabled: false,
        loginShellPath: false,
        swttch: { enabled: false },
      }),
    );
    const local = `http://localhost:${port}`;
    const adminSock = adminSocketPath(env);

    /** The end of the core's log: why it did not start or stopped. */
    const lastLog = () => {
      try {
        const dir = join(tmp, "s", "logs");
        const newest = readdirSync(dir).sort().at(-1);
        return newest ? `\n${readFileSync(join(dir, newest), "utf8").slice(-2500).trim()}` : "";
      } catch {
        return "";
      }
    };

    let core: ChildProcess | null = null;
    let restarting = false;
    const startCore = async () => {
      let said = "";
      const child = spawn(process.execPath, [files.core], {
        env,
        cwd: tmp,
        // Its stdin ends with this process, and the core then stops by itself.
        stdio: ["pipe", "ignore", "pipe"],
      });
      core = child;
      children.add(child);
      child.stderr?.on("data", (chunk) => {
        said = (said + String(chunk)).slice(-2000);
      });
      child.once("exit", () => {
        children.delete(child);
        if (core !== child || restarting) return;
        io.err(`agent-hub interface try: the throwaway hub stopped. ${said.trim()}${lastLog()}\n`);
        stop(Exit.error);
      });
      const deadline = Date.now() + START_MS;
      for (;;) {
        if (child.exitCode !== null)
          throw new Error(`the throwaway hub did not start. ${said}${lastLog()}`);
        try {
          if ((await fetch(`http://127.0.0.1:${port}/api/meta`)).ok) return;
        } catch {
          // not up yet
        }
        if (Date.now() > deadline)
          throw new Error(`the throwaway hub did not answer. ${said}${lastLog()}`);
        await new Promise((done) => setTimeout(done, 100));
      }
    };
    await startCore();

    const pairingCode = async () =>
      AdminPairingCode.parse(
        await adminRequest("POST", "/admin/v1/pairing-codes", { socketPath: adminSock }),
      ).code;
    const pairing = async () => {
      const code = await pairingCode();
      return [
        `Pairing code: ${code} (works once, for 5 minutes)`,
        `Your interface, paired by the link: ${local}/own/#code=${code}`,
        `The standard pairing page:          ${local}/pair#code=${code}`,
      ].join("\n");
    };

    // The stand adds its projects as a device of its own, with the library of the start kit.
    const library = (await import(pathToFileURL(files.library).href)) as Library;
    const hub = library.createHub({
      baseUrl: `http://127.0.0.1:${port}`,
      store: library.memoryStore(),
    });
    await hub.auth.pair(await pairingCode(), "interface try");
    hub.start();
    for (let waited = 0; hub.view !== "data"; waited += 100) {
      if (waited > 15_000) throw new Error("the stand could not sign in to its hub");
      await new Promise((done) => setTimeout(done, 100));
    }
    const roots = PROJECTS.map((name) => join(tmp, "projects", name));
    for (const path of roots) await hub.command("projects.register", { path });
    hub.stop();

    const call = (cmd: string, body?: Record<string, unknown>) => agentCall(socket, cmd, body);
    const emit = (event: Record<string, unknown>) => call("script.emit", { event });
    const say = (session: string, text: string, role = "assistant") =>
      call("script.line", { session, role, text });
    const held = async () => {
      const answer = await call("watch");
      return {
        sessions: answer.sessions as Row[],
        asks: answer.asks as Array<{ key: string; id: string }>,
      };
    };
    for (const [id, project, title, status] of SESSIONS) {
      await emit({ ev: "session", id, cwd: roots[project], title, status });
    }
    await say("cart", "The total in the cart ignores the discount.", "user");
    await say(
      "cart",
      "I found it: the discount is applied after rounding.\nShall I run the tests?",
    );
    await say("gpx", "Read tracks from GPX files.", "user");

    let asked = 0;
    const ask = async (kind: "permission" | "question") => {
      const { sessions, asks } = await held();
      const free = sessions.filter((s) => !asks.some((a) => a.id === s.id));
      const session = free[asked % free.length];
      if (!session) return "every agent waits already: answer one first";
      asked += 1;
      const input = REQUESTS[(asked - 1) % REQUESTS.length];
      await emit({
        ev: "ask",
        key: `k${asked}`,
        id: session.id,
        type: kind,
        ...(kind === "permission"
          ? { tool: "shell", input }
          : {
              tool: "ask_user",
              questions: [
                {
                  text: "Which way should I go?",
                  header: "Approach",
                  options: [
                    { label: "Small change", note: "Only what was asked" },
                    { label: "Rewrite", note: "Cleaner, and more to review" },
                  ],
                },
              ],
            }),
      });
      await emit({ ev: "session", id: session.id, status: "blocked" });
      return `"${session.id}" ${kind === "question" ? "asks a question" : `asks to run: ${input}`}`;
    };
    let finished = 0;
    const finish = async (many: number) => {
      const { sessions, asks } = await held();
      const free = sessions.filter((s) => !asks.some((a) => a.id === s.id));
      const order = [...free].sort(
        (a, b) => Number(b.status === "busy") - Number(a.status === "busy"),
      );
      const done: string[] = [];
      for (const session of order.slice(0, many)) {
        finished += 1;
        await emit({ ev: "session", id: session.id, status: "busy" });
        await say(session.id, `Done, part ${finished}. The tests pass; please look at the change.`);
        await emit({ ev: "session", id: session.id, status: "idle" });
        done.push(`"${session.id}"`);
      }
      return done.length > 0 ? `finished: ${done.join(", ")}` : "every agent waits for an answer";
    };
    let alerted = false;
    const toggleAlert = async () => {
      alerted = !alerted;
      await emit({ ev: "alert", id: "search", alert: alerted ? "turn_error" : null });
      return alerted ? 'alert on "search": the last turn failed' : 'the alert of "search" is gone';
    };
    const fallAsleep = async () => {
      const { sessions, asks } = await held();
      const session = [...sessions]
        .reverse()
        .find((s) => s.status === "idle" && !asks.some((a) => a.id === s.id));
      if (!session) return 'no agent is idle: "finish" one first';
      await emit({ ev: "session", id: session.id, status: "gone" });
      return `"${session.id}" is asleep`;
    };
    const lose = async (seconds: number) => {
      await adminRequest("POST", "/admin/v1/debug/lose-answers", {
        socketPath: adminSock,
        body: { seconds },
      });
      return seconds > 0
        ? `for ${seconds} s commands run, but their answers are lost ("lost off" ends it)`
        : "answers arrive again";
    };
    const restart = async () => {
      restarting = true;
      try {
        if (core) await end(core);
        await new Promise((done) => setTimeout(done, RESTART_PAUSE_MS));
        await startCore();
      } finally {
        restarting = false;
      }
      return `the hub was down for ${RESTART_PAUSE_MS / 1000} s and runs again`;
    };
    const log = async () => {
      const { inbox } = await call("script.inbox");
      const told = (inbox as Array<Record<string, unknown>>)
        .filter((request) => TOLD.has(String(request.cmd)))
        .map(({ rid: _rid, ...request }) => JSON.stringify(request));
      return told.length > 0 ? told.join("\n") : "nothing reached the agents yet";
    };
    const actions: Record<string, (argument: string) => Promise<string>> = {
      code: pairing,
      request: () => ask("permission"),
      question: () => ask("question"),
      finish: () => finish(1),
      "finish-several": () => finish(3),
      alert: toggleAlert,
      sleep: fallAsleep,
      lost: (argument) => lose(argument === "off" ? 0 : LOSE_SECONDS),
      restart,
      log,
    };

    // One at a time: a restart must not be crossed by another trigger.
    let queue: Promise<unknown> = Promise.resolve();
    const trigger = (name: string, argument = ""): Promise<string> | null => {
      const action = Object.hasOwn(actions, name) ? actions[name] : undefined;
      if (!action) return null;
      const run = queue.then(() => action(argument));
      queue = run.catch(() => {});
      return run;
    };

    // The invented agents live on: they work, and go on after an answer.
    let answered = 0;
    let beat = 0;
    const live = async () => {
      const { inbox } = await call("script.inbox");
      const answers = (inbox as Array<Record<string, unknown>>).filter((r) => r.cmd === "answer");
      const { sessions, asks } = await held();
      for (const answer of answers.slice(answered)) {
        for (const session of sessions) {
          if (session.status !== "blocked" || asks.some((a) => a.id === session.id)) continue;
          await say(
            session.id,
            answer.behavior === "allow" ? "Thank you, I go on." : "Understood, I will not.",
          );
          await emit({ ev: "session", id: session.id, status: "busy" });
        }
      }
      answered = answers.length;
      beat += 1;
      const busy = sessions.filter((s) => s.status === "busy");
      const session = busy[beat % busy.length];
      if (session && beat % 3 === 0) {
        const kind = ACTIVITIES[beat % ACTIVITIES.length];
        await emit({ ev: "tool", id: session.id, kind, tool: kind });
      }
    };
    let living = false;
    timers.push(
      setInterval(() => {
        if (living) return;
        living = true;
        void live()
          .catch(() => {})
          .finally(() => {
            living = false;
          });
      }, 1000),
    );
    await ask("permission");

    const token = randomBytes(12).toString("hex");
    let controlPort = 0;
    const control = createServer((request, response) => {
      const answer = (status: number, text: string) => {
        response.writeHead(status, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        response.end(`${text}\n`);
      };
      const refusal = controlRefusal(request.headers, controlPort);
      if (refusal !== null) return answer(403, refusal);
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const [, given, name = "", argument = ""] = url.pathname.split("/");
      if (given !== token) return answer(404, "not found");
      if (name === "") return answer(200, TRIGGERS.map(([n, what]) => `${n}: ${what}`).join("\n"));
      const run = trigger(name, argument);
      if (run === null) return answer(404, `no such trigger: ${name}`);
      run.then(
        (text) => answer(200, text),
        (error: unknown) => answer(500, error instanceof Error ? error.message : String(error)),
      );
    });
    await new Promise<void>((done, failed) => {
      control.once("error", failed);
      control.listen(0, "127.0.0.1", done);
    });
    const address = control.address();
    controlPort = typeof address === "object" && address !== null ? address.port : 0;
    closers.push(() => {
      control.closeAllConnections();
      control.close();
    });
    const controlUrl = `http://127.0.0.1:${controlPort}/${token}`;

    io.out(
      [
        "A throwaway hub with invented agents. Your real hub and agents are not touched.",
        "",
        `Interface: ${local}/own/   (standard: ${local}/?ui=standard)`,
        `Folder:    ${check.root} (a changed file shows with a reload)`,
        await pairing(),
        "",
        "Type a name and Enter, or call the control address (for a program):",
        `  ${controlUrl}/<name>`,
        ...TRIGGERS.map(([name, what]) => `  ${name.padEnd(16)}${what}`),
        "",
        "Ctrl+C ends it and removes everything it made.",
        "",
      ].join("\n"),
    );

    const lines = createInterface({ input: process.stdin, terminal: false });
    closers.push(() => {
      lines.close();
      process.stdin.pause();
    });
    lines.on("line", (line) => {
      const [name = "", argument] = line.trim().split(/\s+/);
      if (name === "") return;
      const run = trigger(name, argument);
      if (run === null) {
        io.out(`Names: ${TRIGGERS.map(([n]) => n).join(", ")}\n`);
        return;
      }
      run.then(
        (text) => io.out(`${text}\n`),
        (error: unknown) => io.err(`${error instanceof Error ? error.message : error}\n`),
      );
    });

    const code = await stopped;
    // A restart under way would start a core after the others are gone.
    await queue;
    return code;
  } finally {
    for (const timer of timers) clearInterval(timer);
    for (const close of closers) close();
    await Promise.all([...children].map(end));
    remove();
    process.removeListener("exit", atExit);
    for (const signal of signals) process.removeListener(signal, onSignal);
  }
}
