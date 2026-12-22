import {
  type AttentionSummary,
  type Project,
  type Session,
  visibleText,
} from "@agent-hub/contract";
import type { CSSProperties } from "react";
import { useRoster } from "../app-state.ts";
import { kindLabel } from "../components/AttentionCard.tsx";
import { AttentionRequest } from "../components/AttentionRequest.tsx";
import { MachineLabel } from "../components/MachineLabel.tsx";
import { fallbackLabel, relativeSince, sessionLabel, useNow } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { effectiveProviders, type WebProvider } from "../providers/capabilities.ts";
import {
  blockedText,
  countedAttention,
  projectMachine,
  requestBlockedBy,
} from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { attentionPath, linkTo } from "../router.ts";
import { splitByProject } from "../state/inactive.ts";

/**
 * The attention list (`/attention`): open requests oldest first, each with its project colour,
 * session title, kind, tool and "waiting since"; a row opens the request's card. Summaries
 * only: the text of a request is read when its card opens (AD-51).
 */
export function AttentionList({
  attention,
  projects,
  sessions,
  now,
  providers = effectiveProviders(null),
}: {
  providers?: readonly WebProvider[];
  attention: readonly AttentionSummary[];
  projects: readonly Project[];
  sessions: readonly Session[];
  now: number;
}) {
  const ordered = [...attention].sort(
    (a, b) => Date.parse(a.openedAt) - Date.parse(b.openedAt) || (a.id < b.id ? -1 : 1),
  );
  if (ordered.length === 0) return <p className="muted">{t("attention.empty")}</p>;
  return (
    <ul className="attention-list">
      {ordered.map((item) => {
        const project = projects.find((p) => p.projectId === item.projectId);
        const owner = sessions.find((s) => s.sessionId === item.sessionId);
        const blocked = requestBlockedBy(providers, projects, item);
        return (
          <li
            key={item.id}
            className={blocked === null ? "attention-row" : "attention-row blocked"}
            data-attention-id={item.id}
            style={{ "--project-color": project?.color } as CSSProperties}
          >
            <span className="color-bar" aria-hidden="true" />
            <a href={attentionPath(item.id)} onClick={linkTo(attentionPath(item.id))}>
              {owner
                ? sessionLabel(owner, project?.name)
                : fallbackLabel(item.sessionId, project?.name)}
              <MachineLabel machine={projectMachine(providers, project)} />
            </a>
            <span className="small">
              {kindLabel(item.kind)} · {visibleText(item.toolName)}
              {item.agentId !== null ? t("attention.subagentMark") : ""} · {t("attention.waiting")}{" "}
              <time dateTime={item.openedAt}>{relativeSince(item.openedAt, now)}</time>
              {blocked !== null && ` · ${blockedText(blocked)}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** `/attention` and `/attention/:attentionId`. */
export function AttentionPage({ attentionId }: { attentionId: string | null }) {
  const { attention, projects, sessions } = useRoster();
  const now = useNow(15_000);
  const providers = useProviders();
  const { active, inactive } = splitByProject(attention, projects);
  const counted = (items: AttentionSummary[]) =>
    countedAttention(items, projects, providers).length;
  return (
    <section>
      <p className="muted small">
        <a href="/" onClick={linkTo("/")}>
          {t("attention.sessionsLink")}
        </a>
        {attentionId !== null && (
          <>
            {" "}
            ·{" "}
            <a href={attentionPath()} onClick={linkTo(attentionPath())}>
              {t("attention.heading", { n: counted(active) })}
            </a>
          </>
        )}
      </p>
      {attentionId === null ? (
        <>
          <h2>{t("attention.heading", { n: counted(active) })}</h2>
          <AttentionList
            attention={active}
            projects={projects}
            sessions={sessions}
            now={now}
            providers={providers}
          />
          {inactive.length > 0 && (
            <>
              <h3>{t("attention.inactive", { n: counted(inactive) })}</h3>
              <AttentionList
                attention={inactive}
                projects={projects}
                sessions={sessions}
                now={now}
                providers={providers}
              />
            </>
          )}
        </>
      ) : (
        <AttentionRequest key={attentionId} attentionId={attentionId} noteAlreadyAnswered />
      )}
    </section>
  );
}
