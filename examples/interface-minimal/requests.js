// What an agent waits for you to decide: a card with what it wants to do, Allow and Deny.
// Only what this page fully understands is answered here; the rest links to the standard page.
import { age, el, keyed } from "./dom.js";
import { askOutcome, whatBecameOf } from "./errors.js";

const WHERE = {
  phpstorm: "in PhpStorm",
  terminal: "in the terminal",
  background: "in the terminal of the background session",
  host: "where the agent runs",
};

export function createRequests(hub, changed) {
  /** By request id: what the agent asks to do. Read on demand: lists carry no content. */
  const details = new Map();
  /** By request id: `{ busy, note, commandId }` of the answer on its way. */
  const answers = new Map();

  function detailOf(request) {
    const stamp = `${request.state} ${request.channel} ${request.answerable}`;
    let entry = details.get(request.id);
    if (entry?.stamp === stamp) return entry;
    entry = { stamp, detail: entry?.detail, failed: false, loading: true };
    details.set(request.id, entry);
    hub
      .request("GET /api/v1/attention/:attentionId", { params: { attentionId: request.id } })
      .then(({ detail }) => Object.assign(entry, { detail, loading: false }))
      .catch(() => Object.assign(entry, { failed: true, loading: false }))
      .finally(changed);
    return entry;
  }

  function settle(id, result) {
    const note = {
      done: "Answered.",
      failed: `Not answered: ${result.why}.`,
      unknown: "Nobody can tell whether the answer arrived. Look at the request again.",
      open: "No answer from the hub yet.",
    }[result.state];
    answers.set(id, { note, commandId: result.commandId });
    changed();
  }

  /** Only ever called by a press of the person. */
  async function answer(request, behavior) {
    answers.set(request.id, { busy: true, note: "Sending…" });
    changed();
    try {
      await hub.command("attention.answer", { attentionId: request.id, behavior });
      settle(request.id, { state: "done" });
    } catch (error) {
      settle(request.id, await whatBecameOf(hub, error));
    }
  }

  function card(request) {
    const { detail, failed, loading } = detailOf(request);
    const { busy, note, commandId } = answers.get(request.id) ?? {};
    const link = (text) => el("a", { href: `/attention/${encodeURIComponent(request.id)}` }, text);
    const decide = (behavior, label, style) =>
      el(
        "button",
        {
          type: "button",
          class: style,
          // Nothing is allowed before you could read it.
          disabled: busy || Boolean(commandId) || (behavior === "allow" && !detail),
          onclick: () => void answer(request, behavior),
        },
        label,
      );

    let body;
    if (request.kind !== "permission") {
      // A question has its own form; a kind of a newer hub is unknown here.
      body = [
        el("p", {}, link(request.kind === "question" ? "Answer the question" : "Open the request")),
      ];
    } else {
      const text = detail?.inputText ?? (loading ? "Reading what it wants to do…" : "");
      body = [
        detail?.title || detail?.description
          ? el("p", {}, detail.title ?? detail.description)
          : null,
        text ? el("pre", {}, text) : null,
        detail?.cut ? el("p", { class: "quiet" }, "Only the beginning. ", link("See all")) : null,
        failed || (!detail && !loading)
          ? el("p", { class: "quiet" }, "Its content cannot be shown here. ", link("Open it"))
          : null,
        request.answerable
          ? el(
              "div",
              { class: "buttons" },
              decide("allow", "Allow", "primary"),
              decide("deny", "Deny", ""),
            )
          : el(
              "p",
              { class: "quiet" },
              `Answer it ${WHERE[request.answerAt] ?? "where the agent runs"}. `,
              link("Details"),
            ),
      ];
    }
    return el(
      "li",
      { class: "request" },
      el(
        "p",
        { class: "request-head" },
        el(
          "strong",
          {},
          request.kind === "question" ? "Asks a question" : `Wants to use ${request.toolName}`,
        ),
        el("span", { class: "quiet" }, age(request.openedAt)),
      ),
      ...body,
      note ? el("p", { class: "quiet", role: "status" }, note) : null,
      commandId
        ? el(
            "button",
            {
              type: "button",
              onclick: async () => settle(request.id, await askOutcome(hub, commandId)),
            },
            "Ask the hub again",
          )
        : null,
    );
  }

  return {
    /** The connection is back: read again what could not be read. */
    reconnected() {
      for (const [id, entry] of details) if (entry.failed) details.delete(id);
    },
    /** Fills the `<ul>` `list` with a card per request. */
    show(list, requests) {
      keyed(list, requests, {
        key: (request) => request.id,
        looks: (request) => {
          const { detail, failed, loading } = detailOf(request);
          return [request, detail, failed, loading, answers.get(request.id), age(request.openedAt)];
        },
        build: card,
      });
    },
  };
}
