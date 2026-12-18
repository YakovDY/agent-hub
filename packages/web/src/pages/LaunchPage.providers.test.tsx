/**
 * FB-49 P7: the launch form's agent choice, descriptor-driven option fields and the request shape
 * per provider; the choice helpers (default agent, route answer, route failure).
 */
import type { OptionDescriptor, ProjectLaunch } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getProjectLaunch } from "../api/projects.ts";
import { launchSession } from "../api/sessions.ts";
import { OptionField } from "../components/OptionField.tsx";
import { t } from "../i18n/uk.ts";
import { effectiveProviders, LEGACY_PROVIDER } from "../providers/capabilities.ts";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import {
  defaultChoice,
  deriveChoices,
  type LaunchChoice,
  LaunchForm,
  launchRequest,
  ModelPickers,
  showsModelField,
} from "./LaunchPage.tsx";

const [alpha, bare] = effectiveProviders([FULL_INFO, BARE_INFO]) as [
  typeof LEGACY_PROVIDER,
  typeof LEGACY_PROVIDER,
];

const MODE: OptionDescriptor = {
  id: "mode",
  kind: "choice",
  labelCode: "option.mode",
  choices: [
    { value: "a", labelCode: "option.mode.a", helpCode: "option.mode.a.help" },
    { value: "b", labelCode: "option.mode.b" },
  ],
  default: null,
};

const withTexts = {
  ...alpha,
  texts: {
    "option.mode": { en: "Mode", uk: "Режим" },
    "option.mode.a": { en: "Alpha" },
    "option.mode.a.help": { en: "the first" },
    "option.mode.default": { en: "Own", uk: "Власний" },
    "option.mode.default.help": { en: "from settings" },
  },
};

const choice = (provider: typeof alpha, extra: Partial<LaunchChoice> = {}): LaunchChoice => ({
  provider,
  options: [],
  markersMatch: false,
  ...extra,
});

const form = (props: Partial<Parameters<typeof LaunchForm>[0]> = {}) =>
  renderToStaticMarkup(
    <LaunchForm projectName="Shop" busy={false} error={null} onSubmit={() => {}} {...props} />,
  );

describe("agent choice", () => {
  it("shows a segmented Агент choice only for two or more candidates, names in full", () => {
    const two = form({ choices: [choice(alpha), choice(bare)], initialProviderId: "bare" });
    expect(two).toContain(t("launch.agentLabel"));
    expect(two).toContain('role="radiogroup"');
    expect(two).toMatch(/aria-checked="true"[^>]*>Bare</);
    expect(two).toMatch(/aria-checked="false"[^>]*>Alpha</);
    expect(form({ choices: [choice(alpha)] })).not.toContain(t("launch.agentLabel"));
    expect(form()).not.toContain(t("launch.agentLabel"));
  });

  it("starts on the last used, else the first with matching markers, else the first", () => {
    const list = [choice(alpha), choice(bare, { markersMatch: true })];
    expect(defaultChoice(list, "alpha")).toBe("alpha");
    expect(defaultChoice(list, "gone")).toBe("bare");
    expect(defaultChoice(list, null)).toBe("bare");
    expect(defaultChoice([choice(alpha), choice(bare)], null)).toBe("alpha");
    expect(defaultChoice([], null)).toBe("");
  });
});

describe("option fields", () => {
  it("renders each descriptor with the provider's texts and an own-settings default entry", () => {
    const html = form({ choices: [choice(withTexts, { options: [MODE] })] });
    expect(html).toContain("Режим");
    expect(html).toContain("Власний");
    expect(html).toContain("from settings");
    expect(form({ choices: [choice(withTexts)] })).not.toContain("Режим");
  });

  it("falls back to the generic default text and the code when the catalogue has none", () => {
    const html = renderToStaticMarkup(
      <OptionField descriptor={MODE} provider={bare} value="" onChange={() => {}} />,
    );
    expect(html).toContain(t("launch.option.default"));
    expect(html).toContain("option.mode");
  });

  it("starts at the descriptor's own default and offers no extra entry for it", () => {
    const html = renderToStaticMarkup(
      <OptionField
        descriptor={{ ...MODE, default: "b" }}
        provider={withTexts}
        value="b"
        onChange={() => {}}
      />,
    );
    expect(html).toContain("option.mode.b");
    expect(html).not.toContain("Власний");
  });
});

