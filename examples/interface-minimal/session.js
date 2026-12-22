// One agent: what was said, live, and a field to answer. The hub can do different things for
// different agents, so every control here asks what is possible and never which agent it is.
import { $, el, keyed } from "./dom.js";
import { explain } from "./errors.js";
import { can, newCommandId, providerOf, providerText, visibleText } from "./hub-client.js";

/**
 * Why no message can be sent now (`session.steer.reason`), for an agent whose plugin brings no
 * words of its own. A newer hub may have other reasons.
 */
const WHY_NOT = {
  not_live: "The agent is not running.",
  terminal_session: "This agent runs in a terminal: write to it there.",
  background_session: "A background agent takes no messages from here.",
  plugin_route_missing: "PhpStorm gives the hub no way to write to it.",
  plugin_route_failing: "PhpStorm does not answer now.",
  host_unreachable: "The process of this agent does not answer.",
  watch_only: "The hub can only watch this agent.",
  machine_offline: "The computer of this agent is not connected.",
  machine_outdated: "The hub on that agent's computer is too old for this.",
};

/**
 * A message whose end is not known is kept with its command id, also over a reload: the same text
 * must not go out twice.
 */
const unsent = {
  key: (sessionId) => `duty-board:unsent:${sessionId}`,
  get(sessionId) {
    try {
      return JSON.parse(localStorage.getItem(this.key(sessionId)));
    } catch {
      return null;
    }
  },
  set(sessionId, value) {
    if (value) localStorage.setItem(this.key(sessionId), JSON.stringify(value));
    else localStorage.removeItem(this.key(sessionId));
  },
};

