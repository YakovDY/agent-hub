/** FB-110: the composer's permission mode chip, its choices and the change item. */
import type { OptionDescriptor, Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LEGACY_PROVIDER, type WebProvider } from "../providers/capabilities.ts";
import { LEGACY_CLAUDE, LEGACY_LAUNCH_OPTIONS } from "../providers/legacy-claude.ts";
import { modePicks } from "../state/mode-picks.ts";
import { PermissionChangeView } from "./PermissionChangeView.tsx";
import { PermissionModeChip } from "./PermissionModeChip.tsx";
import {
  carriedMode,
  carriedSettings,
  continueMode,
  liveMode,
  modeChoices,
  modeName,
  modeReasonText,
} from "./permission-mode-model.ts";

const provider: WebProvider = {
  ...LEGACY_CLAUDE,
  capabilities: { ...LEGACY_CLAUDE.capabilities, permissionMode: { switchRunning: true } },
  legacy: false,
};

function chip(
  steer: Record<string, unknown>,
  permissionMode: Session["permissionMode"],
  {
    resting = false,
    choice = null,
    by = provider,
  }: { resting?: boolean; choice?: string | null; by?: WebProvider } = {},
) {
  return renderToStaticMarkup(
    <PermissionModeChip
      session={{
        sessionId: "s1",
        projectId: "prj",
        permissionMode,
        steer: { message: !resting, continue: resting, ...steer } as Session["steer"],
      }}
      provider={by}
      resting={resting}
      choice={choice}
      onContinueChoice={() => {}}
      onApplied={() => {}}
      onError={() => {}}
    />,
  );
}

describe("PermissionModeChip", () => {
  it("is absent without the provider's capability", () => {
    expect(chip({ permissionMode: true }, "plan", { by: LEGACY_PROVIDER })).toBe("");
  });

  it("names the mode in effect and opens a dialog where it can switch", () => {
    const html = chip({ permissionMode: true }, "acceptEdits");
    expect(html).toContain("Приймати правки");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain("mode-chipbtn ro");
  });

  it("says the mode is unknown rather than guessing", () => {
    expect(chip({ permissionMode: true }, null)).toContain("Режим невідомий");
    expect(chip({ permissionMode: true }, undefined)).toContain("Режим невідомий");
  });

  it("is read-only with the reason", () => {
    const html = chip(
      { permissionMode: false, permissionModeReason: "terminal_session", message: false },
      "default",
    );
    expect(html).toContain("mode-chipbtn ro");
    expect(html).toContain("Режим цієї сесії змінюють у терміналі");
  });

  it("shows for a resting session what continue will send", () => {
    const steer = { permissionMode: true };
    expect(chip(steer, "plan", { resting: true })).toContain("Лише план");
    for (const last of [null, "dontAsk", "bypassPermissions"]) {
      expect(chip(steer, last, { resting: true })).toContain("Із ваших налаштувань");
    }
    expect(chip(steer, "plan", { resting: true, choice: "" })).toContain("Із ваших налаштувань");
    expect(chip(steer, "plan", { resting: true, choice: "acceptEdits" })).toContain(
      "Приймати правки",
    );
  });

  it("keeps the trigger enabled so the focus stays on it", () => {
    expect(chip({ permissionMode: true }, "plan")).not.toContain("disabled");
  });

  it("names bypass only as the current value", () => {
    expect(chip({ permissionMode: true }, "bypassPermissions")).toContain("Без запитів");
  });
});

describe("the mode choices", () => {
  const descriptor = LEGACY_LAUNCH_OPTIONS.find(
    (option) => option.id === "permissions",
  ) as OptionDescriptor;

  it("are the launch form's, never bypass, the user's settings only for a resting session", () => {
    const live = modeChoices(descriptor, provider, false).map((choice) => choice.value);
    expect(live).toContain("plan");
    expect(live).not.toContain("bypassPermissions");
    expect(live).not.toContain("");
    expect(modeChoices(descriptor, provider, true).map((choice) => choice.value)).toContain("");
  });

  it("shows an unlisted mode by its name and words the reasons", () => {
    expect(modeName(provider, "dontAsk")).toBe("Не питати");
    expect(modeName(provider, "newMode")).toBe("newMode");
    expect(modeReasonText("background_session", provider)).toContain("фонова");
    expect(modeReasonText(null, provider).length).toBeGreaterThan(0);
  });
});

describe("PermissionChangeView", () => {
  it("shows the switch as a pill", () => {
    const html = renderToStaticMarkup(
      <PermissionChangeView
        item={{
          itemId: "setting:1:0",
          kind: "setting_change",
          at: "2026-12-23T10:00:00.000Z",
          agentId: null,
          parentToolUseId: null,
          cut: false,
        }}
        change={{ from: "default", to: "plan", source: "hub" }}
        provider={provider}
        highlight={null}
      />,
    );
    expect(html).toContain("item-setting");
    expect(html).toContain("Режим дозволів");
    expect(html).toContain("<b>Питати</b> → <b>Лише план</b>");
  });
});

describe("what a continue sends", () => {
  it("is the last mode, said outright, unless it is unknown, dontAsk or bypass", () => {
    expect(continueMode(null, "plan")).toBe("plan");
    expect(continueMode(null, "default")).toBe("default");
    for (const last of [null, undefined, "dontAsk", "bypassPermissions", "newMode"]) {
      expect(carriedMode(last)).toBeUndefined();
    }
  });

  it("is the user's pick over it, and nothing for the user's settings", () => {
    expect(continueMode("auto", "plan")).toBe("auto");
    expect(continueMode("", "plan")).toBeUndefined();
  });

  it("is carried from the meadow and the history only where the chip exists", () => {
    const session = { sessionId: "s1", provider: "claude", permissionMode: "plan" };
    expect(carriedSettings(session, [provider])).toEqual({ permissionMode: "plan" });
    expect(carriedSettings(session, [LEGACY_PROVIDER])).toEqual({});
    expect(carriedSettings(undefined, [provider])).toEqual({});
  });
});

describe("the pick shared by the chat, the meadow and the history", () => {
  const session = { sessionId: "s2", provider: "claude", permissionMode: "plan" };

  it("is what they send, until the session runs", () => {
    modePicks.set("s2", "acceptEdits");
    expect(carriedSettings(session, [provider])).toEqual({ permissionMode: "acceptEdits" });
    modePicks.set("s2", "");
    expect(carriedSettings(session, [provider])).toEqual({});
    modePicks.forgetRunning([{ sessionId: "s2", steer: { message: false } }]);
    expect(modePicks.get("s2")).toBe("");
    modePicks.forgetRunning([{ sessionId: "s2", steer: { message: true } }]);
    expect(modePicks.get("s2")).toBeNull();
    expect(carriedSettings(session, [provider])).toEqual({ permissionMode: "plan" });
  });
});

describe("the mode of a running session", () => {
  it("is the answer until the roster says something newer", () => {
    expect(liveMode({ mode: "plan", sentAt: 3 }, 3, "default")).toBe("plan");
    expect(liveMode({ mode: "plan", sentAt: 3 }, 4, "acceptEdits")).toBe("acceptEdits");
    expect(liveMode(null, 0, undefined)).toBeNull();
    // An unconfirmed switch: unknown, not the mode the roster still holds.
    expect(liveMode({ mode: null, sentAt: 3 }, 3, "plan")).toBeNull();
  });
});
