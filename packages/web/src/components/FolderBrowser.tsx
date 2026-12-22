import type { CoreOs, FolderListing } from "@agent-hub/contract";
import { type KeyboardEvent, useEffect, useReducer, useRef } from "react";
import { t } from "../i18n/uk.ts";
import { browserStartPath } from "../project-path.ts";
import {
  BROWSER_START,
  browserReducer,
  canChoose,
  canFallBackToHome,
  classifyFailure,
  FAILURE_TEXT,
  statusWord,
} from "./folder-browser-state.ts";

function FolderIcon() {
  return (
    <svg
      className="fb-icon"
      viewBox="0 0 20 20"
      width="18"
      height="18"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h3.6l1.7 2H16a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * FB-97: chooses a project's folder on the computer `load` asks (the core's, or another one,
 * FB-104). Every control is `type="button"` and
 * Enter outside a button does nothing, so it never submits the register form it sits in.
 */
export function FolderBrowser({
  os,
  load: list,
  startText,
  onChoose,
  onClose,
  onUnsupported,
  onRightMissing,
}: {
  os: CoreOs | null;
  /** The folders in `path`; no path: the home folder, an empty one: the Windows drives. */
  load: (path: string | undefined, hidden: boolean) => Promise<FolderListing>;
  /** What the path field holds: the browser opens there when it is a readable folder. */
  startText: string;
  onChoose: (path: string) => void;
  onClose: () => void;
  /** The core has no folders route (an older core). */
  onUnsupported: () => void;
  /** That computer has not allowed it (FB-104). */
  onRightMissing?: () => void;
}) {
  const [state, dispatch] = useReducer(browserReducer, BROWSER_START);
  const nextId = useRef(0);
  const rootRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const hiddenRef = useRef(false);
  const requestedRef = useRef<string | undefined>(undefined);

  async function load(path: string | undefined, fallbackHome: boolean) {
    nextId.current += 1;
    requestedRef.current = path;
    const id = nextId.current;
    dispatch({ type: "request", id });
    try {
      const listing = await list(path, hiddenRef.current);
      dispatch({ type: "loaded", id, listing });
    } catch (error) {
      const failure = classifyFailure(error);
      if (id !== nextId.current) return;
      if (fallbackHome && canFallBackToHome(failure)) return load(undefined, false);
      dispatch({ type: "failed", id, failure });
      if (failure === "oldCore") onUnsupported();
      if (failure === "noRight") onRightMissing?.();
    }
  }

  // Opens once: the view takes the focus and the first folder loads.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a one-time start
  useEffect(() => {
    rootRef.current?.focus();
    void load(browserStartPath(os, startText), true);
  }, []);

  function go(path: string | undefined) {
    listRef.current?.focus();
    void load(path, false);
  }

  function toggleHidden() {
    hiddenRef.current = !hiddenRef.current;
    dispatch({ type: "hidden", hidden: hiddenRef.current });
    go(requestedRef.current);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
    }
  }

  const { listing: here, loading, failure } = state;
  const choosable = canChoose(here);
  const hereWord = here ? statusWord(here.status, here.projectName) : null;

  return (
    <section
      className="folder-browser"
      aria-label={t("folders.title")}
      tabIndex={-1}
      ref={rootRef}
      onKeyDown={onKeyDown}
    >
      {here && (
        <nav aria-label={t("folders.crumbs")}>
          <ol className="fb-crumbs">
            {here.crumbs.map((crumb, index) => (
              <li key={crumb.path}>
                <button
                  type="button"
                  className="fb-crumb"
                  aria-current={index === here.crumbs.length - 1 ? "location" : undefined}
                  onClick={() => go(crumb.path)}
                >
                  {crumb.name === "" ? t("folders.drives") : crumb.name}
                </button>
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="fb-tools">
        <button
          type="button"
          className="fb-tool"
          disabled={here === null || here.parent === null}
          onClick={() => go(here?.parent ?? undefined)}
        >
          {t("folders.up")}
        </button>
        <button
          type="button"
          className="fb-tool"
          aria-pressed={state.hidden}
          onClick={toggleHidden}
        >
          {t("folders.hidden")}
        </button>
      </div>
      <section
        className="fb-list"
        ref={listRef}
        tabIndex={-1}
        aria-label={t("folders.list")}
        aria-busy={loading}
        data-loading={loading ? "true" : undefined}
      >
        {failure !== null && (
          <p className="error" role="alert">
            {t(FAILURE_TEXT[failure])}
          </p>
        )}
        {here === null && failure === null && <p className="muted">{t("folders.loading")}</p>}
        {here !== null && here.folders.length === 0 && failure === null && !loading && (
          <p className="muted">{t("folders.empty")}</p>
        )}
        {here !== null && here.folders.length > 0 && (
          <ul className="fb-rows" key={here.path}>
            {here.folders.map((folder) => {
              const word = statusWord(folder.status, folder.projectName, folder.name);
              return (
                <li key={folder.name}>
                  <button
                    type="button"
                    className="fb-row"
                    onClick={(event) => event.detail <= 1 && go(folder.path)}
                  >
                    <FolderIcon />
                    <span className="fb-name">{folder.name}</span>
                    {word && <span className="fb-word">{word}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {here?.truncated && <p className="muted">{t("folders.truncated")}</p>}
      </section>
      {here !== null && here.path !== "" && !choosable && (
        <p className="muted fb-note">
          {hereWord ? t("folders.notChoosableWhy", { why: hereWord }) : t("folders.notChoosable")}
        </p>
      )}
      <div className="fb-actions">
        <button
          type="button"
          className="fb-pick"
          disabled={!choosable || loading}
          onClick={() => here && onChoose(here.path)}
        >
          {t("folders.pick")}
        </button>
        <button type="button" onClick={onClose}>
          {t("folders.cancel")}
        </button>
      </div>
    </section>
  );
}
