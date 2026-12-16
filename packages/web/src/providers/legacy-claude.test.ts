import { OptionDescriptor, ProviderInfo } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { providerText } from "./capabilities.ts";
import {
  hooksSilent,
  LEGACY_CLAUDE,
  LEGACY_LAUNCH_OPTIONS,
  legacyLaunchBody,
  legacyNotices,
  NO_HOOK_MS,
} from "./legacy-claude.ts";

/** The Ukrainian strings as they stood in `i18n/uk.ts` before they moved into the catalogue. */
const OLD_UK: Record<string, string> = {
  "assistant.name": "Claude",
  "rename.restore": "Повернути назву Claude",
  "answer_at.host": "у хості агента",
  "answer_at.phpstorm": "у PhpStorm",
  "answer_at.terminal": "у терміналі",
  "answer_at.background": "у фоновій сесії",
  "refuse.asleep_elsewhere": "Відкрийте сесію в PhpStorm",
  "warning.continued_in_hub": "Не продовжуйте цю сесію в PhpStorm, поки її тримає хаб.",
  "take_over.form": "Передати сесію з PhpStorm у хаб",
  "take_over.explain":
    "PhpStorm віддасть цю сесію хабу, і далі її тримає хаб. Перший хід піде з вашого повідомлення.",
  "take_over.progress": "Передаю сесію з PhpStorm…",
  "take_over.error.turn_running": "У PhpStorm зараз іде хід; дочекайтеся його кінця",
  "take_over.error.release_not_offered":
    "Плагін IDE не пропонує передачі цієї сесії (потрібен Swttch 0.39.x з дією release)",
  "take_over.error.release": "Плагін IDE не передав сесію; вона залишилась у PhpStorm",
  "take_over.error.exit": "Процес плагіна не завершився вчасно; сесія залишилась у PhpStorm",
  "settings_reason.plugin_no_set_model": "Модель цієї сесії змінюють у PhpStorm",
  "settings_reason.terminal_session": "Модель цієї сесії змінюють у терміналі",
  "chip.model_only_foot": "Модель змінюється одразу; зусилля — лише в PhpStorm.",
  "chip.effort_elsewhere": "Зусилля цієї сесії змінюється лише в PhpStorm",
  "setting.from_elsewhere": "поза хабом (у PhpStorm або терміналі)",
  "option.permissions": "Дозволи",
  "option.permissions.default": "Із ваших налаштувань",
  "option.permissions.default.help": "як у Claude Code для цього проєкту",
  "option.permissions.ask": "Питати перед інструментами",
  "option.permissions.ask.help": "агент питає дозволу на кожну дію",
  "option.permissions.accept_edits": "Приймати правки",
  "option.permissions.accept_edits.help": "правки файлів без питань, решта з питаннями",
  "option.permissions.plan": "Лише план",
  "option.permissions.plan.help": "агент лише планує, нічого не змінює",
  "option.permissions.auto": "Авто",
  "option.permissions.auto.help": "Claude Code сам вирішує, що безпечно",
  "error.history_unavailable":
    "Зараз не вдалося прочитати список сесій Claude Code. Спробуйте ще раз",
  "steer_reason.terminal_session": "Ця сесія працює в терміналі; хаб не може в неї друкувати",
  "steer_reason.background_session": "Це фонова сесія; хаб не може в неї друкувати",
  "steer_reason.plugin_route_missing": "Плагін IDE не пропонує повідомлень для цієї сесії",
  "steer_reason.plugin_route_failing": "Канал керування плагіна IDE не відповідає",
  "steer_reason.host_unreachable": "Хаб не може зв’язатися з хостом цієї сесії",
  "agents-poll-failing": "Опитування сесій не працює",
  "no-hooks": "Хуків немає вже 10 хвилин",
  "agents-poll-failing.body":
    "Ядро не може прочитати `claude agents --json`; стани можуть бути застарілими.",
};

describe("LEGACY_CLAUDE", () => {
  it("is a valid contract ProviderInfo and its options are valid descriptors", () => {
    expect(ProviderInfo.safeParse(LEGACY_CLAUDE).success).toBe(true);
    for (const option of LEGACY_LAUNCH_OPTIONS) {
      expect(OptionDescriptor.safeParse(option).success).toBe(true);
    }
  });

  it("keeps every moved Ukrainian string byte-identical", () => {
    for (const [code, old] of Object.entries(OLD_UK)) {
      expect(LEGACY_CLAUDE.texts[code]?.uk, code).toBe(old);
    }
  });

  it("has an English text for every Ukrainian one", () => {
    for (const [code, entry] of Object.entries(LEGACY_CLAUDE.texts)) {
      expect(entry.en.length, code).toBeGreaterThan(0);
    }
  });

  it("gives the no-hooks body in one word fewer than the old banner (a text is at most 160 characters)", () => {
    expect(providerText(LEGACY_CLAUDE, "no-hooks.body")).toContain("`agent-hub install`");
    expect(providerText(LEGACY_CLAUDE, "no-hooks.body")?.length).toBeLessThanOrEqual(160);
  });

  it("has a label, a help line and a distinct code for every permissions entry", () => {
    const [permissions] = LEGACY_LAUNCH_OPTIONS;
    const codes = new Set<string>();
    for (const choice of permissions?.choices ?? []) {
      expect(providerText(LEGACY_CLAUDE, choice.labelCode)).not.toBeNull();
      expect(providerText(LEGACY_CLAUDE, choice.helpCode ?? "")).not.toBeNull();
      codes.add(choice.labelCode);
    }
    codes.add(`${permissions?.labelCode}.default`);
    expect(codes.size).toBe(5);
    expect(permissions?.default).toBeNull();
  });

  it("does not claim usage or context (later stories)", () => {
    expect(LEGACY_CLAUDE.capabilities.usage).toBeUndefined();
    expect(LEGACY_CLAUDE.capabilities.context).toBeUndefined();
  });
});

describe("legacyLaunchBody", () => {
  it("maps options.permissions to permissionMode and drops an empty value", () => {
    expect(legacyLaunchBody({ permissions: "plan" })).toEqual({ permissionMode: "plan" });
    expect(legacyLaunchBody({ permissions: "" })).toEqual({});
    expect(legacyLaunchBody({})).toEqual({});
  });
});

describe("legacyNotices", () => {
  const T = "2026-12-01T10:00:00.000Z";
  const NOW = Date.parse(T);
  const health = {
    agentsPoll: "ok" as const,
    swttch: "absent" as const,
    history: "ok" as const,
    lastPollAt: null,
    lastHookAt: null,
  };
  const live = [{ live: true }] as never;
  it("derives the poll notice and the no-hooks notice from the v1 health", () => {
    expect(legacyNotices(health, [], T, NOW)).toEqual([]);
    expect(legacyNotices({ ...health, agentsPoll: "failing" }, [], T, NOW)).toEqual([
      { code: "agents-poll-failing", tone: "error" },
    ]);
    expect(legacyNotices(health, live, T, NOW + NO_HOOK_MS + 1)).toEqual([
      { code: "no-hooks", tone: "warn" },
    ]);
    expect(hooksSilent(health, live, null, NOW + 60 * 60_000)).toBe(false);
  });
});
