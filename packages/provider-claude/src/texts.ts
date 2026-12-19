/**
 * The Claude plugin's text catalogue (FB-49, AD-114): every Claude-specific display string the
 * web looks up through `providerText` (assistant name, answer-at labels, take-over, steer and
 * settings reasons, chips, launch options, history error, notices). Pure data with a type-only
 * import, so the web's tests can read it without loading the plugin. The web keeps a copy in
 * `packages/web/src/providers/legacy-claude.ts` for a core without `providers`; a web test
 * pins the two together (the legacy notice `agents-poll-failing` is the plugin's `poll_failing`).
 */
import type { TextCatalogue } from "@agent-hub/contract";

export const CLAUDE_TEXTS: TextCatalogue = {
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
  poll_failing: {
    uk: "Опитування сесій не працює",
    en: "Session polling is not working",
  },
  "poll_failing.body": {
    uk: "Ядро не може прочитати `claude agents --json`; стани можуть бути застарілими.",
    en: "The core cannot read `claude agents --json`; states may be out of date.",
  },
  "no-hooks": { uk: "Хуки Claude Code не доходять", en: "Claude Code hooks are not arriving" },
  // A catalogue text is at most 160 characters. The legacy copy in the web keeps the old
  // wording ("no hook for 10 minutes"); the rule here is `hook-gap.ts`.
  "no-hooks.body": {
    uk: "Сесія почала роботу, а хуків від неї ядро не отримало; стани можуть запізнюватися. Перевірте, чи `agent-hub install` налаштував хуки (і для старіших сесій).",
    en: "A session began working but the core got no hook from it; states may lag. Check that `agent-hub install` set the hooks up (also for older sessions).",
  },
};
