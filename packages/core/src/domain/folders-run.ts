/**
 * FB-97: entry of the short-lived child process that lists one folder (see `folders-child.ts`).
 * Reads the request as JSON on stdin, writes the `FolderResult` as JSON on stdout. The core kills
 * this process as soon as it has the result, or at its limit: a file call that never returns
 * (a macOS permission question, a dead network drive) holds a thread of the process that made
 * it, so it must not be the core. No path comes in through the arguments.
 */
import { fsFolderProbe, listFolders } from "./folders.ts";

export interface FolderRunRequest {
  path: string | null;
  hidden: boolean;
  homeDir: string;
  platform: string;
  projects: { rootPath: string; name: string }[];
}

let text = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  text += chunk;
});
process.stdin.on("end", () => {
  const request = JSON.parse(text) as FolderRunRequest;
  void listFolders(
    request.path ?? undefined,
    {
      probe: fsFolderProbe,
      homeDir: request.homeDir,
      platform: request.platform,
      projects: request.projects,
    },
    request.hidden,
  ).then((result) => {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  });
});
