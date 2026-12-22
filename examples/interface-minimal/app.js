// A start of your own interface: pairing and the live list of agents. Put every text of an agent
// on the page with `textContent`: an interface has all your rights in the hub.
import { createHub } from "./hub-client.js";

const hub = createHub();
const status = document.querySelector("#status");
const pair = document.querySelector("#pair");
const list = document.querySelector("#sessions");

function render() {
  const { state } = hub.auth;
  status.textContent =
    state.status === "ready" ? `live data: ${hub.roster.state.connection}` : state.status;
  pair.hidden = state.status !== "unpaired";
  list.replaceChildren(
    ...hub.roster.state.sessions.map((session) => {
      const item = document.createElement("li");
      // A newer hub may send a state this code does not know: show it as it is.
      item.textContent = `${session.title ?? session.sessionId}: ${session.state}`;
      return item;
    }),
  );
}

pair.addEventListener("submit", (event) => {
  event.preventDefault();
  hub.auth.pair(new FormData(pair).get("code").trim(), "My interface").catch((error) => {
    status.textContent = `not paired: ${error.message}`;
  });
});

hub.auth.subscribe(render);
hub.roster.subscribe(render);
hub.start();