describe("elements of the form per provider", () => {
  it("gives a bare provider no attach control and no model field, a full one both", () => {
    const withAll = form({
      choices: [choice(alpha)],
      commands: { sessionId: "prj", load: () => Promise.reject(new Error("x")) },
      models: () => new Promise(() => {}),
    });
    expect(withAll).toContain("attach-button");
    expect(withAll).toContain('role="combobox"');
    expect(withAll).toContain(t("picker.loading"));
    const none = form({
      choices: [choice(bare)],
      commands: { sessionId: "prj", load: () => Promise.reject(new Error("x")) },
      models: () => new Promise(() => {}),
    });
    expect(none).not.toContain("attach-button");
    expect(none).not.toContain('role="combobox"');
    expect(none).not.toContain(t("picker.loading"));
    expect(none).not.toContain(t("launch.model"));
  });

  it("keeps the free-text model fallback for a form without models only in legacy mode", () => {
    expect(form()).toContain(t("launch.model.fallbackHint"));
    expect(form({ choices: [choice(alpha)] })).not.toContain(t("launch.model.fallbackHint"));
  });
});

describe("a failed model list (FB-84)", () => {
  const values = { model: "", effort: "" as const };

  it("keeps the field with the unavailable text and a retry for a provider with models", () => {
    const html = renderToStaticMarkup(
      <ModelPickers
        state="failed"
        values={values}
        onChange={() => {}}
        unavailable={{ onRetry: () => {}, retrying: false }}
      />,
    );
    expect(html).toContain(t("launch.model"));
    expect(html).toContain("Список моделей недоступний");
    expect(html).toContain("Спробувати ще");
    expect(html).not.toContain("<input");
  });

  it("FB-84: while retrying the button stays mounted (aria-disabled) and the status wrapper is the same", () => {
    const view = (state: "failed" | null) =>
      renderToStaticMarkup(
        <ModelPickers
          state={state}
          values={values}
          onChange={() => {}}
          unavailable={{ onRetry: () => {}, retrying: true }}
        />,
      );
    const loading = view(null);
    expect(loading).toContain("Спробувати ще");
    expect(loading).toContain('aria-disabled="true"');
    expect(loading).toContain('role="status"');
    expect(loading).not.toMatch(/\sdisabled/);
    expect(view("failed")).not.toContain("aria-disabled");
    // A first load (not a retry) still shows the plain loading field.
    const first = renderToStaticMarkup(
      <ModelPickers
        state={null}
        values={values}
        onChange={() => {}}
        unavailable={{ onRetry: () => {}, retrying: false }}
      />,
    );
    expect(first).toContain(t("picker.loading"));
  });

  it("shows the field for a provider with the models capability even when the list failed", () => {
    expect(showsModelField(alpha, true, "failed")).toBe(true);
    expect(showsModelField(alpha, true, null)).toBe(true);
  });

  it("hides it for a provider without the capability, whatever the list state", () => {
    expect(showsModelField(bare, true, "failed")).toBe(false);
    expect(showsModelField(bare, true, null)).toBe(false);
  });

  it("hides it without a loader (nothing to retry) but keeps legacy's free text", () => {
    expect(showsModelField(alpha, false, "failed")).toBe(false);
    expect(showsModelField(LEGACY_PROVIDER, false, "failed")).toBe(true);
  });

  it("launches without a chosen model: no model in the request (the project default)", () => {
    const request = launchRequest(
      "prj",
      { prompt: "go", title: "", options: {}, model: "", effort: "" },
      [],
      alpha,
    );
    expect(request).not.toHaveProperty("model");
    expect(request).not.toHaveProperty("effort");
  });
});

