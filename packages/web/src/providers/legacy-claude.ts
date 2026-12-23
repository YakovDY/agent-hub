// Data file (FB-49 P7): the Claude Code provider the web synthesises when the core's snapshot has no
// `providers` (every core before P2/P4). Its capabilities are what Claude has today and its text
// catalogue holds the strings that used to live in `i18n/uk.ts` (Ukrainian verbatim, with an English
// translation). The Claude plugin's manifest carries the same catalogue
// (`packages/provider-claude/src/texts.ts`, where `agents-poll-failing` is `poll_failing`); this copy
// stays because the web never imports a provider package at runtime, and
// `claude-catalogue.test.tsx` keeps the two equal. P6 deletes this file.
// It is exempt from `i18n/no-literal-ui.test.ts` as data, not component UI text.
import type {
  Health,
  OptionDescriptor,
  PermissionMode,
  ProviderInfo,
  ProviderNotice,
  Session,
} from "@agent-hub/contract";

/** The legacy provider's id (the only place the web names it). */
export const LEGACY_PROVIDER_ID = "claude";

export const LEGACY_CLAUDE: ProviderInfo = {
  id: LEGACY_PROVIDER_ID,
  name: "Claude Code",
  version: "",
  state: "on",
  capabilities: {
    sessions: true,
    subagents: { watchdog: { signs: ["event", "output", "cpu"] } },
    conversation: { outline: true, subagentTraces: true, live: true },
    history: true,
    launch: true,
    continue: true,
    message: true,
    interrupt: true,
    stop: true,
    takeOver: true,
    attention: { permission: true, question: true },
    commands: true,
    models: { effort: true, switchRunning: true },
    uploads: { images: true, files: true },
    artifacts: true,
    activity: { toolErrors: true, background: true },
    diagnose: true,
  },
  texts: {
    "assistant.name": { uk: "Claude", en: "Claude" },
    "rename.restore": { uk: "Повернути назву Claude", en: "Restore the Claude title" },
    "answer_at.host": { uk: "у хості агента", en: "in the agent host" },
    "answer_at.phpstorm": { uk: "у PhpStorm", en: "in PhpStorm" },
    "answer_at.terminal": { uk: "у терміналі", en: "in the terminal" },
    "answer_at.background": { uk: "у фоновій сесії", en: "in the background session" },
    "refuse.asleep_elsewhere": {
      uk: "Відкрийте сесію в PhpStorm",
      en: "Open the session in PhpStorm",
    },
    "warning.continued_in_hub": {
      uk: "Не продовжуйте цю сесію в PhpStorm, поки її тримає хаб.",
      en: "Do not continue this session in PhpStorm while the hub holds it.",
    },
    "alert.signed_out": {
      uk: "Claude Code не ввійшов в акаунт",
      en: "Claude Code is not signed in",
    },
    "alert.signed_out.hint": {
      uk: "Запустіть claude у терміналі на комп’ютері з хабом і виконайте /login, потім повторіть повідомлення тут.",
      en: "Run claude in a terminal on the computer with the hub, run /login, then repeat the message here.",
    },
    "alert.account_problem": {
      uk: "Claude Code не може користуватися акаунтом",
      en: "Claude Code cannot use the account",
    },
    "alert.account_problem.hint": {
      uk: "Перевірте підписку й оплату в налаштуваннях акаунта Claude; причину названо в останньому повідомленні чату.",
      en: "Check the subscription and billing in your Claude account settings; the last chat message names the reason.",
    },
    "launch.warning.signed_out": {
      uk: "Claude Code не ввійшов в акаунт, тож хід, імовірно, завершиться помилкою. Запустіть claude і виконайте /login на комп’ютері з хабом. Уже ввійшли? Запускайте.",
      en: "Claude Code is not signed in, so the turn will most likely fail. Run claude and then /login on the computer with the hub. Already signed in? Just launch.",
    },
    "launch.trust.explain": {
      uk: "Claude Code виконає hooks проєкту та запустить сервери з його .mcp.json без окремого запиту. Довіряйте лише тим текам, вміст яких знаєте.",
      en: "Claude Code will run the project's hooks and start the servers from its .mcp.json without asking again. Trust only folders whose contents you know.",
    },
    "take_over.form": {
      uk: "Передати сесію з PhpStorm у хаб",
      en: "Hand the session from PhpStorm to the hub",
    },
    "take_over.explain": {
      uk: "PhpStorm віддасть цю сесію хабу, і далі її тримає хаб. Перший хід піде з вашого повідомлення.",
      en: "PhpStorm hands this session to the hub, which holds it from then on. The first turn is your message.",
    },
    "take_over.progress": {
      uk: "Передаю сесію з PhpStorm…",
      en: "Handing the session over from PhpStorm…",
    },
    "take_over.error.turn_running": {
      uk: "У PhpStorm зараз іде хід; дочекайтеся його кінця",
      en: "A turn is running in PhpStorm; wait for it to end",
    },
    "take_over.error.release_not_offered": {
      uk: "Плагін IDE не пропонує передачі цієї сесії (потрібен Swttch 0.39.x з дією release)",
      en: "The IDE plugin does not offer to hand this session over (needs Swttch 0.39.x with the release action)",
    },
    "take_over.error.release": {
      uk: "Плагін IDE не передав сесію; вона залишилась у PhpStorm",
      en: "The IDE plugin did not hand the session over; it stayed in PhpStorm",
    },
    "take_over.error.exit": {
      uk: "Процес плагіна не завершився вчасно; сесія залишилась у PhpStorm",
      en: "The plugin process did not exit in time; the session stayed in PhpStorm",
    },
    "settings_reason.plugin_no_set_model": {
      uk: "Модель цієї сесії змінюють у PhpStorm",
      en: "This session's model is changed in PhpStorm",
    },
    "settings_reason.terminal_session": {
      uk: "Модель цієї сесії змінюють у терміналі",
      en: "This session's model is changed in the terminal",
    },
    "chip.model_only_foot": {
      uk: "Модель змінюється одразу; зусилля — лише в PhpStorm.",
      en: "The model changes at once; effort only in PhpStorm.",
    },
    "chip.effort_elsewhere": {
      uk: "Зусилля цієї сесії змінюється лише в PhpStorm",
      en: "This session's effort is changed only in PhpStorm",
    },
    "mode_reason.terminal_session": {
      uk: "Режим цієї сесії змінюють у терміналі (Shift+Tab)",
      en: "This session's mode is changed in the terminal (Shift+Tab)",
    },
    "mode_reason.background_session": {
      uk: "Це фонова сесія; її режим хаб не змінює",
      en: "This is a background session; the hub does not change its mode",
    },
    "mode_reason.plugin_no_set_permission_mode": {
      uk: "Режим цієї сесії змінюють у PhpStorm",
      en: "This session's mode is changed in PhpStorm",
    },
    "mode_reason.plugin_route_failing": {
      uk: "Канал керування плагіна IDE не відповідає",
      en: "The IDE plugin's control channel does not answer",
    },
    "mode_reason.host_unreachable": {
      uk: "Хаб не може зв’язатися з хостом цієї сесії",
      en: "The hub cannot reach this session's host",
    },
    "permission_mode.default": { uk: "Питати", en: "Ask" },
    "permission_mode.accept_edits": { uk: "Приймати правки", en: "Accept edits" },
    "permission_mode.plan": { uk: "Лише план", en: "Plan only" },
    "permission_mode.auto": { uk: "Авто", en: "Auto" },
    "permission_mode.dont_ask": { uk: "Не питати", en: "Don't ask" },
    "permission_mode.bypass_permissions": { uk: "Без запитів", en: "No prompts" },
    "setting.from_elsewhere": {
      uk: "поза хабом (у PhpStorm або терміналі)",
      en: "outside the hub (in PhpStorm or the terminal)",
    },
    "option.permissions": { uk: "Дозволи", en: "Permissions" },
    "option.permissions.default": { uk: "Із ваших налаштувань", en: "From your settings" },
    "option.permissions.default.help": {
      uk: "як у Claude Code для цього проєкту",
      en: "as in Claude Code for this project",
    },
    // The choice `default` cannot share the code `option.permissions.default` with the null
    // entry above (`<labelCode>.default`), so it is `.ask`.
    "option.permissions.ask": { uk: "Питати перед інструментами", en: "Ask before tools" },
    "option.permissions.ask.help": {
      uk: "агент питає дозволу на кожну дію",
      en: "the agent asks before every action",
    },
    "option.permissions.accept_edits": { uk: "Приймати правки", en: "Accept edits" },
    "option.permissions.accept_edits.help": {
      uk: "правки файлів без питань, решта з питаннями",
      en: "file edits without asking, the rest asks",
    },
    "option.permissions.plan": { uk: "Лише план", en: "Plan only" },
    "option.permissions.plan.help": {
      uk: "агент лише планує, нічого не змінює",
      en: "the agent only plans and changes nothing",
    },
    "option.permissions.auto": { uk: "Авто", en: "Auto" },
    "option.permissions.auto.help": {
      uk: "Claude Code сам вирішує, що безпечно",
      en: "Claude Code decides what is safe",
    },
    "error.history_unavailable": {
      uk: "Зараз не вдалося прочитати список сесій Claude Code. Спробуйте ще раз",
      en: "The Claude Code session list could not be read right now. Try again",
    },
    "steer_reason.terminal_session": {
      uk: "Ця сесія працює в терміналі; хаб не може в неї друкувати",
      en: "This session runs in a terminal; the hub cannot type into it",
    },
    "steer_reason.background_session": {
      uk: "Це фонова сесія; хаб не може в неї друкувати",
      en: "This is a background session; the hub cannot type into it",
    },
    "steer_reason.plugin_route_missing": {
      uk: "Плагін IDE не пропонує повідомлень для цієї сесії",
      en: "The IDE plugin offers no messages for this session",
    },
    "steer_reason.plugin_route_failing": {
      uk: "Канал керування плагіна IDE не відповідає",
      en: "The IDE plugin's control channel does not answer",
    },
    "steer_reason.host_unreachable": {
      uk: "Хаб не може зв’язатися з хостом цієї сесії",
      en: "The hub cannot reach this session's host",
    },
    "agents-poll-failing": {
      uk: "Опитування сесій не працює",
      en: "Session polling is not working",
    },
    "agents-poll-failing.body": {
      uk: "Ядро не може прочитати `claude agents --json`; стани можуть бути застарілими.",
      en: "The core cannot read `claude agents --json`; states may be out of date.",
    },
    "no-hooks": { uk: "Хуків немає вже 10 хвилин", en: "No hooks for 10 minutes" },
    // One word shorter than the old banner ("жодного хука" -> "хуків"): a catalogue text is
    // at most 160 characters.
    "no-hooks.body": {
      uk: "Сесії активні, але ядро не отримало хуків; стани беруться лише з опитування й можуть запізнюватися. Перевірте, чи команда `agent-hub install` налаштувала хуки.",
      en: "Sessions are active but the core got no hooks; states come from polling only and may lag. Check that `agent-hub install` set the hooks up.",
    },
  },
  notices: [],
};

