import type { UpdateStatus } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { t } from "../i18n/uk.ts";
import { UpdatesCardView, type UpdatesCardViewProps } from "./UpdatesCard.tsx";
import { updateView } from "./update-model.ts";

vi.mock("../app-state.ts", () => ({ useRoster: () => ({ coreVersion: "0.8.0" }) }));

const AT = "2026-12-21T10:00:00.000Z";
const OFFER = {
  version: "0.9.0",
  createdAt: AT,
  notes: "<script>x</script> нотатки",
  settingsChanged: false,
  settingsPlan: null,
};

function render(extra: Partial<UpdateStatus>, props: Partial<UpdatesCardViewProps> = {}) {
  const status: UpdateStatus = {
    state: "current",
    version: "0.8.0",
    checkedAt: AT,
    offer: null,
    reason: null,
    failedVersion: null,
    previous: null,
    ...extra,
  };
  const noop = () => {};
  return renderToStaticMarkup(
    <UpdatesCardView
      version="0.8.0"
      view={updateView({ status, support: "yes" })}
      busy={false}
      error={null}
      settingsAsking={false}
      rollbackAsking={false}
      onCheck={noop}
      onAutoInstall={noop}
      onInstall={noop}
      onAcceptSettings={noop}
      onDeclineSettings={noop}
      onRollback={noop}
      onAcceptRollback={noop}
      onDeclineRollback={noop}
      {...props}
    />,
  );
}

const buttons = (html: string) => (html.match(/<button/g) ?? []).length;

describe("UpdatesCardView", () => {
  it("shows the version, the status line and one check button when up to date", () => {
    const html = render({});
    expect(html).toContain("Оновлення");
    expect(html).toContain("Версія хаба: 0.8.0");
    expect(html).toContain("Це остання версія.");
    expect(html).toContain(`>${t("updates.check")}<`);
    expect(buttons(html)).toBe(1);
  });

  it("a ready update has the install button and the notes as escaped text", () => {
    const html = render({ state: "ready", offer: OFFER });
    expect(html).toContain("Встановити 0.9.0");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt; нотатки");
    expect(buttons(html)).toBe(1);
  });

  it("while something runs there is no button", () => {
    for (const state of ["checking", "downloading", "waiting", "installing"] as const) {
      expect(buttons(render({ state, offer: OFFER, reason: "launch" }))).toBe(0);
    }
  });

  it("an old core or a checkout: one quiet line, no button", () => {
    const html = renderToStaticMarkup(
      <UpdatesCardView
        version={null}
        view={updateView({ status: null, support: "no" })}
        busy={false}
        error={null}
        settingsAsking={false}
        rollbackAsking={false}
        onCheck={() => {}}
        onAutoInstall={() => {}}
        onInstall={() => {}}
        onAcceptSettings={() => {}}
        onDeclineSettings={() => {}}
        onRollback={() => {}}
        onAcceptRollback={() => {}}
        onDeclineRollback={() => {}}
      />,
    );
    expect(html).toContain("вручну");
    expect(buttons(html)).toBe(0);
  });

  it("with changed settings the question takes the button's place and shows the plan", () => {
    const changed = {
      state: "ready",
      offer: { ...OFFER, settingsChanged: true, settingsPlan: "hooks: +1\nautostart: yes" },
    } as const;
    const html = render(changed, { settingsAsking: true });
    expect(html).toContain(t("updates.settings.accept"));
    expect(html).toContain(t("updates.settings.decline"));
    expect(html).toContain("hooks: +1\nautostart: yes");
    expect(html).not.toContain("Встановити 0.9.0");
    // Not asking yet: the plain install button.
    expect(render(changed)).toContain("Встановити 0.9.0");
  });

  it("the way back is a small link in the foot, and its question says what is lost", () => {
    const previous = { version: "0.7.0", losesData: true };
    const html = render({ previous });
    expect(html).toContain('class="update-rollback"');
    expect(html).toContain("Повернути версію 0.7.0");
    const asking = render({ previous }, { rollbackAsking: true });
    expect(asking).toContain("Повернутися до версії 0.7.0?");
    expect(asking).toContain("Повідомлення, записи сесій і налаштування");
    const keeps = render({ previous: { ...previous, losesData: false } }, { rollbackAsking: true });
    expect(keeps).toContain("Ваші дані збережуться.");
    // Hooks and settings go back only when the previous version wrote other ones.
    expect(keeps).not.toContain("Hooks і налаштування Claude Code");
    const settings = render(
      { previous: { ...previous, settingsChanged: true } },
      { rollbackAsking: true },
    );
    expect(settings).toContain("Hooks і налаштування Claude Code");
  });

  it("with no list of changes the card offers only a new check, no agreement", () => {
    const html = render(
      { state: "ready", offer: { ...OFFER, settingsChanged: true, settingsPlan: null } },
      { settingsAsking: true },
    );
    expect(html).toContain("Перевірити");
    expect(html).not.toContain(t("updates.settings.accept"));
  });

  it("has the automatic install switch only when the core says whether it is on", () => {
    expect(render({})).not.toContain('role="switch"');
    const off = render({ autoInstall: false });
    expect(off).toContain('role="switch" aria-checked="false"');
    expect(off).toContain(t("updates.auto"));
    expect(off).toContain(t("updates.auto.hint"));
    expect(render({ autoInstall: true })).toContain('role="switch" aria-checked="true"');
    expect(render({ state: "off", autoInstall: true })).not.toContain('role="switch"');
  });

  it("says when the running version came by an update", () => {
    const html = render({ lastInstalled: { from: "0.7.0", to: "0.8.0", at: AT } });
    expect(html).toContain("Оновлено з 0.7.0, ");
    expect(render({})).not.toContain("Оновлено з");
  });

  it("shows a refusal of the core in words", () => {
    expect(render({}, { error: "update_busy" })).toContain("Оновлення вже виконується.");
  });
});
