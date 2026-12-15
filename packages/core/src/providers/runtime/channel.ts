/**
 * FB-49 (AD-99, AD-101): the transports of the provider runtime. The core talks to every plugin
 * through a `CoreEnd` (send an envelope message, receive one); the inline channel connects a
 * first-party plugin on the core's own thread, the worker end wraps a `Worker`. Every message is
 * JSON-serialisable, so a stdio transport can follow without changing plugins.
 */
import type { Worker } from "node:worker_threads";
import type { CoreToPlugin, PluginToCore, ProviderChannel } from "@agent-hub/contract/provider/v2";

/** What the runtime sees of a plugin's transport. */
export interface CoreEnd {
  send(message: CoreToPlugin): void;
  /** Messages from the plugin; not validated yet, the runtime does that. */
  onMessage(handler: (message: unknown) => void): void;
}

/** A worker's end: the envelope plus the worker-level ping outside it. */
export interface WorkerEnd extends CoreEnd {
  ping(): void;
  onPong(handler: () => void): void;
  /** v1 plugins stop on this bare message. */
  sendStop(): void;
}

/** True under tests and the e2e harness: every inline message must survive JSON unchanged. */
function strictJson(): boolean {
  return process.env.NODE_ENV === "test" || process.env.AGENT_HUB_E2E === "1";
}

/**
 * JSON round trip that refuses what JSON would silently change: functions, symbols, bigints,
 * `Date`s, and class instances (a `Map`, a `Buffer`, a plugin's own object).
 */
export function jsonRoundTrip<T>(message: T): T {
  const text = JSON.stringify(message, function (this: unknown, key: string, value: unknown) {
    const original = (this as Record<string, unknown>)[key];
    if (typeof original === "function" || typeof original === "symbol") {
      throw new TypeError("inline message holds a function or symbol");
    }
    if (typeof original === "bigint") throw new TypeError("inline message holds a bigint");
    if (original instanceof Date) throw new TypeError("inline message holds a Date");
    if (typeof original === "object" && original !== null) {
      const proto = Object.getPrototypeOf(original) as unknown;
      if (proto !== Object.prototype && proto !== Array.prototype && proto !== null) {
        throw new TypeError("inline message holds a class instance");
      }
    }
    return value;
  });
  return (text === undefined ? undefined : JSON.parse(text)) as T;
}

export interface InlineChannel {
  core: CoreEnd;
  plugin: ProviderChannel;
}

/**
 * A pair of ends in one thread. Delivery is asynchronous (`queueMicrotask`), as a real transport
 * would be, so neither side can rely on the other running inside its own call.
 */
export function inlineChannel(options: { strict?: boolean } = {}): InlineChannel {
  const strict = options.strict ?? strictJson();
  let toPlugin: ((message: CoreToPlugin) => void) | null = null;
  let toCore: ((message: unknown) => void) | null = null;
  const carry = <T>(message: T): T => (strict ? jsonRoundTrip(message) : message);
  return {
    core: {
      send(message) {
        const copy = carry(message);
        queueMicrotask(() => toPlugin?.(copy));
      },
      onMessage(handler) {
        toCore = handler;
      },
    },
    plugin: {
      send(message: PluginToCore) {
        const copy = carry(message);
        queueMicrotask(() => toCore?.(copy));
      },
      onMessage(handler) {
        toPlugin = handler;
      },
    },
  };
}

/** The core end of a worker plugin; the worker entry (`plugin-worker.ts`) is the other side. */
export function workerEnd(worker: Worker): WorkerEnd {
  const handlers: Array<(message: unknown) => void> = [];
  const pongs: Array<() => void> = [];
  worker.on("message", (message: unknown) => {
    if (
      typeof message === "object" &&
      message !== null &&
      (message as { t?: unknown }).t === "pong"
    ) {
      for (const handler of pongs) handler();
      return;
    }
    for (const handler of handlers) handler(message);
  });
  return {
    send: (message) => worker.postMessage(message),
    onMessage: (handler) => {
      handlers.push(handler);
    },
    ping: () => worker.postMessage({ t: "ping" }),
    onPong: (handler) => {
      pongs.push(handler);
    },
    sendStop: () => worker.postMessage("stop"),
  };
}
