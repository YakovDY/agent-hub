/** `createHub`: one paired client of one core, with its live data kept up to date. */
import {
  type CommandName,
  type ConversationPage,
  DeviceUpdatedData,
  type EventEnvelope,
  EventTypes,
  type FormFactor,
  type Meta,
} from "@agent-hub/contract";
import { deviceAuthApi } from "./auth-api.ts";
import { newCommandId, type Transport } from "./client.ts";
import {
  type ConversationSocket,
  type ConversationState,
  ConversationStore,
} from "./conversation.ts";
import { type DeviceStore, indexedDbStore } from "./device-store.ts";
import { EventSocket } from "./events.ts";
import { callAll } from "./listeners.ts";
import {
  type Attempt,
  attemptOf,
  type CommandOutcome,
  getCommandOutcome,
  settledOf,
} from "./outcomes.ts";
import { type RosterState, RosterStore } from "./roster.ts";
import {
  type CallContext,
  type CommandArgs,
  type CommandInput,
  type CommandOptions,
  type CommandResult,
  callCommand,
  callRoute,
  type RequestArgs,
  type RequestKey,
  type RouteResult,
} from "./routes.ts";
import { type AuthState, DeviceSession } from "./session.ts";
import { type OnUnknown, readEventData } from "./tolerant.ts";
import { CLIENT_VERSION } from "./version.ts";

export interface HubOptions {
  /** The hub's address, e.g. `http://127.0.0.1:47800` (a full URL). Default: the page's own. */
  baseUrl?: string;
  /** Where the device key is kept. Default: IndexedDB; in Node pass one (`memoryStore()`). */
  store?: DeviceStore;
  fetch?: typeof globalThis.fetch;
  WebSocket?: typeof WebSocket;
  /** Told when a newer core sends a value this library does not know. */
  onUnknown?: OnUnknown;
}

/** `live`, or what keeps the data from being live. */
export type Connection = "idle" | "connecting" | "live" | "reconnecting" | "resyncing" | "stale";

/** The hub's live lists. `connection` says whether they are kept up to date now. */
export type HubRosterState = Omit<RosterState, "phase" | "banner" | "epoch" | "seq"> & {
  connection: Connection;
  /**
   * The lists were read at least once: an empty one is really empty. False before that, after
   * `stop()` and when the device is not paired. It stays true while the connection is down: the
   * lists then show what was last known.
   */
  loaded: boolean;
};

/**
 * What an interface shows now, one word for `auth` and `roster` together:
 *
 * - `loading`: signing in, or the first data is on its way;
 * - `pair`: this device is not paired (any more): ask for a code, `auth.pair`;
 * - `offline`: the hub cannot be reached and there is no data to show; it is tried again by itself;
 * - `failed`: signing in failed, `auth.state.code` says why; offer `auth.retry()`;
 * - `data`: the lists hold data. They are up to date while `roster.state.connection` is `live`.
 */
export type HubView = "loading" | "pair" | "offline" | "failed" | "data";

/** `client_too_old`: the core asks for a newer library than this one. */
export type Compatibility = "unknown" | "ok" | "client_too_old";

export interface HubAuth {
  /** The same object until something changes. */
  readonly state: AuthState;
  subscribe(listener: () => void): () => void;
  /** Pairs this client with a one-time code (`agent-hub pair`) and signs in. */
  pair(code: string, name: string, formFactor?: FormFactor): Promise<void>;
  /** Tries to sign in again after `offline` or `failed`. */
  retry(): Promise<void>;
}

export interface HubRoster {
  /** The same object until something changes. */
  readonly state: HubRosterState;
  subscribe(listener: () => void): () => void;
}

export interface HubConversation {
  /** The same object until something changes. `error` is what was thrown. */
  readonly state: ConversationState;
  subscribe(listener: () => void): () => void;
  /** Reads the newest page and, for a session, follows it live. */
  start(): void;
  /** Ends the live subscription; call it when the view closes. */
  stop(): void;
  /** Reads the newest page again, e.g. after a failed read. */
  reload(): Promise<void>;
  /** Reads the page before the oldest item held. */
  loadEarlier(): Promise<void>;
}

