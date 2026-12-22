import { createHub, newCommandId } from "@agent-hub/client";

const hub = createHub(); // the page's own address, the key in IndexedDB

const list = document.querySelector("ul") as HTMLElement;
const status = document.querySelector("output") as HTMLElement;

function render() {
  // `loading`, `pair`, `offline`, `failed` or `data`; the data may be old while it is not `live`.
  status.textContent = `${hub.view}, ${hub.roster.state.connection}`;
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
  const commandId = newCommandId();
  // Kept before it is sent, so that a closed page cannot make you send it twice.
  localStorage.setItem("unsent", JSON.stringify({ commandId, sessionId, text }));
  const sent = await hub.attempt("sessions.sendMessage", { sessionId, text }, { commandId });
  // `open`: the answer was lost. Keep the text and ask later: hub.settle(name, commandId).
  if (sent.state !== "open") localStorage.removeItem("unsent");
  status.textContent = sent.state === "failed" ? `not sent: ${sent.error.message}` : sent.state;
}

hub.subscribe(render);
hub.start();

// Once per browser: open this page with `#code=` and the code that `agent-hub pair` prints.
const code = new URLSearchParams(location.hash.slice(1)).get("code");
if (code) {
  history.replaceState(null, "", location.pathname); // a code works once
  hub.auth.pair(code, "My interface").catch((error: unknown) => {
    status.textContent = `not paired: ${String(error)}`;
  });
}
