/**
 * One Swttch 0.39.1 registry entry: `<registryDir>/<pid>.json`, written by the plugin for each
 * CLI it spawns (`pid`, `sessionId`, `workingDir`, `startedAt`, `owner {pid, argv1}`,
 * `control {port, token}`). Unknown keys are ignored. The parsed value holds the control token:
 * it stays inside `providers/claude/swttch` and is never logged, stored or put in a signal (AD-18).
 */
import { z } from "zod";

/** A file larger than this is not an entry (the plugin writes a few hundred bytes). */
export const ENTRY_MAX_BYTES = 64 * 1024;

const Pid = z.number().int().gt(1);

export const RegistryEntryFile = z.object({
  pid: Pid,
  sessionId: z.string().min(1).max(128),
  workingDir: z.string().min(1).max(4096),
  startedAt: z.union([z.number(), z.string()]).optional(),
  owner: z.object({
    pid: Pid,
    argv1: z.string().optional(),
  }),
  control: z
    .object({
      port: z.number().int().min(1).max(65535),
      token: z.string().min(1).max(1024),
    })
    .nullish(),
});
export type RegistryEntryFile = z.infer<typeof RegistryEntryFile>;

/** The entry in `text`, or null when it is not valid JSON or not a 0.39.1 entry. */
export function parseEntry(text: string): RegistryEntryFile | null {
  if (text.length > ENTRY_MAX_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const result = RegistryEntryFile.safeParse(raw);
  return result.success ? result.data : null;
}
