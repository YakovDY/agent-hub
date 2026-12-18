/**
 * Provider plugin protocol v1 (FB-15): what a plugin module reports to the core. Not part of
 * API v1 (`v1Schemas`): interfaces never see these values. A plugin only reports; it gets no
 * roster, store or other sessions, and the core puts the provider id in front of every
 * session id it reports (`demo:s1`).
 */
import { z } from "zod";
import { absolutePath } from "../v1/paths.ts";
import { ActivityKind } from "../v1/sessions.ts";

/** The built-in provider. Its session ids carry no prefix. */
export const CLAUDE_PROVIDER = "claude";
export const ProviderId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const OwnSessionId = z.string().regex(/^[A-Za-z0-9._-]{1,90}$/);

/** A full picture of one live session; send it whenever something may have changed. */
export const SessionReport = z.object({
  type: z.literal("session"),
  sessionId: OwnSessionId,
  cwd: absolutePath().max(4096),
  state: z.enum(["working", "waiting", "idle"]),
  title: z
    .string()
    .transform((text) => text.trim().slice(0, 200) || null)
    .nullable()
    .default(null),
  pid: z.number().int().positive().nullable().default(null),
  /** Only while `waiting`, e.g. `permission_prompt` or `question`. */
  waitingFor: z.string().max(64).nullable().default(null),
  /** Only while `working`; default: derived from `tool`. */
  activity: ActivityKind.optional(),
  tool: z.string().max(256).nullable().default(null),
});
export const EndedReport = z.object({
  type: z.literal("ended"),
  sessionId: OwnSessionId,
  /** `ended` when the user closed it, `asleep` when only its process is gone. */
  state: z.enum(["asleep", "ended"]).default("asleep"),
});
export const ProviderReport = z.discriminatedUnion("type", [SessionReport, EndedReport]);
export type ProviderReport = z.input<typeof ProviderReport>;
export type ParsedReport = z.output<typeof ProviderReport>;

export interface ProviderContext {
  report(report: ProviderReport): void;
}
export interface AgentProvider {
  readonly id: string;
  readonly name: string;
  start(ctx: ProviderContext): void | Promise<void>;
  stop?(): void | Promise<void>;
}
