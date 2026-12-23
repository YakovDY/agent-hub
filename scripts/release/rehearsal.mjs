#!/usr/bin/env node
// npm run release:rehearsal -- [--keep] [--continue] [--only a,b,...] [--reuse <kept folder>]
// FB-98/FB-64 rehearsal: the installer and the updater against a real systemd (Docker, not part
// of `npm test`; needs Docker; about 22 minutes, much of it the time the updater gives a core
// that never answers). FB-105: releases leave the Agent SDK out, so a local server plays the npm
// registry, and the step from the published 0.3.1 (which carried the SDK) is run.
//
// 1. A temporary clone of HEAD gets throwaway test keys (never ~/.agent-hub-release), is built
//    once, and the release code packs and signs five linux-arm64 bundles from it: 0.1.1, 0.1.2
//    (one more migration), 0.1.3 (its core exits at once), 0.1.4 (answers for 20 s, then exits),
//    0.1.5 (a different settings fingerprint); and 0.4.0, HEAD as it is. A second clone at
//    0.3.1's commit builds that version with its own release code. The pinned SDK file is downloaded
//    from npm here, on the host, once.
// 2. One container (Ubuntu 24.04, systemd as PID 1, user `tester` with a user session, no
//    network, the bundles mounted read-only) runs the steps a to k and prints one line each.
//    j1 to j6 are the step from 0.3.1; k is a first install with the SDK's file at hand; l is
//    FB-94: changed settings of Claude's plugin across an update and a rollback; m is FB-108:
//    an update that installs itself (about 14 minutes, only with `--only m`).
// 3. The container and every temporary file are removed, also after a failure, unless --keep.
import { spawnSync } from "node:child_process";
import { createHash, createPrivateKey } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { buildKit, buildRelease, installDeps } from "./build.mjs";
import { KEY_FILES, makeKeys, publicRaw, writePublicKeys } from "./lib/keys.mjs";
import { SDK_PACKAGE, sdkPaths, sdkPin } from "./lib/sdk.mjs";

const REPO = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const HERE = fileURLToPath(new URL("./rehearsal/", import.meta.url));
const PLATFORM = "linux-arm64";
const API = 47800;
/** A hook port that is not the default: a changed setting. */
const HOOK = 47855;
/** The stand-in for the npm registry, inside the container. */
const REGISTRY = "http://127.0.0.1:8098";
/** The last version that carried the SDK, and the first of this rehearsal without it. */
const OLD = "0.3.1";
// Its commit in this history: the tag v0.3.1 stayed in the first, private repository.
const OLD_COMMIT = "27e201e6bf0c9397c33af6fbe8e9da791f78d4fe";
const NEXT = "0.4.0";
const USER = "tester";
const UID = 1500;
const T0 = Date.now();
const seconds = (since) => `${((Date.now() - since) / 1000).toFixed(1)} s`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (text) => console.log(text);
const note = (text) => console.error(`[rehearsal ${seconds(T0)}] ${text}`);

function host(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options });
  if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
  return r;
}
function hostOk(cmd, args, options) {
  const r = host(cmd, args, options);
  if (r.status !== 0) {
    throw new Error(
      `${cmd} ${args.join(" ")} failed (${r.status}): ${(r.stderr || r.stdout).trim().slice(-800)}`,
    );
  }
  return r.stdout;
}

/** The bundles of HEAD: what each one changes in the code that the release code packs. */
export const VERSIONS = ["0.1.1", "0.1.2", "0.1.3", "0.1.4", "0.1.5", NEXT];

/** Prepends to the core's entry: it exits `afterMs` after the start, except for `--check-store`. */
export function exitPatch(afterMs) {
  return `if (process.argv[2] !== "--check-store") setTimeout(() => process.exit(3), ${afterMs});\n`;
}

function patchCore(src, afterMs) {
  const main = join(src, "packages/core/dist/main.js");
  const text = readFileSync(main, "utf8");
  const shebang = text.startsWith("#!") ? text.slice(0, text.indexOf("\n") + 1) : "";
  writeFileSync(main, shebang + exitPatch(afterMs) + text.slice(shebang.length));
}

function addMigration(src) {
  const dir = join(src, "packages/core/migrations");
  const next = readdirSync(dir).filter((n) => /^\d{4}-.*\.sql$/.test(n)).length + 1;
  writeFileSync(
    join(dir, `${String(next).padStart(4, "0")}-rehearsal-note.sql`),
    "-- rehearsal: one harmless extra migration, so that the schema grows\nCREATE TABLE rehearsal_note (id INTEGER PRIMARY KEY, note TEXT);\n",
  );
}

async function buildBundles(T, log) {
  const clone = join(T, "clone");
  const keysHome = join(T, "keys");
  const keysFile = join(clone, "packages/platform/src/release-keys.ts");
  const git = (...a) =>
    hostOk("git", [
      "-C",
      clone,
      "-c",
      "user.name=rehearsal",
      "-c",
      "user.email=rehearsal@invalid",
      ...a,
    ]);
  let changedDeps = true;
  if (existsSync(clone)) {
    // --reuse: the same clone and keys, moved to the checkout's HEAD (a rebuild after a fix).
    const before = git("rev-parse", "HEAD~1").trim();
    git("fetch", "-q", REPO, "HEAD");
    git("reset", "-q", "--hard", "FETCH_HEAD");
    changedDeps = git("diff", "--name-only", before, "HEAD").includes("package-lock.json");
    const publics = KEY_FILES.map((file) =>
      publicRaw(createPrivateKey(readFileSync(join(keysHome, file)))),
    );
    writePublicKeys(keysFile, publics);
  } else {
    hostOk("git", ["clone", "-q", "--no-hardlinks", REPO, clone]);
    makeKeys({ home: keysHome, keysFile });
  }
  const head = git("rev-parse", "HEAD").trim();
  note(`clone of ${head.slice(0, 10)}`);
  git("add", "packages/platform/src/release-keys.ts");
  git("commit", "-q", "-m", "rehearsal: throwaway test keys");
  const signKey = createPrivateKey(readFileSync(join(keysHome, "key1.pem")));

  let started = Date.now();
  for (const [what, args] of [
    ["npm ci", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]],
    ["npm run build", ["run", "build"]],
  ]) {
    if (what === "npm ci" && !changedDeps) continue;
    const r = host("npm", args, { cwd: clone });
    writeFileSync(join(log, `${what.replaceAll(" ", "-")}.log`), r.stdout + r.stderr);
    if (r.status !== 0) throw new Error(`${what} in the clone failed; see ${log}`);
    note(`${what}: ${seconds(started)}`);
    started = Date.now();
  }
  const depsDir = join(T, "deps");
  if (changedDeps || !existsSync(depsDir)) {
    rmSync(depsDir, { recursive: true, force: true });
    mkdirSync(depsDir);
    installDeps(clone, depsDir);
  }
  note(`production dependencies: ${seconds(started)}`);

  const releases = join(T, "mount", "releases");
  rmSync(releases, { recursive: true, force: true });
  const fingerprint5 = createHash("sha256").update("rehearsal fingerprint of 0.1.5").digest("hex");
  const prepare = (version) => async (src) => {
    for (const name of readdirSync(join(clone, "packages"))) {
      const dist = join(clone, "packages", name, "dist");
      if (existsSync(dist)) cpSync(dist, join(src, "packages", name, "dist"), { recursive: true });
    }
    if (version !== "0.1.1" && version !== NEXT) addMigration(src);
    if (version === "0.1.3") patchCore(src, 0);
    if (version === "0.1.4") patchCore(src, 20_000);
  };
  const manifests = {};
  for (const version of VERSIONS) {
    started = Date.now();
    const built = await buildRelease({
      repo: clone,
      version,
      platforms: [PLATFORM],
      out: join(releases, version),
      signKey,
      depsDir,
      prepare: prepare(version),
      // The worktree of this rehearsal has no dependencies: the clone builds the kit.
      kit: (_src, v, to) => buildKit(clone, v, to),
      ...(version === "0.1.5" ? { fingerprint: async () => fingerprint5 } : {}),
    });
    manifests[version] = built.manifest;
    const file = join(releases, version, built.manifest.files[0].name);
    assert(sdkPaths(file).length === 0, `bundle ${version} holds the Agent SDK`);
    note(
      `bundle ${version}: ${seconds(started)}, ${built.manifest.files[0].size} bytes, no Agent SDK`,
    );
  }
  await buildOld(T, log, keysHome, signKey);
  const pin = sdkPin(clone);
  await registryFiles(T, pin);
  return { clone, head, manifests, pin };
}

