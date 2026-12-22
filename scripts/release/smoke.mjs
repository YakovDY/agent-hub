#!/usr/bin/env node
// node scripts/release/smoke.mjs <archive or folder>: unpack, fetch the Agent SDK the bundle pins
// with its own Node from the npm registry (needs a network, FB-105), load the session host, start
// the core from it on a throwaway state folder and a free port offset, check /api/meta, the web
// client, `agent-hub --help` and the start kit (`interface create`, `set`, `/own/`, `try`), stop it. For
// the host's own platform. The copy is laid out as an install: `<work>/install/versions/<version>`.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SDK_PACKAGE } from "./lib/sdk.mjs";
import { readZip } from "./lib/zip.mjs";

/** Puts a copy of the source at `<into>/<name>`: completing a version writes into it. */
function unpack(source, into) {
  mkdirSync(into, { recursive: true });
  if (statSync(source).isDirectory()) {
    const copy = join(into, "bundle");
    cpSync(source, copy, { recursive: true, verbatimSymlinks: true });
    return copy;
  }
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
    const unpacked = unpack(resolve(source), join(work, "unpacked"));
    const bundle = JSON.parse(readFileSync(join(unpacked, "bundle.json"), "utf8"));
    // Where an install puts it: the CLI finds what the bundle carries from there.
    const root = join(work, "install", "versions", bundle.version);
    mkdirSync(dirname(root), { recursive: true });
    renameSync(unpacked, root);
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

    // FB-105: the archive carries no SDK; the bundle's own code and Node put the pinned one in.
    const sdk = join(root, "node_modules", ...SDK_PACKAGE.split("/"));
    check(
      "no Agent SDK in the archive",
      !existsSync(sdk) && bundle.npm?.length === 1,
      `pin ${bundle.npm?.[0]?.version ?? "missing"}`,
    );
    const bundled = (code, ...args) =>
      spawnSync(exe, ["--input-type=module", "-e", code, ...args], {
        env,
        encoding: "utf8",
        timeout: 360000,
      });
    const url = (...parts) => pathToFileURL(join(...parts)).href;
    const completed = bundled(
      "const [dir, from] = process.argv.slice(1);\n" +
        "const { completeVersion } = await import(from);\n" +
        "console.log((await completeVersion(dir)).fetched.join());",
      root,
      url(pkg("platform"), "dist", "npm-package.js"),
    );
    check(
      "Agent SDK from the npm registry",
      completed.status === 0 && existsSync(join(sdk, "package.json")),
      (completed.stdout || completed.stderr).trim().slice(-400),
    );
    const loaded = bundled(
      "const [sdk, host] = process.argv.slice(1);\n" +
        "const api = await import(sdk);\n" +
        "if (typeof api.query !== 'function' || typeof api.listSessions !== 'function') process.exit(3);\n" +
        "await import(host);",
      url(sdk, "sdk.mjs"),
      url(pkg("session-host"), "dist", "host.js"),
    );
    check("session host loads", loaded.status === 0, loaded.stderr.trim().slice(-400));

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

    const cli = (...args) =>
      spawnSync(exe, [join(pkg("cli"), "bin", "agent-hub.mjs"), ...args], {
        env,
        encoding: "utf8",
        timeout: 60000,
      });
    const own = join(userHome, "my interface");
    for (const args of [
      ["interface", "create", own],
      ["interface", "set", join(own, "site")],
    ]) {
      const r = cli(...args);
      check(
        `agent-hub ${args.slice(0, 2).join(" ")}`,
        r.status === 0,
        r.status === 0 ? "" : (r.stderr || r.stdout).trim().slice(-400),
      );
    }

    // `interface try`: its own throwaway hub and invented agents, from the bundle alone.
    const stand = spawn(
      exe,
      [join(pkg("cli"), "bin", "agent-hub.mjs"), "interface", "try", join(own, "site")],
      { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const standGone = new Promise((done) => stand.once("exit", done));
    let printed = "";
    for (const stream of [stand.stdout, stand.stderr]) {
      stream.on("data", (d) => {
        printed += d;
      });
    }
    try {
      for (let i = 0; i < 300 && !printed.includes("Ctrl+C") && stand.exitCode === null; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const control = /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]+/.exec(printed)?.[0];
      const local = /http:\/\/localhost:\d+(?=\/own\/)/.exec(printed)?.[0];
      check("interface try starts", Boolean(control && local), printed.slice(-400));
      const asked = await (await fetch(`${control}/request`)).text();
      const shown = await fetch(`${local.replace("localhost", "127.0.0.1")}/own/`);
      check("interface try serves and triggers", shown.ok && asked.includes("asks"), asked.trim());
    } finally {
      stand.kill("SIGINT");
      await standGone;
    }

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
    for (const path of ["/own/", "/own/hub-client.js"]) {
      const r = await fetch(`${base}${path}`);
      const text = await r.text();
      check(`own interface ${path}`, r.ok && text.length > 0, `HTTP ${r.status}`);
    }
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
