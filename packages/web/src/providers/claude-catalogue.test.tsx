/**
 * FB-49 (AD-114, user bug 2026-12-17): with `providers` in the snapshot the web words Claude's
 * things from the plugin's manifest, not from `legacy-claude.ts`. These tests read the plugin's
 * real catalogue (a pure data module; the web never imports a provider package at runtime) and
 * fail when a code the web looks up is missing from it or when the legacy copy drifts.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { OptionDescriptor, Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CLAUDE_TEXTS } from "../../../provider-claude/src/texts.ts";
import { steerReasonText } from "../command-text.ts";
import { settingsReasonText } from "../components/composer-chip-model.ts";
import { noticeToast } from "../components/HealthBanner.tsx";
import { optionEntries } from "../components/OptionField.tsx";
import { warningText } from "../components/SessionWarning.tsx";
import { TakeOverControl } from "../components/TakeOverControl.tsx";
import { LaunchForm } from "../pages/LaunchPage.tsx";
import { LEGACY_PROVIDER, providerText, type WebProvider } from "./capabilities.ts";
import { LEGACY_CLAUDE, LEGACY_LAUNCH_OPTIONS } from "./legacy-claude.ts";

/** The Claude provider as a core with `providers` sends it: the plugin's catalogue. */
const plugin: WebProvider = { ...LEGACY_CLAUDE, texts: CLAUDE_TEXTS, legacy: false };

/** The legacy notice code and the plugin's for the same notice. */
const RENAMED: Record<string, string> = {
  "agents-poll-failing": "poll_failing",
  "agents-poll-failing.body": "poll_failing.body",
};

/**
 * The plugin words `no-hooks` for its own rule (`hook-gap.ts`: a session turned busy with no hook);
 * the legacy copy keeps the old "no hook for 10 minutes" wording of the web's derived rule.
 * `hooks-off` (FB-107) exists only in the plugin: a core without providers cannot send it.
 */
const PLUGIN_OWN = new Set(["no-hooks", "no-hooks.body", "hooks-off", "hooks-off.body"]);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Every literal code the web passes to `providerText`, and the prefixes of template codes. */
function lookedUp(): { codes: Set<string>; prefixes: Set<string> } {
  const codes = new Set<string>();
  const prefixes = new Set<string>();
  for (const path of sources(join(import.meta.dirname, ".."))) {
    const text = readFileSync(path, "utf8");
    for (const m of text.matchAll(/providerText\(\s*[\w.?]+,\s*"([^"]+)"/g))
      codes.add(m[1] as string);
    for (const m of text.matchAll(/providerText\(\s*[\w.?]+,\s*`([a-z_.]+)\.\$\{/g)) {
      prefixes.add(m[1] as string);
    }
  }
  // `SessionWarning.tsx` looks codes up through a table.
  codes.add("warning.continued_in_hub");
  return { codes, prefixes };
}

describe("the Claude plugin's text catalogue", () => {
  it("is the legacy catalogue verbatim, with the poll notice under the plugin's code", () => {
    const renamed = Object.fromEntries(
      Object.entries(LEGACY_CLAUDE.texts).map(([code, text]) => [RENAMED[code] ?? code, text]),
    );
    const own = Object.fromEntries(Object.entries(CLAUDE_TEXTS).filter(([c]) => PLUGIN_OWN.has(c)));
    expect(Object.keys(own).sort()).toEqual([...PLUGIN_OWN].sort());
    for (const text of Object.values(own)) {
      expect(text.uk?.length ?? 0).toBeLessThanOrEqual(160);
      expect(text.en?.length ?? 0).toBeLessThanOrEqual(160);
    }
    const shared = (all: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(all).filter(([code]) => !PLUGIN_OWN.has(code)));
    expect(shared(CLAUDE_TEXTS)).toEqual(shared(renamed));
  });

  it("has every code the web looks up, and a text under every looked-up prefix", () => {
    const { codes, prefixes } = lookedUp();
    expect(codes.size).toBeGreaterThan(5);
    expect([...codes].filter((code) => !Object.hasOwn(CLAUDE_TEXTS, code))).toEqual([]);
    const keys = Object.keys(CLAUDE_TEXTS);
    // `${notice.code}` and `${descriptor.labelCode}` have no static prefix; options are checked below.
    expect(prefixes).toEqual(
      new Set(["steer_reason", "settings_reason", "answer_at", "take_over.error", "mode_reason"]),
    );
    expect(
      [...prefixes].filter((prefix) => !keys.some((key) => key.startsWith(`${prefix}.`))),
    ).toEqual([]);
  });

  it("words the launch form's permissions picker, not with raw codes", () => {
    const html = renderToStaticMarkup(
      <LaunchForm
        projectName="Shop"
        busy={false}
        error={null}
        onSubmit={() => {}}
        choices={[{ provider: plugin, options: LEGACY_LAUNCH_OPTIONS, markersMatch: false }]}
      />,
    );
    // The closed field shows the label and the own-settings entry; the popover lists the rest.
    expect(html).toContain(providerText(plugin, "option.permissions"));
    expect(html).toContain(providerText(plugin, "option.permissions.default"));
    expect(html).not.toMatch(/option\.permissions/);
    const entries = optionEntries(LEGACY_LAUNCH_OPTIONS[0] as OptionDescriptor, plugin);
    expect(entries.map((entry) => entry.label)).toEqual([
      "Із ваших налаштувань",
      "Питати перед інструментами",
      "Приймати правки",
      "Лише план",
      "Авто",
    ]);
    expect(entries.every((entry) => entry.hint !== "")).toBe(true);
  });

  it("words the other users of providerText as the legacy provider did", () => {
    for (const reason of [
      "terminal_session",
      "background_session",
      "plugin_route_missing",
      "plugin_route_failing",
      "host_unreachable",
    ]) {
      expect(steerReasonText(reason, plugin)).toBe(steerReasonText(reason, LEGACY_PROVIDER));
    }
    for (const reason of ["plugin_no_set_model", "plugin_no_effort", "terminal_session"]) {
      expect(settingsReasonText(reason, plugin)).toBe(settingsReasonText(reason, LEGACY_PROVIDER));
    }
    expect(warningText("continued_in_hub", plugin)).toBe(
      warningText("continued_in_hub", LEGACY_PROVIDER),
    );
    const notice = noticeToast(plugin, { code: "poll_failing", tone: "error" });
    expect(notice.title).toBe(providerText(LEGACY_PROVIDER, "agents-poll-failing"));
    expect(notice.body).toBeDefined();
    const session = { steer: { takeOver: true } } as Pick<Session, "steer">;
    const open = (provider: WebProvider) =>
      renderToStaticMarkup(
        <TakeOverControl
          session={session}
          provider={provider}
          onTakeOver={() => new Promise(() => {})}
          initialOpen
        />,
      );
    expect(open(plugin)).toBe(open(LEGACY_PROVIDER));
  });
});
