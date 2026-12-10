/**
 * The `agent-hub` MCP server over stdio (E02 story 6, criterion 1): the MCP client SDK spawns
 * `src/main.ts` with a sandbox `CLAUDE_PROJECT_DIR` and a temp `HOME`; `share_artifact`
 * answers success for a relative existing file and error results naming the reason for a
 * directory, a missing file, a file over 20 MiB and a non-regular file. A preload records any
 * network attempt; there is none.
 */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const PRELOAD = fileURLToPath(new URL("./no-network.mjs", import.meta.url));
const MAX = 20 * 1024 * 1024;

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

function textOf(result: ToolResult): string {
  return result.content.map((item) => item.text ?? "").join("");
}

describe("share_artifact over stdio (criterion 1)", () => {
  let dir: string;
  let project: string;
  let netLog: string;
  let client: Client;
  let transport: StdioClientTransport;

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "ah-mcp-share-")));
    project = join(dir, "project");
    const home = join(dir, "home");
    mkdirSync(join(project, "docs"), { recursive: true });
    mkdirSync(home);
    writeFileSync(join(project, "out.md"), "# Report\n");
    // Sparse: 20 MiB + 1 byte without writing them.
    const big = openSync(join(project, "big.bin"), "w");
    ftruncateSync(big, MAX + 1);
    closeSync(big);
    execFileSync("mkfifo", [join(project, "pipe")]);
    netLog = join(dir, "net.log");
    transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--conditions=development", "--import", PRELOAD, MAIN],
      // The server's cwd differs from the project: relative paths use CLAUDE_PROJECT_DIR.
      cwd: home,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        CLAUDE_PROJECT_DIR: project,
        AGENT_HUB_NET_LOG: netLog,
      },
      stderr: "pipe",
    });
    client = new Client({ name: "share-test", version: "0.0.0" });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function share(args: Record<string, unknown>): Promise<ToolResult> {
    return (await client.callTool({ name: "share_artifact", arguments: args })) as ToolResult;
  }

  it("lists share_artifact with its input and a review-only description", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["share_artifact"]);
    const tool = tools[0];
    expect(tool?.description).toMatch(/finished/);
    expect(tool?.description).toMatch(/review/);
    expect(tool?.inputSchema.required).toEqual(["path", "title"]);
    expect(Object.keys(tool?.inputSchema.properties ?? {}).sort()).toEqual([
      "note",
      "path",
      "title",
    ]);
  });

  it("answers success for a relative existing file", async () => {
    const result = await share({ path: "out.md", title: "Weekly report", note: "Section 2" });
    expect(result.isError ?? false).toBe(false);
    expect(textOf(result)).toBe('Shared "Weekly report" with the hub.');
  });

  it("answers success for an absolute path", async () => {
    const result = await share({ path: join(project, "out.md"), title: "Abs" });
    expect(result.isError ?? false).toBe(false);
  });

  it("refuses a directory, a missing file, a file over 20 MiB and a non-regular file", async () => {
    const directory = await share({ path: "docs", title: "Dir" });
    expect(directory.isError).toBe(true);
    expect(textOf(directory)).toMatch(/is a directory/);

    const missing = await share({ path: "nope.md", title: "Missing" });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toMatch(/no file at nope\.md/);

    const large = await share({ path: "big.bin", title: "Big" });
    expect(large.isError).toBe(true);
    expect(textOf(large)).toMatch(/over the 20\.0 MiB limit/);

    const fifo = await share({ path: "pipe", title: "Pipe" });
    expect(fifo.isError).toBe(true);
    expect(textOf(fifo)).toMatch(/not a regular file/);
  });

  it("rejects input outside the schema without a crash", async () => {
    const result = await share({ path: "out.md", title: "" });
    expect(result.isError).toBe(true);
    // The server still answers afterwards.
    expect((await share({ path: "out.md", title: "Again" })).isError ?? false).toBe(false);
  });

  it("opened no network connection", () => {
    expect(existsSync(netLog) ? readFileSync(netLog, "utf8") : "").toBe("");
  });
});
