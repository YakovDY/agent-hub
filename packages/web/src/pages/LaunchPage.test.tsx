/**
 * Launch form, steer controls and the hub glyph (E02 story 2, criterion 11): the form offers no
 * bypass mode and defaults to the user's settings; the composer and buttons follow `steer`
 * only, a disabled control shows `steer.reason`; a host-held row shows the hub glyph.
 */
import type { Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { OptionField } from "../components/OptionField.tsx";
import { SessionRow, sessionGlyph } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { shortcutText } from "../keyboard.ts";
import { LEGACY_PROVIDER, providerText } from "../providers/capabilities.ts";
import { LEGACY_LAUNCH_OPTIONS } from "../providers/legacy-claude.ts";
import { launchPath, parseLaunchPath } from "../router.ts";
import { SteerControls, steerFailureText, steerReasonText } from "./ConversationPage.tsx";
import {
  LaunchForm,
  LaunchSkeleton,
  launchFailureText,
  launchRequest,
  ModelPickers,
  modelsStateOf,
} from "./LaunchPage.tsx";

const T = "2026-12-01T10:00:00.000Z";

function session(extra: Partial<Session> = {}): Session {
  return {
    sessionId: "11111111-1111-4111-8111-111111111111",
    projectId: "prj_A",
    title: "Launched",
    cwd: "/w/a",
    relativeCwd: "",
    origin: "hub",
    holder: "host",
    state: "idle",
    stateSince: T,
    waitingFor: null,
    activity: { kind: "idle", since: T, tool: null },
    live: true,
    pid: 1,
    backgroundId: null,
    backgroundState: null,
    startedAt: T,
    lastActivityAt: T,
    endReason: null,
    steer: { message: true, interrupt: false, continue: false, stop: true, reason: null },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
    ...extra,
  };
}

const noop = () => Promise.resolve();

function controls(target: Session): string {
  return renderToStaticMarkup(
    <SteerControls session={target} onSend={noop} onInterrupt={noop} onStop={noop} />,
  );
}

/** `disabled` of the button with this accessible name in the markup (FB-75: icon buttons). */
function disabled(html: string, label: string): boolean {
  const match = new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`).exec(html);
  if (!match) throw new Error(`no ${label} button`);
  return match[0].includes("disabled");
}

describe("launch page layout and states (FB-73)", () => {
  it("lists the default and four modes with a line each and never bypass", () => {
    const [permissions] = LEGACY_LAUNCH_OPTIONS;
    expect(permissions?.choices).toHaveLength(4);
    for (const choice of permissions?.choices ?? []) {
      expect(choice.helpCode).toBeDefined();
      expect(choice.value).not.toBe("bypassPermissions");
    }
    const html = renderToStaticMarkup(
      <OptionField
        descriptor={permissions as (typeof LEGACY_LAUNCH_OPTIONS)[number]}
        provider={LEGACY_PROVIDER}
        value="plan"
        onChange={() => {}}
      />,
    );
    expect(html).toContain(providerText(LEGACY_PROVIDER, "option.permissions.plan"));
    expect(html).toContain(providerText(LEGACY_PROVIDER, "option.permissions.plan.help"));
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('role="dialog"');
  });

  it("shows the project head, the prompt box with hints and a primary foot", () => {
    const html = renderToStaticMarkup(
      <LaunchForm
        projectName="Shop"
        projectRoot="/w/shop"
        projectColor="#E5484D"
        busy={false}
        error={null}
        onSubmit={() => {}}
      />,
    );
    expect(html).toContain("--project-color:#E5484D");
    expect(html).toContain("/w/shop");
    expect(html).toContain('class="prompt-box"');
    expect(html).toContain(`placeholder="${t("launch.promptPlaceholder")}"`);
    expect(html).toContain(t("launch.hint", { keys: shortcutText("submit") ?? "" }));
    expect(html).toContain('class="launch-foot"');
    expect(html).toContain(`title="${t("launch.needsInput")}"`);
  });

  it("shows a busy launch with the form inert, and an error block that can take focus", () => {
    const html = renderToStaticMarkup(
      <LaunchForm projectName="Shop" busy={true} error="Bad (x)." onSubmit={() => {}} />,
    );
    expect(html).toContain(t("launch.starting"));
    expect(html).toContain('class="launch-body" disabled=""');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("Bad (x).");
  });

  it("has a skeleton named by the loading text", () => {
    const html = renderToStaticMarkup(<LaunchSkeleton />);
    expect(html).toContain(`aria-label="${t("common.loading")}"`);
  });
});

describe("launch route and form", () => {
  it("parses /projects/:projectId/launch", () => {
    expect(launchPath("prj A")).toBe("/projects/prj%20A/launch");
    expect(parseLaunchPath("/projects/prj%20A/launch")).toBe("prj A");
    expect(parseLaunchPath("/projects/prj_A/history")).toBeNull();
  });

  it("offers prompt, title, permission mode (default from settings, no bypass) and model", () => {
    const html = renderToStaticMarkup(
      <LaunchForm projectName="Shop" busy={false} error={null} onSubmit={() => {}} />,
    );
    expect(html).toContain("<textarea");
    expect(html).toContain(t("launch.title"));
    expect(html).toContain(t("launch.model"));
    // The permission field shows the default mode and its line; the popover is closed.
    expect(html).toContain(providerText(LEGACY_PROVIDER, "option.permissions"));
    expect(html).toContain(providerText(LEGACY_PROVIDER, "option.permissions.default"));
    expect(html).toContain(providerText(LEGACY_PROVIDER, "option.permissions.default.help"));
    expect(html).not.toContain("bypassPermissions");
    expect(html).toMatch(
      new RegExp(
        `<button type="submit" class="btn-primary" disabled=""[^>]*>${t("launch.submit")}</button>`,
      ),
    );
  });

  it("puts the skill autocomplete combobox on the first message when given a source (FB-45)", () => {
    const html = renderToStaticMarkup(
      <LaunchForm
        projectName="Shop"
        busy={false}
        error={null}
        onSubmit={() => {}}
        commands={{ sessionId: "prj_A", load: () => Promise.reject(new Error("x")) }}
      />,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('rows="5"');
    expect(html).not.toContain('role="listbox"');
    const plain = renderToStaticMarkup(
      <LaunchForm projectName="Shop" busy={false} error={null} onSubmit={() => {}} />,
    );
    expect(plain).not.toContain('role="combobox"');
  });

  it("shows the failure with its code", () => {
    const html = renderToStaticMarkup(
      <LaunchForm
        projectName="Shop"
        busy={false}
        error={launchFailureText(
          new ApiError(502, "launch_failed", "x", "cmd_1", { stage: "timeout" }),
        )}
        onSubmit={() => {}}
      />,
    );
    expect(html).toContain("Не вдалося запустити агента (launch_failed: timeout).");
    expect(launchFailureText(new ApiError(502, "launch_failed", "x"))).toBe(
      "Не вдалося запустити агента (launch_failed).",
    );
    expect(launchFailureText(new ApiError(409, "host_limit_reached", "x"))).toContain(
      "(host_limit_reached).",
    );
    expect(launchFailureText(new NetworkError("x"))).toBe(t("errors.networkDown"));
  });

  it("leaves empty optional fields out of the request", () => {
    expect(
      launchRequest("prj_A", {
        prompt: "Go",
        title: " ",
        options: {},
        model: "",
        effort: "",
      }),
    ).toEqual({
      projectId: "prj_A",
      prompt: "Go",
    });
    expect(
      launchRequest("prj_A", {
        prompt: "Go",
        title: " T ",
        options: { permissions: "plan" },
        model: "haiku",
        effort: "",
      }),
    ).toEqual({
      projectId: "prj_A",
      prompt: "Go",
      title: "T",
      permissionMode: "plan",
      model: "haiku",
    });
  });
});

const MODELS = modelsStateOf({
  source: "listing",
  fetchedAt: T,
  defaultEffort: "high",
  models: [
    { value: "alpha", displayName: "Alpha 1", isDefault: true, effortLevels: ["low", "high"] },
    { value: "old", displayName: "Old 0", isDefault: false, effortLevels: [] },
  ],
});

function pickers(model: string, effort: "" | "low" | "high" = "") {
  return renderToStaticMarkup(
    <ModelPickers state={MODELS} values={{ model, effort }} onChange={() => {}} />,
  );
}

describe("model and effort picker on the form (FB-72)", () => {
  it("shows one option field naming the default model and its default effort", () => {
    const html = pickers("");
    expect(html).toContain('class="option-field"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("Alpha 1 · високе");
    expect(html).toContain(t("picker.projectDefault"));
    expect(html).not.toContain("<select");
    // The popover is closed until the field is clicked.
    expect(html).not.toContain('role="dialog"');
  });

  it("names a chosen model and effort in the field", () => {
    expect(pickers("old")).toContain("Old 0");
    expect(pickers("old")).not.toContain("Old 0 ·");
    expect(pickers("alpha", "low")).toContain("Alpha 1 · низьке");
  });

  it("falls back to a free-text model field with a hint when the list cannot load", () => {
    for (const state of [
      "failed" as const,
      modelsStateOf({ source: "none", fetchedAt: null, models: [], defaultEffort: null }),
    ]) {
      const html = renderToStaticMarkup(
        <ModelPickers state={state} values={{ model: "", effort: "" }} onChange={() => {}} />,
      );
      expect(html).toContain(`placeholder="${t("launch.modelPlaceholder")}"`);
      expect(html).toContain(t("launch.model.fallbackHint"));
      expect(html).not.toContain("option-field");
    }
  });

  it("shows a disabled field while the list loads", () => {
    const html = renderToStaticMarkup(
      <ModelPickers state={null} values={{ model: "", effort: "" }} onChange={() => {}} />,
    );
    expect(html).toContain("disabled");
    expect(html).toContain(t("picker.loading"));
  });

  it("sends model and effort only when picked", () => {
    expect(
      launchRequest("prj_A", {
        prompt: "Go",
        title: "",
        options: {},
        model: "alpha",
        effort: "low",
      }),
    ).toEqual({ projectId: "prj_A", prompt: "Go", model: "alpha", effort: "low" });
  });
});

describe("steer controls", () => {
  it("an idle hub session: composer and Stop enabled, no dead Interrupt", () => {
    const html = controls(session());
    expect(html).not.toMatch(/<textarea[^>]*disabled/);
    expect(html).not.toContain(`aria-label="${t("composer.interrupt")}"`);
    expect(disabled(html, t("composer.stop"))).toBe(false);
    expect(html).not.toContain("steer-reason");
  });

  it("a working hub session: Interrupt enabled", () => {
    const html = controls(
      session({
        state: "working",
        steer: { message: true, interrupt: true, continue: false, stop: true, reason: null },
      }),
    );
    expect(disabled(html, t("composer.interrupt"))).toBe(false);
  });

  it.each([
    ["terminal_session", providerText(LEGACY_PROVIDER, "steer_reason.terminal_session")],
    ["background_session", providerText(LEGACY_PROVIDER, "steer_reason.background_session")],
    ["not_live", t("errors.steerReason.not_live")],
    ["host_unreachable", providerText(LEGACY_PROVIDER, "steer_reason.host_unreachable")],
    ["plugin_route_missing", providerText(LEGACY_PROVIDER, "steer_reason.plugin_route_missing")],
  ])("everything disabled shows steer.reason %s", (reason, text) => {
    const html = controls(
      session({
        holder: "none",
        steer: {
          message: false,
          interrupt: false,
          continue: reason === "not_live",
          stop: false,
          reason,
        },
      }),
    );
    // Nothing can be sent: no composer, no Send, no controls that cannot act (story 2.5).
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain(`aria-label="${t("composer.send")}"`);
    expect(html).not.toContain(`aria-label="${t("composer.interrupt")}"`);
    expect(html).not.toContain(`aria-label="${t("composer.stop")}"`);
    expect(html).toContain(text);
    // 2026-12-19: words for the reason are shown without the code (was `(${reason})`).
    expect(html).not.toContain(`(${reason})`);
  });

  it("a plugin session whose route lists send_message gets the composer", () => {
    const html = controls(
      session({
        holder: "plugin",
        origin: "plugin",
        steer: { message: true, interrupt: false, continue: false, stop: false, reason: null },
      }),
    );
    expect(html).toMatch(/<textarea(?![^>]*disabled)/);
    expect(html).toContain(`aria-label="${t("composer.send")}"`);
    // FB-129: nothing to interrupt or stop, so one icon stands for the two buttons.
    expect(html).toContain(`aria-label="${t("composer.noControls")}"`);
    expect(html).not.toContain(`aria-label="${t("composer.interrupt")}"`);
    expect(html).not.toContain(`aria-label="${t("composer.stop")}"`);
  });

  it("an interruptible plugin session without send_message keeps Interrupt and its reason", () => {
    const html = controls(
      session({
        holder: "plugin",
        origin: "plugin",
        steer: {
          message: false,
          interrupt: true,
          continue: false,
          stop: false,
          reason: "plugin_route_missing",
        },
      }),
    );
    expect(html).not.toContain("<textarea");
    expect(disabled(html, t("composer.interrupt"))).toBe(false);
    expect(html).not.toContain(`aria-label="${t("composer.stop")}"`);
    // 2026-12-19: the provider's words show without the code.
    expect(html).not.toContain("(plugin_route_missing)");
  });

  it("explains command failures with the core's code", () => {
    expect(steerFailureText(new ApiError(409, "session_not_working", "x"))).toBe(
      "Сесія не виконує завдання (session_not_working).",
    );
    expect(steerReasonText(null)).toBeNull();
    expect(steerReasonText("future_reason")).toBe(
      "Хаб не може керувати цією сесією (future_reason).",
    );
  });
});

describe("hub glyph", () => {
  it("shows ⌂ for holder host, else the origin's glyph", () => {
    expect(sessionGlyph(session())).toEqual({ glyph: "⌂", label: t("session.heldByHub") });
    expect(sessionGlyph(session({ holder: "none", origin: "cli" })).glyph).toBe("›_");
    const html = renderToStaticMarkup(
      <ul>
        <SessionRow session={session()} color="#123456" now={Date.parse(T)} />
      </ul>,
    );
    expect(html).toContain(`aria-label="${t("session.heldByHub")}"`);
    expect(html).toContain("⌂");
  });
});
