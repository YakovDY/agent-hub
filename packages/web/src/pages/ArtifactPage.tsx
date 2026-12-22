import { type Artifact, type ArtifactState, baseNameAnyOs } from "@agent-hub/contract";
import { useCallback, useEffect, useState } from "react";
import {
  artifactContentUrl,
  type FetchedContent,
  fetchContent,
  listArtifacts,
  sessionFileUrl,
} from "../api/artifacts.ts";
import { ApiError, NetworkError } from "../api/client.ts";
import { events, useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { farFileText } from "../components/file-failure.ts";
import { Markdown } from "../components/Markdown.tsx";
import { formatDateTime } from "../i18n/format.ts";
import { type PlainKey, t } from "../i18n/uk.ts";
import { providerOfSession } from "../providers/capabilities.ts";
import { sessionMachine } from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { artifactPath, linkTo, sessionPath, type ViewerRoute } from "../router.ts";

const STATE_TEXT: Record<string, PlainKey> = {
  changed: "artifacts.state.changed",
  missing: "artifacts.state.missing",
};

/** The `changed` / `missing` badge; nothing for `ok` (open enum: unknown states read as another state). */
export function ArtifactBadge({ state }: { state: ArtifactState | string }) {
  if (state === "ok") return null;
  return (
    <span className={`tag artifact-${state}`}>
      {Object.hasOwn(STATE_TEXT, state)
        ? t(STATE_TEXT[state] as PlainKey)
        : t("artifacts.state.other")}
    </span>
  );
}

const FAILURE_TEXT: Record<string, PlainKey> = {
  artifact_not_found: "errors.artifact.artifact_not_found",
  artifact_missing: "errors.artifact.artifact_missing",
  artifact_too_large: "errors.artifact.artifact_too_large",
  file_not_found: "errors.artifact.file_not_found",
  path_outside_project: "errors.artifact.path_outside_project",
  session_not_found: "errors.artifact.session_not_found",
};

/**
 * What a failed artifact or file read means to the user; the core's code is always shown.
 * `machine`: the name of the other computer the file is on.
 */
export function artifactFailureText(error: unknown, machine: string | null = null): string {
  const far = machine === null ? null : farFileText(error, machine);
  if (far !== null) return far;
  if (error instanceof ApiError) {
    const key = Object.hasOwn(FAILURE_TEXT, error.code) ? FAILURE_TEXT[error.code] : undefined;
    return t("errors.withCode", { text: t(key ?? "errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

function sharedTime(at: string) {
  return <time dateTime={at}>{formatDateTime(at)}</time>;
}

/** The session's artifacts as the core listed them (newest first); title and note as text. */
export function ArtifactListView({
  items,
  sessionId,
}: {
  items: readonly Artifact[];
  sessionId: string;
}) {
  if (items.length === 0) return <p className="muted small">{t("artifacts.none")}</p>;
  return (
    <ul className="artifact-list">
      {items.map((artifact) => {
        const href = artifactPath(artifact.artifactId, sessionId);
        return (
          <li key={artifact.artifactId} data-artifact-id={artifact.artifactId}>
            <a href={href} onClick={linkTo(href)}>
              {artifact.title}
            </a>{" "}
            <ArtifactBadge state={artifact.state} />{" "}
            <span className="muted small path">{artifact.relativePath}</span>
            {artifact.note !== null && artifact.note !== "" && (
              <p className="artifact-note small">{artifact.note}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The session's shared files, in the conversation panel: loaded on open and again on every
 * `artifact.shared` / `artifact.updated` of this session.
 */
export function ArtifactsPanel({
  sessionId,
  far,
}: {
  sessionId: string;
  /**
   * FB-83 R6: another computer's session. No artifact event comes from there, so the list is
   * read again when the session's count or the link changes.
   */
  far?: { name: string; link: string | undefined; count: number | undefined };
}) {
  const [items, setItems] = useState<Artifact[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const name = far?.name ?? null;
  const { link, count } = far ?? {};
  const load = useCallback(() => {
    session
      .authed((token) => listArtifacts(token, sessionId))
      .then(
        (list) => {
          setItems(list.items);
          setError(null);
        },
        (failure: unknown) => setError(artifactFailureText(failure, name)),
      );
  }, [sessionId, name]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new count or link reads again
  useEffect(() => {
    load();
    return events.onEvent((event) => {
      if (event.type !== "artifact.shared" && event.type !== "artifact.updated") return;
      const artifact = (event.data as { artifact?: { sessionId?: unknown } }).artifact;
      if (artifact?.sessionId === sessionId) load();
    });
  }, [sessionId, load, link, count]);
  return (
    <section className="artifacts-panel" aria-label={t("artifacts.panelLabel")}>
      <h3>{t("artifacts.heading")}</h3>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      {items === null && !error && <p className="muted small">{t("common.loading")}</p>}
      {items !== null && <ArtifactListView items={items} sessionId={sessionId} />}
    </section>
  );
}

/** How the viewer shows content of a served type (never as active content, AD-48). */
export type Display =
  | { kind: "markdown"; text: string }
  | { kind: "text"; text: string }
  | { kind: "image"; url: string }
  | { kind: "pdf"; url: string }
  | { kind: "download" };

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** The display for a served type: text types as text, images and PDF by object URL. */
export async function displayOf(content: FetchedContent, objectUrl: string): Promise<Display> {
  if (content.type === "text/markdown")
    return { kind: "markdown", text: await content.blob.text() };
  if (content.type === "text/plain") return { kind: "text", text: await content.blob.text() };
  if (IMAGE_TYPES.has(content.type)) return { kind: "image", url: objectUrl };
  if (content.type === "application/pdf") return { kind: "pdf", url: objectUrl };
  return { kind: "download" };
}

export interface ViewerMeta {
  title: string;
  note: string | null;
  path: string;
  sharedAt: string | null;
  state: string | null;
}

/** The viewer's markup for loaded content (pure, so tests render it without a DOM). */
export function ArtifactView({
  meta,
  display,
  downloadUrl,
  fileName,
  backHref,
  error,
}: {
  meta: ViewerMeta;
  display: Display | null;
  downloadUrl: string | null;
  fileName: string;
  backHref: string;
  error: string | null;
}) {
  return (
    <section className="artifact-viewer" aria-label={t("artifacts.viewerLabel")}>
      <p className="muted small">
        <a href={backHref} onClick={linkTo(backHref)}>
          {t("common.back")}
        </a>
      </p>
      <h2>
        {meta.title} {meta.state !== null && <ArtifactBadge state={meta.state} />}
      </h2>
      {meta.note !== null && meta.note !== "" && <p className="artifact-note">{meta.note}</p>}
      <p className="muted small">
        <span className="path">{meta.path}</span>
        {meta.sharedAt !== null && (
          <>
            {" · "}
            {t("artifacts.shared")} {sharedTime(meta.sharedAt)}
          </>
        )}
        {downloadUrl !== null && (
          <>
            {" · "}
            <a href={downloadUrl} download={fileName} className="artifact-download">
              {t("artifacts.download")}
            </a>
          </>
        )}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {display === null && !error && <p className="muted">{t("common.loading")}</p>}
      {display?.kind === "markdown" && <Markdown text={display.text} />}
      {display?.kind === "text" && <pre className="artifact-text">{display.text}</pre>}
      {display?.kind === "image" && (
        <img className="artifact-image" src={display.url} alt={meta.title} />
      )}
      {display?.kind === "pdf" && (
        <iframe className="artifact-pdf" sandbox="" src={display.url} title={meta.title} />
      )}
      {display?.kind === "download" && <p className="muted">{t("artifacts.noPreview")}</p>}
    </section>
  );
}

function baseName(path: string): string {
  return baseNameAnyOs(path) || "file";
}

/**
 * `/artifacts/:artifactId` and `/sessions/:sessionId/file?path=`: the bytes are fetched with
 * the device token and shown from an object URL; the artifact's title, note and state come from
 * its session's list (`?session=`), the content route's `X-Agent-Hub-Changed` marks a change.
 */
export function ArtifactPage({ route }: { route: ViewerRoute }) {
  // Primitives only: the effect runs again when the route changes, not on every render.
  const artifactId = route.kind === "artifact" ? route.artifactId : null;
  const filePath = route.kind === "file" ? route.path : null;
  const sessionId = route.sessionId;
  const [meta, setMeta] = useState<ViewerMeta>(() =>
    filePath !== null
      ? { title: baseName(filePath), note: null, path: filePath, sharedAt: null, state: null }
      : { title: t("artifacts.defaultTitle"), note: null, path: "", sharedAt: null, state: null },
  );
  const [display, setDisplay] = useState<Display | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  // FB-83 R6: the computer the file is on, for the words of a failure.
  const { sessions, projects } = useRoster();
  const providers = useProviders();
  const rosterSession = sessions.find((s) => s.sessionId === sessionId);
  const machine =
    sessionId === null
      ? null
      : sessionMachine(
          providers,
          providerOfSession(providers, rosterSession, sessionId),
          projects.find((p) => p.projectId === rosterSession?.projectId),
        );
  const error =
    failure === null
      ? null
      : artifactFailureText(
          failure,
          machine === null ? null : machine.label || t("machines.unnamed"),
        );

  useEffect(() => {
    let cancelled = false;
    const abort = new AbortController();
    let objectUrl: string | null = null;
    let url: string;
    if (artifactId !== null) url = artifactContentUrl(artifactId, sessionId);
    else if (sessionId !== null && filePath !== null) url = sessionFileUrl(sessionId, filePath);
    else return;
    if (artifactId !== null && sessionId !== null) {
      session
        .authed((token) => listArtifacts(token, sessionId))
        .then((list) => {
          const found = list.items.find((item) => item.artifactId === artifactId);
          if (!cancelled && found) {
            setMeta((current) => ({
              title: found.title,
              note: found.note,
              path: found.relativePath,
              sharedAt: found.sharedAt,
              // The content read's `changed` header wins over a list taken earlier.
              state: current.state === "changed" ? "changed" : found.state,
            }));
          }
        })
        .catch(() => {});
    }
    session
      .authed((token) => fetchContent(token, url, abort.signal))
      .then(async (content) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(content.blob);
        setDownloadUrl(objectUrl);
        if (content.changed) setMeta((current) => ({ ...current, state: "changed" }));
        const shown = await displayOf(content, objectUrl);
        if (!cancelled) setDisplay(shown);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setFailure(failure);
        if (failure instanceof ApiError && failure.code === "artifact_missing") {
          setMeta((current) => ({ ...current, state: "missing" }));
        }
      });
    return () => {
      cancelled = true;
      // A page that is left stops its download (FB-83 R6: it may cross two computers).
      abort.abort();
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [artifactId, filePath, sessionId]);

  return (
    <ArtifactView
      meta={meta}
      display={display}
      downloadUrl={downloadUrl}
      fileName={baseName(filePath ?? (meta.path || meta.title))}
      backHref={sessionId === null ? "/" : sessionPath(sessionId)}
      error={error}
    />
  );
}
