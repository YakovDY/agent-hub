import { z } from "zod";
import { Time } from "./common.ts";

/**
 * FB-24 (additive): the slash commands and skills a session offers, for the composer's
 * autocomplete. The list holds private user and project skill names and descriptions, so it is
 * treated like conversation content (AD-18): memory only in the core, never stored or logged.
 */

/** Where a command comes from; derived by the core from the SDK item (see `deriveCommandKind`). */
export const SessionCommandKind = z.enum(["builtin", "user", "project", "plugin", "mcp", "other"]);
export type SessionCommandKind = z.infer<typeof SessionCommandKind>;

export const SessionCommand = z.object({
  /** Without the leading slash. */
  name: z.string().min(1),
  /** One short text; the SDK's source label ("(user)", …) is already stripped. */
  description: z.string(),
  argumentHint: z.string().optional(),
  kind: SessionCommandKind,
  /** Needs the terminal UI; clients on the phone hide it. Absent when not known. */
  terminalOnly: z.boolean().optional(),
  /**
   * FB-100: the command runs only when the message starts with it; clients offer it nowhere
   * else in a text. Absent when not known or not so.
   */
  startOnly: z.boolean().optional(),
});
export type SessionCommand = z.infer<typeof SessionCommand>;

/**
 * `host`: reported by the session's own hub host; `listing`: a fresh short listing run at the
 * session's working directory; `cache`: an earlier listing of that directory or the last list a
 * hosted session there reported; `none`: nothing available (`commands` is empty).
 */
export const SessionCommandsSource = z.enum(["host", "listing", "cache", "none"]);
export type SessionCommandsSource = z.infer<typeof SessionCommandsSource>;

/**
 * `GET /api/v1/sessions/{sessionId}/commands`. FB-49: `?provider=` is accepted too (absent = the session's
 * provider); a provider without the `commands` capability is 422 `unsupported`.
 */
export const SessionCommands = z.object({
  source: SessionCommandsSource,
  /** When the list was read; null for `none`. */
  fetchedAt: Time.nullable(),
  commands: z.array(SessionCommand),
});
export type SessionCommands = z.infer<typeof SessionCommands>;

/** `session.commands.changed`: the session's list changed; clients with an open composer refetch. */
export const SessionCommandsChangedEventData = z.object({
  sessionId: z.string(),
  fetchedAt: Time,
});
export type SessionCommandsChangedEventData = z.infer<typeof SessionCommandsChangedEventData>;
