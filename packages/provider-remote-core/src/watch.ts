/**
 * Live conversations of a machine (FB-83 R4): while the core watches a session the plugin
 * subscribes to it on the link's socket, and a frame from there is only the nudge
 * `conversation.changed`; the core reads the new items itself. A socket takes 4 subscriptions, so
 * a fifth watched session is left to the core's own poll until one is free.
 */
import { ConversationStreamFrame, MAX_SUBSCRIPTIONS_PER_SOCKET } from "@agent-hub/contract";
import type { ProviderContext } from "@agent-hub/contract/provider/v2";
import { fetchThere, isOnline } from "./call.ts";
import { ownSessionId, remoteSessionId } from "./forward.ts";
import type { RemoteLink } from "./link.ts";
import { CONVERSATION_EVENTS, createPacer } from "./pace.ts";
import { type Reads, sessionPath } from "./reads.ts";

interface Watched {
  /** `asking`: the head is being read; `active`: subscribed; `refused`: not on this socket. */
  state: "waiting" | "asking" | "active" | "refused";
  /** Subscribed with no head and no frame yet: that first catch-up is not a rewrite. */
  blind: boolean;
}

export interface Watcher {
  set(sessionId: string, on: boolean): void;
  stop(): void;
}

export function createWatcher(
  link: RemoteLink,
  ctx: ProviderContext,
  reads: Pick<Reads, "headOf">,
): Watcher {
  /** By our id, in the order asked. */
  const watched = new Map<string, Watched>();
  const pace = createPacer(CONVERSATION_EVENTS);
  /** Sessions whose waiting nudge must say that the conversation was rewritten. */
  const rewritten = new Set<string>();

  const taken = (): number =>
    [...watched.values()].filter((one) => one.state === "asking" || one.state === "active").length;

  /** Where the subscription starts: the reader's head, else the newest item there is. */
  const headFor = async (sessionId: string): Promise<string | null> => {
    const known = reads.headOf(sessionId);
    if (known !== null) return known;
    try {
      const body = (await fetchThere(link, `${sessionPath(sessionId)}/conversation?limit=1`, {
        interactive: false,
      })) as { headItemId?: unknown } | null;
      return typeof body?.headItemId === "string" ? body.headItemId : null;
    } catch {
      return null;
    }
  };

  const subscribe = async (sessionId: string, one: Watched): Promise<void> => {
    one.state = "asking";
    const after = await headFor(sessionId);
    // Turned off, or a new socket came, while the head was read.
    if (watched.get(sessionId) !== one || one.state !== "asking") return;
    one.blind = after === null;
    const sent = link.send({ op: "subscribe", sessionId: remoteSessionId(sessionId), after });
    one.state = sent ? "active" : "waiting";
  };

  const fill = (): void => {
    if (!isOnline(link)) return;
    for (const [sessionId, one] of watched) {
      if (taken() >= MAX_SUBSCRIPTIONS_PER_SOCKET) return;
      if (one.state === "waiting") void subscribe(sessionId, one);
    }
  };

  const stopSocket = link.onSocket(() => {
    for (const one of watched.values()) one.state = "waiting";
    fill();
  });
  const stopStatus = link.onStatus(fill);
  // A silent sign-in changes no status: the snapshot or the next event fills the new socket.
  const stopChanges = link.onChange(fill);
  const stopFrames = link.onFrame((raw) => {
    const frame = ConversationStreamFrame.safeParse(raw);
    // An item of a newer kind fails the schema; the frame is only a nudge anyway.
    const data = (frame.success ? frame.data : raw) as {
      op?: unknown;
      sessionId?: unknown;
      reset?: unknown;
      status?: unknown;
    } | null;
    if (typeof data?.sessionId !== "string") return;
    const sessionId = ownSessionId(data.sessionId);
    const one = sessionId === null ? undefined : watched.get(sessionId);
    if (sessionId === null || one === undefined) return;
    if (data.op === "subscription") {
      if (data.status === "refused") {
        one.state = "refused";
        fill();
      }
      return;
    }
    if (data.op !== "conversation") return;
    const reset = data.reset === true && !one.blind;
    one.blind = false;
    if (reset) rewritten.add(sessionId);
    // One waiting nudge per session is enough.
    pace.send(() => {
      const whole = rewritten.delete(sessionId);
      ctx.emit("conversation.changed", { sessionId, ...(whole ? { reset: true } : {}) });
    }, sessionId);
  });

  return {
    set(sessionId, on) {
      const one = watched.get(sessionId);
      if (on) {
        if (one === undefined) watched.set(sessionId, { state: "waiting", blind: false });
      } else if (one !== undefined) {
        watched.delete(sessionId);
        if (one.state === "active") {
          link.send({ op: "unsubscribe", sessionId: remoteSessionId(sessionId) });
        }
      }
      fill();
    },
    stop() {
      stopSocket();
      stopStatus();
      stopChanges();
      stopFrames();
      watched.clear();
      rewritten.clear();
      pace.stop();
    },
  };
}