/** 0.3.1 as published: its own tree, lockfile and release code, only with the test keys. */
async function buildOld(T, log, keysHome, signKey) {
  const out = join(T, "mount", "old", OLD);
  if (existsSync(join(out, "manifest.sig"))) return;
  const old = join(T, "old");
  const started = Date.now();
  rmSync(old, { recursive: true, force: true });
  hostOk("git", ["clone", "-q", "--no-hardlinks", "--no-checkout", REPO, old]);
  hostOk("git", ["-C", old, "checkout", "-q", "--detach", OLD_COMMIT]);
  const publics = KEY_FILES.map((file) =>
    publicRaw(createPrivateKey(readFileSync(join(keysHome, file)))),
  );
  writePublicKeys(join(old, "packages/platform/src/release-keys.ts"), publics);
  const git = ["-C", old, "-c", "user.name=rehearsal", "-c", "user.email=rehearsal@invalid"];
  hostOk("git", [...git, "commit", "-q", "-am", "rehearsal: throwaway test keys"]);
  for (const [what, args] of [
    ["npm ci", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]],
    ["npm run build", ["run", "build"]],
  ]) {
    const r = host("npm", args, { cwd: old });
    writeFileSync(join(log, `old-${what.replaceAll(" ", "-")}.log`), r.stdout + r.stderr);
    if (r.status !== 0) throw new Error(`${what} of v${OLD} failed; see ${log}`);
  }
  const release = await import(pathToFileURL(join(old, "scripts/release/build.mjs")).href);
  const depsDir = join(T, "deps-old");
  rmSync(depsDir, { recursive: true, force: true });
  mkdirSync(depsDir);
  release.installDeps(old, depsDir);
  const built = await release.buildRelease({
    repo: old,
    version: OLD,
    platforms: [PLATFORM],
    out,
    signKey,
    depsDir,
    prepare: async (src) => {
      for (const name of readdirSync(join(old, "packages"))) {
        const dist = join(old, "packages", name, "dist");
        if (existsSync(dist))
          cpSync(dist, join(src, "packages", name, "dist"), { recursive: true });
      }
    },
  });
  copyFileSync(join(old, "scripts/install/install.sh"), join(T, "mount", "kit", "install-old.sh"));
  const file = join(out, built.manifest.files[0].name);
  assert(sdkPaths(file).length > 0, `bundle ${OLD} should carry the Agent SDK`);
  note(`bundle ${OLD} from v${OLD}: ${seconds(started)}, ${built.manifest.files[0].size} bytes`);
}

const sdkFile = (version) => `claude-agent-sdk-${version}.tgz`;

/** The registry's one file, fetched here (the container has no network) and checked. */
async function registryFiles(T, pin) {
  const dir = join(T, "mount", "registry", ...SDK_PACKAGE.split("/"), "-");
  const file = join(dir, sdkFile(pin.version));
  const integrity = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (existsSync(file) && integrity(readFileSync(file)) === pin.integrity) return;
  const url = `https://registry.npmjs.org/${SDK_PACKAGE}/-/${sdkFile(pin.version)}`;
  const response = await fetch(url);
  assert(response.ok, `${url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert(integrity(bytes) === pin.integrity, `${url} is not the file the lockfile pins`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, bytes);
  note(`${sdkFile(pin.version)} from npm: ${bytes.length} bytes`);
}

const IMAGE_PREFIX = "agent-hub-rehearsal-base";

function ensureImage(T) {
  const dockerfile = readFileSync(join(HERE, "Dockerfile"));
  const tag = `${IMAGE_PREFIX}:${createHash("sha256").update(dockerfile).digest("hex").slice(0, 10)}`;
  if (host("docker", ["image", "inspect", tag]).status === 0) return tag;
  const context = join(T, "image");
  mkdirSync(context);
  copyFileSync(join(HERE, "Dockerfile"), join(context, "Dockerfile"));
  note(`building the image ${tag}`);
  hostOk("docker", ["build", "-q", "-t", tag, context], { timeout: 600_000 });
  return tag;
}

class Box {
  constructor(name) {
    this.name = name;
    this.env = [
      "HOME=/home/tester",
      `XDG_RUNTIME_DIR=/run/user/${UID}`,
      `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${UID}/bus`,
      "PATH=/home/tester/.local/bin:/usr/local/bin:/usr/bin:/bin",
      "LANG=C.UTF-8",
    ];
  }
  /** Runs a shell script as the normal user; never throws. */
  ex(script, { timeout = 120_000, user = USER } = {}) {
    const args = ["exec", "-i", "-u", user, "-w", user === USER ? "/home/tester" : "/"];
    if (user === USER) for (const e of this.env) args.push("-e", e);
    args.push(this.name, "bash", "-c", script);
    const r = host("docker", args, { timeout, input: "" });
    return { code: r.status ?? 124, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
  }
  bg(script) {
    const args = ["exec", "-d", "-u", USER, "-w", "/home/tester"];
    for (const e of this.env) args.push("-e", e);
    hostOk("docker", [...args, this.name, "bash", "-c", script]);
  }
  /** The bundle node of `current` runs the driver (a hub client). */
  drive(args, timeout = 60_000) {
    const r = this.ex(
      `H=$HOME/.local/share/agent-hub/current; "$H/node/bin/node" /rehearsal/kit/driver.mjs ${args}`,
      { timeout },
    );
    try {
      return JSON.parse(r.out.split("\n").filter(Boolean).at(-1));
    } catch {
      return { status: 0, body: r.out };
    }
  }
  meta() {
    const r = this.ex(`curl -fsS --max-time 2 http://127.0.0.1:${API}/api/meta`);
    try {
      return r.code === 0 ? JSON.parse(r.out) : null;
    } catch {
      return null;
    }
  }
  updates() {
    return this.drive("get /api/v1/updates").body;
  }
}

