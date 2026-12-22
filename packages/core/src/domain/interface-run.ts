/**
 * FB-106: entry of the child process that does every file call on the folder of one's own
 * interface (see `interface-child.ts`). The calls are synchronous on purpose: when one never
 * returns, only this process stands still, and the core kills it. The first message names the
 * folder; no path comes in through the arguments. Ends with the core's IPC channel.
 */
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";
import { relative, sep } from "node:path";
import {
  checkInterfaceFolder,
  type InterfaceGuards,
  interfaceFile,
} from "@agent-hub/platform/interface-folder";
import type { InterfaceAnswer, InterfaceQuestion, OwnFile } from "./interface-child.ts";

export interface InterfaceRunInit {
  dir: string;
  guards: InterfaceGuards;
}

/**
 * Opens a file the folder may give out and hands over its descriptor. The path is judged again
 * after the open, so a file or folder replaced by a link in between gains nothing.
 */
function withFile<T>(
  root: string,
  segments: readonly string[],
  use: (fd: number, file: OwnFile) => T,
): T | null {
  const path = interfaceFile(root, segments);
  if (path === null) return null;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || interfaceFile(root, segments) !== path) return null;
    const named = statSync(path, { bigint: true });
    if (named.ino !== opened.ino || named.dev !== opened.dev) return null;
    return use(fd, {
      name: relative(root, path).split(sep).join("/"),
      size: Number(opened.size),
      version: `${opened.size.toString(16)}-${opened.mtimeNs.toString(16)}`,
    });
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function answer(init: InterfaceRunInit, question: InterfaceQuestion): InterfaceAnswer {
  const folder = checkInterfaceFolder(init.dir, init.guards);
  if (!folder.ok) return { problem: folder.problem };
  if (question.op === "check") return {};
  if (question.op === "open") {
    return { file: withFile(folder.root, question.segments, (_fd, file) => file) };
  }
  const { offset, length, version } = question;
  const data = withFile(folder.root, question.segments, (fd, file) => {
    if (file.version !== version) return null;
    const buffer = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const read = readSync(fd, buffer, done, length - done, offset + done);
      if (read === 0) return null;
      done += read;
    }
    return buffer;
  });
  return { data };
}

let init: InterfaceRunInit | null = null;
process.on("message", (message) => {
  if (init === null) {
    init = message as InterfaceRunInit;
    return;
  }
  const question = message as InterfaceQuestion & { id: number };
  process.send?.({ id: question.id, ...answer(init, question) });
});
process.on("disconnect", () => process.exit(0));
process.send?.({ ready: true });
