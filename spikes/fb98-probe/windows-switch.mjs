// FB-98 D0 probe for Windows (no admin rights, about 15 s, touches only %LOCALAPPDATA%\agent-hub-probe, removed at the end).
// Answers: can the `current` junction be switched while programs run from the old folder; what paths they see; can the
// old folder be renamed or deleted meanwhile; is node.exe signed; is Smart App Control on; does a .cmd through it work.
// Run in the checkout: node spikes/fb98-probe/windows-switch.mjs
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
if (process.platform !== "win32") { console.log("Windows only"); process.exit(1); }
const root = join(process.env.LOCALAPPDATA, "agent-hub-probe");
const say = (name, value) => console.log(`${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
const attempt = (name, fn) => { try { say(name, fn() ?? "ok"); } catch (e) { say(name, `FAILED ${e.code ?? e.message}`); } };
const ps = (command) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
rmSync(root, { recursive: true, force: true });
for (const v of ["1", "2"]) {
  mkdirSync(join(root, "versions", v), { recursive: true });
  copyFileSync(process.execPath, join(root, "versions", v, "node.exe"));
  writeFileSync(join(root, "versions", v, "late.mjs"), `export const version = ${v};\n`);
  writeFileSync(join(root, "versions", v, "main.mjs"), `const say = (o) => console.log(JSON.stringify(o));
say({ started: ${v}, execPath: process.execPath, main: import.meta.url });
process.stdin.on("data", async () => { say({ lateImport: (await import("./late.mjs")).version }); });
`);
}
const current = join(root, "current");
const start = () => { const child = spawn(join(current, "node.exe"), [join(current, "main.mjs")], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true }); child.stdout.on("data", (d) => say("  program", String(d).trim())); return child; };
say("node", process.version); say("windows", ps("[System.Environment]::OSVersion.Version.ToString()"));
attempt("node.exe signature", () => ps(`(Get-AuthenticodeSignature '${join(root, "versions", "1", "node.exe")}' | ForEach-Object { "$($_.Status) $($_.SignerCertificate.Subject)" })`));
attempt("smart app control (0 off, 1 on, 2 evaluation)", () => ps("(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy' -ErrorAction Stop).VerifiedAndReputablePolicyState"));
attempt("make junction", () => symlinkSync(join(root, "versions", "1"), current, "junction"));
const first = start(); await sleep(1500);
attempt("realpath through the junction", () => realpathSync(join(current, "node.exe")));
let gap = 0;
attempt("switch with a program running from the old folder", () => {
  symlinkSync(join(root, "versions", "2"), join(root, "next"), "junction");
  const t = performance.now(); renameSync(current, join(root, "previous")); renameSync(join(root, "next"), current); gap = performance.now() - t;
  return `now ${readlinkSync(current)}, gap ${gap.toFixed(2)} ms`;
});
attempt("remove the old junction (the folder must stay)", () => { rmdirSync(join(root, "previous")); return existsSync(join(root, "versions", "1", "node.exe")) ? "ok, folder kept" : "FOLDER GONE"; });
first.stdin.write("x\n"); await sleep(800);
const second = start(); await sleep(1500); second.stdin.write("x\n"); await sleep(500);
attempt("rename the old folder while its program runs", () => { renameSync(join(root, "versions", "1"), join(root, "versions", "1x")); renameSync(join(root, "versions", "1x"), join(root, "versions", "1")); });
attempt("delete the old folder while its program runs", () => { rmSync(join(root, "versions", "1", "node.exe")); });
writeFileSync(join(root, "hub.cmd"), `@"%LOCALAPPDATA%\\agent-hub-probe\\current\\node.exe" -p "'cmd through current: ' + process.execPath"\r\n`);
attempt("cmd", () => execFileSync(process.env.ComSpec, ["/d", "/c", join(root, "hub.cmd")], { encoding: "utf8" }).trim());
let gaps = 0, worst = 0;
attempt("100 switches while a reader looks", () => { for (let i = 0; i < 100; i += 1) { symlinkSync(join(root, "versions", i % 2 ? "2" : "1"), join(root, "next"), "junction"); const t = performance.now(); renameSync(current, join(root, "previous")); renameSync(join(root, "next"), current); worst = Math.max(worst, performance.now() - t); rmdirSync(join(root, "previous")); gaps += 1; } return `${gaps} done, worst gap ${worst.toFixed(2)} ms`; });
first.kill(); second.kill(); await sleep(800);
attempt("clean up", () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