export interface Hub {
  readonly auth: HubAuth;
  readonly roster: HubRoster;
  /** What to show now; see `HubView`. */
  readonly view: HubView;
  /** What `GET /api/meta` answered last; null before. */
  readonly meta: Meta | null;
  readonly compatibility: Compatibility;
  /** Told when anything of the hub changes: `auth`, `roster`, `view`, `meta`. */
  subscribe(listener: () => void): () => void;
  /** Signs in and, once paired, follows the core's live data until `stop`. */
  start(): void;
  /** Closes the socket and stops all timers. The device stays paired. */
  stop(): void;
  /** Any route of the API: `hub.request("GET /api/v1/attention/:attentionId", { params })`. */
  request<K extends RequestKey>(key: K, ...args: RequestArgs<K>): Promise<RouteResult<K>>;
  /**
   * Any command. A lost connection repeats it under the same `commandId`; after that the error
   * carries the id (`commandIdOf`), and when `isUnsettled(error)` ask `outcome` before any
   * resend.
   */
  command<N extends CommandName>(name: N, ...args: CommandArgs<N>): Promise<CommandResult<N>>;
  /**
   * The same, for a command that must not run twice, such as a message. It does not throw when
   * the command fails: it says what became of it, and after a lost answer it asks the hub first.
   * Make the id with `newCommandId()` and keep it with the text before you call; forget it when
   * the state is no longer `open`.
   */
  attempt<N extends CommandName>(
    name: N,
    input: CommandInput<N>,
    options: CommandOptions & { commandId: string },
  ): Promise<Attempt<N>>;
  /** Asks again about an attempt that was `open`, also after a reload. Sends nothing again. */
  settle<N extends CommandName>(name: N, commandId: string): Promise<Attempt<N>>;
  /** The hub's own answer about a command, as it came. `attempt` and `settle` read it for you. */
  outcome<N extends CommandName = CommandName>(commandId: string): Promise<CommandOutcome<N>>;
  /**
   * The conversation of a session, or (read-only) of one of its subagents. The core streams at
   * most four sessions at a time to one hub; for a fifth `state.stream` is `refused`.
   */
  conversation(sessionId: string, options?: { agentId?: string }): HubConversation;
  /** Every event as it arrives, after the roster has applied it. */
  onEvent(listener: (event: EventEnvelope) => void): () => void;
}

