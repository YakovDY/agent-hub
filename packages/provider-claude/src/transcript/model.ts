/**
 * FB-72: the model a session runs on, read from its transcript: the `message.model` of the
 * latest `assistant` row (`<synthetic>` rows of local commands skipped), or a `/model` switch
 * written after it (a switch before the next turn shows only in the local-command rows). Only the
 * file's tail is read and only ids leave this module (AD-18): never message text.
 */
import { open } from "node:fs/promises";

/** The tail read, in bytes: enough for the latest assistant message and the rows after it. */
export const MODEL_TAIL_BYTES = 512 * 1024;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The model of a `/model` command's output text (`Set model to \`haiku (claude-haiku-5-5)\``):
 * the id in the parentheses when there is one, else the named value. Null for any other text.
 */
export function parseSetModelText(text: string): string | null {
  const match = /Set model to\s+`([^`]{1,200})`/.exec(text);
  const named = match?.[1]?.trim();
  if (named === undefined || named === "") return null;
  const id = /\(([^()\s]{1,100})\)\s*$/.exec(named)?.[1];
  return id ?? (named.replace(/\s*\(.*$/, "").trim() || null);
}

/** The text of a user row's message content (a string or its text blocks). */
function userText(row: Json): string {
  const body = isObject(row.message) ? row.message : null;
  const content = body?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (isObject(block) && typeof block.text === "string" ? block.text : ""))
    .join("");
}

/** The latest model among the rows of `text` (newest last), or null. */
export function latestModelOf(text: string): string | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // a cut first line of a tail read, or a partial last line
    }
    if (!isObject(row)) continue;
    if (row.type === "assistant" && isObject(row.message)) {
      const model = row.message.model;
      if (typeof model === "string" && model !== "" && model !== "<synthetic>") return model;
      continue;
    }
    if (row.type === "user") {
      const text = userText(row);
      if (text.includes("<local-command-stdout>")) {
        const switched = parseSetModelText(text);
        if (switched !== null) return switched;
      }
    } else if (row.type === "system" && row.subtype === "local_command") {
      const run = isObject(row.commandRun) ? row.commandRun : null;
      if (run?.command === "model" && typeof row.content === "string") {
        const switched = parseSetModelText(row.content);
        if (switched !== null) return switched;
      }
    }
  }
  return null;
}

/**
 * The `effort` of the latest non-synthetic assistant row among the rows of `text` (CLI 2.1.347+
 * writes it on every assistant row), or null.
 */
export function latestEffortOf(text: string): string | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let row: unknown;
    try {
      row = JSON.parse(lines[i]?.trim() || "null");
    } catch {
      continue;
    }
    if (!isObject(row) || row.type !== "assistant" || !isObject(row.message)) continue;
    if (row.message.model === "<synthetic>") continue;
    return typeof row.effort === "string" && row.effort !== "" ? row.effort : null;
  }
  return null;
}

/** Reads the tail of the transcript at `path` and returns the latest effort, or null. */
export async function readLatestEffort(path: string): Promise<string | null> {
  const tail = await readTail(path);
  return tail === null ? null : latestEffortOf(tail);
}

export async function readTail(path: string): Promise<string | null> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, MODEL_TAIL_BYTES);
    if (length === 0) return null;
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

/** Reads the tail of the transcript at `path` and returns its latest model, or null. */
export async function readLatestModel(path: string): Promise<string | null> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, MODEL_TAIL_BYTES);
    if (length === 0) return null;
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return latestModelOf(buffer.toString("utf8"));
  } finally {
    await handle.close();
  }
}
