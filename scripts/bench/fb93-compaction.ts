/**
 * FB-93 measurement: first page, live `after`, the first older page across a compaction, the
 * outline and a search over a generated transcript (invented text, never a real one).
 *
 *   node scripts/bench/fb93-compaction.ts gen <configDir>
 *   node scripts/bench/fb93-compaction.ts run <configDir> <op> [<provider-claude src dir>]
 *
 * `op`: first | after | older | outline | search. Each `run` is a fresh process, so the peak
 * RSS printed is that of one operation plus what it needs first (`after` reads the first page,
 * `older` too). Pass the src dir of an older checkout to measure the code before the change.
 */
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SESSION = "00000000-0000-4000-8000-0000000000f9";
const DIR = "/sandbox-root/bench";
const TURNS = 3500;
const COMPACT_AFTER = [1500, 3000];

function filler(n: number, size: number): string {
  const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  let out = "";
  for (let i = 0; out.length < size; i += 1) out += `${words[(i * 7 + n) % words.length]} `;
  return out;
}

function generate(configDir: string): void {
  const folder = join(configDir, "projects", DIR.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  const lines: string[] = [];
  let last: string | null = null;
  let clock = Date.UTC(2026, 11, 1, 10, 0, 0);
  const row = (type: string, uuid: string, parent: string | null, extra: object) => {
    clock += 30_000;
    lines.push(
      JSON.stringify({
        parentUuid: parent,
        isSidechain: false,
        type,
        uuid,
        timestamp: new Date(clock).toISOString(),
        sessionId: SESSION,
        cwd: DIR,
        ...extra,
      }),
    );
    last = uuid;
  };
  for (let n = 1; n <= TURNS; n += 1) {
    row("user", `u-${n}`, last, {
      message: { role: "user", content: `question ${n} ${filler(n, 1200)}` },
    });
    row("assistant", `a-${n}`, last, {
      message: {
        role: "assistant",
        content: [{ type: "text", text: `answer ${n} ${filler(n, 4200)}` }],
      },
    });
    if (COMPACT_AFTER.includes(n)) {
      const logical: string | null = last;
      row("system", `b-${n}`, null, {
        subtype: "compact_boundary",
        content: "Conversation compacted",
        logicalParentUuid: logical,
        compactMetadata: { trigger: "auto", preTokens: 150000 },
      });
      row("user", `s-${n}`, last, {
        isCompactSummary: true,
        message: {
          role: "user",
          content: `This session is being continued from a previous conversation. ${filler(n, 3000)}`,
        },
      });
    }
  }
  const file = join(folder, `${SESSION}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  console.log(`rows ${lines.length}, ${(statSync(file).size / 1e6).toFixed(1)} MB, ${file}`);
}

async function run(configDir: string, op: string, srcArg: string | undefined): Promise<void> {
  process.env.CLAUDE_CONFIG_DIR = configDir;
  const src = resolve(srcArg ?? "packages/provider-claude/src");
  const load = (file: string) => import(pathToFileURL(join(src, file)).href);
  const { createSdkConversationReader } = await load("transcript/conversation.ts");
  const { ClaudeConversation } = await load("conversation.ts");
  const reader = createSdkConversationReader(undefined, {
    transcriptRoot: join(configDir, "projects"),
  });
  const conversation = new ClaudeConversation({
    reader,
    session: () => ({ provider: "claude", projectId: "prj", cwd: DIR, live: true }),
    project: () => ({ projectId: "prj", rootPath: DIR }),
    projects: () => [{ projectId: "prj", rootPath: DIR }],
    history: () => ({ locate: async () => null }),
  });
  // warm the SDK import outside the measurement
  await reader.read("00000000-0000-4000-8000-0000000000aa", DIR).catch(() => []);
  const baseline = process.memoryUsage().rss / 1e6;
  const timed = async <T>(fn: () => Promise<T>): Promise<[T, number]> => {
    const start = performance.now();
    const value = await fn();
    return [value, performance.now() - start];
  };
  let ms = 0;
  let detail = "";
  if (op === "first" || op === "after" || op === "older") {
    const [first, firstMs] = await timed(() =>
      conversation.page(SESSION, { before: null, limit: 200 }),
    );
    ms = firstMs;
    detail = `items ${first.items.length}, olderCursor ${first.olderCursor !== null}`;
    if (op === "after") {
      // a new message arrives; the live tail is read from the remembered position
      const file = join(
        configDir,
        "projects",
        DIR.replace(/[^a-zA-Z0-9]/g, "-"),
        `${SESSION}.jsonl`,
      );
      const { appendFileSync, readFileSync } = await import("node:fs");
      const lastLine = readFileSync(file, "utf8").trimEnd().split("\n").at(-1) ?? "{}";
      const parent = (JSON.parse(lastLine) as { uuid: string }).uuid;
      appendFileSync(
        file,
        `${JSON.stringify({ parentUuid: parent, isSidechain: false, type: "user", uuid: `u-live-${process.pid}`, timestamp: "2026-12-30T10:00:00.000Z", sessionId: SESSION, cwd: DIR, message: { role: "user", content: "live" } })}\n`,
      );
      const [tail, tailMs] = await timed(() =>
        conversation.page(SESSION, { before: null, limit: 200, after: first.headItemId ?? "" }),
      );
      ms = tailMs;
      detail = `fresh items ${tail.items.length}, reset ${tail.reset === true} (first page ${firstMs.toFixed(0)} ms)`;
    }
    if (op === "older") {
      // walk back inside the recent part, then time the page across the last compaction
      let cursor = first.olderCursor;
      let walked = 0;
      let page = first;
      while (cursor !== null && walked < 50) {
        const [next, nextMs] = await timed(() =>
          conversation.page(SESSION, { before: cursor, limit: 200 }),
        );
        walked += 1;
        ms = nextMs;
        page = next;
        const wasBoundary =
          next.items.length === 0 ||
          next.items.some((i: { itemId: string }) => i.itemId.startsWith("u-1500"));
        cursor = next.olderCursor;
        if (wasBoundary && walked > 1) break;
        detail = `page ${walked}: items ${next.items.length}, first ${next.items[0]?.itemId}`;
        if (next.items.some((i: { itemId: string }) => i.itemId.startsWith("b-3000"))) {
          const [across, acrossMs] = await timed(() =>
            conversation.page(SESSION, { before: cursor, limit: 200 }),
          );
          ms = acrossMs;
          detail = `first page ${firstMs.toFixed(0)} ms; page across the compaction: items ${across.items.length}, last ${across.items.at(-1)?.itemId}, olderCursor ${across.olderCursor !== null}`;
          break;
        }
      }
      void page;
      if (first.olderCursor !== null && cursor === null && !detail.includes("across")) {
        detail = `the walk ended at the start of the recent part: no older cursor (${detail})`;
      }
    }
  } else if (op === "outline") {
    const [outline, outlineMs] = await timed(() => conversation.outline(SESSION, null));
    ms = outlineMs;
    detail = `entries ${outline.entries.length}, more ${outline.more}`;
  } else if (op === "search") {
    const [found, searchMs] = await timed(() => conversation.outline(SESSION, "question 7"));
    ms = searchMs;
    detail = `entries ${found.entries.length}, first ${found.entries[0]?.itemId ?? "-"}`;
  }
  const peak = process.resourceUsage().maxRSS / 1e3;
  console.log(
    `${op}: ${ms.toFixed(0)} ms, peak RSS ${peak.toFixed(0)} MB (baseline ${baseline.toFixed(0)} MB), ${detail}`,
  );
}

const [mode, configDir, op, src] = process.argv.slice(2);
if (mode === "gen" && configDir) generate(configDir);
else if (mode === "run" && configDir && op) await run(configDir, op, src);
else console.error("usage: see the header of this file");
