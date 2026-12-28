import type { DeviceRight, PendingPairRequest, PendingRightsRequest } from "@agent-hub/contract";
import { type KeyboardEvent, useEffect, useId, useState } from "react";
import { useRoster, useSession } from "../app-state.ts";
import { type PlainKey, t } from "../i18n/uk.ts";
import { loadPairRequests, stopPairRequests } from "../machines-wiring.ts";
import { knownRights, pairRequestsStore, usePairRequests } from "../state/machines.ts";
import { Modal } from "./Modal.tsx";

/**
 * The buttons stay dead this long after a request appears, so a key or a click already on its way
 * (somebody typing in the composer) accepts nothing.
 */
export const ARM_DELAY_MS = 1000;

/** The six digits in two groups, as both screens show them. */
export function CodeDigits({ code }: { code: string }) {
  return (
    <p className="pair-code">
      <span className="visually-hidden">{t("machines.dialog.code")} </span>
      <strong>
        {code.slice(0, 3)} {code.slice(3)}
      </strong>
    </p>
  );
}

/** Enter never allows: a person who was typing must not accept by it. */
export function swallowEnter(event: Pick<KeyboardEvent, "key" | "preventDefault">): void {
  if (event.key === "Enter") event.preventDefault();
}

export function PairRequestView({
  request,
  waiting,
  armed,
  failed,
  titleId,
  onAnswer,
}: {
  request: PendingPairRequest;
  /** How many more requests wait behind this one. */
  waiting: number;
  armed: boolean;
  failed: boolean;
  titleId: string;
  onAnswer: (accept: boolean) => void;
}) {
  return (
    <>
      <h2 id={titleId} className="hub-modal-title" tabIndex={-1}>
        {t("pairRequest.title")}
      </h2>
      <p>{t("pairRequest.who")}</p>
      {/* The other hub's own words: text only, direction isolated, framed apart from the code. */}
      <p className="pair-name">
        <bdi>{request.name}</bdi>
      </p>
      <p>{t("pairRequest.compare")}</p>
      <CodeDigits code={request.code} />
      <p className="muted small">
        {t(request.rights?.includes("projects") ? "pairRequest.whatProjects" : "pairRequest.what")}
      </p>
      {request.rights?.includes("gateway") === true && (
        <p className="muted small">{t("pairRequest.whatGateway")}</p>
      )}
      <AnswerButtons armed={armed} failed={failed} onAnswer={onAnswer} />
      {waiting > 0 && <p className="muted small">{t("pairRequest.more", { n: waiting })}</p>}
    </>
  );
}

/** One sentence for each right a paired hub may ask for. */
const RIGHT_ASKED = {
  projects: "rightsRequest.projects",
  gateway: "rightsRequest.gateway",
} as const satisfies Record<DeviceRight, PlainKey>;

/** FB-104: a hub that is already paired asks for one more right. */
export function RightsRequestView({
  request,
  armed,
  failed,
  titleId,
  onAnswer,
}: {
  request: PendingRightsRequest;
  armed: boolean;
  failed: boolean;
  titleId: string;
  onAnswer: (accept: boolean) => void;
}) {
  const asked = knownRights(request.rights);
  return (
    <>
      <h2 id={titleId} className="hub-modal-title" tabIndex={-1}>
        {t(asked.length > 1 ? "rightsRequest.titleMany" : "rightsRequest.title")}
      </h2>
      {/* The other hub's name is its own words: its direction is isolated (U+2068, U+2069). */}
      <p className="rights-who">
        {t("rightsRequest.what", { name: `\u2068${request.name}\u2069` })}
      </p>
      {asked.map((right) => (
        <p key={right} className="rights-what">
          {t(RIGHT_ASKED[right])}
        </p>
      ))}
      <AnswerButtons armed={armed} failed={failed} onAnswer={onAnswer} />
    </>
  );
}

/** Dead until armed, never taken by Enter. */
function AnswerButtons({
  armed,
  failed,
  onAnswer,
}: {
  armed: boolean;
  failed: boolean;
  onAnswer: (accept: boolean) => void;
}) {
  return (
    <>
      {failed && (
        <p className="error small" role="alert">
          {t("pairRequest.failed")}
        </p>
      )}
      <div className="hub-modal-actions">
        <button
          type="button"
          className="btn-ghost"
          disabled={!armed}
          onClick={() => onAnswer(false)}
        >
          {t("pairRequest.decline")}
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={!armed}
          onKeyDown={swallowEnter}
          onClick={() => onAnswer(true)}
        >
          {t("pairRequest.allow")}
        </button>
      </div>
    </>
  );
}

/** The arming delay and the state of one answer. */
function useAnswer(send: (accept: boolean) => Promise<void>) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  function answer(accept: boolean) {
    setBusy(true);
    setFailed(false);
    send(accept).catch(() => {
      setFailed(true);
      setBusy(false);
    });
  }

  return { armed: armed && !busy, failed, answer };
}

function PairRequestModal({ request, waiting }: { request: PendingPairRequest; waiting: number }) {
  const titleId = useId();
  const { armed, failed, answer } = useAnswer((accept) =>
    pairRequestsStore.answer(request.requestId, accept),
  );
  return (
    <Modal labelledBy={titleId} className="pair-request" initialFocus="h2">
      <PairRequestView
        request={request}
        waiting={waiting}
        armed={armed}
        failed={failed}
        titleId={titleId}
        onAnswer={answer}
      />
    </Modal>
  );
}

function RightsRequestModal({ request }: { request: PendingRightsRequest }) {
  const titleId = useId();
  const { armed, failed, answer } = useAnswer((accept) =>
    pairRequestsStore.answerRights(request, accept),
  );
  return (
    <Modal labelledBy={titleId} className="pair-request" initialFocus="h2">
      <RightsRequestView
        request={request}
        armed={armed}
        failed={failed}
        titleId={titleId}
        onAnswer={answer}
      />
    </Modal>
  );
}

/**
 * FB-99/FB-104: on every page of a signed-in device, another hub's request to connect, or a paired
 * one's request for a right. One at a time, pairing first, the oldest first; it leaves by itself
 * when the core no longer lists the request (answered elsewhere, or run out).
 */
export function PairRequestDialog() {
  const signedIn = useSession().status === "ready";
  const { epoch } = useRoster();
  const { items, rights } = usePairRequests();
  // Read at sign-in and again after a core restart or a resync.
  useEffect(() => {
    if (!signedIn) stopPairRequests();
    else if (epoch !== null) loadPairRequests();
  }, [signedIn, epoch]);
  if (!signedIn) return null;
  const request = items[0];
  if (request !== undefined) {
    return (
      <PairRequestModal key={request.requestId} request={request} waiting={items.length - 1} />
    );
  }
  const asked = rights[0];
  if (asked === undefined) return null;
  return <RightsRequestModal key={`${asked.deviceId} ${asked.createdAt}`} request={asked} />;
}
