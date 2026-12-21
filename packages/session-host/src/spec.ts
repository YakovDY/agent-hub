/** Reading the launcher's spec: one JSON line on stdin, then EOF (AD-41). */
import { isAbsolute } from "node:path";
import { HostSpec } from "@agent-hub/contract/host";

/** Most bytes the host reads from stdin. */
export const SPEC_MAX_BYTES = 1024 * 1024;

/** The spec of the first non-empty line of `text`, or null when it is not a valid spec. */
export function parseSpec(text: string): HostSpec | null {
  const line = text.split("\n").find((candidate) => candidate.trim().length > 0);
  if (line === undefined) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const parsed = HostSpec.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Reads stdin to EOF (at most `SPEC_MAX_BYTES`). */
export function readStdin(stream: NodeJS.ReadableStream = process.stdin): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size <= SPEC_MAX_BYTES) chunks.push(buffer);
    });
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stream.on("error", reject);
  });
}

/**
 * The environment the host hands the SDK (Architect decision, E02 story 2): the host's env
 * minus every inherited `CLAUDE_*` variable, `CLAUDECODE` and every `AGENT_HUB_*`, so nothing
 * of a parent Claude Code session or of the hub reaches the agent. The SDK then adds what the
 * CLI needs itself (`CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_AGENT_SDK_VERSION`, …). FB-95: only
 * `CLAUDE_CONFIG_DIR` stays (an absolute path only), the profile folder the core itself follows.
 */
export function sdkEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    // An absolute path only: a relative one would mean another folder for the agent.
    if (key === "CLAUDE_CONFIG_DIR" && value !== undefined && isAbsolute(value)) {
      out[key] = value;
      continue;
    }
    if (key.startsWith("CLAUDE_") || key === "CLAUDECODE" || key.startsWith("AGENT_HUB_")) {
      continue;
    }
    out[key] = value;
  }
  return out;
}