async function until(what, ms, probe) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out after ${ms / 1000} s: ${what}`);
    await sleep(1000);
  }
}

function assert(ok, text) {
  if (!ok) throw new Error(text);
}

const q = (text) => `'${String(text).replaceAll("'", `'\\''`)}'`;

async function startContainer(T, image) {
  const name = `agent-hub-rehearsal-${process.pid}`;
  // Least rights that worked: systemd's own cgroup (private cgroup namespace, writable cgroups),
  // tmpfs for /run, no network, the bundles read-only. Without `writable-cgroups` systemd exits.
  hostOk("docker", [
    "run",
    "-d",
    "--name",
    name,
    "--network",
    "none",
    "--cgroupns=private",
    "--tmpfs",
    "/run",
    "--tmpfs",
    "/run/lock",
    "--security-opt",
    "writable-cgroups=true",
    "-v",
    `${join(T, "mount")}:/rehearsal:ro`,
    image,
  ]);
  const box = new Box(name);
  await until("systemd is up", 60_000, () => {
    const r = box.ex("systemctl is-system-running", { user: "root" });
    return /running|degraded/.test(r.out);
  });
  box.ex(`loginctl enable-linger ${USER}`, { user: "root" });
  await until("the user session", 60_000, () =>
    /running|degraded/.test(box.ex("systemctl --user is-system-running").out),
  );
  const prep = box.ex(
    "mkdir -p ~/.local/bin ~/proj ~/feed && cp /rehearsal/kit/claude ~/.local/bin/claude && chmod +x ~/.local/bin/claude && claude --version",
  );
  assert(prep.code === 0, `container preparation: ${prep.out}`);
  box.bg(
    "exec python3 -m http.server 8099 --bind 127.0.0.1 --directory /home/tester/feed >/home/tester/feed.log 2>&1",
  );
  registryOn(box);
  return box;
}

/** The registry is a second static server; off means nothing listens, as without a network. */
function registryOn(box) {
  box.bg(
    "exec python3 -m http.server 8098 --bind 127.0.0.1 --directory /rehearsal/registry >>/home/tester/registry.log 2>&1",
  );
  const up = box.ex(
    `for i in $(seq 50); do curl -s -o /dev/null ${REGISTRY}/ && exit 0; sleep 0.2; done; exit 1`,
  );
  assert(up.code === 0, "the registry did not start");
}

function registryOff(box) {
  // The brackets keep pkill from matching the shell that runs it.
  box.ex("pkill -f 'http[.]server 8098'; sleep 0.5");
  assert(box.ex(`curl -s -o /dev/null ${REGISTRY}/`).code !== 0, "the registry still answers");
}

/** How many times the SDK's file was asked for. */
const registryHits = (box) =>
  Number(box.ex("grep -c 'GET /@anthropic-ai' ~/registry.log").out.split("\n")[0]) || 0;

const STATE = "$HOME/.agent-hub";
const ROOT = "$HOME/.local/share/agent-hub";

const sdkDir = (version) => `${ROOT}/versions/${version}/node_modules/${SDK_PACKAGE}`;
/** The version of the SDK inside a version folder, or "none". */
const sdkIn = (box, version) =>
  box.ex(
    `sed -n 's/^ *"version": *"\\([^"]*\\)".*/\\1/p' ${sdkDir(version)}/package.json 2>/dev/null | head -1`,
  ).out || "none";
const keptFiles = (box) => box.ex(`ls ${ROOT}/npm 2>/dev/null`).out;

/** The facts that must not change when the installer runs a second time. */
const fingerprint = (box) =>
  box.ex(
    `cd ~ && sha256sum .config/systemd/user/agent-hub-core.service .claude/settings.json ${STATE.replace("$HOME/", "")}/install-manifest.json 2>&1; readlink ${ROOT}/current; ls ${ROOT}/versions; systemctl --user show agent-hub-core -p MainPID -p ActiveEnterTimestamp`,
  ).out;

async function waitVersion(box, version, ms = 90_000) {
  return until(`the core answers with ${version}`, ms, () => {
    const m = box.meta();
    return m?.coreVersion === version ? m : null;
  });
}

function setFeed(box, version) {
  const from = version === OLD ? "old" : "releases";
  const r = box.ex(`rm -rf ~/feed/* && cp /rehearsal/${from}/${version}/* ~/feed/ && ls ~/feed`);
  assert(r.code === 0, `feed ${version}: ${r.out}`);
}

async function checkAndOffer(box, version) {
  setFeed(box, version);
  // For up to 2 s after a run the core still says `installing`, and a check is then passed over.
  await until("the last run is over", 30_000, () => box.updates()?.state !== "installing");
  const checked = box.drive("command updates.check '{}'");
  assert(
    checked.status === 200,
    `updates.check answered ${checked.status}: ${JSON.stringify(checked.body)}`,
  );
  return until(`${version} is ready`, 90_000, () => {
    const u = box.updates();
    if (u?.state === "failed" || u?.state === "cannot_check") {
      throw new Error(`state ${u.state} (${u.reason})`);
    }
    return u?.state === "ready" && u.offer?.version === version ? u : null;
  });
}

/** The session host's pid, from its log. */
function hostPidOf(box, sessionId) {
  const r = box.ex(
    `cat ${STATE}/logs/host-${sessionId}-* 2>/dev/null | grep host_started | head -1`,
  );
  try {
    return Number(JSON.parse(r.out).pid);
  } catch {
    return 0;
  }
}

