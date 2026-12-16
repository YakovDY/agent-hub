/**
 * The worker thread of one provider plugin (FB-15, FB-49). One entry for both protocol versions:
 * a module whose default export has `api === 2` and `connect` speaks the v2 envelope over
 * `parentPort`; any other module is a v1 plugin (hello, `start`, reports) exactly as before. The
 * worker also answers the core's `{t: "ping"}` with `{t: "pong"}`, outside the plugin envelope:
 * it proves this thread's event loop is free, which is what a hang breaks. Only `import type`
 * from workspace packages here: a worker needs no export conditions.
 */
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import type { AgentProvider } from "@agent-hub/contract/provider";
import type { CoreToPlugin, ProviderModule } from "@agent-hub/contract/provider/v2";

const port = parentPort;
if (!port) throw new Error("not a worker");
const isPing = (message: unknown): boolean =>
  typeof message === "object" && message !== null && (message as { t?: unknown }).t === "ping";

const module = await import(pathToFileURL((workerData as { path: string }).path).href);
const exported = module.default as unknown;

if (
  typeof exported === "object" &&
  exported !== null &&
  (exported as { api?: unknown }).api === 2 &&
  typeof (exported as { connect?: unknown }).connect === "function"
) {
  const handlers: Array<(message: CoreToPlugin) => void> = [];
  port.on("message", (message: unknown) => {
    if (isPing(message)) {
      port.postMessage({ t: "pong" });
      return;
    }
    for (const handler of handlers) handler(message as CoreToPlugin);
  });
  (exported as ProviderModule).connect({
    send: (message) => port.postMessage(message),
    onMessage: (handler) => {
      handlers.push(handler);
    },
  });
} else {
  const provider = exported as AgentProvider;
  port.postMessage({ t: "hello", id: provider.id, name: provider.name });
  port.on("message", async (message: unknown) => {
    if (isPing(message)) {
      port.postMessage({ t: "pong" });
      return;
    }
    // The only other message is "stop".
    try {
      await provider.stop?.();
    } finally {
      process.exit(0); // ends this worker only
    }
  });
  await provider.start({ report: (report) => port.postMessage({ t: "report", report }) });
  port.postMessage({ t: "started" });
}