/** Whether version `a` is below version `b` (`major.minor.patch`). */
function below(a: string, b: string): boolean {
  const left = a.split(/[.+-]/, 3).map(Number);
  const right = b.split(/[.+-]/, 3).map(Number);
  for (let i = 0; i < 3; i += 1) {
    const x = left[i] || 0;
    const y = right[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}

/** `live` when nothing is wrong, else what the roster or the socket is doing. */
function connectionOf(state: RosterState): Connection {
  if (state.phase === "idle") return "idle";
  return state.banner?.kind ?? "live";
}

function socketUrl(baseUrl: string): string {
  const url = new URL(`${baseUrl}/api/v1/events`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

/** A client of one core. Nothing happens until `start()`. */
export function createHub(options: HubOptions = {}): Hub {
  const { onUnknown } = options;
  const baseUrl = options.baseUrl?.replace(/\/+$/, "");
  if (!baseUrl && !globalThis.location) throw new TypeError("outside a page, pass baseUrl");
  if (baseUrl && !/^https?:$/.test(URL.parse(baseUrl)?.protocol ?? "")) {
    throw new TypeError("baseUrl must be a full http(s) address, e.g. http://127.0.0.1:47800");
  }
  const transport: Transport = {
    ...(baseUrl ? { baseUrl } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  };
  const auth = new DeviceSession({
    store: options.store ?? indexedDbStore(),
    api: deviceAuthApi({ ...transport, ...(onUnknown ? { onUnknown } : {}) }),
    subtle: globalThis.crypto?.subtle,
    now: () => Date.now(),
  });
  const context: CallContext = { ...transport, auth, onUnknown };
  const socket: EventSocket = new EventSocket({
    session: auth,
    resume: () => roster.position(),
    ...(baseUrl ? { url: () => socketUrl(baseUrl) } : {}),
    ...(options.WebSocket ? { WebSocketImpl: options.WebSocket } : {}),
    ...(onUnknown ? { onUnknown } : {}),
  });
  const roster: RosterStore = new RosterStore({
    socket,
    loadSnapshot: () => callRoute(context, "GET /api/v1/snapshot"),
    ...(onUnknown ? { onUnknown } : {}),
  });
  socket.onEvent((event) => {
    if (event.type !== EventTypes.deviceUpdated) return;
    const data = readEventData(DeviceUpdatedData, event.data, onUnknown);
    if (data) auth.applyDeviceUpdate(data.device);
  });

  let meta: Meta | null = null;
  let compatibility: Compatibility = "unknown";
  const metaListeners = new Set<() => void>();
  const outcome = <N extends CommandName>(commandId: string) =>
    auth.authed((token) => getCommandOutcome<N>(token, commandId, transport));
  const command = <N extends CommandName>(name: N, input: object, options: CommandOptions = {}) =>
    callCommand(context, name, input, {
      ...options,
      commandId: options.commandId ?? newCommandId(),
    });
  const readMeta = async () => {
    try {
      const next = await callRoute(context, "GET /api/meta");
      meta = next;
      const old = next.apiVersion > 1 || below(CLIENT_VERSION, next.minClientVersion);
      compatibility = old ? "client_too_old" : "ok";
      callAll(metaListeners);
    } catch {
      // Asked again with the next snapshot.
    }
  };

  const wrapped = new WeakMap<RosterState, HubRosterState>();
  const rosterState = (): HubRosterState => {
    const state = roster.getState();
    let out = wrapped.get(state);
    if (!out) {
      const { phase: _phase, banner: _banner, epoch: _epoch, seq: _seq, ...lists } = state;
      out = { ...lists, connection: connectionOf(state), loaded: state.epoch !== null };
      wrapped.set(state, out);
    }
    return out;
  };

  /** The stores that stream each session: the core keeps one subscription per session. */
  const streams = new Map<string, Set<ConversationStore>>();
  /**
   * The socket as one store sees it. Two views of one session share its subscription: the first
   * to stop must not end the other's, and a second one asks from where the first stands, so that
   * neither misses an item (each drops what it holds).
   */
  const streamOf = (sessionId: string, self: () => ConversationStore): ConversationSocket => ({
    onConversation: (listener) => socket.onConversation(listener),
    onControl: (listener) => socket.onControl(listener),
    send(frame) {
      const stores = streams.get(sessionId) ?? new Set();
      if (frame.op === "unsubscribe") {
        stores.delete(self());
        if (stores.size > 0) return true;
        streams.delete(sessionId);
      } else if (frame.op === "subscribe") {
        streams.set(sessionId, stores.add(self()));
        const [first] = stores;
        const held = first === self() ? undefined : first?.getState().items.at(-1)?.itemId;
        return socket.send(held === undefined ? frame : { ...frame, after: held });
      }
      return socket.send(frame);
    },
  });

  let stops: Array<() => void> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempts = 0;
  const clearRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  };

  /** The live data runs while this device is signed in. */
  const followAuth = () => {
    const { status } = auth.getState();
    if (status === "ready") {
      clearRetry();
      attempts = 0;
      roster.start();
    } else if (status === "unpaired") {
      clearRetry();
      roster.stop();
    } else if (status === "offline" && !retryTimer && roster.getState().phase === "idle") {
      // Once the roster runs, the socket's own reconnecting signs in again.
      attempts += 1;
      retryTimer = setTimeout(
        () => {
          retryTimer = null;
          auth.signIn().catch(() => {});
        },
        Math.min(30_000, 500 * 2 ** attempts),
      );
    }
  };

  const viewOf = (): HubView => {
    const { status } = auth.getState();
    if (status === "unpaired") return "pair";
    if (roster.getState().epoch !== null) return "data";
    return status === "offline" || status === "failed" ? status : "loading";
  };

  return {
    auth: {
      get state() {
        return auth.getState();
      },
      subscribe: auth.subscribe,
      pair: (code, name, formFactor) => auth.pair(code, name, formFactor),
      async retry() {
        await auth.start();
      },
    },
    roster: {
      get state() {
        return rosterState();
      },
      subscribe: roster.subscribe,
    },
    get view() {
      return viewOf();
    },
    get meta() {
      return meta;
    },
    get compatibility() {
      return compatibility;
    },
    subscribe(listener) {
      const offs = [auth.subscribe(listener), roster.subscribe(listener)];
      metaListeners.add(listener);
      return () => {
        for (const off of offs) off();
        metaListeners.delete(listener);
      };
    },
    start() {
      if (stops) return;
      let epoch: string | null = null;
      stops = [
        auth.subscribe(followAuth),
        roster.subscribe(() => {
          const next = roster.getState().epoch;
          // Another epoch: the core restarted, maybe as another version.
          if (next === null || next === epoch) return;
          epoch = next;
          void readMeta();
        }),
      ];
      void readMeta();
      followAuth();
      void auth.start();
    },
    stop() {
      if (!stops) return;
      for (const off of stops) off();
      stops = null;
      clearRetry();
      attempts = 0;
      roster.stop();
      auth.stop();
    },
    request: (key, ...args) => callRoute(context, key, args[0]),
    command: (name, ...args) => {
      const [input, extra] = args as [object?, CommandOptions?];
      return command(name, input ?? {}, extra);
    },
    attempt: (name, input, extra) =>
      attemptOf(name, extra.commandId, () => command(name, input, extra), outcome, onUnknown),
    settle: (name, commandId) => settledOf(name, commandId, outcome, onUnknown),
    outcome,
    conversation(sessionId, { agentId } = {}) {
      const loadPage = (before: string | null, limit?: number): Promise<ConversationPage> => {
        const query = {
          ...(before === null ? {} : { before }),
          ...(limit === undefined ? {} : { limit: String(limit) }),
        };
        return agentId === undefined
          ? callRoute(context, "GET /api/v1/sessions/:sessionId/conversation", {
              params: { sessionId },
              query,
            })
          : callRoute(context, "GET /api/v1/sessions/:sessionId/subagents/:agentId/conversation", {
              params: { sessionId, agentId },
              query,
            });
      };
      const store: ConversationStore = new ConversationStore({
        sessionId,
        agentId: agentId ?? null,
        loadPage,
        ...(agentId === undefined ? { socket: streamOf(sessionId, () => store) } : {}),
      });
      return {
        get state() {
          return store.getState();
        },
        subscribe: store.subscribe,
        start: () => store.start(),
        stop: () => store.stop(),
        reload: () => store.reload(),
        loadEarlier: () => store.loadEarlier(),
      };
    },
    onEvent: (listener) => socket.onEvent(listener),
  };
}