export function createSessionView(hub, changed) {
  let id = null;
  let conversation = null;
  let off = () => {};
  const drafts = new Map();
  const notes = new Map();
  const sending = new Set();
  const asked = new Set();
  const seen = new Map();

  function close() {
    if (id === null) return;
    drafts.set(id, $("#text").value);
    off();
    conversation?.stop();
    conversation = null;
    id = null;
    $("#items").replaceChildren();
  }

  function open(sessionId) {
    if (id === sessionId) return;
    close();
    id = sessionId;
    $("#text").value = unsent.get(id)?.text ?? drafts.get(id) ?? "";
  }

  /** Starts reading once the agent is known to have a conversation. */
  function follow() {
    if (conversation) return;
    conversation = hub.conversation(id);
    off = conversation.subscribe(changed);
    conversation.start();
  }

  /** `what`: an `Attempt` of the library, the end of a message or that there is none yet. */
  function settle(sessionId, what) {
    const text = unsent.get(sessionId)?.text;
    if (what.state !== "open") unsent.set(sessionId, null);
    if (what.state === "done") {
      drafts.delete(sessionId);
      if (sessionId === id && $("#text").value === text) $("#text").value = "";
    }
    notes.set(
      sessionId,
      {
        done: "Sent.",
        failed: `Not sent: ${explain(what.error)}.`,
        unknown: "Nobody can tell whether it arrived. Read the conversation before you send again.",
        open: "No answer from the hub yet, so it may have arrived. The text is kept.",
      }[what.state],
    );
    changed();
  }

  async function send() {
    const sessionId = id;
    const text = $("#text").value.trim();
    if (!text || sending.has(sessionId) || unsent.get(sessionId)) return;
    // One id per press. The library may repeat it after a lost connection; the hub acts once.
    const commandId = newCommandId();
    $("#text").value = text;
    unsent.set(sessionId, { commandId, text });
    sending.add(sessionId);
    notes.set(sessionId, "Sending…");
    changed();
    const what = await hub.attempt("sessions.sendMessage", { sessionId, text }, { commandId });
    sending.delete(sessionId);
    settle(sessionId, what);
  }

  async function check(sessionId) {
    const pending = unsent.get(sessionId);
    if (!pending || sending.has(sessionId)) return;
    sending.add(sessionId);
    const what = await hub.settle("sessions.sendMessage", pending.commandId);
    sending.delete(sessionId);
    settle(sessionId, what);
  }

  /** One part of the conversation. Unknown kinds are named, not guessed. */
  function item(entry) {
    const line = (kind, who, text) =>
      el("li", { class: kind }, who ? el("span", { class: "who" }, who) : null, el("p", {}, text));
    switch (entry.kind) {
      case "user_text":
        return line("mine", entry.origin === "agent" ? "Another agent" : "Prompt", entry.text);
      case "assistant_text":
        return line("theirs", "Agent", entry.text);
      case "tool_call":
        return line("tool", null, `${entry.tool?.name}: ${entry.tool?.inputPreview}`);
      case "tool_result":
        return entry.result?.isError
          ? line("tool error", null, `Failed: ${entry.result.summary}`)
          : el("li", { hidden: true });
      case "question":
        return line(
          "theirs",
          "Question",
          [
            ...(entry.question?.questions ?? []).map((q) => visibleText(q.question)),
            ...(entry.question?.answers ?? []).map((a) => `→ ${a.answer}`),
          ].join("\n"),
        );
      case "system_notice":
        return line("tool", null, entry.text ?? entry.notice?.subtype);
      case "thinking":
        return el("li", { hidden: true });
      default:
        return line("tool", null, `Something this page does not show (${entry.kind}).`);
    }
  }

  function renderConversation(state) {
    const scroll = $("#scroll");
    const fromBottom = scroll.scrollHeight - scroll.scrollTop;
    const atBottom = fromBottom - scroll.clientHeight < 40;
    const first = $("#items").firstElementChild?.dataset.key;
    keyed($("#items"), state.items, {
      key: (entry) => entry.itemId,
      looks: (entry) => entry,
      build: item,
    });
    // New lines: follow them when you were at the end. Earlier lines: stay where you were.
    if (atBottom) scroll.scrollTop = scroll.scrollHeight;
    else if ($("#items").firstElementChild?.dataset.key !== first) {
      scroll.scrollTop = scroll.scrollHeight - fromBottom;
    }
    $("#earlier").hidden = state.olderCursor === null;
    $("#earlier").disabled = state.loadingEarlier;
    $("#reload").hidden = !state.error;
    $("#conversation-note").textContent = state.error
      ? "The conversation could not be read."
      : state.phase === "loading"
        ? "Reading the conversation…"
        : state.stream.status === "refused"
          ? "New lines do not appear by themselves here."
          : state.items.length === 0
            ? "Nothing was said yet."
            : "";
  }

  /** `session` is undefined when the hub does not list the agent (any more). */
  function render(session) {
    $("#session-title").textContent = session
      ? visibleText(session.title ?? "Untitled agent")
      : "Not listed";
    const { providers } = hub.roster.state;
    // An older hub names no providers: then assume it can.
    const provider = providerOf(providers, session);
    const readable = session && (!providers || can(provider, "conversation"));
    if (readable) {
      follow();
      renderConversation(conversation.state);
    } else {
      $("#earlier").hidden = true;
      $("#reload").hidden = true;
      $("#conversation-note").textContent = session
        ? "The conversation of this agent cannot be read."
        : "The hub does not list this agent.";
    }

    const pending = unsent.get(id);
    const busy = sending.has(id);
    const canWrite = Boolean(session?.steer.message);
    // What the list says may be old now: write, and send when the hub is back.
    const away = hub.roster.state.connection === "reconnecting";
    $("#text").readOnly = Boolean(pending);
    $("#text").disabled = !canWrite && !pending;
    $("#send").disabled = !canWrite || away || busy || Boolean(pending);
    $("#check").hidden = !pending || busy;
    $("#composer-note").textContent =
      notes.get(id) ??
      (pending
        ? "It is not known whether this was sent."
        : away
          ? "No connection to the hub. Send when it is back."
          : session && !canWrite
            ? (providerText(provider, `steer_reason.${session.steer.reason}`) ??
              WHY_NOT[session.steer.reason] ??
              "This agent takes no messages now.")
            : "");
    // A message from before a reload: ask once by itself. Asking is always safe.
    if (pending && !busy && !asked.has(pending.commandId)) {
      asked.add(pending.commandId);
      void check(id);
    }

    // Tell the hub the finished turn was read, else it stays "not read" everywhere.
    const turn = session?.unseenTurnEndAt;
    const shown = document.visibilityState === "visible" && conversation?.state.phase === "ready";
    if (turn && shown && seen.get(id) !== turn) {
      seen.set(id, turn);
      // A refusal is left alone; after a lost connection `reconnected` tries again.
      hub.command("sessions.markSeen", { sessionId: id, turnEndAt: turn }).catch(() => {});
    }
  }

  $("#composer").onsubmit = (event) => {
    event.preventDefault();
    void send();
  };
  $("#text").oninput = () => notes.delete(id);
  $("#text").onkeydown = (event) => {
    // Enter sends with a keyboard; Shift+Enter is a new line.
    const touch = matchMedia("(pointer: coarse)").matches;
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !touch) {
      event.preventDefault();
      $("#composer").requestSubmit();
    }
  };
  $("#check").onclick = () => void check(id);
  $("#earlier").onclick = () => void conversation?.loadEarlier();
  $("#reload").onclick = () => void conversation?.reload();

  return {
    open,
    close,
    render,
    /** The connection is back: ask about the message still in the air, tell again what was read. */
    reconnected() {
      seen.clear();
      if (id !== null) void check(id);
    },
  };
}
