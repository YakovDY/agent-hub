/**
 * The `agent-hub` MCP server (E02 AD-45): one tool, `share_artifact`, that an agent calls to
 * hand a finished file to the user for review in the hub.
 *
 * The tool validates and answers; it never contacts the core or the network (it holds no
 * credentials, AD-12). The core records the share from the tool's `PostToolUse` hook, which
 * carries the session id, cwd, `tool_use_id` and this input (C4). A relative `path` resolves
 * against `CLAUDE_PROJECT_DIR`, else the server's cwd; a missing file, a directory, any other
 * non-regular file and a file over the cap are refused with an error result so the agent
 * learns at once.
 */
import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export const SERVER_NAME = "agent-hub";
export const TOOL_NAME = "share_artifact";
/** The default cap; the core's `artifactMaxBytes` default is the same 20 MiB. */
export const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
export const SHARE_LIMITS = Object.freeze({ path: 4096, title: 200, note: 2000 });

export const TOOL_DESCRIPTION = [
  "Share a finished file from this project with the user for review in agent-hub.",
  "Use it only for a finished result the user should look at (a report, a plan, a diagram,",
  "a generated document), not for drafts, intermediate files or every file you touch.",
  "`path` is the file to share (relative to the project root or absolute; it must be a",
  "regular file inside this project, at most 20 MiB). `title` is a short name the user sees;",
  "`note` optionally says what to look at. The file is not copied or uploaded: agent-hub",
  "shows it to the user from where it is.",
].join(" ");

export interface ShareServerOptions {
  /** `CLAUDE_PROJECT_DIR` of the calling session, when set. */
  projectDir?: string | undefined;
  /** The server's own working directory (fallback base for relative paths). */
  cwd: string;
  maxBytes?: number;
}

export interface ShareInput {
  path: string;
  title: string;
  note?: string | undefined;
}

export type ShareResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

function errorResult(text: string): ShareResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** Megabytes with one decimal, for messages. */
function mib(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Validates one share; the answer the agent sees. Never throws. */
export async function validateShare(
  input: ShareInput,
  options: ShareServerOptions,
): Promise<ShareResult> {
  const base =
    options.projectDir && options.projectDir.length > 0 ? options.projectDir : options.cwd;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const target = isAbsolute(input.path) ? input.path : resolve(base, input.path);
  let stats: Awaited<ReturnType<typeof stat>>;
  try {
    // Follows symlinks: the hub checks the real file's place when it records the share.
    stats = await stat(target);
  } catch (error) {
    const code = String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");
    if (code === "ENOENT" || code === "ENOTDIR") {
      return errorResult(`Not shared: no file at ${input.path}.`);
    }
    return errorResult(`Not shared: ${input.path} cannot be read (${code}).`);
  }
  if (stats.isDirectory()) {
    return errorResult(`Not shared: ${input.path} is a directory; share a single file.`);
  }
  if (!stats.isFile()) {
    return errorResult(`Not shared: ${input.path} is not a regular file.`);
  }
  if (stats.size > maxBytes) {
    return errorResult(
      `Not shared: ${input.path} is ${mib(stats.size)}, over the ${mib(maxBytes)} limit.`,
    );
  }
  return { content: [{ type: "text", text: `Shared "${input.title}" with the hub.` }] };
}

/** The MCP server with `share_artifact` registered (not yet connected to a transport). */
export function createShareServer(options: ShareServerOptions): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: "0.1.0" });
  server.registerTool(
    TOOL_NAME,
    {
      title: "Share a file for review",
      description: TOOL_DESCRIPTION,
      inputSchema: {
        path: z
          .string()
          .min(1)
          .max(SHARE_LIMITS.path)
          .describe("The file to share: relative to the project root, or absolute."),
        title: z
          .string()
          .min(1)
          .max(SHARE_LIMITS.title)
          .describe("A short title the user sees in the hub."),
        note: z
          .string()
          .max(SHARE_LIMITS.note)
          .optional()
          .describe("Optional: what the user should look at or decide."),
      },
    },
    async (input) => validateShare(input, options),
  );
  return server;
}
