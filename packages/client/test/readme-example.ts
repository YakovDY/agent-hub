import { commandIdOf, createHub, isUnsettled } from "@agent-hub/client";

const hub = createHub(); // the page's own address, the key in IndexedDB

const list = document.querySelector("ul") as HTMLElement;
const status = document.querySelector("output") as HTMLElement;

function render() {
  status.textContent = `${hub.auth.state.status}, ${hub.roster.state.connection}`;
  list.replaceChildren(
    ...hub.roster.state.sessions.map((session) => {
      const item = document.createElement("li");
      // A newer hub may send a state this code does not know: show it as it is.
      item.textContent = `${session.title ?? session.sessionId}: ${session.state}`;
      if (session.steer.message) item.onclick = () => void say(session.sessionId);
      return item;
    }),
  );
}

async function say(sessionId: string) {
  const text = prompt("Message");
  if (!text) return;
  try {
    await hub.command("sessions.sendMessage", { sessionId, text });
  } catch (error) {
    const commandId = commandIdOf(error);
    if (!commandId || !isUnsettled(error)) {
      status.textContent = `not sent: ${String(error)}`;
      return;
    }
    // The answer was lost. Never send the text again before the hub says what became of it.
    // It cannot say while the connection is down: keep the text and the id, and ask again later.
    const outcome = await hub.outcome(commandId).catch(() => null);
    status.textContent = `the message: ${outcome?.state ?? "not known yet"}`;
  }
}

hub.auth.subscribe(render);
hub.roster.subscribe(render);
hub.start();

// Once per browser: open this page with `#code=` and the code that `agent-hub pair` prints.
const code = new URLSearchParams(location.hash.slice(1)).get("code");
if (code) {
  history.replaceState(null, "", location.pathname); // a code works once
  hub.auth.pair(code, "My interface").catch((error: unknown) => {
    status.textContent = `not paired: ${String(error)}`;
  });
}
