/** The OS families the hub core targets; any other POSIX platform behaves like Linux. */
export type OsKind = "darwin" | "linux" | "win32";

export function osKind(platform: string = process.platform): OsKind {
  if (platform === "darwin" || platform === "win32") return platform;
  return "linux";
}
