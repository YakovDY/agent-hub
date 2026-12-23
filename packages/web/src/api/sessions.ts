import {
  CommandNames,
  type EffortLevel,
  type PermissionMode,
  type SendResult,
  type Session,
  SessionsContinueAccepted,
  SessionsInterruptAccepted,
  SessionsLaunchAccepted,
  SessionsMarkSeenAccepted,
  SessionsRemoveAccepted,
  SessionsRemoveAsleepAccepted,
  SessionsRenameAccepted,
  SessionsRestoreAccepted,
  SessionsSendMessageAccepted,
  SessionsSetModelAccepted,
  SessionsSetPermissionModeAccepted,
  SessionsStopAccepted,
} from "@agent-hub/contract";
import { sendCommand } from "./client.ts";

/**
 * `sessions.remove`: the hub hides the session until it is resumed; the agent, its process
 * and its files are not touched. The row leaves the sidebar when `session.removed` arrives.
 */
export async function removeSession(token: string, sessionId: string): Promise<void> {
  await sendCommand(
    CommandNames.sessionsRemove,
    { sessionId },
    { token, schema: SessionsRemoveAccepted },
  );
}

/** `sessions.restore` (FB-90): the hub brings a removed session back to the sidebar. */
export async function restoreSession(token: string, sessionId: string): Promise<void> {
  await sendCommand(
    CommandNames.sessionsRestore,
    { sessionId },
    { token, schema: SessionsRestoreAccepted },
  );
}

/**
 * `sessions.removeAsleep` (FB-13): the hub hides every not-live asleep or ended session of the
 * project; live sessions are untouched. Resolves with the number newly hidden.
 */
export async function removeAsleepSessions(token: string, projectId: string): Promise<number> {
  const { result } = await sendCommand(
    CommandNames.sessionsRemoveAsleep,
    { projectId },
    { token, schema: SessionsRemoveAsleepAccepted },
  );
  return result.removed;
}

/**
 * `sessions.markSeen` (FB-26): this client shows the session's conversation, so the update
 * that ended at `turnEndAt` has been seen; the core tells every client with `session.updated`.
 */
export async function markSeen(token: string, sessionId: string, turnEndAt: string): Promise<void> {
  await sendCommand(
    CommandNames.sessionsMarkSeen,
    { sessionId, turnEndAt },
    { token, schema: SessionsMarkSeenAccepted },
  );
}

/** A launch waits for the host and the first turn (up to 20 s at the core); allow more. */
export const LAUNCH_TIMEOUT_MS = 30_000;

export interface LaunchRequest {
  projectId: string;
  prompt: string;
  title?: string;
  permissionMode?: PermissionMode;
  model?: string;
  effort?: EffortLevel;
  /** FB-62: staged upload ids; `prompt` may then be empty. */
  attachments?: string[];
  /** FB-49: the agent provider; left out for a core without providers. */
  provider?: string;
  /** FB-49: the provider's launch options (`permissions` for Claude). */
  options?: Record<string, string>;
  /** FB-95: the user answered "Довіряю" to the folder-trust question. */
  trustFolder?: boolean;
}

/**
 * FB-83 R5: a launch or continue on another computer may take 55 s there; a tracked command
 * (`commandId` given) waits this long.
 */
export const MACHINE_LAUNCH_TIMEOUT_MS = 70_000;

/**
 * One attempt of a tracked message: the core answers within 15 s, so a request that hangs longer
 * (a phone's dead connection) is repeated under the same id and then asked about.
 */
export const MACHINE_MESSAGE_TIMEOUT_MS = 20_000;

/** `sessions.launch`: an agent at the project's root with `prompt` as its first message. */
export async function launchSession(
  token: string,
  request: LaunchRequest,
  commandId?: string,
): Promise<{ sessionId: string; session: Session }> {
  const { result } = await sendCommand(
    CommandNames.sessionsLaunch,
    { ...request },
    {
      token,
      schema: SessionsLaunchAccepted,
      ...(commandId === undefined
        ? { timeoutMs: LAUNCH_TIMEOUT_MS }
        : { timeoutMs: MACHINE_LAUNCH_TIMEOUT_MS, commandId }),
    },
  );
  return result;
}

