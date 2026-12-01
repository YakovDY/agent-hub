import type { Meta } from "@agent-hub/contract";
import { useEffect, useState } from "react";
import { fetchMeta } from "./api/meta.ts";

type MetaState = { status: "loading" } | { status: "ready"; meta: Meta } | { status: "failed" };

/** App shell: renders what the core reports, holds no hub logic (INV-1). */
export function App() {
  const [state, setState] = useState<MetaState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetchMeta(controller.signal)
      .then((meta) => setState({ status: "ready", meta }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "failed" });
      });
    return () => controller.abort();
  }, []);

  return (
    <main className="shell">
      <h1>agent-hub</h1>
      {state.status === "loading" && <p className="muted">Connecting to the core…</p>}
      {state.status === "failed" && <p className="error">The core is not reachable.</p>}
      {state.status === "ready" && (
        <p className="muted">
          core {state.meta.coreVersion} · API v{state.meta.apiVersion}
        </p>
      )}
    </main>
  );
}