const hostFacts = (box, pid, sessionId) => {
  const r = box.ex(`kill -0 ${pid} && echo alive; readlink /proc/${pid}/exe`);
  const snap = box.drive("get /api/v1/snapshot").body;
  const session = snap?.sessions?.find?.((s) => s.sessionId === sessionId);
  return {
    alive: r.out.includes("alive"),
    exe: r.out.split("\n").at(-1),
    live: session?.live === true && session?.holder === "host",
    projects: snap?.projects?.length ?? 0,
  };
};

/** The local update source and registry; agents are polled hourly (the stub lists none). */
function configure(box) {
  const first = box.meta();
  const r = box.ex(
    `python3 - <<'E'\nimport json,os\np=os.path.expanduser('~/.agent-hub/config.json')\nc=json.load(open(p))\nc['updates']={'source':'http://127.0.0.1:8099','auto':False,'npmRegistry':'${REGISTRY}'}\nc['pollBusyMs']=c['pollIdleMs']=3600000\njson.dump(c,open(p,'w'),indent=2)\nE\nagent-hub restart`,
  );
  assert(r.code === 0, `restart: ${r.out}`);
  return until("a new epoch", 60_000, () => {
    const m = box.meta();
    return m && m.epoch !== first?.epoch ? m : null;
  });
}

/** Launches a session and waits for its first turn: proof that the version's SDK works. */
async function launch(box, title) {
  const reg = box.drive(`command projects.register ${q('{"path":"/home/tester/proj"}')}`);
  const projectId =
    reg.body?.result?.project?.projectId ??
    box.drive("get /api/v1/snapshot").body?.projects?.[0]?.projectId;
  assert(projectId, `register ${reg.status} ${JSON.stringify(reg.body)}`);
  const launched = box.drive(
    `command sessions.launch ${q(JSON.stringify({ projectId, prompt: "Hello", title, trustFolder: true }))}`,
  );
  assert(launched.status === 200, `launch ${launched.status} ${JSON.stringify(launched.body)}`);
  const sessionId = launched.body.result.sessionId;
  let hostPid = 0;
  await until("the first turn ends", 60_000, () => {
    hostPid = hostPidOf(box, sessionId);
    return (
      hostPid > 1 &&
      box.ex(`grep -l turn_ended ${STATE}/logs/host-${sessionId}-* 2>/dev/null`).out !== ""
    );
  });
  return { sessionId, hostPid };
}

/** Installs the offered version by one click and waits for the end of the run. */
async function oneClick(box, version) {
  const offer = await checkAndOffer(box, version);
  const accept = offer.offer.settingsChanged === true;
  const inst = box.drive(
    `command updates.install ${q(JSON.stringify({ version, ...(accept ? { acceptSettings: true } : {}) }))}`,
  );
  assert(inst.status === 200, `install ${inst.status} ${JSON.stringify(inst.body)}`);
  return accept;
}

async function current(box, version) {
  return until(`the state is current with ${version}`, 200_000, () => {
    if (box.meta()?.coreVersion !== version) return null;
    const s = box.updates();
    return s?.state === "current" && s.version === version ? s : null;
  });
}

/** The session of the older host is still there, with the same process. */
function oldHostAlive(box, ctx) {
  const f = hostFacts(box, ctx.hostPid, ctx.sessionId);
  assert(f.alive && f.live, `the older host ${JSON.stringify(f)}`);
  assert(hostPidOf(box, ctx.sessionId) === ctx.hostPid, "the older host's pid changed");
}

/** Ends the hosts and removes the hub with everything it left, for a clean start. */
function wipe(box) {
  box.ex(
    "pkill -TERM -f 'agent-hub-hos[t]'; sleep 2; command -v agent-hub >/dev/null && agent-hub uninstall --yes; " +
      "systemctl --user stop agent-hub-core 2>/dev/null; rm -rf ~/.local/share/agent-hub ~/.agent-hub ~/.claude ~/.claude-stub ~/rehearsal-device.json ~/rehearsal-token ~/given",
    { timeout: 200_000 },
  );
}

const rollbackOffline = async (box) => {
  registryOff(box);
  const hits = registryHits(box);
  const r = box.ex("python3 /rehearsal/kit/pty-run.py y,y agent-hub rollback", {
    timeout: 400_000,
  });
  assert(r.code === 0, `rollback exit ${r.code}\n${r.out.slice(-1500)}`);
  await waitVersion(box, OLD, 90_000);
  assert(registryHits(box) === hits, "the rollback asked the registry");
  return /Went back[^\n]*/.exec(r.out)?.[0] ?? r.out.slice(-200);
};

const schemaOf = (box) =>
  Number(
    box.ex(
      `python3 -c "import sqlite3,os;c=sqlite3.connect('file:'+os.path.expanduser('~/.agent-hub/hub.db')+'?mode=ro',uri=True);print(c.execute('PRAGMA user_version').fetchone()[0])"`,
    ).out,
  );

const updateFile = (box) => {
  const r = box.ex(`cat ${STATE}/update.json`);
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
};

/**
 * FB-94: two changed settings of Claude's plugin, one at the top level and one under
 * `providerOptions`, as the running hub applies them: `agent-hub status` names the hook port,
 * and a second session is refused at `maxHosts` 1.
 */
function changedSettingsApply(box, ctx) {
  const status = box.ex("agent-hub status");
  assert(status.code === 0 && status.out.includes(`hook ${HOOK}`), `status: ${status.out}`);
  const projectId = box.drive("get /api/v1/snapshot").body?.projects?.[0]?.projectId;
  const second = box.drive(
    `command sessions.launch ${q(JSON.stringify({ projectId, prompt: "Hello", title: "Over the limit", trustFolder: true }))}`,
  );
  assert(
    second.status !== 200 && JSON.stringify(second.body).includes('"maxHosts":1'),
    `maxHosts 1 did not apply: ${second.status} ${JSON.stringify(second.body)}`,
  );
  oldHostAlive(box, ctx);
}

const configSum = (box) => box.ex(`sha256sum ${STATE}/config.json`).out;

/** Steps that run only when `--only` names them: `m` waits more than 10 minutes. */
const ONLY_NAMED = new Set(["m"]);

