/**
 * A request's tool input as display text (`AttentionDetail.inputText`): the Bash command;
 * Edit, Write and MultiEdit as the file path plus the text they would write; anything else as
 * pretty JSON. At most `ATTENTION_INPUT_TEXT_BYTES` UTF-8 bytes, cut on a character boundary
 * (`cut: true`). The client renders it as text only (AD-48).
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

function editText(edit: Json): string {
  return `--- old\n${str(edit.old_string) ?? ""}\n+++ new\n${str(edit.new_string) ?? ""}`;
}

function fullText(toolName: string, input: Json): string {
  const path = str(input.file_path);
  switch (toolName) {
    case "Bash": {
      const command = str(input.command);
      if (command !== null) return command;
      break;
    }
    case "Write":
      if (path !== null) return `${path}\n\n${str(input.content) ?? ""}`;
      break;
    case "Edit":
      if (path !== null) return `${path}\n\n${editText(input)}`;
      break;
    case "MultiEdit":
      if (path !== null && Array.isArray(input.edits)) {
        const edits = input.edits.map((edit) =>
          typeof edit === "object" && edit !== null ? editText(edit as Json) : pretty(edit),
        );
        return `${path}\n\n${edits.join("\n\n")}`;
      }
      break;
  }
  return pretty(input);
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
  return cutUtf8(fullText(toolName, input), maxBytes);
}
