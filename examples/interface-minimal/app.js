// Duty board: an example of an interface of your own for agent-hub. One page that answers two
// questions: who is waiting for me, and who is working. Plain HTML, CSS and JavaScript, no build.
//
// Everything about the hub comes from `hub-client.js` (the library of the start kit): pairing,
// sign-in, live data, reconnecting, commands. The files here only draw.
//
//   app.js       the screens and the board      requests.js  Allow and Deny
//   session.js   one agent and messages to it   errors.js    what became of a command
//   dom.js       small helpers
import { $, age, el, keyed } from "./dom.js";
import { explain } from "./errors.js";
import { createHub, visibleText } from "./hub-client.js";
import { createRequests } from "./requests.js";
import { createSessionView } from "./session.js";

const hub = createHub(); // the hub that served this page; the device key stays in the browser
const requests = createRequests(hub, schedule);
const session = createSessionView(hub, schedule);
/** The pairing code of the link this page was opened with, until it is used. */
let linkCode = null;

/** The words for states, kinds of activity and alerts. A newer hub may send ones not listed. */
const STATES = {
  working: "working",
  waiting: "waiting",
  idle: "idle",
  asleep: "asleep",
  ended: "ended",
};
const ACTIVITIES = {
  thinking: "thinking",
  writing: "writing",
  searching: "searching",
  running: "running",
  calling_user: "calling you",
  waiting_background: "waiting for background work",
};
const ALERTS = {
  turn_error: "the last turn failed",
  signed_out: "signed out",
  account_problem: "account problem",
};
const CONNECTION = {
  live: "live",
  idle: "connecting",
  connecting: "connecting",
  reconnecting: "reconnecting",
  resyncing: "catching up",
  stale: "no news from the hub",
};

/** The agent in the address: `#agent=<id>`, so Back works, also on a phone. */
function selected() {
  return new URLSearchParams(location.hash.slice(1)).get("agent");
}

/** Which column an agent belongs to. */
function laneOf(agent, asks) {
  const wantsYou =
    asks.length > 0 || agent.state === "waiting" || agent.alert || agent.unseenTurnEndAt;
  if (wantsYou) return "waiting";
  // Anything else, also a state this page does not know, rests: its word is shown on the line.
  return agent.state === "working" ? "working" : "resting";
}

function line({ agent, project }) {
  // Names and titles are written by others: `visibleText` shows hidden characters as codes.
  const about = [
    visibleText(project ?? ""),
    agent.activity.kind === "idle" || agent.activity.kind === "sleeping"
      ? (STATES[agent.state] ?? agent.state)
      : (ACTIVITIES[agent.activity.kind] ?? STATES[agent.state] ?? agent.state),
    agent.activity.tool && visibleText(agent.activity.tool),
    agent.subagentCounts.running > 0 ? `subagents: ${agent.subagentCounts.running}` : null,
  ];
  const marks = [
    agent.alert
      ? el("span", { class: "mark bad" }, ALERTS[agent.alert] ?? ALERTS.turn_error)
      : null,
    agent.unseenTurnEndAt ? el("span", { class: "mark" }, "finished, not read") : null,
  ];
  const item = el(
    "li",
    { class: "agent" },
    el(
      "a",
      {
        href: `#agent=${encodeURIComponent(agent.sessionId)}`,
        "aria-current": selected() === agent.sessionId ? "true" : false,
      },
      el("span", { class: "title" }, visibleText(agent.title ?? "Untitled agent")),
      el("span", { class: "age quiet" }, age(agent.stateSince)),
      el("span", { class: "about quiet" }, about.filter(Boolean).join(" · ")),
      marks.some(Boolean) ? el("span", { class: "marks" }, ...marks) : null,
    ),
  );
  item.append(el("ul", { class: "requests" })); // filled by `renderBoard`
  return item;
}

