import type { PendingPairRequest } from "@agent-hub/contract";
import { type KeyboardEvent, useEffect, useId, useState } from "react";
import { useRoster, useSession } from "../app-state.ts";
import { t } from "../i18n/uk.ts";
import { loadPairRequests, stopPairRequests } from "../machines-wiring.ts";
import { pairRequestsStore, usePairRequests } from "../state/machines.ts";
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

/** No event tells of an expiry: a request is hidden from its `expiresAt` on. */
export function liveRequests(
  items: readonly PendingPairRequest[],
  now: number,
): readonly PendingPairRequest[] {
  return items.filter((r) => Date.parse(r.expiresAt) > now);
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
      <p className="muted small">{t("pairRequest.what")}</p>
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
      {waiting > 0 && <p className="muted small">{t("pairRequest.more", { n: waiting })}</p>}
    </>
  );
}

function PairRequestModal({ request, waiting }: { request: PendingPairRequest; waiting: number }) {
  const titleId = useId();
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
    pairRequestsStore.answer(request.requestId, accept).catch(() => {
      setFailed(true);
      setBusy(false);
    });
  }

  return (
    <Modal labelledBy={titleId} className="pair-request" initialFocus="h2">
      <PairRequestView
        request={request}
        waiting={waiting}
        armed={armed && !busy}
        failed={failed}
        titleId={titleId}
        onAnswer={answer}
      />
    </Modal>
  );
}

/**
 * FB-99: on every page of a signed-in device, another hub's request to connect. One at a time,
 * the oldest first; it leaves by itself when the request is answered elsewhere or runs out.
 */
export function PairRequestDialog() {
  const signedIn = useSession().status === "ready";
  const { epoch } = useRoster();
  const { items } = usePairRequests();
  // Read at sign-in and again after a core restart or a resync.
  useEffect(() => {
    if (!signedIn) stopPairRequests();
    else if (epoch !== null) loadPairRequests();
  }, [signedIn, epoch]);
  const [, setExpired] = useState(0);
  const live = liveRequests(items, Date.now());
  const nextExpiry =
    live.length === 0 ? null : Math.min(...live.map((r) => Date.parse(r.expiresAt)));
  useEffect(() => {
    if (nextExpiry === null) return;
    const timer = setTimeout(() => setExpired((n) => n + 1), nextExpiry - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [nextExpiry]);
  const request = live[0];
  if (!signedIn || request === undefined) return null;
  return <PairRequestModal key={request.requestId} request={request} waiting={live.length - 1} />;
}
