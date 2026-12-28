/** FB-121: the open menu with its commands; it reads the roster only while it is open. */
import { useEffect, useState } from "react";
import { interruptSession, removeSession, stopSession } from "../api/sessions.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { steerFailureText } from "../command-text.ts";
import { removeFailureText } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { effectiveProviders } from "../providers/capabilities.ts";
import { navigate, sessionPath } from "../router.ts";
import { focusComposer } from "./focus-composer.ts";
import { Menu } from "./Menu.tsx";
import { type MenuActions, meadowMenuItems } from "./menu-items.ts";
import { ERROR_MS, type PromptTarget } from "./model/prompt.ts";

export interface OpenMenu {
  /** Window coordinates of the press. */
  x: number;
  y: number;
  target: PromptTarget | null;
  /** What had the focus before. */
  from: Element | null;
}

export function MeadowMenu({
  menu,
  onClose,
  onAsk,
}: {
  menu: OpenMenu | null;
  onClose: () => void;
  onAsk: (target: PromptTarget) => void;
}) {
  const [failure, setFailure] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    if (failure === null) return;
    const timer = setTimeout(() => setFailure(null), ERROR_MS);
    return () => clearTimeout(timer);
  }, [failure]);
  return (
    <>
      {menu !== null && (
        <Open
          key={`${menu.x}:${menu.y}`}
          menu={menu}
          onClose={onClose}
          onAsk={onAsk}
          onFailure={(text) => setFailure({ x: menu.x, y: menu.y, text })}
        />
      )}
      {failure !== null && (
        <div
          className="meadow-bubble meadow-menu-failure"
          role="alert"
          style={{ left: failure.x, top: failure.y }}
        >
          {failure.text}
        </div>
      )}
    </>
  );
}

function Open({
  menu,
  onClose,
  onAsk,
  onFailure,
}: {
  menu: OpenMenu;
  onClose: () => void;
  onAsk: (target: PromptTarget) => void;
  onFailure: (text: string) => void;
}) {
  const roster = useRoster();
  const send = (
    call: (token: string) => Promise<unknown>,
    describe: (error: unknown) => string = steerFailureText,
  ) => void session.authed(call).catch((error: unknown) => onFailure(describe(error)));
  const actions: MenuActions = {
    add: () => navigate("/launch"),
    ask: onAsk,
    interrupt: (id) => send((token) => interruptSession(token, id)),
    stop: (id) => send((token) => stopSession(token, id)),
    continueIn: (id) => {
      navigate(sessionPath(id));
      focusComposer(sessionPath(id));
    },
    remove: (id) => send((token) => removeSession(token, id), removeFailureText),
  };
  const items = meadowMenuItems({
    target: menu.target,
    roster,
    providers: effectiveProviders(roster.providers),
    now: Date.now(),
    actions,
  });
  const gone = items.length === 0;
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (gone) return null;
  return (
    <Menu
      at={menu}
      items={items}
      label={t("meadow.menu.label")}
      onClose={(restoreFocus) => {
        onClose();
        if (restoreFocus && menu.from instanceof HTMLElement && menu.from.isConnected) {
          menu.from.focus();
        }
      }}
    />
  );
}