export interface ContinueRequest {
  sessionId: string;
  /** The continued session's first message: exactly what the user typed. */
  text: string;
  permissionMode?: PermissionMode;
  /** FB-7 part 2: release an idle PhpStorm-held session first ("Continue in hub"). */
  takeOver?: boolean;
  /** FB-62: upload ids bound to the session; `text` may then be empty. */
  attachments?: string[];
  /** FB-72: the model alias or id for the continued run. */
  model?: string;
  /** FB-72: the effort for the continued run. */
  effort?: EffortLevel;
}

/** A take-over waits for the plugin's release (30 s), its exit (15 s) and the launch (30 s). */
export const TAKE_OVER_TIMEOUT_MS = 90_000;

/**
 * `sessions.continue`: an asleep or ended session continues in a new hub host with `text` as
 * its first message (only when the user pressed Continue; never automatic). Waits like a launch.
 */
export async function continueSession(
  token: string,
  request: ContinueRequest,
  commandId?: string,
): Promise<{ sessionId: string; session: Session }> {
  const { result } = await sendCommand(
    CommandNames.sessionsContinue,
    { ...request },
    {
      token,
      schema: SessionsContinueAccepted,
      timeoutMs:
        request.takeOver === true
          ? TAKE_OVER_TIMEOUT_MS
          : commandId === undefined
            ? LAUNCH_TIMEOUT_MS
            : MACHINE_LAUNCH_TIMEOUT_MS,
      ...(commandId === undefined ? {} : { commandId }),
    },
  );
  return result;
}

/** `sessions.sendMessage`: exactly the text the user typed, plus FB-62 upload ids if any. */
export async function sendMessage(
  token: string,
  sessionId: string,
  text: string,
  attachments?: readonly string[],
  /** FB-83 R5: the id a tracked command was kept under. */
  commandId?: string,
): Promise<SendResult> {
  const { result } = await sendCommand(
    CommandNames.sessionsSendMessage,
    attachments && attachments.length > 0
      ? { sessionId, text, attachments: [...attachments] }
      : { sessionId, text },
    {
      token,
      schema: SessionsSendMessageAccepted,
      ...(commandId ? { commandId, timeoutMs: MACHINE_MESSAGE_TIMEOUT_MS } : {}),
    },
  );
  return result;
}

/** `sessions.interrupt`: stops the running turn. */
export async function interruptSession(token: string, sessionId: string): Promise<SendResult> {
  const { result } = await sendCommand(
    CommandNames.sessionsInterrupt,
    { sessionId },
    { token, schema: SessionsInterruptAccepted },
  );
  return result;
}

/** `sessions.stop`: ends the hub-held session's host; the session becomes asleep. */
export async function stopSession(token: string, sessionId: string): Promise<void> {
  await sendCommand(
    CommandNames.sessionsStop,
    { sessionId },
    { token, schema: SessionsStopAccepted },
  );
}

/**
 * `sessions.rename` (FB-57): the hub's own title of the session; null clears it and Claude's
 * title applies again. The core trims and validates it; every client gets `session.updated`.
 */
export async function renameSession(
  token: string,
  sessionId: string,
  title: string | null,
): Promise<void> {
  await sendCommand(
    CommandNames.sessionsRename,
    { sessionId, title },
    { token, schema: SessionsRenameAccepted },
  );
}

/**
 * `sessions.setModel` (FB-72): switches the model and/or the effort of a live hub session at
 * once, also mid-turn; `null` means the project default again. Resolves with the applied values.
 */
export async function setSessionModel(
  token: string,
  sessionId: string,
  change: { model?: string | null; effort?: EffortLevel | null },
): Promise<SessionsSetModelAccepted["result"]> {
  const { result } = await sendCommand(
    CommandNames.sessionsSetModel,
    { sessionId, ...change },
    { token, schema: SessionsSetModelAccepted },
  );
  return result;
}

/**
 * `sessions.setPermissionMode` (FB-110): switches the permission mode of a live session at once,
 * also mid-turn. Resolves with the mode in effect.
 */
export async function setSessionPermissionMode(
  token: string,
  sessionId: string,
  mode: PermissionMode,
): Promise<SessionsSetPermissionModeAccepted["result"]> {
  const { result } = await sendCommand(
    CommandNames.sessionsSetPermissionMode,
    { sessionId, mode },
    { token, schema: SessionsSetPermissionModeAccepted },
  );
  return result;
}
