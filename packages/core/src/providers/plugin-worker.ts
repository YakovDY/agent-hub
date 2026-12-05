/**
 * The worker thread of one provider plugin (FB-15). It loads the module, says hello, runs
 * `start` and forwards the plugin's reports to the core. The plugin gets nothing else. Only
 * `import type` from workspace packages here: a worker needs no export conditions.
 */
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import type { AgentProvider } from "@agent-hub/contract/provider";

const port = parentPort;
if (!port) throw new Error("not a worker");
const module = await import(pathToFileURL((workerData as { path: string }).path).href);
const provider = module.default as AgentProvider;
port.postMessage({ t: "hello", id: provider.id, name: provider.name });
port.on("message", async () => {
  // The only message is "stop".
  try {
    await provider.stop?.();
  } finally {
    process.exit(0); // ends this worker only
  }
});
await provider.start({ report: (report) => port.postMessage({ t: "report", report }) });
port.postMessage({ t: "started" });
