import { type RemoteAccess, RemoteAccessProblem } from "@agent-hub/contract";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api/client.ts";
import { getRemoteAccess, setRemoteAccess } from "../api/machines.ts";
import { session } from "../auth/session.ts";
import { messages, type PlainKey, t } from "../i18n/uk.ts";
import { Toggle } from "./Toggle.tsx";

/** `remote.enable` and `remote.disable` are answered only to the computer itself. */
export function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "[::1]" || /^127\./.test(host);
}

export interface RemoteProblemView {
  text: string;
  /** A link to open or a command to copy. */
  fix: { kind: "link" | "command"; value: string } | null;
}

export function remoteProblemView(error: unknown): RemoteProblemView {
  if (error instanceof ApiError) {
    if (error.code === "local_only") return { text: t("remote.localOnly"), fix: null };
    const parsed = RemoteAccessProblem.safeParse(error.details);
    if (parsed.success) {
      const key = `remote.reason.${parsed.data.reason}`;
      const { fix } = parsed.data;
      return {
        text: t(Object.hasOwn(messages, key) ? (key as PlainKey) : "remote.failed"),
        fix:
          fix === null ? null : { kind: /^https:\/\//.test(fix) ? "link" : "command", value: fix },
      };
    }
  }
  return { text: t("remote.failed"), fix: null };
}

export function RemoteAccessView({
  remote,
  turning,
  local,
  problem,
  onChange,
}: {
  remote: RemoteAccess;
  /** The state asked for while the hub works on it; null when still. */
  turning: boolean | null;
  /** This page is on the hub's own computer. */
  local: boolean;
  problem: RemoteProblemView | null;
  onChange: (on: boolean) => void;
}) {
  const on = remote.origin !== null;
  const manual = on && !remote.managed;
  return (
    <div className="remote-access">
      <Toggle
        checked={turning ?? on}
        disabled={turning !== null || !local || manual}
        onChange={onChange}
        label={t("remote.heading")}
      />
      <p className="small" role="status">
        {turning !== null
          ? t(turning ? "remote.turningOn" : "remote.turningOff")
          : on
            ? t("remote.on")
            : t("remote.off")}
      </p>
      {turning === null && on && <p className="url remote-origin">{remote.origin}</p>}
      <p className="muted small">{t("remote.hint")}</p>
      {manual && <p className="muted small">{t("remote.manual")}</p>}
      {!local && <p className="muted small">{t("remote.localOnly")}</p>}
      {problem !== null && (
        <div role="alert">
          <p className="error small">{problem.text}</p>
          {problem.fix?.kind === "link" && (
            <p className="small">
              <a href={problem.fix.value} target="_blank" rel="noreferrer">
                {t("remote.fixOpen")}
              </a>
            </p>
          )}
          {problem.fix?.kind === "command" && (
            <>
              <p className="small">{t("remote.fixRun")}</p>
              <code className="remote-fix">{problem.fix.value}</code>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function RemoteAccessSection() {
  const [remote, setRemote] = useState<RemoteAccess | null>(null);
  const [turning, setTurning] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<RemoteProblemView | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    session
      .authed(getRemoteAccess)
      .then((read) => {
        setRemote(read);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  function change(on: boolean) {
    setTurning(on);
    setProblem(null);
    session
      .authed((token) => setRemoteAccess(token, on))
      .then(setRemote)
      .catch((failure) => setProblem(remoteProblemView(failure)))
      .finally(() => setTurning(null));
  }

  if (remote === null) {
    return failed ? <p className="muted small">{t("remote.loadFailed")}</p> : null;
  }
  return (
    <RemoteAccessView
      remote={remote}
      turning={turning}
      local={isLoopbackHost(window.location.hostname)}
      problem={problem}
      onChange={change}
    />
  );
}
