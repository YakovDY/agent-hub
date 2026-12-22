/**
 * FB-104: whether another computer lets this one browse its folders and add projects, and asking
 * its user for that. There is no event for the answer, so the folders are asked again while the
 * question waits there.
 */
import { useEffect, useState } from "react";
import { ApiError } from "../api/client.ts";
import { listMachineFolders, requestMachineRights } from "../api/machines.ts";
import { session } from "../auth/session.ts";

export const RIGHT_POLL_MS = 4000;
/** As long as the question stays on the other computer's screen. */
export const RIGHT_WAIT_MS = 5 * 60_000;

/** `ok` also while nothing is known: only a refusal says otherwise. */
export type ProjectRight = "ok" | "missing" | "asked";

/**
 * What a failed look at the folders says; null: nothing about the right. A question that no longer
 * waits there was refused or ran out, and can be asked again.
 */
export function rightFrom(error: unknown): ProjectRight | null {
  if (!(error instanceof ApiError) || error.code !== "right_missing") return null;
  return error.details?.pending === true ? "asked" : "missing";
}

export function useProjectRight(machineId: string | null) {
  const [state, setState] = useState<{ id: string | null; right: ProjectRight }>({
    id: null,
    right: "ok",
  });
  const right = state.id === machineId ? state.right : "ok";

  useEffect(() => {
    if (machineId === null) return;
    let live = true;
    session
      .authed((token) => listMachineFolders(token, machineId, undefined, false))
      .catch((error: unknown) => {
        const said = rightFrom(error);
        if (live && said !== null) setState({ id: machineId, right: said });
      });
    return () => {
      live = false;
    };
  }, [machineId]);

  useEffect(() => {
    if (machineId === null || right !== "asked") return;
    let live = true;
    const until = Date.now() + RIGHT_WAIT_MS;
    const timer = setInterval(() => {
      if (Date.now() > until) {
        setState({ id: machineId, right: "missing" });
        return;
      }
      session
        .authed((token) => listMachineFolders(token, machineId, undefined, false))
        .then(() => {
          if (live) setState({ id: machineId, right: "ok" });
        })
        .catch((error: unknown) => {
          if (live && rightFrom(error) === "missing") {
            setState({ id: machineId, right: "missing" });
          }
        });
    }, RIGHT_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [machineId, right]);

  return {
    right,
    /** A refusal the form ran into. */
    missing: () => setState({ id: machineId, right: "missing" }),
    async ask(): Promise<void> {
      if (machineId === null) return;
      await session.authed((token) => requestMachineRights(token, machineId));
      setState({ id: machineId, right: "asked" });
    },
  };
}
