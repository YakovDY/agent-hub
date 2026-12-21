# FB-95 plan: sign-in state and folder trust (2026-12-21)

Facts: `spikes/fb95-probe/README.md`. Contract fields are already in `packages/contract` on this branch; this file says who fills and reads them.

## Rules

1. **Kind of the error.** `authentication_failed` → alert `signed_out`; `oauth_org_not_allowed`, `account_on_hold`, `verification_required`, `billing_error`, `cloud_credential_error` → `account_problem`; anything else, null or absent → `turn_error` as today. One pure function in the Claude plugin.
   - Session host: remember the `error` of main-agent assistant messages (`parent_tool_use_id == null`) of the running turn (reset at turn start; note the failing assistant message itself starts the turn), send it as `errorKind` of the `turn ended` frame only when `is_error`.
   - Hooks: `StopFailure` carries `error` (a code). The hook ingress passes it on, whitelisted: a string of at most 64 characters matching `^[a-z_]+$`. `error_details` and `last_assistant_message` stay in the handler.
   - Both reach a hosted session. A generic `turn_error` never replaces a specific alert of the same turn (an old host sends no `errorKind`; the hook may come first). A new turn clears the alert as today.
2. **Recovery.** The words "not signed in" must not outlive the sign-in. When a turn of any Claude session ends well (host: `isError` false; hook: main `Stop`), or the account check goes from signed out to signed in, every other session with an account alert falls back to `turn_error`.
3. **Account state** (plugin, memory only): from the no-turn SDK run's `accountInfo()`: signed out only when `apiProvider === "firstParty"` and `tokenSource === "none"` and `apiKeySource` is absent; every other shape, a missing field or an error is not "signed out". Read by those three fields only, in `usage/source.ts`; e-mail and organisation are never read; nothing is stored or logged but a code. The usage run reports it too. A light check (the same no-turn run without the usage request) shares the code.
   - A turn that failed with `signed_out` marks the account as rejected until a turn ends well (an expired sign-in looks signed in to `accountInfo`).
   - `launch.describe`: known signed in → answer at once and re-check in the background when older than 60 s; unknown or signed out → wait for a check at most 1.5 s (one check at a time, shared; a signed-out answer younger than 3 s is reused). `warningCode: "signed_out"` when signed out or rejected. Never `available: false` for it.
4. **Folder trust, plugin side.** `folderTrust: "trusted"` when (a) `.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`) has `projects[dir].hasTrustDialogAccepted === true` for the root or any folder above it (Windows: compare with `/` and `\`, case-insensitively), or (b) Claude Code already has a transcript of a session of this root (its folder in the transcript root holds a `.jsonl`; use the encoding the code already has). Else `"ask"`, also when the file is missing or unreadable. The file is only read, its content never kept, logged or written.
5. **Folder trust, core side.** Migration `0027-fb95-folder-trust.sql`: `projects.folder_trusted_at INTEGER` null. A project needs the question when the plugin says `ask`, `folder_trusted_at` is null and no session of the project is stored (removed ones count as sessions). `GET .../launch` sets `trustRequired: true` only then (absent otherwise).
   - `sessions.launch`: with `trustFolder: true` the time is stored before the launch starts. Without it, own records first (trusted or has sessions → go on, no extra call); else `launch.describe` of the picked provider; needed → 409 `folder_trust_required`. A failed describe refuses the launch with its own error (never skips the question). Runs before uploads are reserved.
   - Continue, terminal and PhpStorm sessions are never asked.
6. **One push.** Core, generic: a session of an active project gets an account alert → one `t: "account"` push per provider after `pushDelayMs`, if some session of the provider still has such an alert then. Not again until a turn of that provider ends without an account alert (a retry clears and sets the alert again: no second push). At start, a stored account alert counts as already pushed. Random id, no session, project or provider in the payload. The one retry of a failed attempt is as for `attention`.
7. **Web.** Words from the provider's texts, else generic ones.
   - Row (desktop and phone): any non-null alert keeps the dot; an account alert shows its own line with the words and what to do.
   - Chat (desktop and phone): a banner above the composer with the same words and what to do.
   - Launch form: a warning when `warningCode` is set (launch stays enabled); when `trustRequired`, pressing the launch button first shows the question inside the form ("Довіряю, запустити" / "Не зараз"), with the folder's full path and what will run. `folder_trust_required` from the core shows the same question. "Не зараз" keeps the typed text and files.
   - Service worker: `t: "account"` has its own fixed title, opens the session list.

Texts of the Claude plugin (uk): `alert.signed_out` "Claude Code не ввійшов в акаунт", `alert.signed_out.hint` "Запустіть `claude` у терміналі на Mac з хабом і виконайте /login, потім повторіть повідомлення тут.", `alert.account_problem` "Claude Code не може користуватися акаунтом", `alert.account_problem.hint` "Перевірте підписку й оплату в налаштуваннях акаунта Claude; причину названо в останньому повідомленні чату.", `launch.warning.signed_out` "Claude Code не ввійшов в акаунт, тому хід, найімовірніше, завершиться помилкою. Запустіть `claude` у терміналі на Mac з хабом і виконайте /login. Якщо ви вже ввійшли, просто запускайте.", `launch.trust.explain` "Claude Code виконає hooks із налаштувань цього проєкту та запустить сервери з його файла .mcp.json, не питаючи окремо. Довіряйте лише тим текам, вміст яких ви знаєте.". The hub may run on Windows or Linux: say "на комп'ютері з хабом", not "Mac".

## Not to do

Sign-in from the hub; reading or writing credentials; writing `~/.claude.json`; blocking a launch because of the account.

## Tests

- Unit: each rule above, with fakes.
- E2e `e2e/src/signed-out.e2e.test.ts`: a dev core with `CLAUDE_CONFIG_DIR` set to an empty temporary folder, no API key in the environment, real `claude`, no model request: warning and question in `GET .../launch`; launch without `trustFolder` 409; with it accepted; alert `signed_out`; a second launch without `trustFolder` accepted; the fake push service got exactly one `account` push for both sessions; the profile's `.claude.json` has no trust record written by the hub.
