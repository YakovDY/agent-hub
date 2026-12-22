/** The OS families the hub core targets; any other POSIX platform behaves like Linux. */
export type OsKind = "darwin" | "linux" | "win32";

export function osKind(platform: string = process.platform): OsKind {
  if (platform === "darwin" || platform === "win32") return platform;
  return "linux";
}

/**
 * A Windows system tool by full path under `%SystemRoot%\System32`. Every such tool is started
 * this way: Windows looks up a bare name in the current folder before the system's, and a command
 * may run in a folder that holds somebody else's files. A `SystemRoot` that is missing or no
 * absolute drive path counts as `C:\\Windows`.
 */
export function system32(tool: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = Object.keys(env).find((name) => name.toLowerCase() === "systemroot");
  const given = (key === undefined ? undefined : env[key]) ?? "";
  const root = /^[A-Za-z]:[\\/]/.test(given) ? given.replace(/[\\/]+$/, "") : "C:\\Windows";
  // PowerShell alone does not sit in `System32` itself.
  const folder = tool.startsWith("powershell") ? "WindowsPowerShell\\v1.0\\" : "";
  return `${root}\\System32\\${folder}${tool}`;
}