describe("request shape", () => {
  const values = { prompt: "Go", title: "", model: "", effort: "" as const };
  it("legacy: permissionMode and no provider or options", () => {
    const request = launchRequest("prj_A", { ...values, options: { permissions: "plan" } });
    expect(request).toEqual({ projectId: "prj_A", prompt: "Go", permissionMode: "plan" });
    expect(launchRequest("prj_A", { ...values, options: { permissions: "" } })).toEqual({
      projectId: "prj_A",
      prompt: "Go",
    });
  });
  it("a real provider: provider and the non-empty options", () => {
    expect(
      launchRequest("prj_A", { ...values, options: { mode: "a", other: "" } }, [], alpha),
    ).toEqual({ projectId: "prj_A", prompt: "Go", provider: "alpha", options: { mode: "a" } });
  });
});

describe("candidates", () => {
  const route = (providers: ProjectLaunch["providers"]): ProjectLaunch => ({ providers });
  const providers = effectiveProviders([
    FULL_INFO,
    BARE_INFO,
    { ...FULL_INFO, id: "off", state: "off" },
  ]);

  it("takes the available, connected candidates of the route in its order", () => {
    const answer = route([
      { provider: "bare", available: true, markersMatch: true, options: [MODE] },
      { provider: "alpha", available: false, markersMatch: false, options: [] },
      { provider: "off", available: true, markersMatch: false, options: [] },
      { provider: "ghost", available: true, markersMatch: false, options: [] },
    ]);
    const list = deriveChoices(providers, answer);
    expect(list.map((c) => c.provider.id)).toEqual(["bare"]);
    expect(list[0]).toMatchObject({ markersMatch: true, options: [MODE] });
  });

  it("falls back to the connected providers that can launch, without options, when the route failed", () => {
    const list = deriveChoices(providers, "failed");
    expect(list.map((c) => c.provider.id)).toEqual(["alpha"]);
    expect(list[0]).toMatchObject({ options: [], markersMatch: false });
  });

  it("has no candidate when none is available", () => {
    expect(
      deriveChoices(
        providers,
        route([{ provider: "alpha", available: false, markersMatch: false, options: [] }]),
      ),
    ).toEqual([]);
  });
});

describe("requests of the launch route and the launch command", () => {
  afterEach(() => vi.unstubAllGlobals());
  function stub(body: unknown) {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    return calls;
  }

  it("reads GET /projects/:id/launch and parses it with the contract", async () => {
    const answer = {
      providers: [{ provider: "alpha", available: true, markersMatch: false, options: [MODE] }],
    };
    const calls = stub(answer);
    expect(await getProjectLaunch("tok", "prj 1")).toEqual(answer);
    expect(calls[0]?.url).toBe("/api/v1/projects/prj%201/launch");
    stub({ providers: [{ provider: "x" }] });
    await expect(getProjectLaunch("tok", "p")).rejects.toThrow();
  });

  it("sends provider and options only when given", async () => {
    const accepted = {
      commandId: "cmd_x",
      status: "accepted",
      result: { sessionId: "s", session: undefined },
    };
    const calls = stub(accepted);
    await launchSession("tok", { projectId: "p", prompt: "x" }).catch(() => {});
    await launchSession("tok", {
      projectId: "p",
      prompt: "x",
      provider: "alpha",
      options: { mode: "a" },
    }).catch(() => {});
    const [plain, real] = calls.map((c) => c.body as Record<string, unknown>);
    expect(plain).not.toHaveProperty("provider");
    expect(plain).not.toHaveProperty("options");
    expect(real).toMatchObject({ provider: "alpha", options: { mode: "a" } });
  });
});
