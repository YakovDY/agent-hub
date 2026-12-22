/**
 * The provider plugin of one machine (FB-83): a worker thread whose id is `workerData.instance`
 * and whose options are the machine record. It emits `link.changed`, dials again on
 * `reconcile {wake}`, and stores only the other core's id, the event cursor and the clock offset.
 */
import { workerData } from "node:worker_threads";
import {
  defineProvider,
  type Manifest,
  type ProviderContext,
  ProviderError,
  type ProviderModule,
} from "@agent-hub/contract/provider/v2";
import {
  createForwarder,
  type Forwarder,
  type ForwardHandle,
  NOTICE_SKIPPED,
  REASON_READ_ONLY,
} from "./forward.ts";
import { type LinkDeps, type LinkRecord, RemoteLink } from "./link.ts";

/** The cursor is written at most this often. */
const CURSOR_WRITE_MS = 10_000;

function isRecord(value: unknown): value is LinkRecord {
  const record = value as Partial<LinkRecord> | null;
  return (
    typeof record?.origin === "string" &&
    typeof record.deviceId === "string" &&
    typeof record.coreId === "string" &&
    typeof record.privateKeyJwk === "object" &&
    record.privateKeyJwk !== null
  );
}

export interface PluginDeps extends LinkDeps {
  forward?: Forwarder;
}

export function createRemotePlugin(instance: string, deps: PluginDeps = {}): ProviderModule {
  let link: RemoteLink | null = null;
  let forwarding: ForwardHandle | null = null;
  let cursorTimer: NodeJS.Timeout | null = null;

  const manifest: Manifest = {
    id: instance,
    name: "Agent Hub",
    version: "0.1.0",
    api: 2,
    agent: { name: "agent-hub" },
    // Nothing is controlled or read through the link yet.
    capabilities: { sessions: true },
    texts: {
      [REASON_READ_ONLY]: {
        en: "Sessions of another computer can only be watched for now.",
        uk: "Сесії іншого комп'ютера поки можна лише переглядати.",
      },
      [NOTICE_SKIPPED]: {
        en: "{count} sessions of this computer cannot be shown.",
        uk: "Не показано сесій цього комп'ютера: {count}.",
      },
    },
  };

  function connect(ctx: ProviderContext, record: LinkRecord, coreVersion: string, offset: number) {
    const made = new RemoteLink({
      ...deps,
      record,
      clientVersion: coreVersion,
      clockOffsetMs: offset,
    });
    let storedOffset = offset;
    // The forwarder listens first: the facts go out before the link's new state.
    forwarding = (deps.forward ?? createForwarder())(made, ctx);
    made.onStatus((status) => ctx.emit("link.changed", status));
    made.onChange((change) => {
      if (change.kind === "snapshot" && made.clockOffsetMs !== storedOffset) {
        storedOffset = made.clockOffsetMs;
        ctx.emit("storage.put", { key: "clockOffsetMs", value: storedOffset });
      }
      cursorTimer ??= setTimeout(() => {
        cursorTimer = null;
        const state = made.state;
        if (state) {
          ctx.emit("storage.put", {
            key: "cursor",
            value: { epoch: state.epoch, seq: state.seq },
          });
        }
      }, CURSOR_WRITE_MS);
      cursorTimer.unref();
    });
    ctx.emit("storage.put", { key: "coreId", value: record.coreId });
    ctx.emit("link.changed", made.status);
    return made;
  }

  return defineProvider({
    manifest,
    notes: {
      welcome: (args, ctx) => {
        if (link || !isRecord(args.options)) return;
        // What was stored for another pairing under this name does not count.
        const same = args.storage.coreId === args.options.coreId;
        const offset = same ? args.storage.clockOffsetMs : 0;
        link = connect(
          ctx,
          args.options,
          args.coreVersion,
          typeof offset === "number" ? offset : 0,
        );
      },
      "sessions.seed": (args) => {
        forwarding?.seed(args.sessions.map((session) => session.sessionId));
      },
      "sessions.resend": (args) => {
        forwarding?.resend(args.sessionIds);
      },
      "session.seen": (args) => {
        forwarding?.seen(args.sessionId, args.turnEndAt);
      },
    },
    ops: {
      start: () => {
        if (!link) throw new ProviderError("prepare_failed", "no machine record");
        link.start();
        return {};
      },
      reconcile: () => {
        link?.wake();
        return { poll: "skipped" as const };
      },
      stop: () => {
        if (cursorTimer) clearTimeout(cursorTimer);
        cursorTimer = null;
        forwarding?.stop();
        link?.stop();
        return {};
      },
    },
  });
}

const instance = (workerData as { instance?: unknown } | null)?.instance;

/** Listed in `providers` by hand there is no instance, and the plugin does not connect. */
const plugin: ProviderModule =
  typeof instance === "string"
    ? createRemotePlugin(instance)
    : {
        api: 2,
        connect() {
          throw new Error("the remote-core plugin runs once per machine");
        },
      };

export default plugin;
