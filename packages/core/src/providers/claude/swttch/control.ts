/**
 * The Swttch control-route send path (E02 story 5; AD-40, C6): `send_message`, `interrupt` and
 * (story 3.4) `answer_tool`, the only actions besides E01's `capabilities` the hub ever calls. `POST
 * http://127.0.0.1:<port>/internal/session-control` with header `x-ccg-token`, `redirect:
 * "error"` and a 5 s timeout; the body is `{sessionId, action: "send_message", text,
 * messageUuid}` or `{sessionId, action: "interrupt"}`, where `text` is exactly the user's text
 * (C5, AD-20). Only the registry adapter calls this, and only for an action the backend's last
 * `capabilities` listed. The token and the text are never logged here (AD-18).
 *
 * A 2xx answer means the route took the message, not that a turn ran: the route's `activity`
 * lags (spike d), so state keeps following hooks and the poll. FB-7 part 2 ("Continue in hub")
 * asks `activity` once, right before `release {interrupt: false}`, and only on the pinned 0.39
 * series; `release` has its own 30 s timeout (Swttch answers it after its turn boundary).
 */
import type { FetchFn } from "./capabilities.ts";

export const CONTROL_TIMEOUT_MS = 5000;

export type ControlRequest =
  | { action: "send_message"; text: string; messageUuid: string }
  | { action: "interrupt" }
  // FB-72: switches the CLI's model (verified on a live session, spikes/fb72-probe finding 4c).
  | { action: "set_model"; model: string }
  // FB-7 part 2 ("Continue in hub"): `activity` reads the route's own idle/running/awaiting and
  // `release` asks the holder to end its CLI at a turn boundary. The hub never sets `interrupt`.
  | { action: "activity" }
  | { action: "release"; interrupt: false }
  // E03 story 4 (AD-56): answers one held tool prompt. Allow carries the tool's own input (a
  // question's with `answers`); deny the reason. Called only for a paired device's answer.
  | {
      action: "answer_tool";
      toolUseId: string;
      approved: true;
      updatedInput: Record<string, unknown>;
    }
  | { action: "answer_tool"; toolUseId: string; approved: false; reason: string };

export type ControlAction = ControlRequest["action"];

/**
 * `busy`: 409 "not accepting input"; `not_holding`: 404 "holds no process"; `status`: any
 * other non-2xx; `refused`: the connection failed (closed port, redirect); `timeout`.
 */
export type ControlFailure = "busy" | "not_holding" | "status" | "refused" | "timeout";

/** `activity` is set for the `activity` action only: the route's reply, `null` if unreadable. */
export type ControlResult =
  | { ok: true; activity?: string | null }
  | { ok: false; kind: ControlFailure; status?: number };

export interface ControlTarget {
  port: number;
  token: string;
}

/** The request body, byte for byte (exported so tests assert exactly what is sent). */
export function controlBody(sessionId: string, request: ControlRequest): string {
  if (request.action === "send_message") {
    return JSON.stringify({
      sessionId,
      action: "send_message",
      text: request.text,
      messageUuid: request.messageUuid,
    });
  }
  if (request.action === "answer_tool") {
    return JSON.stringify(
      request.approved
        ? {
            sessionId,
            action: "answer_tool",
            toolUseId: request.toolUseId,
            approved: true,
            updatedInput: request.updatedInput,
          }
        : {
            sessionId,
            action: "answer_tool",
            toolUseId: request.toolUseId,
            approved: false,
            reason: request.reason,
          },
    );
  }
  if (request.action === "release") {
    return JSON.stringify({ sessionId, action: "release", interrupt: false });
  }
  if (request.action === "set_model") {
    return JSON.stringify({ sessionId, action: "set_model", model: request.model });
  }
  if (request.action === "activity") return JSON.stringify({ sessionId, action: "activity" });
  return JSON.stringify({ sessionId, action: "interrupt" });
}

/**
 * The backend's version from its entry's `owner.argv1`
 * (`…/claude-code-gui/0.39.2/backend/backend.mjs`), or null when it does not name one. Memory
 * only: the path itself is never kept (AD-18).
 */
export function backendVersionOf(argv1: string | undefined): string | null {
  const match =
    argv1 === undefined ? null : /claude-code-gui\/(\d+\.\d+\.\d+)\/backend\//.exec(argv1);
  return match?.[1] ?? null;
}

/** The `activity` field of an `activity` reply (a string), else null. Nothing else is kept. */
function activityOf(text: string): string | null {
  try {
    const value = (JSON.parse(text) as { activity?: unknown } | null)?.activity;
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function isTimeout(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError";
}

/** Calls the route once for the entry `sessionId`. Never throws. */
export async function callControl(
  fetchFn: FetchFn,
  target: ControlTarget & { sessionId: string },
  request: ControlRequest,
  timeoutMs = CONTROL_TIMEOUT_MS,
): Promise<ControlResult> {
  const signal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetchFn(`http://127.0.0.1:${target.port}/internal/session-control`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-ccg-token": target.token },
      body: controlBody(target.sessionId, request),
      redirect: "error",
      signal,
    });
  } catch (error) {
    return { ok: false, kind: isTimeout(error) ? "timeout" : "refused" };
  }
  // The reply body says nothing the status does not (`{"ok":true}`) except for `activity`; it is
  // read to free the connection, and a failure reading it does not change the outcome.
  let text = "";
  try {
    text = await response.text();
  } catch {
    // ignored
  }
  const { status } = response;
  if (status >= 200 && status <= 299) {
    return request.action === "activity" ? { ok: true, activity: activityOf(text) } : { ok: true };
  }
  if (status === 409) return { ok: false, kind: "busy", status };
  if (status === 404) return { ok: false, kind: "not_holding", status };
  return { ok: false, kind: "status", status };
}
