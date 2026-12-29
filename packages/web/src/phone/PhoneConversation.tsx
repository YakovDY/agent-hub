import type { Session } from "@agent-hub/contract";
import { useState } from "react";
import { getSessionContext } from "../api/context.ts";
import { getComposerCommands } from "../api/session-commands.ts";
import { continueSession, interruptSession, sendMessage, stopSession } from "../api/sessions.ts";
import { events, usageStore, useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { AccountAlertBanner } from "../components/AccountAlert.tsx";
import { BackgroundTasks } from "../components/BackgroundTasks.tsx";
import { OpenSessionThere } from "../components/ComputersMenu.tsx";
import { ConversationTitle } from "../components/ConversationTitle.tsx";
import { headerSource } from "../components/header-source.ts";
import { MachineOsIcon } from "../components/MachineLabel.tsx";
import { NoticeRail, useSessionConditions } from "../components/NoticeRail.tsx";
import { RenameableHeading } from "../components/RenameForm.tsx";
import { useNow } from "../components/SessionRow.tsx";
import { TakeOverControl, useTakeOverRequest } from "../components/TakeOverControl.tsx";
import { UsageIndicator } from "../components/UsageIndicator.tsx";
import { t } from "../i18n/uk.ts";
import {
  AwayLine,
  ComposerIconButton,
  ConversationView,
  composerFor,
  explainedInPlace,
  PinnedRequests,
  panelControls,
  RenameItem,
  RestoreNotice,
  restoreNoticeShown,
  SteerControls,
  steerFailureText,
  useConversation,
} from "../pages/ConversationPage.tsx";
import { useCloseOnRemoval, useRefreshStatusOnLeave } from "../pages/closeOnRemoval.ts";
import { can, providerOfSession, requestProviderId } from "../providers/capabilities.ts";
import { machineSteerReason, sessionMachine } from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { linkTo, sessionPath } from "../router.ts";
import { useMarkSeen } from "../state/seen.ts";
import { writeLayout } from "./layout.ts";
import { useLink } from "./link-health.ts";
import { LiveRequest } from "./PhoneAttention.tsx";
import { phoneSessionPath } from "./routes.ts";

/**
 * Interrupt in the header, enabled only as the session's `steer` says. FB-78: the composer's
 * icon button (FB-75), its name in the accessible name and tooltip, so the 320 px toolbar keeps
 * the whole status chip.
 */
export function InterruptButton({
  steer,
  onInterrupt,
}: {
  steer: Session["steer"];
  onInterrupt: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function press() {
    setBusy(true);
    setError(null);
    try {
      await onInterrupt();
    } catch (failure) {
      setError(steerFailureText(failure));
    } finally {
      setBusy(false);
    }
  }
  // FB-70 D7: only while it can act (an error from the press that just ended it stays readable).
  if (!steer.interrupt && !busy && !error) return null;
  return (
    <>
      <ComposerIconButton
        kind="interrupt"
        label={t("composer.interrupt")}
        disabled={!steer.interrupt || busy}
        onClick={() => void press()}
      />
      {error && (
        <p className="error small interrupt-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** Artifacts and history live in the desktop layout. */
export function DesktopLink({ sessionId }: { sessionId: string }) {
  return (
    <p className="muted small">
      <a
        className="phone-link"
        href={sessionPath(sessionId)}
        onClick={() => writeLayout("desktop")}
      >
        {t("phone.desktopLink")}
      </a>
      {t("phone.desktopLinkAfter")}
    </p>
  );
}

/** `/m/s/:id`: the conversation of a session in one column. */
export function PhoneConversation({ sessionId }: { sessionId: string }) {
  const { sessions, attention, projects, phase: rosterPhase } = useRoster();
  const { live } = useLink();
  const { store, state } = useConversation(sessionId, null);
  const rosterSession = sessions.find((s) => s.sessionId === sessionId);
  const providers = useProviders();
  const provider = providerOfSession(providers, rosterSession, sessionId);
  const {
    project,
    projectId: headerProjectId,
    title,
  } = headerSource(sessionId, rosterSession, state.session, projects);
  const projectName = project?.name;
  const machine = sessionMachine(providers, provider, project);
  const now = useNow(15_000);
  const controls = panelControls(null, rosterSession, state, can(provider, "continue"));
  const composer = composerFor(controls.composer, machine, now);
  const conditions = useSessionConditions({
    warning: controls.warning,
    provider,
    machine: explainedInPlace(composer) ? null : machine,
    reason: machineSteerReason(provider, controls.composer?.steer),
  });
  const takeOverOpen = useTakeOverRequest(phoneSessionPath(sessionId));
  const [renaming, setRenaming] = useState(false);
  // FB-26: showing the conversation on a visible page marks its update seen.
  useMarkSeen(sessionId, rosterSession?.unseenTurnEndAt);
  // FB-16: the conversation closes with its session.
  useCloseOnRemoval(sessionId, "/m/sessions");
  useRefreshStatusOnLeave(
    sessionId,
    rosterSession !== undefined,
    () => void store.refreshStatus(),
    true,
  );
  const interrupt = () => authSession.authed((token) => interruptSession(token, sessionId));
  return (
    <section className="conversation-panel" aria-label={t("conversation.panelLabel")}>
      <header className="phone-conversation-head">
        <a
          className="conversation-back phone-link"
          href="/m/sessions"
          onClick={linkTo("/m/sessions")}
          aria-label={t("phone.sessionsBackLabel")}
          title={t("phone.sessionsBackLabel")}
        >
          {t("phone.sessionsBack")}
        </a>
        <ConversationTitle
          title={title}
          projectName={projectName}
          projectColor={project?.color}
          machineLabel={machine?.label}
          machineIcon={machine && <MachineOsIcon machine={machine} />}
          usage={<UsageIndicator provider={provider} store={usageStore} />}
        >
          {rosterSession ? (
            <RenameableHeading
              session={rosterSession}
              heading={title}
              editing={renaming}
              onEditingChange={setRenaming}
              provider={provider}
            />
          ) : null}
        </ConversationTitle>
        {rosterSession && (
          <TakeOverControl
            key={sessionId}
            session={composerFor(rosterSession, machine, now) ?? rosterSession}
            initialOpen={takeOverOpen}
            provider={provider}
            onTakeOver={(text, commandId, settings) =>
              authSession.authed((token) =>
                continueSession(token, { sessionId, text, takeOver: true, ...settings }, commandId),
              )
            }
          />
        )}
      </header>
      {(can(provider, "conversation") || (rosterSession === undefined && provider.id === "")) && (
        <ConversationView
          store={store}
          state={state}
          sessionId={sessionId}
          agentId={null}
          projectId={headerProjectId}
          rosterSession={rosterSession}
          provider={provider}
          navActions={
            rosterSession && <InterruptButton steer={rosterSession.steer} onInterrupt={interrupt} />
          }
          navExtra={
            <>
              {rosterSession && <RenameItem onRename={() => setRenaming(true)} />}
              <OpenSessionThere sessionId={sessionId} phone />
              <BackgroundTasks tasks={rosterSession?.backgroundTasks} />
              {(machine === null || can(provider, "artifacts")) && (
                <DesktopLink sessionId={sessionId} />
              )}
            </>
          }
        />
      )}
      <div className="panel-foot">
        <AccountAlertBanner alert={rosterSession?.alert} provider={provider} />
        {restoreNoticeShown(rosterSession, rosterPhase, state) && (
          <RestoreNotice sessionId={sessionId} onRestored={() => void store.refreshStatus()} />
        )}
        <PinnedRequests
          sessionId={sessionId}
          attention={attention}
          renderRequest={(id) => <LiveRequest attentionId={id} live={live} variant="pinned" />}
        />
        <NoticeRail key={`notices:${sessionId}`} scope={sessionId} conditions={conditions} />
        {composer === null && machine !== null && (
          <AwayLine
            machine={machine}
            reason={machineSteerReason(provider, controls.composer?.steer)}
          />
        )}
        {composer !== null && (
          <SteerControls
            key={sessionId}
            session={composer}
            state={rosterSession?.state}
            sessionId={sessionId}
            showInterrupt={false}
            hideTerminalOnly={true}
            commands={{
              sessionId,
              load: () =>
                authSession.authed((token) =>
                  getComposerCommands(
                    token,
                    sessionId,
                    rosterSession !== undefined,
                    headerProjectId,
                    requestProviderId(provider),
                  ),
                ),
              socket: events,
            }}
            onSend={(text, attachments, commandId) =>
              authSession.authed((token) =>
                sendMessage(token, sessionId, text, attachments, commandId),
              )
            }
            onInterrupt={interrupt}
            onStop={() => authSession.authed((token) => stopSession(token, sessionId))}
            onContinue={(text, attachments, settings, commandId) =>
              authSession.authed((token) =>
                continueSession(
                  token,
                  {
                    sessionId,
                    text,
                    ...(attachments ? { attachments } : {}),
                    ...settings,
                  },
                  commandId,
                ),
              )
            }
            chipSession={rosterSession}
            suggestion={rosterSession?.suggestion}
            context={rosterSession?.context}
            loadContext={() => authSession.authed((token) => getSessionContext(token, sessionId))}
            provider={provider}
            onSettingsApplied={() => void store.reload()}
            phone={true}
          />
        )}
      </div>
    </section>
  );
}
