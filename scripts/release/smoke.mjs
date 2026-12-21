#!/usr/bin/env node
// node scripts/release/smoke.mjs <archive or folder>: unpack, start the core from it on a throwaway
// state folder and a free port offset, check /api/meta, the web client and `agent-hub --help`, stop it.
// For the host's own platform.
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readZip } from "./lib/zip.mjs";

function unpack(source, into) {
  if (statSync(source).isDirectory()) return source;
  mkdirSync(into, { recursive: true });
  if (source.endsWith(".zip")) {
    for (const [name, entry] of readZip(readFileSync(source))) {
      const target = join(into, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, entry.data(), { mode: entry.mode || 0o644 });
    }
  } else {
    const r = spawnSync("tar", ["-xzf", source, "-C", into], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`tar failed: ${r.stderr}`);
  }
  const tops = readdirSync(into);
  if (tops.length !== 1) throw new Error(`expected one top folder, found ${tops.join(", ")}`);
  return join(into, tops[0]);
}

const portFree = (port) =>
  new Promise((done) => {
    const s = createServer().once("error", () => done(false));
    s.listen(port, "127.0.0.1", () => s.close(() => done(true)));
  });

/** Offsets from 3000 up: the hub's own 47800 and 47801 stay out of reach. */
async function freeOffset() {
  for (let offset = 3000 + Math.floor(Math.random() * 500); offset < 9000; offset += 7) {
    if ((await portFree(47800 + offset)) && (await portFree(47801 + offset))) return offset;
  }
  throw new Error("no free port offset");
}

export async function smoke(source) {
  const work = mkdtempSync(join(tmpdir(), "agent-hub-smoke-"));
  let core = null;
  const steps = [];
  const check = (name, ok, detail = "") => {
    steps.push({ name, ok, detail });
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
    if (!ok) throw new Error(`${name} failed`);
  };
  try {
    const root = unpack(resolve(source), join(work, "unpacked"));
    const bundle = JSON.parse(readFileSync(join(root, "bundle.json"), "utf8"));
    check("bundle.json", bundle.schema === 1, `${bundle.version} ${bundle.platform}`);
    const exe =
      process.platform === "win32"
        ? join(root, "node", "node.exe")
        : join(root, "node", "bin", "node");
    const pkg = (name) => join(root, "node_modules", "@agent-hub", name);

    const offset = await freeOffset();
    const home = join(work, "state");
    mkdirSync(home);
    const userHome = join(work, "home");
    mkdirSync(userHome);
    // A clean environment: nothing of the caller's Claude, XDG, Node or hub settings leaks in.
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^(AGENT_HUB_|XDG_)/.test(key) || key === "CLAUDE_CONFIG_DIR" || key === "NODE_OPTIONS") {
        delete env[key];
      }
    }
    Object.assign(env, {
      AGENT_HUB_HOME: home,
      AGENT_HUB_PORT_OFFSET: String(offset),
      HOME: userHome,
      USERPROFILE: userHome,
    });

    const help = spawnSync(exe, [join(pkg("cli"), "bin", "agent-hub.mjs"), "--help"], {
      env,
      encoding: "utf8",
      timeout: 30000,
    });
    check(
      "agent-hub --help",
      help.status === 0 && /agent-hub/.test(help.stdout + help.stderr),
      `exit ${help.status}`,
    );

    core = spawn(exe, [join(pkg("core"), "dist", "main.js")], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    core.stdout.on("data", (d) => {
      output += d;
    });
    core.stderr.on("data", (d) => {
      output += d;
    });
    const base = `http://127.0.0.1:${47800 + offset}`;
    let meta = null;
    for (let i = 0; i < 100 && meta === null; i++) {
      if (core.exitCode !== null) break;
      try {
        const r = await fetch(`${base}/api/meta`);
        if (r.ok) meta = await r.json();
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    check(
      "/api/meta",
      meta !== null,
      meta ? JSON.stringify(meta).slice(0, 120) : output.slice(-400),
    );
    const page = await fetch(`${base}/`);
    const html = await page.text();
    check(
      "web client",
      page.ok && /<html/i.test(html),
      `HTTP ${page.status}, ${html.length} bytes`,
    );
  } finally {
    if (core && core.exitCode === null) {
      core.kill();
      await new Promise((r) => (core.exitCode !== null ? r() : core.once("exit", r)));
    }
    rmSync(work, { recursive: true, force: true });
  }
  return steps;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) {
    console.error("usage: node scripts/release/smoke.mjs <archive or folder>");
    process.exit(2);
  }
  smoke(process.argv[2]).then(
    () => console.log("smoke passed"),
    (error) => {
      console.error(`smoke failed: ${error.message}`);
      process.exit(1);
    },
  );
}
