import type { AttentionSummary, Project, Session } from "@agent-hub/contract";
import type { CSSProperties, ReactNode } from "react";
import { sendAcrossDrops } from "../api/resend.ts";
import { useRoster } from "../app-state.ts";
import { kindLabel } from "../components/AttentionCard.tsx";
import { AttentionRequest } from "../components/AttentionRequest.tsx";
import { fallbackLabel, sessionLabel } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { countedAttention } from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { linkTo } from "../router.ts";
import { splitByProject } from "../state/inactive.ts";
import { useLink, waitForAppLink } from "./link-health.ts";
import { phoneSessionPath } from "./routes.ts";

/** Open requests newest first (the desktop list is oldest first). */
export function newestFirst(attention: readonly AttentionSummary[]): AttentionSummary[] {
  return attention
    .filter((a) => a.state === "open")
    .sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt) || (a.id < b.id ? 1 : -1));
}

/** The live card of one request: answers resend across a dropped link, disabled while down. */
export function LiveRequest({
  attentionId,
  live,
  fromAlert = false,
  variant = "full",
}: {
  attentionId: string;
  live: boolean;
  /** Opened from an alert (`/m/a/:id`): an answered request says "Already answered". */
  fromAlert?: boolean;
  /** `pinned`: the compact card of the conversation page (FB-23). */
  variant?: "full" | "pinned";
}) {
  return (
    <AttentionRequest
      attentionId={attentionId}
      noteAlreadyAnswered={fromAlert}
      linkDown={!live}
      variant={variant}
      send={(run) => sendAcrossDrops(run, waitForAppLink)}
    />
  );
}

/** One request: project colour, session (linking to its conversation), kind, then the card. */
export function PhoneRequest({
  item,
  project,
  owner,
  card,
}: {
  item: AttentionSummary;
  project: Project | undefined;
  owner: Session | undefined;
  card: ReactNode;
}) {
  return (
    <li
      className="phone-request"
      data-attention-id={item.id}
      style={{ "--project-color": project?.color } as CSSProperties}
    >
      <header className="phone-request-head">
        <span className="color-bar" aria-hidden="true" />
        <a
          className="phone-link"
          href={phoneSessionPath(item.sessionId)}
          onClick={linkTo(phoneSessionPath(item.sessionId))}
        >
          {owner
            ? sessionLabel(owner, project?.name)
            : fallbackLabel(item.sessionId, project?.name)}
        </a>
        <span className="chip">{kindLabel(item.kind)}</span>
      </header>
      {card}
    </li>
  );
}

/** The Attention tab's list; `renderCard` is a test seam for the live card. */
export function PhoneAttentionList({
  attention,
  projects,
  sessions,
  renderCard,
}: {
  attention: readonly AttentionSummary[];
  projects: readonly Project[];
  sessions: readonly Session[];
  renderCard: (attentionId: string) => ReactNode;
}) {
  const { active, inactive } = splitByProject(newestFirst(attention), projects);
  const list = (items: AttentionSummary[]) => (
    <ul className="phone-list">
      {items.map((item) => (
        <PhoneRequest
          key={item.id}
          item={item}
          project={projects.find((p) => p.projectId === item.projectId)}
          owner={sessions.find((s) => s.sessionId === item.sessionId)}
          card={renderCard(item.id)}
        />
      ))}
    </ul>
  );
  return (
    <>
      {active.length === 0 ? <p className="muted">{t("attention.empty")}</p> : list(active)}
      {inactive.length > 0 && (
        <details className="inactive-projects">
          <summary>{t("phone.inactiveWaiting", { n: inactive.length })}</summary>
          {list(inactive)}
        </details>
      )}
    </>
  );
}

/** The Attention tab (`/m/`). */
export function PhoneAttention() {
  const { attention, projects, sessions } = useRoster();
  const { live } = useLink();
  const counted = countedAttention(newestFirst(attention), projects, useProviders());
  return (
    <section>
      <h2>
        {t("attention.heading", {
          n: splitByProject(counted, projects).active.length,
        })}
      </h2>
      <PhoneAttentionList
        attention={attention}
        projects={projects}
        sessions={sessions}
        renderCard={(id) => <LiveRequest attentionId={id} live={live} />}
      />
    </section>
  );
}

/** `/m/a/:id`: one request. */
export function PhoneRequestPage({ attentionId }: { attentionId: string }) {
  const { live } = useLink();
  return (
    <section>
      <p>
        <a className="phone-link" href="/m/" onClick={linkTo("/m/")}>
          {t("phone.attentionBack")}
        </a>
      </p>
      <LiveRequest key={attentionId} attentionId={attentionId} live={live} fromAlert />
    </section>
  );
}