function renderBoard() {
  const { projects, sessions, attention } = hub.roster.state;
  const names = new Map(projects.map((project) => [project.projectId, project.name]));
  const lanes = { waiting: [], working: [], resting: [] };
  for (const agent of sessions) {
    const asks = attention.filter((request) => request.sessionId === agent.sessionId);
    lanes[laneOf(agent, asks)].push({ agent, asks, project: names.get(agent.projectId) });
  }
  // The longest wait first; among the resting, the latest first.
  const since = (row) => Date.parse(row.agent.stateSince);
  lanes.waiting.sort((a, b) => b.asks.length - a.asks.length || since(a) - since(b));
  lanes.working.sort((a, b) => since(a) - since(b));
  lanes.resting.sort((a, b) => since(b) - since(a));

  for (const [name, rows] of Object.entries(lanes)) {
    const list = $(`#${name}`);
    keyed(list, rows, {
      key: (row) => row.agent.sessionId,
      // What a line shows: it is rebuilt only when one of these changes.
      looks: ({ agent, project }) => [
        agent.title,
        project,
        agent.state,
        agent.activity.kind,
        agent.activity.tool,
        agent.subagentCounts.running,
        agent.alert,
        Boolean(agent.unseenTurnEndAt),
        age(agent.stateSince),
        selected() === agent.sessionId,
      ],
      build: line,
    });
    // The cards of requests change on their own. The open agent's are in its own view.
    for (const [index, { agent, asks }] of rows.entries()) {
      const cards = list.children[index].querySelector(".requests");
      requests.show(cards, selected() === agent.sessionId ? [] : asks);
    }
    $(`#${name}-count`).textContent = rows.length || "";
    const none = $(`#${name}-none`);
    if (none) none.hidden = rows.length > 0;
  }
  $("#resting-box").hidden = lanes.resting.length === 0;
  $("#lanes").hidden = sessions.length === 0;
  $("#empty").hidden = sessions.length > 0;
  $("#empty").textContent =
    projects.length === 0
      ? "No projects yet. Add one in the standard interface, then its agents appear here."
      : "No agents now. Start one in a project, and it appears here.";
  document.title = lanes.waiting.length ? `(${lanes.waiting.length}) Duty board` : "Duty board";
}

/** The whole page from the current state. Cheap, so every change simply calls it. */
function render() {
  // One word for what to show. The data stays on the page while the connection is down.
  const { view } = hub;
  const { connection, sessions, attention } = hub.roster.state;
  const loaded = view === "data";
  // A link with a code pairs a browser that is not paired yet, once.
  if (linkCode && view !== "loading") {
    const code = linkCode;
    linkCode = null;
    if (view === "pair") void pair(code);
  }

  $("#connection").textContent = loaded ? (CONNECTION[connection] ?? connection) : "";
  $("#connection").dataset.live = connection === "live";
  $("#outdated").hidden = hub.compatibility !== "client_too_old";
  $("#pair").hidden = view !== "pair";
  $("#starting").hidden = loaded || view === "pair";
  $("#starting-text").textContent =
    view === "offline"
      ? "The hub cannot be reached. Trying again…"
      : view === "failed"
        ? `Signing in failed: ${explain(hub.auth.state)}.`
        : "Loading…";
  $("#retry").hidden = view !== "offline" && view !== "failed";
  $("#main").hidden = !loaded;

  const id = loaded ? selected() : null;
  if (id === null) session.close();
  else session.open(id);
  $("#main").classList.toggle("open", id !== null);
  $("#session").hidden = id === null;
  if (!loaded) return;
  renderBoard();
  if (id !== null) {
    requests.show(
      $("#session-requests"),
      attention.filter((request) => request.sessionId === id),
    );
    const agent = sessions.find((s) => s.sessionId === id);
    const project = hub.roster.state.projects.find((p) => p.projectId === agent?.projectId);
    $("#session-about").textContent = agent
      ? `${visibleText(project?.name ?? "")} · ${STATES[agent.state] ?? agent.state}`
      : "";
    session.render(agent);
  }
}

/** Many changes arrive together; draw once for all of them. */
let due = false;
function schedule() {
  if (due) return;
  due = true;
  queueMicrotask(() => {
    due = false;
    render();
  });
}

let wasLive = false;
hub.subscribe(() => {
  const live = hub.roster.state.connection === "live";
  if (live && !wasLive) {
    requests.reconnected();
    session.reconnected();
  }
  wasLive = live;
  schedule();
});
addEventListener("hashchange", () => {
  takeCode();
  schedule();
});
document.addEventListener("visibilitychange", schedule);
setInterval(schedule, 30_000); // the ages

async function pair(code) {
  $("#pair-error").textContent = "";
  try {
    await hub.auth.pair(code, "Duty board");
  } catch (error) {
    $("#pair-error").textContent = `Not paired: ${explain(error)}.`;
  }
}
$("#pair-form").onsubmit = (event) => {
  event.preventDefault();
  void pair(String(new FormData(event.target).get("code")).trim());
};
$("#retry").onclick = () => void hub.auth.retry();

/** Takes the code of a link with `#code=…` out of the address: it works once. */
function takeCode() {
  const code = new URLSearchParams(location.hash.slice(1)).get("code");
  if (!code) return;
  linkCode = code;
  history.replaceState(null, "", location.pathname);
}

takeCode();
hub.start();
schedule();