async function runSteps(box, pin, only, keepGoing) {
  const results = [];
  const ctx = { sessionId: "", hostPid: 0, schema0: 0, hits: 0, newPid: 0 };
  const step = async (id, title, fn) => {
    if (only ? !only.includes(id) : ONLY_NAMED.has(id)) return true;
    const started = Date.now();
    try {
      const facts = await fn();
      say(`[${id}] ${seconds(started)} PASS ${title}: ${facts}`);
      results.push({ id, ok: true });
      return true;
    } catch (error) {
      say(`[${id}] ${seconds(started)} FAIL ${title}: ${error.message}`);
      results.push({ id, ok: false });
      return keepGoing;
    }
  };
  const run = async (list) => {
    for (const [id, title, fn] of list) if (!(await step(id, title, fn))) return;
  };

  await run([
    [
      "a1",
      "install.sh --from, clean home",
      async () => {
        const r = box.ex(
          `AGENT_HUB_NPM_REGISTRY=${REGISTRY} sh /rehearsal/kit/install.sh --from /rehearsal/releases/0.1.1 --yes --no-open`,
          { timeout: 300_000 },
        );
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1200)}`);
        assert(r.out.includes(`Getting ${SDK_PACKAGE} ${pin.version}`), "setup did not say it");
        assert(sdkIn(box, "0.1.1") === pin.version, `SDK ${sdkIn(box, "0.1.1")}`);
        assert(keptFiles(box) === sdkFile(pin.version), `npm/ holds ${keptFiles(box)}`);
        assert(registryHits(box) === 1, `${registryHits(box)} requests to the registry`);
        const m = await waitVersion(box, "0.1.1");
        const unit = box.ex("systemctl --user is-active agent-hub-core").out;
        assert(unit === "active", `unit ${unit}`);
        const status = box.ex("agent-hub status");
        assert(status.code === 0 && status.out.includes("0.1.1"), `status: ${status.out}`);
        const doctor = box.ex("agent-hub doctor", { timeout: 120_000 });
        const summary = /doctor: .*/.exec(doctor.out)?.[0] ?? doctor.out.slice(-300);
        assert(doctor.code === 0, `doctor exit ${doctor.code}: ${doctor.out.slice(-1500)}`);
        return `/api/meta ${m.coreVersion}, unit ${unit}, status exit 0, ${summary}; SDK ${pin.version} fetched from the registry once`;
      },
    ],
    [
      "a2",
      "the same install again changes nothing",
      async () => {
        const before = fingerprint(box);
        const r = box.ex(
          "sh /rehearsal/kit/install.sh --from /rehearsal/releases/0.1.1 --yes --no-open",
          {
            timeout: 300_000,
          },
        );
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1200)}`);
        const after = fingerprint(box);
        assert(before === after, `changed:\n${before}\n--- after ---\n${after}`);
        assert(
          /already installed|Nothing to change/.test(r.out),
          `no "nothing to change" line: ${r.out.slice(-400)}`,
        );
        return "unit, settings, manifest, link, versions and the core's pid are the same";
      },
    ],
    [
      "a3",
      "update source and registry in the config, core restarted",
      async () => {
        await configure(box);
        return `updates.source http://127.0.0.1:8099, updates.npmRegistry ${REGISTRY} (python http.server), auto off`;
      },
    ],
    [
      "b",
      "pair, register a project, launch a session",
      async () => {
        const paired = box.drive("pair");
        assert(paired.status === 200, `pair ${paired.status} ${JSON.stringify(paired.body)}`);
        const reg = box.drive(`command projects.register ${q('{"path":"/home/tester/proj"}')}`);
        assert(reg.status === 200, `register ${reg.status} ${JSON.stringify(reg.body)}`);
        const projectId = reg.body.result.project.projectId;
        const launch = box.drive(
          `command sessions.launch ${q(JSON.stringify({ projectId, prompt: "Hello", title: "Rehearsal", trustFolder: true }))}`,
        );
        assert(launch.status === 200, `launch ${launch.status} ${JSON.stringify(launch.body)}`);
        ctx.sessionId = launch.body.result.sessionId;
        await until("the first turn ends", 60_000, () => {
          ctx.hostPid = hostPidOf(box, ctx.sessionId);
          return (
            ctx.hostPid > 1 &&
            box.ex(`grep -l turn_ended ${STATE}/logs/host-${ctx.sessionId}-* 2>/dev/null`).out !==
              ""
          );
        });
        ctx.schema0 = schemaOf(box);
        const f = hostFacts(box, ctx.hostPid, ctx.sessionId);
        assert(f.alive && f.live, `host ${JSON.stringify(f)}`);
        return `session ${ctx.sessionId.slice(0, 12)}, host pid ${ctx.hostPid} from ${f.exe}, schema ${ctx.schema0}`;
      },
    ],
    [
      "c",
      "update to 0.1.2 through the API",
      async () => {
        const offer = await checkAndOffer(box, "0.1.2");
        assert(offer.offer.settingsChanged === false, "0.1.2 should not change settings");
        const epoch = box.meta()?.epoch;
        const inst = box.drive(`command updates.install ${q('{"version":"0.1.2"}')}`);
        assert(inst.status === 200, `install ${inst.status} ${JSON.stringify(inst.body)}`);
        await waitVersion(box, "0.1.2", 150_000);
        const u = await until("the state is current", 150_000, () => {
          const s = box.updates();
          return s?.state === "current" && s.version === "0.1.2" ? s : null;
        });
        const f = hostFacts(box, ctx.hostPid, ctx.sessionId);
        assert(f.alive && f.live, `host after the update ${JSON.stringify(f)}`);
        assert(hostPidOf(box, ctx.sessionId) === ctx.hostPid, "the host's pid changed");
        const schema = schemaOf(box);
        assert(schema > ctx.schema0, `schema ${ctx.schema0} -> ${schema}`);
        assert(f.projects >= 1, "the project is gone");
        const link = box.ex(`readlink ${ROOT}/current`).out;
        assert(link.endsWith("versions/0.1.2"), `current -> ${link}`);
        assert(box.meta()?.epoch !== epoch, "the core did not restart");
        assert(sdkIn(box, "0.1.2") === pin.version, `SDK ${sdkIn(box, "0.1.2")}`);
        assert(registryHits(box) === 1, "the same SDK was downloaded again");
        return `state ${u.state}, host pid ${ctx.hostPid} kept and linked (running from ${f.exe.split("/").slice(-4, -3)[0]}), schema ${ctx.schema0} -> ${schema}, current -> ${link.split("/").pop()}`;
      },
    ],
  ]);

  for (const [id, version, expectReason] of [
    ["d1", "0.1.3", "its core exits at once"],
    ["d2", "0.1.4", "its core answers for about 20 s, then exits"],
  ]) {
    await run([
      [
        id,
        `${version} (${expectReason}) returns to 0.1.2`,
        async () => {
          await checkAndOffer(box, version);
          const schema = schemaOf(box);
          const inst = box.drive(`command updates.install ${q(JSON.stringify({ version }))}`);
          assert(inst.status === 200, `install ${inst.status} ${JSON.stringify(inst.body)}`);
          const u = await until("rolled_back", 420_000, () => {
            const s = box.updates();
            return s?.state === "rolled_back" || s?.state === "failed" ? s : null;
          });
          assert(u.state === "rolled_back", `state ${u.state} reason ${u.reason}`);
          await waitVersion(box, "0.1.2", 60_000);
          const f = hostFacts(box, ctx.hostPid, ctx.sessionId);
          assert(
            f.alive && f.live && f.projects >= 1,
            `host/db after the return ${JSON.stringify(f)}`,
          );
          assert(schemaOf(box) === schema, "schema changed");
          const link = box.ex(`readlink ${ROOT}/current`).out;
          assert(link.endsWith("versions/0.1.2"), `current -> ${link}`);
          // Not offered again by itself: no offer, no download, and the failed version is named.
          // (A check the user asks for does offer it again; the automatic check, 1 to 10 minutes
          // after a start, is not exercised here.)
          await sleep(6000);
          const s2 = box.updates();
          assert(
            s2?.state === "rolled_back" && s2.offer === null && s2.failedVersion === version,
            `offered or changed again: ${JSON.stringify(s2)}`,
          );
          return `state ${u.state}, reason ${u.reason}, failedVersion ${u.failedVersion}, host and db kept, no offer afterwards (state ${s2?.state})`;
        },
      ],
    ]);
  }

  await run([
    [
      "e",
      "0.1.5: refused without consent, installed with it",
      async () => {
        const offer = await checkAndOffer(box, "0.1.5");
        assert(offer.offer.settingsChanged === true, "0.1.5 should change settings");
        const refused = box.drive(`command updates.install ${q('{"version":"0.1.5"}')}`);
        assert(
          refused.status === 409,
          `without consent: ${refused.status} ${JSON.stringify(refused.body)}`,
        );
        assert(box.meta()?.coreVersion === "0.1.2", "the core changed without consent");
        const inst = box.drive(
          `command updates.install ${q('{"version":"0.1.5","acceptSettings":true}')}`,
        );
        assert(inst.status === 200, `install ${inst.status} ${JSON.stringify(inst.body)}`);
        await waitVersion(box, "0.1.5", 200_000);
        const u = await until("the state is current", 150_000, () => {
          const s = box.updates();
          return s?.state === "current" && s.version === "0.1.5" ? s : null;
        });
        const f = hostFacts(box, ctx.hostPid, ctx.sessionId);
        assert(f.alive && f.live, `host ${JSON.stringify(f)}`);
        return `refused 409 ${refused.body?.error?.code ?? ""}, then installed: state ${u.state}, host kept`;
      },
    ],
    [
      "f1",
      "agent-hub rollback in a terminal",
      async () => {
        const r = box.ex("python3 /rehearsal/kit/pty-run.py y,y agent-hub rollback", {
          timeout: 400_000,
        });
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1500)}`);
        const m = await waitVersion(box, "0.1.2", 60_000);
        const f = hostFacts(box, ctx.hostPid, ctx.sessionId);
        assert(f.alive && f.live, `host ${JSON.stringify(f)}`);
        return `${/Went back[^\n]*/.exec(r.out)?.[0] ?? r.out.slice(-200)} (core ${m.coreVersion})`;
      },
    ],
    [
      "f2",
      "agent-hub update --yes --from <folder> in a terminal",
      async () => {
        const r = box.ex(
          "python3 /rehearsal/kit/pty-run.py y agent-hub update --yes --from /rehearsal/releases/0.1.5",
          { timeout: 400_000 },
        );
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1500)}`);
        const m = await waitVersion(box, "0.1.5", 60_000);
        return `${/Updated[^\n]*/.exec(r.out)?.[0] ?? r.out.slice(-200)} (core ${m.coreVersion})`;
      },
    ],
    [
      "g",
      "a run killed with SIGKILL after the switch is finished by the next core start",
      async () => {
        const state = `${STATE}`;
        box.bg(`agent-hub rollback --yes --accept-settings > $HOME/g-cli.log 2>&1`);
        const killed = box.ex(`python3 /rehearsal/kit/kill-run.py ${state} watch 120`, {
          timeout: 150_000,
        });
        assert(killed.code === 0, `not killed: ${killed.out}`);
        const file = updateFile(box);
        assert(file?.run != null, `the record is gone after the kill: ${JSON.stringify(file)}`);
        // Only the CLI that followed the run is left; end it, then restart the core as the next start.
        box.ex("pkill -f 'agent-hub.mjs rollback' || true");
        const restarted = box.ex("systemctl --user restart agent-hub-core");
        assert(restarted.code === 0, `restart: ${restarted.out}`);
        const end = await until("the record ends", 300_000, () => {
          const s = updateFile(box);
          return s && s.run == null && s.last && s.last.at !== file.last?.at ? s : null;
        });
        const m = await until("a core answers", 120_000, () => box.meta());
        const link = box.ex(`readlink ${ROOT}/current`).out.split("/").pop();
        assert(m.coreVersion === link, `the core ${m.coreVersion} is not current ${link}`);
        const unit = box.ex("systemctl --user is-active agent-hub-core").out;
        assert(unit === "active", `unit ${unit}`);
        return `killed at step ${JSON.parse(killed.out.split("\n").at(-1)).step}; ended ${end.last.result}${end.last.reason ? ` ${end.last.reason}` : ""} (${end.last.from} -> ${end.last.to}); core ${m.coreVersion} runs, current ${link}`;
      },
    ],
    ["h", "a checkout-like older install taken over", async () => "SKIPPED (optional; not tried)"],
    [
      "i0",
      "no leftovers of the runs, copies or installs",
      async () => {
        const found = box.ex(
          `find ${STATE} ${ROOT} \\( -name '*.part*' -o -name '.npm-*' -o -name 'update.lock*' -o -name '*-wal.replaced' -o -name '.install.*' -o -name '*.restoring' -o -name '*.check*' -o -name 'hub-update-*-wal' -o -name 'hub-update-*-shm' -o -name 'hub-setup-check*' \\) 2>/dev/null`,
        ).out;
        assert(found === "", `leftovers:\n${found}`);
        const copies = box.ex(`ls ${STATE}/backup | grep -c '^hub-update-.*\\.db$'`).out;
        assert(Number(copies) <= 2, `${copies} update copies kept (two at most)`);
        return `none; ${copies} update copies in backup/`;
      },
    ],
    [
      "i",
      "agent-hub uninstall --yes",
      async () => {
        // Running session hosts keep the bundle and part of the state folder by design
        // (`--stop-hosts` ends them); this step ends the host first, as the user would.
        box.ex("pkill -TERM -f agent-hub-host; sleep 2; pgrep -f agent-hub-host || true");
        const r = box.ex("agent-hub uninstall --yes", { timeout: 180_000 });
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1200)}`);
        const left = box.ex(
          `systemctl --user list-unit-files 'agent-hub*' --no-legend; ls ~/.local/bin; ls -A ${ROOT} 2>&1; ls -A ${STATE} 2>&1; ls ~/.config/systemd/user 2>&1`,
        ).out;
        const parts = {
          service: !/agent-hub-core/.test(
            box.ex("systemctl --user list-unit-files 'agent-hub*' --no-legend").out,
          ),
          link: box.ex("test -e ~/.local/bin/agent-hub").code !== 0,
          versions: box.ex(`test -e ${ROOT}/versions`).code !== 0,
          npm: box.ex(`test -e ${ROOT}/npm`).code !== 0,
          state: box.ex(`test -e ${STATE}/hub.db`).code !== 0,
        };
        assert(Object.values(parts).every(Boolean), `left: ${JSON.stringify(parts)}\n${left}`);
        return `service, link, versions, npm/, database gone (${JSON.stringify(parts)})`;
      },
    ],
  ]);

  await run([
    [
      "j1",
      `${OLD} installed as published (it carries the SDK), a session launched`,
      async () => {
        wipe(box);
        registryOn(box);
        const r = box.ex(
          `sh /rehearsal/kit/install-old.sh --from /rehearsal/old/${OLD} --yes --no-open`,
          { timeout: 300_000 },
        );
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1200)}`);
        await waitVersion(box, OLD);
        await configure(box);
        const paired = box.drive("pair");
        assert(paired.status === 200, `pair ${paired.status}`);
        Object.assign(ctx, await launch(box, "Older host"));
        ctx.hits = registryHits(box);
        return `core ${OLD}, SDK ${sdkIn(box, OLD)} inside, host pid ${ctx.hostPid}`;
      },
    ],
    [
      "j2",
      `one click to ${NEXT} with the registry off: ${OLD} keeps running`,
      async () => {
        registryOff(box);
        const epoch = box.meta()?.epoch;
        const accepted = await oneClick(box, NEXT);
        const u = await until("the run fails", 200_000, () => {
          const s = box.updates();
          return ["failed", "rolled_back", "current"].includes(s?.state) ? s : null;
        });
        assert(u.state === "failed" && u.reason === "network", `${u.state} ${u.reason}`);
        const m = box.meta();
        assert(m?.coreVersion === OLD && m.epoch === epoch, `the core was restarted: ${m?.epoch}`);
        const link = box.ex(`readlink ${ROOT}/current`).out;
        assert(link.endsWith(`versions/${OLD}`), `current -> ${link}`);
        assert(sdkIn(box, NEXT) === "none", `SDK ${sdkIn(box, NEXT)} in ${NEXT}`);
        oldHostAlive(box, ctx);
        const line = box.ex(`grep 'package of' ${STATE}/logs/update-run.log | tail -1`).out;
        assert(line.includes("Without access to npm"), `log: ${line}`);
        return `state failed, reason network (${accepted ? "settings change accepted" : "no settings change"}); core not restarted, current -> ${OLD}, host kept; the log names the way out`;
      },
    ],
    [
      "j3",
      "the file placed by hand in npm/, registry still off",
      async () => {
        const put = box.ex(
          `mkdir -p ${ROOT}/npm && cp /rehearsal/registry/${SDK_PACKAGE}/-/${sdkFile(pin.version)} ${ROOT}/npm/`,
        );
        assert(put.code === 0, put.out);
        await oneClick(box, NEXT);
        await current(box, NEXT);
        assert(sdkIn(box, NEXT) === pin.version, `SDK ${sdkIn(box, NEXT)}`);
        assert(registryHits(box) === ctx.hits, "the registry was asked");
        oldHostAlive(box, ctx);
        const next = await launch(box, "Newer host");
        ctx.newPid = next.hostPid;
        const doctor = box.ex("agent-hub doctor", { timeout: 120_000 });
        assert(doctor.code === 0, `doctor: ${doctor.out.slice(-1500)}`);
        return `core ${NEXT}, SDK ${pin.version} from the placed file; a new session ran (host pid ${next.hostPid}), the ${OLD} host kept, ${/doctor: .*/.exec(doctor.out)?.[0]}`;
      },
    ],
    [
      "j4",
      `rollback to ${OLD} without a network`,
      async () => {
        const text = await rollbackOffline(box);
        oldHostAlive(box, ctx);
        return `${text}; no request to the registry, host kept`;
      },
    ],
    [
      "j5",
      "registry back: one click fetches the SDK",
      async () => {
        // The host of j3 runs from the folder that goes now.
        const gone = box.ex(
          `kill ${ctx.newPid} 2>/dev/null; rm -rf ${ROOT}/versions/${NEXT} ${ROOT}/npm`,
        );
        assert(gone.code === 0, gone.out);
        registryOn(box);
        const hits = registryHits(box);
        await oneClick(box, NEXT);
        await current(box, NEXT);
        assert(sdkIn(box, NEXT) === pin.version, `SDK ${sdkIn(box, NEXT)}`);
        assert(registryHits(box) === hits + 1, `${registryHits(box) - hits} requests`);
        assert(keptFiles(box) === sdkFile(pin.version), `npm/ holds ${keptFiles(box)}`);
        oldHostAlive(box, ctx);
        return `core ${NEXT}, one request, the file kept in npm/, host kept`;
      },
    ],
    [
      "j6",
      "agent-hub update in a terminal of 0.3.1, registry on",
      async () => {
        await rollbackOffline(box);
        const gone = box.ex(`rm -rf ${ROOT}/versions/${NEXT} ${ROOT}/npm`);
        assert(gone.code === 0, gone.out);
        registryOn(box);
        const hits = registryHits(box);
        const r = box.ex(
          `python3 /rehearsal/kit/pty-run.py y,y agent-hub update --from /rehearsal/releases/${NEXT}`,
          { timeout: 400_000 },
        );
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1500)}`);
        await waitVersion(box, NEXT, 90_000);
        assert(sdkIn(box, NEXT) === pin.version, `SDK ${sdkIn(box, NEXT)}`);
        assert(registryHits(box) === hits + 1, `${registryHits(box) - hits} requests`);
        oldHostAlive(box, ctx);
        const found = box.ex(
          `find ${STATE} ${ROOT} \\( -name '*.part*' -o -name '.npm-*' -o -name 'update.lock*' -o -name '.install.*' \\) 2>/dev/null`,
        ).out;
        assert(found === "", `leftovers:\n${found}`);
        return `${/Updated[^\n]*/.exec(r.out)?.[0] ?? r.out.slice(-200)}; one request, host kept, no leftovers`;
      },
    ],
    [
      "k",
      "first install from a folder that holds the SDK's file, no registry",
      async () => {
        wipe(box);
        registryOff(box);
        const hits = registryHits(box);
        const r = box.ex(
          `mkdir ~/given && cp /rehearsal/releases/${NEXT}/* /rehearsal/registry/${SDK_PACKAGE}/-/${sdkFile(pin.version)} ~/given/ && sh /rehearsal/kit/install.sh --from ~/given --yes --no-open`,
          { timeout: 300_000 },
        );
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1200)}`);
        await waitVersion(box, NEXT);
        assert(sdkIn(box, NEXT) === pin.version, `SDK ${sdkIn(box, NEXT)}`);
        assert(registryHits(box) === hits, "the registry was asked");
        return `install.sh --from copied the file into npm/; core ${NEXT} with SDK ${pin.version}, no request`;
      },
    ],
    [
      "l",
      `changed settings of Claude keep applying: ${OLD}, ${NEXT}, rollback`,
      async () => {
        wipe(box);
        registryOn(box);
        const r = box.ex(
          `sh /rehearsal/kit/install-old.sh --from /rehearsal/old/${OLD} --yes --no-open`,
          { timeout: 300_000 },
        );
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1200)}`);
        await waitVersion(box, OLD);
        const set = box.ex(
          `python3 - <<'E'\nimport json,os\np=os.path.expanduser('~/.agent-hub/config.json')\nc=json.load(open(p))\nc['hookPort']=${HOOK}\nc.setdefault('providerOptions',{}).setdefault('claude',{})['maxHosts']=1\njson.dump(c,open(p,'w'),indent=2)\nE`,
        );
        assert(set.code === 0, set.out);
        await configure(box);
        assert(box.drive("pair").status === 200, "pair");
        Object.assign(ctx, await launch(box, "Changed settings"));
        const sum = configSum(box);
        changedSettingsApply(box, ctx);
        await oneClick(box, NEXT);
        await current(box, NEXT);
        changedSettingsApply(box, ctx);
        const unknown = box.ex(
          `grep -h config_unknown_key ${STATE}/logs/core-* | grep -E 'hookPort|maxHosts|pollBusyMs|pollIdleMs'`,
        ).out;
        assert(unknown === "", `reported as unknown:\n${unknown}`);
        await rollbackOffline(box);
        changedSettingsApply(box, ctx);
        assert(configSum(box) === sum, "config.json changed");
        return `hook ${HOOK} and maxHosts 1 applied on ${OLD}, ${NEXT} and ${OLD} again, config.json untouched, host kept`;
      },
    ],
    [
      "m",
      "0.1.2 installs itself, without a click, once nobody uses the hub (FB-108)",
      async () => {
        wipe(box);
        registryOn(box);
        const r = box.ex(
          `AGENT_HUB_NPM_REGISTRY=${REGISTRY} sh /rehearsal/kit/install.sh --from /rehearsal/releases/0.1.1 --yes --no-open`,
          { timeout: 300_000 },
        );
        assert(r.code === 0, `exit ${r.code}\n${r.out.slice(-1200)}`);
        await waitVersion(box, "0.1.1");
        await configure(box);
        assert(box.drive("pair").status === 200, "pair");
        assert(box.updates()?.autoInstall === false, "the switch is not off at first");
        Object.assign(ctx, await launch(box, "Automatic"));
        const on = box.drive(`command updates.configure ${q('{"autoInstall":true}')}`);
        assert(on.status === 200, `configure ${on.status} ${JSON.stringify(on.body)}`);
        await checkAndOffer(box, "0.1.2");
        // The last thing a person does; from here on only `/api/meta` and `GET /updates` are read.
        const last = Date.now();
        assert(box.drive("command updates.check '{}'").status === 200, "check");
        await until("0.1.2 runs", 17 * 60_000, () => box.meta()?.coreVersion === "0.1.2" || null);
        const waited = Date.now() - last;
        assert(waited >= 10 * 60_000, `it waited only ${Math.round(waited / 1000)} s`);
        const s = await current(box, "0.1.2");
        assert(
          s.lastInstalled?.from === "0.1.1",
          `lastInstalled ${JSON.stringify(s.lastInstalled)}`,
        );
        assert(s.autoInstall === true, "the switch was lost on the way");
        oldHostAlive(box, ctx);
        return `updated by itself ${Math.round(waited / 1000)} s after the last action; the switch stayed on, the session's host lived on`;
      },
    ],
  ]);
  return results;
}

async function main() {
  const { values } = parseArgs({
    options: {
      keep: { type: "boolean" },
      continue: { type: "boolean" },
      only: { type: "string" },
      reuse: { type: "string" },
    },
  });
  if (host("docker", ["version", "--format", "{{.Server.Version}}"]).status !== 0) {
    console.error("release:rehearsal needs Docker (the daemon must run)");
    return 2;
  }
  const T = values.reuse
    ? resolve(values.reuse)
    : mkdtempSync(join(tmpdir(), "agent-hub-rehearsal-"));
  const log = join(T, "logs");
  mkdirSync(log, { recursive: true });
  let box = null;
  let failed = true;
  try {
    mkdirSync(join(T, "mount", "kit"), { recursive: true });
    for (const name of ["driver.mjs", "claude", "pty-run.py", "kill-run.py"]) {
      copyFileSync(join(HERE, name), join(T, "mount", "kit", name));
    }
    copyFileSync(
      join(REPO, "packages/session-host/test/fake-claude.mjs"),
      join(T, "mount", "kit", "fake-claude.mjs"),
    );
    copyFileSync(join(REPO, "scripts/install/install.sh"), join(T, "mount", "kit", "install.sh"));
    const { head, pin } = await buildBundles(T, log);
    const image = ensureImage(T);
    box = await startContainer(T, image);
    say(`rehearsal of ${head.slice(0, 10)} (HEAD) on ${PLATFORM}, container ${box.name}`);
    const only = values.only?.split(",");
    const results = await runSteps(box, pin, only, Boolean(values.continue));
    failed = results.some((r) => !r.ok) || results.length === 0;
    say(
      `${failed ? "FAILED" : "ALL PASSED"} in ${seconds(T0)}: ${results.map((r) => `${r.id} ${r.ok ? "ok" : "FAIL"}`).join(", ")}`,
    );
    return failed ? 1 : 0;
  } catch (error) {
    console.error(`release:rehearsal: ${error.stack ?? error.message}`);
    return 1;
  } finally {
    if (values.keep) {
      note(`kept: container ${box?.name ?? "-"}, files ${T}`);
    } else {
      if (box) host("docker", ["rm", "-f", box.name]);
      // A folder given with --reuse is the caller's: it stays (and is named).
      if (values.reuse) note(`kept the files of --reuse: ${T}`);
      else rmSync(T, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main());
}
