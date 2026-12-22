/**
 * A request's tool input as display text (`AttentionDetail.inputText`): the Bash command;
 * Edit, Write and MultiEdit as the file path plus the text they would write; anything else as
 * pretty JSON. Allow releases the whole input, so every key the short form does not show is
 * listed: flags that change how the call runs first, on their own lines, a Bash call's
 * description on one line after the command, the rest under "other input". At most `ATTENTION_INPUT_TEXT_BYTES` UTF-8 bytes, cut on a character boundary
 * (`cut: true`); a text that will be cut names all its other keys at the top. The client
 * renders it as text only (AD-48).
 */
import { ATTENTION_INPUT_TEXT_BYTES } from "@agent-hub/contract";

type Json = Record<string, unknown>;

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function pretty(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? "null";
  } catch {
    return "[unserializable]";
  }
}

/** Input flags that change how a call runs; any other key set to `true` is treated alike. */
const RUN_FLAGS = ["dangerouslyDisableSandbox", "run_in_background", "replace_all"];

/** A key as it is, or quoted when it could pass for more than a name. */
function keyName(key: string): string {
  return /^[\w.$-]+$/.test(key) ? key : JSON.stringify(key);
}

interface Short {
  /** `[key: value]` lines that go first. */
  flags: string[];
  body: string;
  /** The agent's own words about the call: one quiet line after the body, not other input. */
  note?: string;
  /** `key: value` of what the body does not show. */
  rest: string[];
  /** The names of `rest`, for a text that will be cut. */
  names: string[];
}

/** Sorts the keys of `input` that the body does not show (`shown`: those it shows as text). */
function unshown(input: Json, shown: readonly string[], where = ""): Omit<Short, "body"> {
  const out: Omit<Short, "body"> = { flags: [], rest: [], names: [] };
  const keys = Object.keys(input).filter(
    (key) => !(shown.includes(key) && typeof input[key] === "string"),
  );
  for (const key of keys) {
    const value = input[key];
    // A known flag set to false is the ordinary call.
    if (value === false && RUN_FLAGS.includes(key)) continue;
    const line = `${keyName(key)}: ${JSON.stringify(value) ?? "null"}`;
    if (value === true || (RUN_FLAGS.includes(key) && value !== null)) {
      out.flags.push(`[${line}${where}]`);
    } else {
      out.rest.push(line);
      out.names.push(`${keyName(key)}${where}`);
    }
  }
  return out;
}

function editText(edit: Json): string {
  return `--- old\n${str(edit.old_string) ?? ""}\n+++ new\n${str(edit.new_string) ?? ""}`;
}

function otherInput(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `\n\n--- other input\n${lines.join("\n")}`;
}

function shortForm(toolName: string, input: Json): Short | null {
  const path = str(input.file_path);
  switch (toolName) {
    case "Bash": {
      const command = str(input.command);
      if (command === null) return null;
      const note = str(input.description);
      return {
        ...unshown(input, ["command", "description"]),
        body: command,
        ...(note === null ? {} : { note: `description: ${JSON.stringify(note)}` }),
      };
    }
    case "Write":
      if (path === null) return null;
      return {
        ...unshown(input, ["file_path", "content"]),
        body: `${path}\n\n${str(input.content) ?? ""}`,
      };
    case "Edit":
      if (path === null) return null;
      return {
        ...unshown(input, ["file_path", "old_string", "new_string"]),
        body: `${path}\n\n${editText(input)}`,
      };
    case "MultiEdit": {
      if (path === null || !Array.isArray(input.edits)) return null;
      const short = unshown({ ...input, edits: "" }, ["file_path", "edits"]);
      const edits = input.edits.map((edit, index) => {
        if (typeof edit !== "object" || edit === null) return pretty(edit);
        const own = unshown(edit as Json, ["old_string", "new_string"], ` (edit ${index + 1})`);
        short.flags.push(...own.flags);
        short.names.push(...own.names);
        return `${editText(edit as Json)}${otherInput(own.rest)}`;
      });
      return { ...short, body: `${path}\n\n${edits.join("\n\n")}` };
    }
    default:
      return null;
  }
}

function fullText(toolName: string, input: Json, maxBytes: number): string {
  const short = shortForm(toolName, input);
  // Pretty JSON shows every key itself; only a cut could hide one.
  const { flags, body, note, rest, names }: Short = short ?? {
    ...unshown(input, []),
    body: pretty(input),
  };
  const tail = `${note === undefined ? "" : `\n\n${note}`}${otherInput(rest)}`;
  const join = (top: readonly string[]) =>
    `${top.length === 0 ? "" : `${top.join("\n")}\n\n`}${body}${tail}`;
  const whole = short === null ? body : join(flags);
  if (Buffer.byteLength(whole, "utf8") <= maxBytes) return whole;
  const all = note === undefined ? names : ["description", ...names];
  const listed = all.length === 0 ? [] : [`[other input keys: ${all.join(", ")}]`];
  return join([...flags, ...listed]);
}

/** `text` cut to `maxBytes` UTF-8 bytes on a character boundary. */
export function cutUtf8(text: string, maxBytes: number): { text: string; cut: boolean } {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return { text, cut: false };
  let end = maxBytes;
  // Back off to the start of the character the cut falls in (continuation bytes 10xxxxxx).
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: bytes.subarray(0, end).toString("utf8"), cut: true };
}

export function inputText(
  toolName: string,
  input: Json,
  maxBytes = ATTENTION_INPUT_TEXT_BYTES,
): { text: string; cut: boolean } {
  return cutUtf8(fullText(toolName, input, maxBytes), maxBytes);
}
