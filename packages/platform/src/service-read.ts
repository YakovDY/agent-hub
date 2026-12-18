/**
 * Reads back what a service definition runs (FB-82 X10): the node path inside a systemd unit or a
 * Task Scheduler task file, so the doctor can tell whether it still exists. launchd's plist is
 * read by the CLI as before. The inverse of the writers in `service-systemd.ts` and
 * `service-task.ts`; null when the text is not what they write.
 */
import type { ServiceKind } from "./service.ts";

/** `ExecStart="<node>" "<core>"`: the first quoted word, with `\\`, `\"` and `%%` undone. */
export function systemdNodePath(unit: string): string | null {
  const line = /^ExecStart=(.*)$/m.exec(unit)?.[1];
  if (line === undefined) return null;
  const quoted = /^"((?:[^"\\]|\\.)*)"/.exec(line.trim());
  if (!quoted?.[1]) return null;
  return quoted[1].replace(/\\(.)/g, "$1").replaceAll("%%", "%");
}

/** The words of a Windows command line (`CommandLineToArgvW` rules; what `quoteArg` writes). */
export function splitWinArgs(text: string): string[] {
  const words: string[] = [];
  let word = "";
  let inQuotes = false;
  let started = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (ch === "\\") {
      let slashes = 0;
      while (text[i] === "\\") {
        slashes += 1;
        i += 1;
      }
      if (text[i] === '"') {
        word += "\\".repeat(Math.floor(slashes / 2));
        if (slashes % 2 === 1) {
          word += '"';
        } else {
          inQuotes = !inQuotes;
        }
        started = true;
      } else {
        word += "\\".repeat(slashes);
        started = true;
        i -= 1;
      }
    } else if (ch === '"') {
      inQuotes = !inQuotes;
      started = true;
    } else if (/\s/.test(ch) && !inQuotes) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += ch;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

function unescapeXml(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/** A task file's text: UTF-16LE with a BOM as written, or plain UTF-8. */
export function decodeTaskFile(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString("utf16le");
  }
  return bytes.toString("utf8");
}

/**
 * The node of the task's `<Arguments>`: `--headless "<node>" "<runner>" …` for a Windows task,
 * `--headless "<wsl.exe>" -d <distro> … --exec "<node>" "<runner>" …` for a WSL one.
 */
export function taskNodePath(xml: string, kind: "task-scheduler" | "wsl-task"): string | null {
  const args = /<Arguments>([\s\S]*?)<\/Arguments>/.exec(xml)?.[1];
  if (args === undefined) return null;
  const words = splitWinArgs(unescapeXml(args));
  const marker = kind === "wsl-task" ? "--exec" : "--headless";
  const at = words.indexOf(marker);
  const node = at < 0 ? undefined : words[at + 1];
  return node === undefined || node.length === 0 ? null : node;
}

/** The node path a systemd unit or task file names (launchd is not read here). */
export function definitionNodePath(kind: ServiceKind, bytes: Buffer): string | null {
  if (kind === "systemd-user") return systemdNodePath(bytes.toString("utf8"));
  if (kind === "launchd") return null;
  return taskNodePath(decodeTaskFile(bytes), kind);
}
