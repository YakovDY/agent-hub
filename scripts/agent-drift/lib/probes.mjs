// The no-model probes. Each runs in an empty temporary profile (CLAUDE_CONFIG_DIR, HOME) and a temporary
// folder, never touches the user's own files, and makes no model request: with no sign-in a turn stops
// at the authentication error. The turn probe refuses to run unless the profile is signed out.
import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { mergeShapes, shapeOf } from "./shapes.mjs";

export const PROBE_LIMIT_MS = 15_000;

/** Each group answers for several named probes: `{name: shape}`. */
export const GROUPS = {
  controls: ["sdk.controls"],
  turn: ["turn.init", "turn.result", "hooks.payloads", "transcript.rows", "agents.rows"],
  mcp: ["mcp.forms"],
};

/** A fresh empty profile and folder; `env` strips every Claude credential and points the profile at the temp. */
export function sandbox() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "agent-drift-")));
  const dirs = {
    base,
    profile: join(base, "profile"),
    cwd: join(base, "project"),
    home: join(base, "home"),
  };
  for (const dir of [dirs.profile, dirs.home, join(dirs.cwd, ".claude")])
    mkdirSync(dir, { recursive: true });
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_CONFIG_DIR$)/.test(key)) delete env[key];
  env.CLAUDE_CONFIG_DIR = dirs.profile;
  env.HOME = dirs.home;
  return {
    ...dirs,
    env,
    // Claude's own process may still be writing for a moment after close.
    cleanup: async () => {
      for (let i = 0; i < 5; i++) {
        try {
          rmSync(base, { recursive: true, force: true });
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    },
  };
}

/** Rejects after `ms` (the work keeps running until the caller's cleanup). */
export function withLimit(promise, ms, what) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

function openQuery(box, claudeBin, input, extra = {}) {
  return query({
    prompt: input,
    options: {
      cwd: box.cwd,
      persistSession: false,
      settingSources: [],
      pathToClaudeCodeExecutable: claudeBin,
      env: box.env,
      stderr: () => {},
      ...extra,
    },
  });
}

/** An input stream that stays open until `release()`; with `texts` it sends one user turn each. */
function inputStream(texts = []) {
  let release;
  const gate = new Promise((r) => (release = r));
  return {
    release: () => release(),
    async *[Symbol.asyncIterator]() {
      for (const text of texts)
        yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
      await gate;
    },
  };
}

const settled = async (fn) => {
  try {
    return shapeOf(await fn());
  } catch (error) {
    return { threw: String(error?.message ?? error).slice(0, 80) };
  }
};

/** Control answers of an SDK run without a turn. */
async function controls(box, claudeBin) {
  const feed = inputStream();
  const q = openQuery(box, claudeBin, feed);
  try {
    const call = (name, ...args) =>
      typeof q[name] === "function"
        ? q[name](...args)
        : Promise.reject(new Error("no such control"));
    const out = {
      supportedModels: await settled(() => call("supportedModels")),
      supportedCommands: await settled(() => call("supportedCommands")),
      accountInfo: await settled(() => call("accountInfo")),
      usage: await settled(() =>
        call("usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET", { skipBehaviors: true }),
      ),
      settings: await settled(() => call("getSettings")),
    };
    return { "sdk.controls": out };
  } finally {
    feed.release();
    q.close();
  }
}

function run(bin, args, box, ms = PROBE_LIMIT_MS) {
  return new Promise((done) => {
    execFile(
      bin,
      args,
      { cwd: box.cwd, env: box.env, timeout: ms, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        done({ ok: !error, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

function transcriptShapes(profile) {
  const rows = {};
  const walk = (dir) => {
    for (const entry of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".jsonl")) {
        for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
          let row;
          try {
            row = JSON.parse(line);
          } catch {
            continue;
          }
          const type = typeof row?.type === "string" ? row.type : "(none)";
          rows[type] = type in rows ? mergeShapes(rows[type], shapeOf(row)) : shapeOf(row);
        }
      }
    }
  };
  walk(join(profile, "projects"));
  return Object.fromEntries(Object.entries(rows).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** A signed-out turn: the init and result messages, the hooks that fire, the transcript rows, `agents --json` keys. */
async function turn(box, claudeBin, eventNames, requiredFields) {
  const account = await (async () => {
    const feed = inputStream();
    const q = openQuery(box, claudeBin, feed, { settingSources: ["user"] });
    try {
      return await q.accountInfo();
    } finally {
      feed.release();
      q.close();
    }
  })();
  if (account?.tokenSource !== "none" || account?.apiKeySource !== undefined) {
    throw new Error("the temporary profile is not signed out: the turn probe refuses to run");
  }
  const log = join(box.base, "hooks.jsonl");
  const script = join(box.base, "hook.sh");
  writeFileSync(script, `#!/bin/sh\ncat >> "${log}"; echo >> "${log}"\n`);
  chmodSync(script, 0o755);
  writeFileSync(
    join(box.cwd, ".claude", "settings.json"),
    JSON.stringify({
      hooks: Object.fromEntries(
        eventNames.map((e) => [e, [{ hooks: [{ type: "command", command: script }] }]]),
      ),
    }),
  );
  const out = {};
  const feed = inputStream(["hello"]);
  const q = openQuery(box, claudeBin, feed, {
    persistSession: true,
    settingSources: ["user", "project", "local"],
  });
  try {
    for await (const m of q) {
      if (m.type === "system" && m.subtype === "init") out["turn.init"] = shapeOf(m);
      if (m.type === "result") {
        out["turn.result"] = shapeOf(m);
        break;
      }
    }
    // Session-end hooks fire a moment after the result.
    await new Promise((r) => setTimeout(r, 1500));
    const agents = await run(claudeBin, ["agents", "--json"], box, 8000);
    let rows = [];
    try {
      rows = JSON.parse(agents.stdout);
    } catch {}
    out["agents.rows"] = {
      rowKeys: Array.isArray(rows)
        ? [...new Set(rows.flatMap((r) => Object.keys(r ?? {})))].sort()
        : "not a list",
    };
  } finally {
    feed.release();
    q.close();
  }
  const payloads = {};
  const missing = {};
  for (const line of existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []) {
    let p;
    try {
      p = JSON.parse(line);
    } catch {
      continue;
    }
    const name = String(p.hook_event_name ?? "(none)");
    payloads[name] = name in payloads ? mergeShapes(payloads[name], shapeOf(p)) : shapeOf(p);
  }
  for (const [name, shape] of Object.entries(payloads)) {
    const gone = (requiredFields[name] ?? []).filter((f) => !(f in shape));
    if (gone.length > 0) missing[name] = gone;
  }
  out["hooks.payloads"] = {
    fired: Object.fromEntries(Object.entries(payloads).sort(([a], [b]) => (a < b ? -1 : 1))),
    ...(Object.keys(missing).length ? { missingRequired: missing } : {}),
  };
  out["transcript.rows"] = transcriptShapes(box.profile);
  return out;
}

/** `claude mcp add/get/remove` output on the temporary profile, with paths and the server name made generic. */
async function mcpForms(box, claudeBin) {
  const clean = (text) =>
    text.split(box.base).join("<tmp>").replaceAll("agent-drift-probe-server", "<name>").trim();
  const steps = {
    add: ["mcp", "add", "-s", "user", "agent-drift-probe-server", "--", "/bin/echo", "hi"],
    get: ["mcp", "get", "agent-drift-probe-server"],
    remove: ["mcp", "remove", "-s", "user", "agent-drift-probe-server"],
  };
  const out = {};
  for (const [name, args] of Object.entries(steps)) {
    const result = await run(claudeBin, args, box);
    out[name] = { ok: result.ok, text: clean(result.stdout + result.stderr) };
  }
  return { "mcp.forms": out };
}

/** Runs one group in its own sandbox with the limit; `{name: shape}` or throws. */
export async function runGroup(
  group,
  { claudeBin, eventNames, requiredFields },
  limitMs = PROBE_LIMIT_MS,
) {
  const box = sandbox();
  try {
    const work = {
      controls,
      mcp: mcpForms,
      turn: (b, c) => turn(b, c, eventNames, requiredFields),
    }[group];
    return await withLimit(work(box, claudeBin), limitMs, group);
  } finally {
    await box.cleanup();
  }
}
