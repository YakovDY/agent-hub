/**
 * The LaunchAgent plist (R4; AD-1, AD-28): deterministic XML, so a re-install writes the
 * same bytes. `AbandonProcessGroup` (E02 AD-47) keeps launchd from killing the core's
 * process group when it stops the job: session hosts run in their own groups and must outlive
 * the core (AD-39); the key is belt and braces.
 */
import { dirname } from "node:path";
import { LAUNCHD_LABEL } from "./context.ts";

export interface PlistInput {
  nodePath: string;
  coreMain: string;
  stateDir: string;
  /** A binary whose directory leads the service PATH (a plugin's agent CLI); null for none. */
  pathBin: string | null;
  portOffset: number;
  outLog: string;
  errLog: string;
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** `<dir of pathBin>:/usr/bin:/bin:/usr/sbin:/sbin`, without repeating a system dir. */
export function launchdPath(pathBin: string | null): string {
  const system = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  if (pathBin === null) return system.join(":");
  const dir = dirname(pathBin);
  return (system.includes(dir) ? system : [dir, ...system]).join(":");
}

export function buildPlist(input: PlistInput): string {
  const s = (value: string) => `<string>${escapeXml(value)}</string>`;
  const env: Array<[string, string]> = [["AGENT_HUB_HOME", input.stateDir]];
  if (input.portOffset !== 0) env.push(["AGENT_HUB_PORT_OFFSET", String(input.portOffset)]);
  env.push(["PATH", launchdPath(input.pathBin)]);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "\t<key>Label</key>",
    `\t${s(LAUNCHD_LABEL)}`,
    "\t<key>ProgramArguments</key>",
    "\t<array>",
    `\t\t${s(input.nodePath)}`,
    `\t\t${s(input.coreMain)}`,
    "\t</array>",
    "\t<key>RunAtLoad</key>",
    "\t<true/>",
    "\t<key>KeepAlive</key>",
    "\t<true/>",
    "\t<key>AbandonProcessGroup</key>",
    "\t<true/>",
    "\t<key>ThrottleInterval</key>",
    "\t<integer>10</integer>",
    "\t<key>EnvironmentVariables</key>",
    "\t<dict>",
    ...env.flatMap(([key, value]) => [`\t\t<key>${escapeXml(key)}</key>`, `\t\t${s(value)}`]),
    "\t</dict>",
    "\t<key>StandardOutPath</key>",
    `\t${s(input.outLog)}`,
    "\t<key>StandardErrorPath</key>",
    `\t${s(input.errLog)}`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}