/** The legacy permissions option (`launch.permissions` descriptor), today's picker. */
export const LEGACY_LAUNCH_OPTIONS: OptionDescriptor[] = [
  {
    id: "permissions",
    kind: "choice",
    labelCode: "option.permissions",
    choices: [
      {
        value: "default",
        labelCode: "option.permissions.ask",
        helpCode: "option.permissions.ask.help",
      },
      {
        value: "acceptEdits",
        labelCode: "option.permissions.accept_edits",
        helpCode: "option.permissions.accept_edits.help",
      },
      {
        value: "plan",
        labelCode: "option.permissions.plan",
        helpCode: "option.permissions.plan.help",
      },
      {
        value: "auto",
        labelCode: "option.permissions.auto",
        helpCode: "option.permissions.auto.help",
      },
    ],
    default: null,
  },
];

/** No hook for this long while sessions are live means the hooks are probably not installed. */
export const NO_HOOK_MS = 10 * 60_000;

/**
 * True when sessions are live but the core has received no hook for `NO_HOOK_MS`, counted
 * from the later of the last hook and the core's start. It only compares times the core sent.
 */
export function hooksSilent(
  health: Health,
  sessions: readonly Session[],
  coreStartedAt: string | null,
  now: number,
): boolean {
  if (!sessions.some((session) => session.live)) return false;
  const times = [health.lastHookAt, coreStartedAt]
    .map((value) => (value === null ? Number.NaN : Date.parse(value)))
    .filter((value) => Number.isFinite(value));
  if (times.length === 0) return false;
  return now - Math.max(...times) > NO_HOOK_MS;
}

/** The notices of the legacy Claude provider, derived from the v1 `Health` as the banner did. */
export function legacyNotices(
  health: Health,
  sessions: readonly Session[],
  coreStartedAt: string | null,
  now: number,
): ProviderNotice[] {
  const notices: ProviderNotice[] = [];
  if (health.agentsPoll === "failing") notices.push({ code: "agents-poll-failing", tone: "error" });
  if (hooksSilent(health, sessions, coreStartedAt, now)) {
    notices.push({ code: "no-hooks", tone: "warn" });
  }
  return notices;
}

/**
 * The `sessions.launch` / `sessions.continue` body fields for the legacy provider: `options.permissions`
 * becomes `permissionMode`; `provider` and `options` are never sent.
 */
export function legacyLaunchBody(options: Readonly<Record<string, string>>): {
  permissionMode?: PermissionMode;
} {
  const mode = options.permissions;
  return mode === undefined || mode === "" ? {} : { permissionMode: mode as PermissionMode };
}
