/**
 * FB-121: what the meadow's context menu offers. No rule of its own: the session's `steer`, the
 * row menu (`rowMenuItems`) and the status ask's table (`decide`) say what is there.
 */
import type { Project, Session } from "@agent-hub/contract";
import { askReasonText } from "../command-text.ts";
import type { DropItem } from "../components/DropButton.tsx";
import { canRemove, rowMenuItems, sessionLabel } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { can, providerOf, type WebProvider } from "../providers/capabilities.ts";
import { machineAway, sessionMachine } from "../providers/machines.ts";
import { decide, type PromptRoster, type PromptTarget } from "./model/prompt.ts";

export interface MenuRoster extends PromptRoster {
  sessions: readonly Session[];
  projects: readonly Project[];
}

export interface MenuActions {
  /** The form of a new session, with its project picker. */
  add(): void;
  /** The meadow's own status ask, behind its "Cancel" bubble. */
  ask(target: PromptTarget): void;
  interrupt(sessionId: string): void;
  stop(sessionId: string): void;
  /** The chat with the composer in focus: nothing is sent. */
  continueIn(sessionId: string): void;
  remove(sessionId: string): void;
}

/** `steer` while the session's computer is away, as the chat has it: no control. */
const NO_STEER = { message: false, interrupt: false, continue: false, stop: false };

/** The items for a slime (`target`) or, with null, for empty ground; empty: no menu. */
export function meadowMenuItems({
  target,
  roster,
  providers,
  now,
  actions,
}: {
  target: PromptTarget | null;
  roster: MenuRoster;
  providers: readonly WebProvider[];
  now: number;
  actions: MenuActions;
}): DropItem[] {
  if (target === null) return [{ label: t("meadow.menu.add"), onClick: () => actions.add() }];
  const askable = decide(target, roster);
  const ask: DropItem = { label: t("meadow.menu.ask"), onClick: () => actions.ask(target) };
  if (target.agentId !== null) {
    // A subagent has this item only; it is greyed, with the core's reason, when it cannot be asked.
    if (askable.kind === "bounce") return [];
    if (askable.kind === "send") return [ask];
    const code = askable.kind === "refuse" ? askable.reason.code : null;
    return [{ ...ask, disabled: true, title: askReasonText(code) }];
  }
  const found = roster.sessions.find((s) => s.sessionId === target.sessionId);
  if (found === undefined) return [];
  const provider = providerOf(providers, found);
  const project = roster.projects.find((p) => p.projectId === found.projectId);
  const away = machineAway(sessionMachine(providers, provider, project), now);
  const session = away ? { ...found, steer: { ...NO_STEER, reason: "machine_offline" } } : found;
  const { steer, sessionId } = session;
  const id = sessionId;
  const items: DropItem[] = [];
  if (askable.kind === "send") items.push(ask);
  if (steer.interrupt) {
    items.push({ label: t("composer.interrupt"), onClick: () => actions.interrupt(id) });
  }
  if (steer.stop) items.push({ label: t("composer.stop"), onClick: () => actions.stop(id) });
  // The composer's "Continue" (`composerMode`): a message needs the user's words.
  if (!steer.message && steer.continue && can(provider, "continue")) {
    items.push({ label: t("composer.continue"), onClick: () => actions.continueIn(id) });
  }
  const row = rowMenuItems({
    session,
    name: sessionLabel(session, project?.name),
    renameable: false,
    removable: canRemove(session.state),
    busy: false,
    onRename: () => {},
    onRemove: () => actions.remove(id),
  });
  for (const item of row) items.push({ ...item, separatorBefore: false });
  // "Прибрати" is fenced off, as in the row.
  const last = items.at(-1);
  if (items.length > 1 && last && canRemove(session.state)) last.separatorBefore = true;
  return items;
}
