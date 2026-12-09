# Decisions

Newest first. Each entry: date, decision, reason. Supersede an entry by adding a new one that names it; do not edit history.

## 2026-12-09 — FB-27: hooks override a stale poll `input needed` wait

- **Decision:** a poll's `waiting` / `input needed` is the CLI's idle prompt, not a question, when the session's last main-agent hook (no `agent_id`) is `Stop` or `StopFailure`. The roster then keeps the session `idle` (poll row P5′ maps the wait to `idle`), the attention domain opens no poll-only question, and an already-open poll-only question resolves `gone` (`reconcile`) at the next poll. Any later main-agent `UserPromptSubmit`, `PreToolUse`, `PostToolUse(Failure)` or `PermissionRequest` ends the override, so a genuine `AskUserQuestion` (its `PreToolUse`) still opens or keeps `question`.
- **Scope kept narrow:** a session with no hook seen (flag unset) and a host-held session keep today's rule; `permission_prompt` waits are untouched. A lone `PostToolUse` does not count as turn end (the existing API test opens a poll-only question after one), unlike the first FB-27 draft.
- **Why:** a Swttch session on Claude Code 2.1.337 left its status file at `waiting` / `input needed` after every turn, producing empty `source: poll` questions seconds after `Stop`. Memory-only flag `ClaudeEntry.hookIdle`, read by the roster and the attention domain.

## 2026-12-09 — Claude Code 2.1.339 supported

Maintenance story, same procedure as 2.1.337.

- **2.1.339 added to `supported-versions.json`** after recording `packages/core/fixtures/claude-2.1.339/`: `agents-json.json`, `hooks.json`, `list-sessions.json`, `conversation/session.json` (`e2e/src/record-fixtures.ts`, `ANTHROPIC_MODEL=haiku`), `can-use-tool.json` (`AGENT_HUB_RECORD=1 npm run e2e`, all 54 gate steps passed on 2.1.339) and `subagent-meta.json` (key names of the 2.1.339 sandbox subagents' `meta.json`, values redacted). `doctor --fixture` on it has no fail (the recorder provokes no subagent, so `hooks.fields` warns `SubagentStart`/`SubagentStop` not observed, as for 2.1.337). `packages/cli/test/doctor.test.ts` expectations list 2.1.339.
- **Drift against 2.1.337, none breaking:** `agents --json` row keys, hook payload keys per event, `listSessions` item keys, SDK conversation message and block keys and `can_use_tool` key sets are unchanged. Background subagent `meta.json` shows no `stoppedByUser` here only because no subagent was stopped in these runs; `finished` and `launchedWithDefaults` are state-dependent keys already known from 2.1.337.
- **New SDK system message `commands_changed`** (keys `commands, session_id, subtype, type, uuid, written_at`), stream-only: it is absent from the recorded transcript, and the session host acts only on `init` and `result`, so the hub is unaffected. The e2e "core down: no hook notice" check (`e2e/src/run.ts` E01 step 10 and `hooks.e2e.test.ts`) matched it because its `commands` list contains the `/hooks` command; `commands_changed` is now in that check's quiet set. It carries the session's command list, a candidate source for FB-24 skill autocomplete.

## 2026-12-08 — The hub's tailnet HTTPS port moves from 443 to 47843

- **Decision (user):** Tailscale Serve no longer uses port 443, because DDEV environments use 443 by default and there are many of them, while the hub's Serve is set up once. The hub is served at `https://<name>.<tailnet>.ts.net:47843` (`tailscale serve --bg --https=47843 http://127.0.0.1:47800`; the 443 handler is off). 47843 was chosen by the orchestrator next to the hub's own ports 47800/47801 and away from common dev ports.
- **What follows:** `remoteOrigin` carries the port; the core needed no change (its remote host set uses `URL.host`, so `Host: <name>:47843` matches). Web origins include the port, so every remote device is new to the hub: the phone app is reinstalled from the new address and paired again, push is turned on again, and the Windows PC pairs again; the old remote devices are revoked. `agent-hub doctor` and the `remote` setup text learn the port from `remoteOrigin` (default 443 when it has none).
- Amends E06 AD-71/AD-72 (origin examples on 443) and `spikes/e06-probe/README.md` U1/U6, which describe the 443 setup as checked on 2026-12-06.

## 2026-12-07 — E05 answers, story 1 approved, UI feedback FB-20…FB-23

The user's answers to the E05 open questions (supersede the recommendations in "E05 Meadow view planned"):

- **OQ-E05-1 phone meadow:** desktop only now (AD-96 stands); a phone design is to be found later.
- **OQ-E05-3 "stuck" for a main agent:** no. Agents hit errors often, Bash above all, so a main slime never turns `stuck` for an idle session with `alert: turn_error`; that session is plain `idle`. A tool error plays a short, unemphasised error animation that goes through the normal smoothing (not urgent), then the slime moves on to the next action's animation, idle if it stays idle. `stuck` stays for subagents the watchdog flags silent.
- **Idle variety:** while an agent stays idle its picked idle variants alternate at a random 2–4 minute interval.
- **OQ-E05-4 status prompt text:** the user proposed "Який твій статус та твоїх субагентів? Чи всі зараз працюють? Чи є застряглі?" and allowed a better one. Adopted (orchestrator): "Перевірка статусу з хабу: який твій статус і статус твоїх субагентів? Чи всі зараз працюють? Чи є застряглі? Відповідай коротко." The prefix tells the agent the question comes from the hub, not a new task from the user; "answer briefly" keeps the turn short. The text is one constant, so the user can change it in one place.
- **OQ-E05-5 waking an asleep agent:** selecting a slime, on the meadow or by opening its conversation in the sidebar, shows it awake (idle, waiting); 10–30 s (random) after its conversation closes it falls asleep again. This is presentation only: no prompt is sent by selecting. A prompt is sent only by the shake and slam gestures under the approved status prompt rules.
- **Animation picks, round 2:** appear 2 and 3 (variant 2 gets a cloud that fades in and drops the slime; a reworked variant 1, the slime gathering from a puddle at ground level, goes to a round-3 sample), lift and carry all three, silent subagent 3 (`docs/backlog.md` FB-14).
- **E05 story 1 plan approved** with its split into S1a "The meadow on the main screen" and S1b "Status animations without flicker"; checkpoint item 1 is answered "no" (above), so the status map has no `stuck` rule for main slimes.
- **Acceptance:** the user accepted FB-1, FB-4/FB-6, FB-5, FB-7 (both stories), FB-15, FB-18 and every E01–E04 and E06 story; the ticket tree marks them done. Swttch 0.39.4 is added to `supported-versions.json` after the user's FB-7 checks passed on it.
- **FB-21 line breaks:** in the conversation a single newline renders as a line break (user and assistant messages, like GitHub comments); artifact Markdown keeps CommonMark soft breaks.
- **FB-20, FB-22, FB-23:** designed by the BMad UX designer (`_bmad-output/initiative-agent-hub-mvp/ux-fb-20-22-23.md`) and built as one UI compaction story. The user accepted "Запустити" as the project's primary action and rejecting with a message behind "Пояснити…"; session-scope approval stays a separate button labelled "Дозволити (All)" (the user's wording; with several suggestions it carries a caret for the others), not a menu behind "Дозволити".

## 2026-12-06 — FB-18: inactive projects

- **`Project.active`** (stored column, migration `0015-fb18-inactive.sql`, default active) and the command **`projects.setActive {projectId, active}`**; the switch is announced by the existing `project.updated` event (clients already upsert the full project on it), and a switch to the current value is a no-op without an event. API v1 grows additively.
- **Recording is unchanged** (sessions, hooks, attention, metrics); only notifications and counts change. Push stays project-blind: the core turns the project flag into a boolean `quiet` per open request before the sender sees it; a request opened quiet is never scheduled, and one that turns quiet during the delay is not sent, so reactivation never pushes it later.
- **Counts exclude inactive projects**: the Dock badge/title, "Attention (n)" and the phone tab count are notification surfaces (AD-57) and count active projects only; desktop notifications skip inactive projects. The inactive section carries its own "n waiting" count, and its requests stay answerable in the hub (desktop and `/m/`). The phone has no switch.

## 2026-12-06 — The meadow is the hub's main screen; the sidebar holds everything else

Corrects FB-14's "own window": the meadow (E05) is the main screen of the hub's window, with the sidebar on its left listing projects and their working agents. Selecting a slime (on the meadow or in the sidebar) gives it a golden glow and opens that agent's or subagent's conversation in the sidebar, over the list; closing it brings the list back and clears the glow. Settings and metrics open in the sidebar too. Details in `docs/backlog.md`, FB-14.

## 2026-12-06 — Plugin answers on by default

Story 3.6's manual acceptance passed item 6 (a real `answer_tool` call through the PhpStorm plugin route after a hold was released), so `pluginAnswerFallback` now defaults to `true`, as decided for 3.4 D1 (b). Setting it to `false` in `~/.agent-hub/config.json` turns it off.

## 2026-12-06 — FB-7: the session host becomes a Swttch holder; "Continue in hub" uses `release`

Approved by the user. The hub's session host writes its entry into `~/.claude-code-gui/cli-registry/` while it holds a session (removed on every exit path) and serves Swttch's control route on 127.0.0.1, so PhpStorm forwards typed messages to the hub's host instead of starting a second writer, and its "Take over" hands the session over at a turn boundary. "Continue in hub" for a plugin-held session uses the plugin route's `release`, then `sessions.continue`; this reverses AD-42's "`release` is not used in the MVP". The manual PhpStorm check of `spikes/fb7-probe` could not run (the shim failed on a missing `/tmp/fb7-sandbox`, fixed 2026-12-06), so the story repeats it as its first acceptance step. Design: `spikes/fb7-probe/README.md`, sections 4–5.

## 2026-12-06 — FB-7 holder built: registry entry, pin, own-entry skip, `released`

Implementation choices of the FB-7 story "the session host announces itself to Swttch" (plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-7-session-host-swttch-holder.md`):

- `owner.argv1` of the host's entry is `agent-hub-host <first 8 of sessionId>`, the host's `process.title`, because on macOS setting the title rewrites `ps` args and Swttch's liveness check needs `basename(argv1)` in the owner's args. The host checks both `ps` conditions before it writes and skips with a reason code otherwise.
- Gate, decided at spawn only: config `swttch.holder` (default true) and `swttch.enabled`, the registry dir exists (never created), and a pin: the last observed Swttch backend is on the 0.39.x series and lists every action Swttch 0.39 lists (`SWTTCH_PINNED_ACTIONS`); the last pin is persisted in meta `swttch_holder_pin` and the newest backend seen wins (a newer Swttch turns it off).
- The core ignores entries whose `owner.argv1` starts with `agent-hub-host ` (no signal, backend, health, capabilities call), so `health.swttch`, `meta.swttch_capabilities` and doctor stay about PhpStorm. A registry with only hosts' entries is `absent`.
- A Swttch `release` ends the host as a normal HL4 with the new exit reason `released`; the reply goes out after the CLI stopped and `exiting` was sent. After the take-over the session is a normal plugin-held session: the core now lets the registry hold a `hub`-origin session once no host holds it (until now `background` and `hub` sessions were never plugin-held, 2026-12-01 entry), so it shows holder `plugin`, origin still `hub`, steered through the plugin route, with no `second_writer` warning. `background` sessions are still never plugin-held.
- Not served (400 `Unknown action`): `answer_tool`, `set_model`, `set_permission_mode`, `rename`, `start_session`.

## 2026-12-07 — FB-7 part 2 built: "Continue in hub" through Swttch `release`

Plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-7-continue-in-hub.md`. Implements the 2026-12-06 decision above.

- **Option, not a new command.** `sessions.continue` gains `takeOver: true` (optional, additive). For an idle plugin-held session on a pinned Swttch the core calls the route's `activity`, then `release {interrupt:false}`, confirms the plugin's CLI exited, then runs the unchanged continue path (guard, host start; the host announces itself to Swttch, part 1). On any other session the option changes nothing (plain continue, or the usual `session_live`). Text stays required: a continue is accepted only once its first turn starts (AD-42).
- **Steer flag.** `SteerCapabilities.takeOver` (optional boolean, false everywhere else) is true only for a plugin-held session whose roster state is `idle` and whose route is `ok`, lists `release` and passes the pin; clients offer the action from it alone (INV-1).
- **Pin.** The same rule as part 1, for the session's own backend: `owner.argv1` names 0.39.x and its last `capabilities` list contains every `SWTTCH_PINNED_ACTIONS` (reused `pinMatches`, `answerToolVersionOk`). The registry adapter refuses `release` and `activity` without it (no call). `RegistryRoute.pinned` carries it (present only when true).
- **Reused codes** (no new ones): `channel_busy` 409 `{reason: "turn_running" | "take_over_in_progress"}` (roster working/waiting, route `activity` running/awaiting, a 409 from `release`, a second concurrent take-over of the session); `unsupported` 422 `{reason: "release_not_offered"}` (route missing or failing, `release` not listed, pin mismatch such as 0.40.x); `channel_failed` 502 `{stage: "release", status}` or `{stage: "release", reason: "timeout" | "refused"}` (an unreadable `activity` reply is `{stage: "release", reason: "activity"}`), and `{stage: "exit"}` when the plugin's process or entry is still there after the wait. The session stays with PhpStorm on each; no host is started.
- **Timeouts** (exported, injectable): `RELEASE_TIMEOUT_MS` 30 s for the `release` call (Swttch answers after its turn boundary and after stopping its CLI), `EXIT_CONFIRM_MS` 15 s polling every `EXIT_POLL_MS` 250 ms (PID dead, registry rescan lists no entry for the session, roster not live). `activity` uses the usual 5 s control timeout. The web client waits 90 s for a take-over.
- **Never a kill.** The hub does not stop the plugin's CLI or touch its registry entry. Dead-PID fallback: if the PID is dead and the registry no longer lists the session but the roster still shows it live after 3 s (`DEAD_PID_FALLBACK_MS`) of the exit wait, `ClaudeSessions.endDeadPlugin` ends it through the reducer's gone path; it requires the PID to be dead and does nothing otherwise.
- **Web.** `TakeOverControl` ("Продовжити в хабі"): button, confirm step with the required first message, progress ("Передаю сесію з PhpStorm…", controls disabled), error text with the core's code. In the conversation header (desktop and `/m/`) and as a session-row action (desktop row, phone list) that opens the conversation at `?takeover=1` with the confirm step open. Strings in `i18n/uk.ts`.
- **AD-42 amended:** "the plugin route's `release` is not used in the MVP" no longer holds for this path; AD-40's plugin actions now also include `activity` and `release {interrupt:false}` (only here). `release {interrupt:true}`, `holder none` and `air-plugin` sessions stay out.

## 2026-12-06 — E04 story 4.3 deviations accepted

The user accepted the three deviations of story 4.3: a `working` parent whose turn ended counts as idle for the automatic status ask (2026-12-03 entry); a manual ask after the flag leaves the episode's `subagent.silence` row `not_asked`; FB-9 confirmed by eye instead of a reproduced cause.

## 2026-12-05 — Conversation: "Actions" groups; injected messages hidden (FB-3)

Each run of consecutive tool calls, results, thinking and notices folds into one collapsed "Actions (N)" group between the messages; each action still opens on its own. Texts Claude Code injects into the user's turn that the user never wrote (`<agent-message>` replies from other agents, task notifications, system reminders, hook output) are not shown; slash-command and shell echoes and the compaction summary go into the Actions group. The injected-text rule lives in `@agent-hub/contract` (`injectedTag`), shared by the core's outline and search and the web view. Plan: `_bmad-output/initiative-agent-hub-mvp/plan-fb-3-actions-group.md`.

## 2026-12-05 — Slime shapes and translucency (FB-14)

The meadow offers all four slime shapes, chosen per project like its colour, with the dome as the default; slimes are 10% translucent by default, a numeric meadow setting. Details in `docs/backlog.md`, FB-14.

## 2026-12-04 — Inactive projects send no notifications

A project the user switches to "not active" (FB-18) is hidden but still recorded. Its requests send no notifications; the inactive tab shows how many are waiting, and they are answered in PhpStorm or the terminal.

## 2026-12-04 — Other kinds of agents connect through a provider plugin

The core gets a provider interface, and Claude Code is moved behind it as the first provider (FB-15). Only the Claude provider is tested; whoever connects another agent tests their own plugin. Brief: `_bmad-output/initiative-agent-hub-mvp/brief-agent-providers.md`.

## 2026-12-04 — Slimes are interactive; rules for the status prompt

Slamming or shaking a slime on the meadow (E05) asks its agent for its status: only idle, sleeping and stuck agents get the prompt, after a 3 s "Cancel" bubble, at most once a minute per agent; a subagent is asked through its main session. Details in `docs/backlog.md`, FB-14.

## 2026-12-03 — FB-13 built: 24 h roster window, 5 min sweep, "Remove all asleep"

Amends E01 AD-26 (roster window and sweep) and the sidebar rules. Built on branch `fb13-asleep-window`, plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-13-asleep-window.md`; FB-13 leaves the backlog.

- The window stays one core rule in the snapshot (`Roster.inRoster`: not removed, and live or `lastActivityAt` within `rosterWindowHours`), so the desktop sidebar, the phone `/m/` and the group counts agree; no web-side time filter. `rosterWindowHours` remains the config key; its default drops from 48 to 24. A session that wakes re-enters with `session.added` as before.
- The roster sweep runs every 5 minutes instead of hourly, so a session leaves the sidebar within minutes of crossing the window.
- New additive command `sessions.removeAsleep {commandId, projectId}` → `{removed}` (404 `project_not_found`): sets the `sessions.remove` flag on every not-live `asleep`/`ended` session of the project the core still holds (in or out of the window); never touches live sessions. `session.removed {user}` goes out only for sessions that were in the roster at the call or at the last sweep (clients may still hold those); older ones are already gone from every client. R1 clears the flag on wake, as for a single remove.
- The sidebar group header shows "Remove all asleep" when the group shows an asleep or ended session, behind a confirm dialog. No "+N older" count: the group's History link is the path to older sessions.

## 2026-12-03 — Story 3.4 D1 and FB-13

- E03 story 3.4 plan approved with D1 (b): `pluginAnswerFallback` (the Swttch route's `answer_tool` for released PhpStorm prompts) is off by default; the user turns it on for the 3.6 manual acceptance, and 3.6 flips the default once one real `answer_tool` call passes.
- FB-13 approved (both parts): the sidebar shows `asleep` and `ended` sessions only for a configurable window (default 24 h) after their last activity; older ones live in History and come back when they wake. Each project group gets "Remove all asleep". Cause: about 500 agent-hub sessions from build worktrees (`.claude/worktrees/`) and e2e sandboxes in one day.

## 2026-12-03 — Status ask: a parent that only waits for background work counts as idle

Amends E04 AD-66 (story 4.3). The real e2e showed that a hub-launched (host) session stays `working` for the whole time a background subagent runs, so "parent `idle`" would never hold and the automatic ask would never go. For the automatic ask a `working` parent now counts as idle when its last turn ended (`Stop` hook) and no main-agent hook (`UserPromptSubmit`, tool or permission hooks) came since; a parent that is mid-turn still defers, and a manual ask never needed idle. The ask stays off by default (OQ-E04-1 a). FB-9 is covered by the collapsed-row status (`· N flagged · N quiet`) and the tree opening while a subagent is quiet or flagged.

## 2026-12-03 — User decisions after the overnight run; E02 accepted

- E02 manual acceptance (story 2.7) passed on 2026-12-03, with findings recorded as FB-6…FB-9 in [backlog.md](backlog.md).
- Plans approved with the recommendations: E03 3.2 (D1 the user re-runs `agent-hub install`; D2 if the terminal probe fails, hold only PhpStorm and background sessions), E04 4.3 (automatic status ask off by default, manual "Ask for status", the ask text as planned, 6 min and 20 per day when on), E06 6.1 (split into 6.1a origin/guard/pairing/headers and 6.1b tunnel setup and doctor; `trustForwardedHost` on by default until 6.4; `set-origin` needs a core restart).
- E04: thresholds stay 6/9/60 min for the first week; the watchdog watches subagents only; tools working outside the Mac's process tree may be flagged and are cleared with "Not stuck" (OQ-E04-1, OQ-4, OQ-E04-2 settled).
- E06: machine name `desk` and the random tailnet name kept; Tailscale Standalone app on the Mac; Web Push on the Mac too, off until enabled; Funnel denied for the whole tailnet in the ACL; Tailscale, not self-hosted WireGuard (OQ-E06-1…5 settled).
- A session continued from history starts in its recorded working directory inside the project (AGENTS.md amended).
- Ideas from pixel-office go to the backlog as FB-10…FB-12.

## 2026-12-03 — E06 architecture review: host guard, pairing and push endpoints tightened

Refines the 2026-12-02 E06 entry (details in the arch-epic's Review notes): `X-Forwarded-Host` is checked before the loopback match (must equal a remote `Host`, or name the remote host on a loopback `Host`), every request carrying `Origin` must name the effective origin, pairing codes are redeemable only on their target origin, push endpoints are limited to the browser push services (`pushEndpointHosts`), and `/api/` responses are `no-store` while the artifact route keeps its sandbox CSP. Reason: the first host-guard order served a rewritten `Host` as local, and the remote path widened who can reach the unauthenticated routes.

## 2026-12-02 — E06 Remote interfaces & mobile app: remote origin, phone entry and the push path

Planned headless from the [e06-probe spike](../spikes/e06-probe/README.md); full rules in the [E06 arch-epic](../_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md) (AD-71…AD-81). Nothing was installed and no network setting changed; Tailscale facts the spike could not check are designed for both answers.

- **Remote origin.** The core still binds 127.0.0.1 only. It accepts the tunnel's name only from the new `remoteOrigin` config (or `allowedHosts`), and `X-Forwarded-Host` only from a loopback peer and only when it names that host, in case `tailscale serve` rewrites `Host` (turn off with `trustForwardedHost: false` once the user's install shows it does not). Tailscale identity headers are never read; device keys still gate every request. Reason: the existing host guard refuses any non-loopback host, and DNS rebinding through the tunnel name must stay impossible.
- **Pairing a remote device.** A device paired on `localhost` does not carry over to the tailnet origin (IndexedDB is per origin), so every remote device, the Mac's own tailnet tab included, pairs on its own from a code made on a paired screen; a `remote` code's QR names `remoteOrigin`. Devices record `origin` and `formFactor`; their `kind` (`desk`, `remote`, `phone`) is recorded with every hub answer so OKR-1 and OKR-2 split desk from away.
- **Phone app.** The phone is a second entry point, `/m/`, with its own manifest (`id`/`scope` `/m/`) and a one-column layout over the same client; launch, history, artifacts and metrics stay in the desktop layout. Reason: AD-21 (one client, a separate Home Screen app).
- **Push path (spine deferred row settled).** Standard Web Push sent by the core itself with the hub's own VAPID keys (`~/.agent-hub/vapid.json`, 0600) through `web-push` 3.6.7, straight to the endpoint Chrome gives (FCM on Android); no push SaaS. Payload `{v, t, id}` padded to 128 bytes, no `topic` header, a fixed title in the service worker, sent only for requests still open after 3 s; a device with push gets no second in-page alert. The spike verified that the push service sees only headers, VAPID claims and ciphertext. Subscriptions die with the device on revoke.
- **Tunnel setup (spine deferred row settled).** The hub prints the Tailscale steps and never runs a mutating Tailscale command; doctor checks read-only that `tailscale serve` maps the HTTPS name to the API port, that Funnel is off on this machine and that the core listens on loopback only.
- **Security headers.** Every response gets a strict CSP, `nosniff` and `no-referrer`, since the page is now reachable from other devices.
- **Gate.** The E06 e2e runs without Tailscale through a local TLS proxy (Host kept and Host rewritten) and a fake push service; the user's Tailscale install and the phone checks are E06 story 4's manual acceptance.
- **Open for the user** (recommendations in the arch-epic): machine name (`desk`), Mac Tailscale variant (Standalone app), Web Push on the Mac too (yes, off by default), Funnel off tailnet-wide (yes, by ACL), self-hosted WireGuard instead (no, stay with Tailscale).

## 2026-12-02 — Answer origin measured and the E02 gate: build-time calls (E02 story 7)

- **Matching (AD-46).** `domain/metrics/answers.ts` (`AnswerLedger`, on `Metrics.answers`) is the only writer of `hub_messages` and `answer.*`. A hub send registers its SHA-256 as a pending entry before the channel call (`begin`), commits the row and the `answer.<kind>` hub metric only when the channel accepted it, and aborts on failure; the hook cannot beat it. A `UserPromptSubmit` (the ingress keeps only `promptSha256`, never the text) matches the oldest unmatched pending hash of its session created within 60 s (`matched_at` is set, also when the match precedes the commit); otherwise it counts `answer.message` `origin=elsewhere` unless the session's holder is `host` (a host session only takes hub input, so an unmatched prompt there counts nothing). The call sits in `applyAndCommit`, after the hook was admitted, so every hook path (core and tests) matches the same way. Launch and continue register their hash in the launcher right before the first message is sent and commit after the turn started (`LaunchOutcome.firstUuid` carries the ack uuid); a failed launch records nothing. Interrupts write the metric only.
- **`hubSharePct`** is `round1(100 · hub / (hub + elsewhere))` over all answer kinds, null when both are 0; `byKind` always lists message, interrupt, launch, continue, then any other `answer.*` kind seen (E03 adds approval and question). `answers` is required on `WeeklyMetrics`; the new `AdminCensus` fields (`hookFieldSeen`, `conversation`, `hostProtocol`) are optional, so `contract:check` stays additive.
- **Conversation origin.** `user_text` of a top-level user message is `hub` when its uuid is in the session's `hub_messages.sdk_uuid`, or when the SHA-256 of its full (uncut) text is in the session's hash set; a hash is the fallback because the plugin's transcript uuid is not proven to equal its `messageUuid`. The same text typed in PhpStorm after a hub send of that text therefore also reads `hub` (accepted: the sets are per session and tiny). A failing store lookup falls back to the old origins and logs the code.
- **Hook field census v2.** Persisted as `{v: 2, events: {<event>: {<field>: <last seen ms | null>}}}`; the E01 array shape still loads, with unknown times. A stored time is rewritten when the union grows, when a time was unknown, or when it is at least an hour older than the new one. Doctor's staleness rule: for an event with a field seen within 7 days, a field with a known time older than 7 days fails when `events.json` requires it and warns otherwise; unknown times and idle events give no verdict.
- **Doctor E02 checks** (after `history.sdk`): `sdk.version` (live: installed SDK package version must be in `supported-versions.json` `sdk`, else fail; in a fixture, the recorded `sdkVersion` only warns), `conversation.sdk` (the real mapper over the recorded conversation: required message keys `type, uuid, session_id, message, parent_tool_use_id` and block keys `text:text`, `thinking:thinking`, `tool_use:id,name,input`, `tool_result:tool_use_id,content`; any unmapped item fails; live uses the recorded fixture of the installed Claude version and only warns when there is none), `conversation.census` (the core's unrecognized `{type, subtype}` counts since it started), `host.protocol` (core vs contract). Severity changes: `swttch.capabilities` now fails when a backend lacks `send_message` or `interrupt` (E03/E04 actions still warn); a new `install.mcp` joins the install checks (manifest `mcpServerAdded` → `claude mcp get` must be ours; `allowRuleAdded` → rule present; a manifest recording neither warns). The CLI imports the core's conversation mapper through the subpath export `@agent-hub/core/conversation-mapper` so doctor and the core never diverge.
- **E02 gate.** `e2e/src/run-e02.ts` runs after E01 on a core of its own (E01's has no `devMcpServers`), with the hook record on for the share latency check, one model turn budget of 10 (launch, 5 messages, continue and one harness send are 8), `proj-e02` as its own git repo and `proj-e02-b` for the harness session; when an E01 step fails the E02 steps are reported NOT RUN and the exit code expects all 25 results to pass. Doctor's E01 gate now expects six install checks.

## 2026-12-02 — E04 Subagent watchdog: what silence is and where the status ask can go

Planned headless from the [e04-probe spike](../spikes/e04-probe/README.md); full rules in the [E04 arch-epic](../_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md) (AD-61…AD-70).

- **Signs of life** are a hook carrying the subagent's `agent_id`, growth of its trace file, and CPU growth of the processes of its own open tool call (each process is attributed by start time to the latest open tool of any agent of the session; the CLI itself, older processes such as MCP servers, and processes left running after their tool are excluded). Trace files do not grow during a tool call and a `sleep`-like wait uses no CPU, so a tool waiting on something outside the Mac (Docker, a remote database) looks silent; its flag names the tool and how long it has been open, and the user can mark it false.
- **The silence clock** runs on monotonic time, pauses while the subagent waits for the user (E03 request with its `agentId`), and restarts at core start and on every wake, so Mac sleep and hub downtime never count.
- **Thresholds** are config in milliseconds (`watchdog*Ms`): silent mark 6 min, flag 9 min after silence starts, long-running mark 60 min, CPU life 50 ms per 10 s tick; the core refuses a flag threshold above 580 s unless `watchdogAllowSlowFlag` is set (with up to 20 s of detection lag that keeps OKR-3 Passable, ≤10 min). The user tunes them after the first week (OQ-4).
- **The status ask** (revisits "Stuck detection asks before it flags", 2026-12-01): the spike showed a message to a parent inside a foreground subagent call waits until the subagent returns, and a subagent receives messages only at its next tool round, so no ask reaches a stuck subagent. The hub asks only the parent of a background subagent, and only when that parent is not waiting for the user or inside a foreground subagent call (the automatic ask only when it is idle): by a manual "Ask for status" action, or automatically within 20 a day when the user turns `watchdogAutoAsk` on; one ask per silence episode either way. Default off until the user answers OQ-E04-1 (recommendation: keep it off). The ask is fixed text, its reply is never read, and it is never a sign of life.
- **The flag** never stops or interrupts anything; the user acts on it and can mark it as a false alarm, which the weekly read counts per working day.
- **Hooks** `SubagentStart` and `SubagentStop` join the one async hook block; the user re-runs `agent-hub install` after E04 story 1 merges.

## 2026-12-02 — Steer PhpStorm sessions through the plugin: build-time calls (E02 story 5)

- **Route state travels in the registry signal.** `RegistrySignal.routes` lists, per admitted entry, `{pid, sessionId, state: ok|pending|failing|missing, actions}` (actions only when `ok`; absent = every entry `missing`); `entries` is unchanged. A signal is emitted when health or any route's state or actions change after a `capabilities` result. The roster finds a session's route by the `registryHolds` rule (pid when known, else `sessionId`), so holder and route never disagree. `pending` counts as `missing` (`plugin_route_missing`); `failing` is `plugin_route_failing`.
- **Every send re-checks the backend's last `capabilities`** in the adapter (`SwttchRegistry.send`); an unlisted action makes no call. A refused or timed-out call re-runs `capabilities` for that backend, awaited, before the command answers 502 `channel_failed` with `details.reason: plugin_route_failing` (the matrix rule for refused and timeout alike); when that re-run fails, health and `steer` already show the failure, and when it answers (a slow route) they stay `ok`; any other non-2xx is a plain 502 with no recheck.
- **404 "holds no process"** awaits `registry.rescan()`: the session no longer plugin-held gives 409 `session_not_live`, still held gives 502 `channel_failed`. 409 from the route is `channel_busy`.
- **Body.** `{sessionId: <the entry's own sessionId>, action: "send_message", text, messageUuid}` or `{sessionId, action: "interrupt"}`; `text` is exactly the user's text, `messageUuid` is a fresh `randomUUID()` per message, `messageId` of the response is `msg_<ULID>` (`null` for an interrupt). Timeout 5 s, `redirect: "error"`.
- **Accepted = HTTP 2xx.** State keeps following hooks and the poll; the hub never calls `activity` or `await_turn_end` (the route's `activity` lags, spike d). `interrupt` is published only while the session is `working`/`waiting`.
- **No composer when nothing can be sent.** The panel renders no textarea or Send in mode `none`, Interrupt/Stop only when enabled (or, disabled, when the composer is writable, to keep the row stable), and always the reason.
- Amends the E01 story 8 line below: "No other action, route or method is called in E01" still holds for E01; E02 story 5 adds `send_message` and `interrupt` as above.

## 2026-12-02 — Model routing to save the user's usage limits

The user's weekly limits are shared with paid work. Planning, analysis, review and documentation run on Opus at medium effort; code writing and bounded code or doc reading on Sonnet at medium; mechanical searches and reruns on Haiku at low; the orchestrator is Opus at medium; Fable only on request. Builds stay multi-agent (Opus orchestrates, plans and reviews; Sonnet implements), wired into `bmad-build-auto` through `_bmad/custom/bmad-build-auto.toml`. Fewer passes as well: one review pass per story, a follow-up only after a high finding, never a third. Real-`claude` e2e runs at epic gates or when hooks, the host or the reducer change, and orchestrator sessions are kept short. Rules in AGENTS.md, "Model routing".

## 2026-12-02 — E01 manual acceptance passed; interface language is Ukrainian

- The user ran the E01 manual acceptance checklist (story 1.11) and reported that everything works as needed. The recorded Swttch registry entry (`packages/core/fixtures/swttch-0.39.1/registry-entry.recorded.json`, token and paths redacted) is committed.
- The hub's interface is in Ukrainian, because the user is its only user. Code, identifiers, logs, API error codes, docs and commits stay in English. Scheduled as FB-1 in [backlog.md](backlog.md).
- The user's other feedback (Attention list for PhpStorm prompts, grouped tool events, full Markdown) is recorded as FB-2…FB-4 in [backlog.md](backlog.md), to be built only when the user says to continue.

## 2026-12-02 — Agents share artifacts for review: build-time calls (E02 story 6)

- **Confinement on every read.** A share path (absolute, or relative to the session record's realpathed `cwd`) is `realpath`ed and accepted only as a regular file under the session's own project root and ≤ `artifactMaxBytes` (20 MiB). The file is then opened by its realpath with `O_NOFOLLOW | O_NONBLOCK` and must still resolve to the same inode afterwards, so a swap between check and open is refused. A path that does not exist is classified by the realpath of its nearest existing ancestor: outside the root → `path_outside_project`, inside → `not_found`. Refusals log `artifact_refused {code, sessionId, toolUseId}` only.
- **Re-check state.** `size` and `mtime_ms` in the row are the last observation, `sha256` stays the share-time hash. A list re-hashes only when size or mtime moved (or the row was `missing`); the content route reads the bytes once and compares their hash. `artifact.updated` fires only when the persisted state changes; re-checks of one artifact run one at a time. A file moved out of the project (now a symlink outside) keeps its state in the list and gets 403 on open. Artifact ids are monotonic ULIDs so shares in the same millisecond still list newest first.
- **Viewer metadata through the session's list.** There is no single-artifact metadata route (the contract has none): the panel links to `/artifacts/:artifactId?session=<sessionId>`, and the viewer reads title, note, path and state from that session's list; the content route's `X-Agent-Hub-Changed: 1` marks it changed. Content is fetched with the Bearer token into a `Blob` and shown from an object URL (images, PDF in `<iframe sandbox="">`, Download); no token ever travels in a URL. Tool-call file paths open through `/sessions/:sessionId/file?path=` in the same viewer.
- **Installer.** `claude mcp get agent-hub` runs once, in preflight (with `ctx.env`): a nonzero exit is "absent", output naming `<repo>/packages/mcp-share/dist/main.js` is "ours", anything else fails the `mcpServer` check before any change; a missing build fails `mcpShare`. The allow rule rides in the hook block's backed-up atomic write. `claude mcp add` runs after the settings and manifest are written; a failure exits 1 at step "MCP server" with the settings already changed (a re-run picks up from there). Uninstall runs `claude mcp remove --scope user agent-hub` with the manifest's `claudeBin` only when `mcpServerAdded`; a failure is printed and uninstall goes on. Without a manifest (or with one from before this story) nothing says install added the allow rule or the server, so both stay.
- **Dev share server.** `devMcpServers` (config) reaches the host spec only from a dev core (`AGENT_HUB_DEV=1`); the e2e passes the share server's source with `--conditions=development`. A production core never hands MCP servers to hosts.
- **Test ports (2026-12-03).** Spawned and dev cores in tests (core `freeOffset`, installer `freeInstallOffset`, e2e `startDevCore`) claim a port pair through exclusive claim files (`<tmpdir>/agent-hub-test-ports/<port>.claim`, owner pid, stale when dead), shared by every test process and worktree, so two runs never pick the same ports. Offsets 2–1349 keep both ports in 47802–49150, below the OS ephemeral range (an OS-assigned `:0` pick collided with ephemeral client sockets under load and was dropped). `AGENT_HUB_TEST_PORT_OFFSETS` is removed; the core and the production defaults 47800/47801 are unchanged.
- **Allow-rule ownership on re-install.** `allowRuleAdded` stays true while our hook block and the rule are still in place, even when the settings were edited since our last write, so uninstall still removes the rule install added.

## 2026-12-02 — Continue a session from history: build-time calls (E02 story 4)

- **Guard order and one-step reservation.** `sessions.continue` lives in the launcher. Asynchronous pre-checks first: the id matches `^[A-Za-z0-9_-]{1,128}$`; where the session lives (`ConversationService.locate`: a roster session of a registered project, else the project history); its recorded `cwd` still under that project's root; an uncached `listSessions(cwd)` lists the id; a best-effort Swttch registry rescan (at most 1 s; a failure or timeout keeps the last signal); a probe of `<hostsDir>/<id>.sock` (`lstat` + one `connect`, destroyed at once, nothing sent). Then one synchronous step, with no `await` until the session is in the launcher's in-flight set: roster `live` → `session_live`; the last registry signal lists the id → `session_live`; in flight, linked, a held host view, or the socket accepted a connection → `session_live`; then the bypass check and `maxHosts` as for a launch. A session the roster already shows held is refused before any SDK read. The host's own socket lock (exit 75) is the last line.
- **Holder values in `details.holder`:** the roster's holder for a live session (`none`, `plugin` or `host`), `plugin` for a registry entry, `host` for an in-flight launch or continue, a link, a held view or a live socket.
- **404s, per the contract.** Unknown or malformed id, an id no registered project's history lists, a history entry whose `cwd` lies outside the root, a roster session whose `cwd` left its root or whose project is gone: `session_not_found`. The transcript missing from the uncached list, or the list (or the history) unreadable: `transcript_unavailable` (404 here, unlike the conversation route's 503).
- **Same path as a launch.** `run` is parameterised by `mode`, the host's `cwd` and the `hosts.origin`: a continue spawns the host with `cwd`, spec `cwd` and `PWD` = the recorded cwd, `projectRoot` = the registered root, `mode: continue` (the host gives the SDK `resume`), no `title` or `model`, `text` as the first message; the roster expects it with `title: null`, so the session keeps its title and origin (HL1 upgrades origin only for `ready.origin = launch`). A revived session whose `ready` has no `claudePid` drops its stale PID, so the host's own first hook PID is adopted.
- **Cleanup never removes another host's socket.** A link whose `ready` names a host PID other than our child (another host held the socket) stays open (HL1 made that host the holder, so the roster and the links agree), with no HL4, no `hosts` row change and the socket kept; the command answers 409 `session_live {holder: host}`, not `launch_failed`. Otherwise the socket is removed when the linked host was our child or, with no link, when nothing accepts connections on it after our child is killed.
- **HL6 reference PID and foreign hooks.** For a host-held session the reference PID is the host's `claudePid`, else the session's `pid`; with neither, HL6 does nothing. A hook with a known header PID other than the reference comes from another process: its `SessionStart` (PID alive) makes it the second writer, its `SessionEnd` ends that, and any of its hooks only moves `lastActivityAt`/`lastHookAt` (never `pid`, `live`, `state`, tools or title). Poll rows of another PID are taken out before P9's dedupe and `followRow`; an alive one sets the second writer, and the session counts as listed (no X1 miss). The second writer clears on a successful poll that started after it was seen and does not list it, on a probe tick that finds its PID dead (the probe watches it), or on its `SessionEnd`. The hub never signals either process.
- **Warning precedence and lifecycle.** `warning` is derived in the reducer and stored (`sessions.warning`, migration 0005, the code only): `second_writer` while a host holds the session and a second writer is known, else `continued_in_hub` for a plugin-origin session held by a host whose `ready.origin` is `continue`, else null. HL4, X1/X2 (`gone`), `SessionEnd` and the drop of an unlinked view all end holding or liveness, so the warning goes null with them. `session.updated` follows the wire diff.
- **`load` rule.** At boot `continued_in_hub` stays only for a kept held host view (its open `hosts` row has origin `continue`, or the stored warning says so); a stored `second_writer` is dropped and re-detected by HL6; every other session's warning is null.
- **`steer.continue`** is false while the last registry signal lists a not-live session; a registry signal that changes the listing emits `session.updated`.
- **Web.** History items get "Continue" (an inline field; success navigates to the session); the composer of a session with `steer.continue` and no `steer.message` stays enabled and its button reads "Continue" (it posts `sessions.continue`, never `sessions.sendMessage`); a session opened from history and absent from the roster gets a continue-only composer once its page loaded as not live; the warning banner sits above the composer.

## 2026-12-02 — Waiting agents call the user on the desktop: build-time calls (E03 story 5)

- **Hub-interrupt guard (row A2).** A host turn that ends `isError: true` sets `Session.alert = turn_error` unless its `resultSubtype` is `interrupted`, or it is `error_during_execution` right after the hub's own `sessions.interrupt` / `sessions.stop {interrupt: true}` (the recorded interrupt fixture ends that way). The core calls `roster.expectInterrupt(sessionId)` *before* sending the command, since the result frame can follow within ~11 ms; the memory-only flag lasts until that turn ends or the next turn starts. A1 (`StopFailure`) needs no guard: hooks do not fire on interrupted turns. A3 clears the mark on a main `UserPromptSubmit` and on host `turn started`. The mark opens no attention request and no notification, and does not change the sidebar order.
- **Notifications only from events.** Only an `attention.opened` event on the socket raises a notification (never the snapshot, never `alert`), one per `att_` id (the tag; up to 500 ids remembered, so a replay shows nothing twice), never while `document.hasFocus()`, never with `notify` off or `Notification.permission` other than `granted`. Payload: title "An agent needs you", body `<project name> · permission|question` ("A project" when unknown, "request" for other kinds), `tag` = id, `data` = `{path: "/attention/:id"}`, `requireInteraction: false`. `attention.resolved` closes it by tag.
- **Fallback without a service worker.** The service worker is registered only in the production build, so in dev (or before it is active, or when `showNotification` throws) the page shows the same payload with `new Notification(...)`, keeps it by id to close on resolve, and a click focuses the window and opens the request. With a service worker, `notificationclick` closes it, focuses an app window and `postMessage`s `{type: "open", path}` (the page navigates only for `/attention/:id` paths), else `clients.openWindow(path)`.
- **`notify` absent = off.** The opt-in lives in the device's IndexedDB record as `notify?: boolean`; records paired before E03 have none and are off. Turning it on calls `Notification.requestPermission()` in the click handler and saves `notify: true` only on `granted` ("Blocked by the browser" otherwise); a failed save leaves the setting unchanged. Every browser API (`Notification`, `navigator.serviceWorker`, `setAppBadge`/`clearAppBadge`) is feature-detected; the badge and the `(n) agent-hub` title follow the open request count.
- **"Only one connected client per device shows it" (AD-57) is not enforced.** Every open window of the device (the installed PWA, a tab of the same browser) may raise the notification, but all use the `att_` tag, so the OS replaces rather than stacks them. The opt-in is re-read from IndexedDB per notification, so turning it off in one window applies to every window without a reload. Events are handled one after another in each window, so a resolve never overtakes its own open.
- **Manual check (OQ-E03-4, for the user; not headless).** Built app in Chrome or the installed PWA against a dev core on a `/tmp` home; Settings → Desktop notifications on (macOS may ask once to allow Chrome or the PWA); with the window unfocused a fake or real prompt shows "An agent needs you" with only the project name and kind; the Dock badge shows the count; clicking opens the request; answering closes it.

## 2026-12-02 — Approve a hub agent's prompts in the hub: build-time calls (E03 story 1)

- **Description = `decisionReason`.** The host's `permission.request` carries no Claude Code description or title (its frames stay unchanged, AD-44), so `AttentionDetail.description` is the frame's `decisionReason` and `title` is null.
- **Boot sweep.** Rows a previous core run left `open` become `gone` by `reconcile` at boot, `detail_json` nulled, before any host link exists (story 3.4 replaces this with re-classification). When a host later lists the same tool call in `ready.pending`, that row opens again under its own `att_` id (the `(session_id, tool_use_id)` index is unique), with fresh detail.
- **AskUserQuestion opens no request until story 3.3.** A host `permission.request` for it is skipped (logged `attention_skipped`); the session still shows `waiting` / `question` as in E02.
- **A second answer waits, then compares again.** An `attention.answer` that finds the request claimed (`answering`) awaits that answer's outcome and runs the compare-and-set again: `already_resolved` (409 with `details.state`, `details.resolvedBy`) when the first won, its own claim when the first failed. Exactly one `permission.answer` is in flight per request.
- **Signals during answering.** A host `permission.closed` or HL4 that arrives while an answer is in flight is held (the first one); an ack ok wins over it, a failed channel applies it (409). `permission.closed {answered}` while claimed is the host's confirmation of our own answer and is ignored (the ack decides); without a claim it is `answered_elsewhere`. `closed {interrupted}` is `gone` by `interrupt`; `closed {cancelled}` is `gone` by `session_end` (the real host closes every pending request `cancelled` when it stops or ends, before `exiting`; a stop that interrupts a running turn closes `interrupted` first); `exiting` and `link_lost {hostAlive:false}` are `gone` by `session_end`; `ready` ends the session's host requests it no longer lists (`gone` by `reconcile`). An ack `no_such_request` / `already_closed` is `gone` (held `resolvedBy`, else `session_end`) and 409; any other failure (timeout, link closed or missing, other codes) reverts to `open` and answers 502 `channel_failed`.
- **Suggestion ids and labels.** `suggestionId` is `sug_<index in Claude Code's suggestions array>`; only entries with `destination: session` are offered. Labels: `setMode acceptEdits` → "Allow all edits for this session"; other `setMode` → "Switch to <mode> for this session"; `addRules` allow → "Allow <Tool>(<ruleContent>), … for this session"; `addDirectories` → "Allow access to <dirs> for this session"; anything else → "Apply for this session: <type>"; cut at 300 characters. The chosen object is sent back unchanged as the only `updatedPermissions` entry.
- **What is stored and logged.** `detail_json` holds the display detail (`AttentionDetail`: input text, description, suggestion ids and labels) while open; the raw input and suggestions live in memory only. `attention.answer` is persisted like the steer commands: body hash and the accepted summary, never the message. The `attention_opened` log line adds `suggestionShapes` (`type:destination[field names]`, words only) so drift in Claude Code's suggestions is visible without content. Daily retention nulls any non-open `detail_json` and deletes rows older than 400 days.
- **Blank deny message.** A deny whose message is empty or whitespace sends the default "Denied in agent-hub".
- **`deviceName`** is looked up from `device_id` at read time: a revoked device shows null ("a device no longer paired" in the card).
- **Project removal** drops its open requests from memory without events (their rows cascade with the project); clients drop them on `project.removed`.

## 2026-12-02 — Hub agents outlive the core and park when idle: build-time calls (E02 story 3)

- **`load` keeps a stored host holder as an unlinked held view** (supersedes story 2.2's "`load` normalisation"): a live session stored with `holder: host` whose `hosts` row is still open keeps holder `host` at boot with a held, unlinked host view (`hostPid`/`claudePid` from the row). `steer` says `host_unreachable` until the host watcher links it (HL1), HL4 can end it as asleep, and it counts against `maxHosts`. Without an open row the holder becomes `none` as before.
- **Host watcher** (`adapters/host-link/watch.ts`): `fs.watch(hosts/)` plus a 10 s rescan connect every `<sessionId>.sock` with no link, no connect in flight and no launch in flight (the launcher's `isLaunching`). One `connectOne` path for the dir watch, the rescan, HL5 and the reconcile, guarded per session. It sends hosts nothing but `hello` and never kills one (AD-47).
- **HL5:** after `link_lost {hostAlive: true}` the watcher retries every 1 s while `kill(hostPid, 0)` succeeds; when the pid is gone it applies HL4 and closes the row `link_lost`.
- **Stale rule:** two refused connects in a row at least 1 s apart, and no process whose `ps -A -o pid=,command=` line is `agent-hub-host <first 8 of the id>` (`ps -o comm=` truncates to 16 characters on this Mac, so the full command is matched): the file is unlinked, HL4 applied and the row closed `stale_socket`. With such a process alive, or when `ps` fails, the file is kept and retried.
- **Reconcile step `hosts`** after the probe and before the waits, with the remaining budget, also with no project registered. `start`: connect every socket in parallel within 1000 ms, a floor that holds even when earlier steps used up the reconcile budget (a slow poll), so the step may run up to 1 s past the 5 s budget, plus at most one `ps` call, rather than leave hosts unlinked until the 10 s rescan; the wake re-reads and the scan share that one deadline. A socket still unlinked after the step (a `hello` that timed out, `busy`, an error) gets one follow-up scan 1 s later, since the 10 s rescan starts only once the API is up. The wake re-read skips the link of a launch still in flight (the launcher owns it until the first turn). `wake`: re-read every linked host by closing its link without a signal and connecting again (the protocol has no state query, so `ready` is the re-read), retrying `busy` every 100 ms within the budget; a host that cannot be reached again gets HL5 (alive) or HL4 (gone); then the start scan. Both close every open `hosts` row whose host has no link, no socket or a dead `host_pid`, and no matching process (`vanished`, with HL4).
- **`hosts.exit_reason` values** added by the core: `link_lost`, `stale_socket`, `vanished` (besides the host's own exit reasons and `launch_failed`). Ended rows are deleted 90 days after `ended_at` by the retention job (`RETENTION.hostsMs`); open rows are never deleted.
- **Boot order:** host token, `HostLinks`, the launcher and the watcher are created before `reconcile(start)`; the watcher's dir watch and rescan start with the schedulers; shutdown stops the watcher before closing the links. A connect that completes after `closeAll` is refused (no link after shutdown).
- **Idle stop test knob:** `AGENT_HUB_HOST_IDLE_STOP_MS` overrides the spec's `idleStopMin` in ms for host tests only; the launcher strips every `AGENT_HUB_*` variable, so a production host never sees it. The idle timer runs while the host is idle with no pending request, restarts on every message, and is cleared while a turn runs, a request is pending or the host stops; it ends the input and exits `idle_stop` (code 0) through the same 10 s stop path as `stop`.
- **Signals:** SIGTERM and SIGINT take the stop path without an interrupt and exit `signal` (code 0); a second signal is ignored; SIGHUP is logged and ignored. Before the host runs (no CLI yet) a signal exits 0 at once.
- **Periodic rescan also ends vanished hosts:** the 10 s rescan (not the dir-watch scans) runs the same vanished check as the reconcile, so a held host whose first connect failed and which then exits gets HL4 and its row closed without waiting for a wake.
- **Wake re-read skips busy links:** a wake never re-reads the link of a launch in flight (the launcher owns it until the first turn) or a link with a command still waiting for its ack, so a wake can neither kill a new agent nor make a delivered message look failed.
- **A relink is not activity:** HL1 repeats on restart, HL5 relink and wake; it sets `lastActivityAt` only for a new or not-live session (a changed state still moves it), so idle hub sessions keep their place in the roster and history after a wake.
- **Hosts outside every registered root are let go:** when a host's `ready` names a session the roster does not hold (e.g. its project was removed while it runs), the watcher closes the link without a signal, logs `host_session_unknown` once, and tries again on later scans; the host keeps running and its slot stays free.
- **Stale retry slack:** the follow-up connect after a refusal waits the 1 s gap plus 50 ms (timers can fire a little before the wall clock says), and an attempt that still lands early schedules another for the rest of the gap.
- **Idle timer cap:** Node runs a `setTimeout` over 2^31-1 ms after 1 ms, so the host waits in chunks of at most that and re-arms; a very large `hostIdleStopMin` means a very long idle period, never an immediate stop.
- **Uninstall grace from the `stop`:** `--stop-hosts` sends SIGTERM 10 s after `stop` was sent; the wait for the ack comes out of those 10 s.
- **Busy refusals are drained:** the host's second-connection refusal (`error busy`) resumes and destroys that socket after 200 ms, so a refused connection (e.g. a wake re-read racing the old link) can never keep the host's server, and so its exit, waiting.
- **Uninstall and live hosts:** the plan and the output list every live host (session id, host pid, project root; read from `ready` after `hello` with `host.token`; `busy` retried up to 3 s after `bootout`, none in the plan while the core may still hold the links). Without `--stop-hosts` they keep running and `hosts/`, `host.token` and `logs/` stay in the state dir (the output says so); with it each gets `stop {interrupt: true}`, SIGTERM 10 s later if its pid is still alive, then the normal removal. Hosts that stay unreachable are not killed, and their files are kept. Stale sockets are ignored. The project root is printed to the user's terminal only.

## 2026-12-02 — Doctor's hook field census gets last-seen times (deferred from E01 story 1.11)

The persisted hook field census only adds names, so live `doctor hooks.fields` cannot see a field that Claude Code renamed after the old name was recorded (`--fixture` mode does see it). Architect decision: the census keeps a last-seen time per event and field, and live doctor flags a field of an event that has been seen in the last 7 days but whose field has not. Owner: E02 story 2.7 (the E02 gate extends doctor); until then `doctor --fixture` with freshly recorded fixtures is the drift check.

## 2026-12-02 — Doctor and the end-to-end gate: build-time calls (E01 story 11)

- **Admin socket before the API (architect decision).** Boot order is now hook ingress → `reconcile(start)` → build the API → `listenAdmin` (logs `admin_listening`) → `api.listen` → schedulers, so a caller that sees `/api/meta` answer can always reach `admin.sock` (the race deferred from story 1.10). Until the API binds, the admin `apiPort` getter returns the configured port, which equals the bound one unless it is 0 (in-process tests only). An API bind failure closes the admin app and unlinks the socket.
- **`GET /admin/v1/census`** (`AdminCensus` in the contract, not in `v1Schemas`): `hookFields` (the persisted hook field census), `poll {at, rowKeySets, unknownStatuses}` (key sets of the last parsed `agents --json` poll, scheduled or `pollNow`, of every object item, valid or not: ≤32 sets, ≤64 keys, names ≤64 characters), `swttch {health, backends[{actions, version}]}` (from `meta.swttch_capabilities`, `ownerPid` and `checkedAt` dropped) and `history {status: ok|no_project|empty|failing, keys}` (`listSessions({dir: <first root of listProjects>, includeWorktrees: false, limit: 1})` through the transcript adapter, cut at 5 s; a failure is logged by code only). Names only; values never leave the core.
- **`AgentRow` lives in the contract** (`AGENT_ROW_REQUIRED_KEYS`, `AGENT_ROW_KNOWN_KEYS`, `AGENT_ROW_KNOWN_VALUES` with `kind: interactive|background` and `status: busy|waiting|idle`), unchanged; the core's `row.ts` re-exports it.
- **Doctor model.** `Check {id, title, status: pass|warn|fail|skip, details}`; checks in order `versions`, `core` (live), `agents.live`/`agents.fixture`, `agents.census` (live), `hooks.fields`, `swttch.capabilities`, `history.sdk`, `install.{block,launchagent,node,meta,shim}`. Exit 0 with no `fail`, 1 on any `fail`, 2 when doctor cannot run (usage, an unreadable `supported-versions.json`/`events.json`/`config.json`, an unusable fixture dir, an unexpected throw). Another version or an unknown Swttch version warns; a missing `AgentRow` required key or a row field whose value fails `AgentRow` (named, never printed), a missing `requiredFields` name, a `listSessions` item without `sessionId`/`summary`/`lastModified`, an SDK failure, an unreachable core and each broken install fact fail; unknown row keys and values, events not observed, missing Swttch actions (named with E02/E03/E04), no backend, no project and no session warn. When the core is unreachable, the census checks are `skip`.
- **Hook fields per source:** live mode checks one field set per event (the census union), fixture mode one set per payload, so a field renamed in a single payload is drift even when other payloads still carry it.
- **Install checks only on an installed home.** `settings.json` is read and `launchctl print gui/<uid>/local.agent-hub.core` is called only when `install-manifest.json` is a valid manifest; otherwise each install check warns "not installed in this home". The block check is "exactly one agent-hub group deep-equal to `buildBlock`'s per `events.json` event, and none under another event"; the node path is the first `ProgramArguments` string of the plist.
- **`--fixture <dir>` files**, each optional: `hooks.json`, `agents-json.json`, `list-sessions.json` (the first session of the first dir that has one), `capabilities.json`, `versions.json` (`{claude?, swttch?}` overrides). A missing file warns "not in fixture"; install checks are `skip`.
- **Gate (`npm run e2e`).** `e2e/src/run.ts` runs the arch-epic's 14 steps in order; the first failure stops the rest, step 14 (git status, turn budget, outside never stored in `hub.db`/WAL, hub-input audit) always runs, and cleanup always runs. Every harness session uses `--replay-user-messages`, proj-a sessions also `--include-hook-events`. The hook dispatch gap is printed, not stored: per event, the i-th harness `system/hook_started` arrival against the i-th `hook_received.receivedAt` of session A. The ended path (OQ-E01-4) is tried with `/clear` in a proj-b session; when it does not end that session as `ended/clear` within 5 s the run says so and counts story 7's reducer tests. The user-message audit ignores the CLI's own echo of a local slash command (`<command-name>`, `<local-command-stdout>` …).
- **Registry recorder** (`e2e/src/record-registry-entry.ts`, the user's manual step): keeps only entries whose `workingDir` realpath is the checkout or under it, takes the newest by `startedAt`, writes `packages/core/fixtures/swttch-0.39.1/registry-entry.recorded.json` with `control.token` → `<token>`, `owner.argv1` → `<argv1>`, `workingDir` → `$REPO/…` and unknown values → `<redacted>`, and prints only the path and key names. A core test compares its key paths with the synthetic fixture's once it exists.

## 2026-12-02 — Launch an agent and talk to it: build-time calls (E02 story 2)

- **Title through the SDK `title` option** at launch, not `renameSession` after the first turn (supersedes the arch-epic's launch-title assumption). The SDK documents `title` for new sessions; it reaches the CLI in the `initialize` request (`session_title_changed`). The hub stores the launch title at HL1 and keeps it; poll rows never replace it (P1′).
- **Plugin sessions get `steer.reason: plugin_route_missing`** until story 2.5 builds the route; their `sendMessage`/`interrupt` answer 422 `unsupported` with that reason. A live `none` session of origin `hub` (a host the core cannot reach, e.g. after a restart before 2.3) shows `host_unreachable`; `stop` of a held host whose link is down is 502 `channel_failed`.
- **Launch acceptance waits for `ready`, the first message's `ack ok` and `turn started`** . **Turn start rule:** while the host is idle (after SDK init), a turn starts on an SDK `system` message of subtype `init` (the CLI re-emits it at the start of every turn) or on any `assistant`, `user` or `stream_event` message; other system messages and lifecycle notes never start one. Nothing counts pushed messages, so a message the CLI folds into a running turn causes no phantom turn, and a turn the CLI starts on its own (e.g. a background-task notification) shows `working` and can be interrupted. Stage mapping: no usable `claudeBin` (absolute and executable, or on `PATH`), a host socket path over 103 bytes, or a spawn error → `spawn`; the host or its CLI ending, refusing the hello or the first message, or the link closing before the turn → `init`; no `ready` or no turn by `launchTimeoutMs` → `timeout`. A failure SIGTERMs the host's process group (SIGKILL after 2 s), removes the socket and, when `ready` had arrived, applies HL4 (the session stays asleep, never live) and closes its `hosts` row with `launch_failed`.
- **`load` normalisation:** a stored `holder: host` becomes `none` at boot (no link exists until story 2.3 reconnects); such a live hub session shows `host_unreachable`.
- **Socket-path limit:** host sockets live at `<home>/hosts/<sessionId>.sock`; macOS `sun_path` allows 103 bytes, so tests and e2e use `/tmp` homes and the launcher refuses longer paths at the `spawn` stage.
- **OQ-E02-1 answered** (`packages/core/fixtures/claude-2.1.333/host/interrupt-while-pending.json`, Claude Code 2.1.333, SDK 0.3.333): `interrupt()` while `canUseTool` is pending resolves in ~10 ms with `still_queued: []`; the CLI sends `control_cancel_request` for the pending request (the SDK aborts the callback's signal), writes an error `tool_result` and `[Request interrupted by user for tool use]`, and ends the turn `error_during_execution`; the tool never runs and an answer sent after the cancel is ignored. The host closes the request itself as `permission.closed {interrupted, by: core}` before the CLI's cancel arrives.
- **Async commands persist their outcome, rejections included**, after the run in their own transaction; a repeat while the first runs awaits the same promise (one in-flight map per API instance, shared by all four commands). A 500 is not stored.
- **Host env (Architect decision, supersedes the leak flagged in review):** a parent Claude Code session also exports `CLAUDE_PID` and `CLAUDE_EFFORT`, so a list of names is not enough. The launcher's host env and the env the host hands the SDK (`env` query option) both drop **every** inherited variable whose name starts with `CLAUDE_` or equals `CLAUDECODE`, and every `AGENT_HUB_*`; the launcher sets `PWD` to the root. The SDK then adds what the CLI needs itself (`CLAUDE_CODE_ENTRYPOINT=sdk-ts`, `CLAUDE_AGENT_SDK_VERSION`, …), and the host passes the SDK's spawn env to the CLI unchanged. A user-set `CLAUDE_*` variable such as `CLAUDE_CONFIG_DIR` therefore does not reach hub-launched agents either.
- **Stop within 10 s:** one 10 s deadline from the `stop` command; the interrupt (≤2 s) and the SDK's close come out of it, the CLI gets SIGTERM 2.5 s before the deadline and SIGKILL 0.5 s before it if still alive.
- **`maxHosts` counts each session once:** hosts that hold a live session (HL1 seen, no HL4; linked or not) plus launches in flight not yet holding one. A host view whose link is down is forgotten when its session goes not-live by any poll, probe or hook row (its host is gone with it), so it stops counting and a later revival shows holder `none`. A launch whose `ready` names a cwd outside every registered root (no roster session) fails at `init` and is cleaned up.
- **Spec fields `logDir` and `coreDev` (Architect decision: accepted; the arch-epic's "Spec on stdin" text is amended to match):** `logDir` (the arch's `logPath`) is the directory of `host-<sessionId>-YYYY-MM-DD.jsonl`; `coreDev` carries `AGENT_HUB_DEV=1` (stripped from the env) so `devMcpServers` is honoured only for a dev core. The host log adds `toolUseId` (an id) to `permission_request` lines. The host's exit 70 on an uncaught error stays untested (accepted).
- **512 KiB body limit for the text commands (Architect decision):** the global 64 KiB request limit must not refuse what the contract allows (100 000 characters of UTF-8 plus JSON overhead). `sessions.launch` and `sessions.sendMessage` get a per-route limit of 512 KiB and are exempt from the global declared-length check up to that; every other route keeps 64 KiB. Above the limit the answer is 400 `bad_request`.
- **Launch deadline covers every wait:** the hello wait and the first message's ack are bounded by the time left to `launchTimeoutMs`; reaching the deadline before `turn started` is stage `timeout`.
- **Host ack failures:** `not_accepting` maps to `session_not_working` (interrupt) or `channel_busy` (sendMessage); any other failure code (`sdk_error`, …) is 502 `channel_failed` for message, interrupt and stop. A stop of a held host whose link is down is 502 `channel_failed` too (documented in the E02 contract.yaml and `SessionsStop`).
- **Heartbeat after sleep:** a heartbeat tick far later than its interval (over 2× `pingMs`: timers were suspended, e.g. the Mac slept) only resets the silence baseline and pings, on both the host and the core side; a peer is dropped only after a full 60 s of silence measured while timers ran.
- **Hub titles after a core restart:** poll rows never give a session of origin `hub` an origin or a title, even when no host view exists yet (P1′ survives a restart).

## 2026-12-01 — Project history lists only sessions inside the project root

`listSessions({includeWorktrees: true})` also returns sessions of git worktrees outside the registered root. The hub leaves them out of the history list and never opens them, because they are another place on disk and isolation (spine AD-20) scopes a project to its root. The list now matches what "Open" can read. This settles the low finding deferred by E02 story 2.1.

## 2026-12-01 — User approves E02 stories 2.2 and 2.3; host limit stays 12

The user approved the plan checkpoints of E02 story 2.2 (launch an agent and talk to it from the hub) and story 2.3 (hub agents outlive the core and park when idle) as written. The `maxHosts` limit (12) counts only hub-launched session hosts; subagents run inside their session's CLI process and PhpStorm sessions have no host, so neither counts. The default stays 12 (one `claude` process of ~200–300 MB per host); `maxHosts` in `~/.agent-hub/config.json` raises it without code changes.

## 2026-12-01 — Metrics: build-time calls (E01 story 10)

- **Freshness is sampled by the event bus.** An event published inside `bus.withOrigin({source, sourceAt}, …)` is sampled once, right after the bus has called its listeners (the authenticated sockets write synchronously, so this is the first socket write), and only when at least one listener exists. Events published while a reconcile holds the bus are sampled at `release`, with `leftAt` = release time, when at least one control listener got the `resync`. Replays and events without an origin are never sampled. A negative delay counts as 0.
- **Origins:** hook → `hook:<Event>` at the ingress receive time; poll and failed poll → `poll` at the previous poll attempt's start (`previousStartedAt`, else its own start); registry → `registry` at the first file event behind the scan (`eventAt`, kept from the first event while a scan is pending), else at the signal time; command → `command` at request receipt (the command's after-commit events). While a reconcile runs (`onBegin` … `onFinish`), its poll, registry and probe signals are `reconcile` at the reconcile start. Probe outside a reconcile, sweep, history health and `device.paired` are unsourced.
- **Waits:** an episode opens when a session record enters `waiting` with none open (start = the signal's origin time, `origin` = its source, `detail` = `waitingFor`), keeps going through a `waitingFor` change, and closes at `max(start, source time)` when the record leaves `waiting`. A reconcile's own changes never close an episode; its waits step keeps those still `waiting` open and closes the rest at the step's time with `censored = 1`. Open episodes are reloaded at boot as from the previous run: until the first reconcile's waits step has run, any close of one (e.g. by a hook that arrives once the hook port binds) is censored, since its real end may lie in the downtime; the ones that step keeps open count as normal episodes afterwards. `projects.remove` closes its sessions' open episodes censored at command time (their `project_id` is already nulled by the foreign key, so memory keeps the project).
- **Weekly read:** ISO week in UTC, `from` inclusive, `to` exclusive; a week outside 1…52/53 of its ISO year (or before 1970) is 400 `bad_request`. Waits count episodes **started** in the week; open ones are left out. A null `waitingFor` is grouped as `unknown`, and a `waitingFor` whose episodes were all censored is listed with `count: 0` and `medianMs: null`. A freshness percentile is the upper bound of its bucket, so it can exceed `maxMs` in the lowest buckets. The read flushes the in-memory histograms first, so it always includes the current hour.
- **Poll-child CPU:** the poller runs `/usr/bin/time -p <claudeBin> agents --json` as its own process group (spawned `detached`); the timeout and shutdown kill the whole group. Only the last `user` and `sys` lines of stderr are parsed (the rest is never kept beyond a 64 KiB tail, never logged). `time` exiting 127/126 is reported as `spawn` `ENOENT`/`EACCES`, so a real `claude` exiting 127/126 would read the same. Unparsable output gives `cpuMs: null`: the poll still counts, with 0 CPU.
- **Load sampler:** starts with the other schedulers after the API binds (boot and the start reconcile are not in the first minute), writes its first row 60 s later, and resets its counters on each sample, also when the write fails (that minute is lost). `core.reconcile` takes its duration from the monotonic clock.
- **Load gate (`npm run load`):** a non-dev core (no stderr mirroring) with a fake `claudeBin` that is a Node script burning 120 ms of CPU (`process.cpuUsage`) per call; the RSS bound is 300 × 10⁶ bytes. Measured on this Mac (10 min, 10 busy sessions, 2 975 hooks, 165 polls): 0.58 % core CPU plus 2.78 % poll CPU = 3.35 % of one core, RSS max 103 MB.

## 2026-12-01 — History titles may echo prompt text and stay out of the store

The SDK's `summary` can fall back to a prompt, so a history title may contain session text. The core never persists or logs history titles. It reads them on request, caches them in memory for 30 s and serves them only to paired interfaces, like conversation content. AD-18 holds. This settles the low finding deferred by E01 story 1.9.

## 2026-12-01 — Recovery: build-time calls (E01 story 7)

- **Boot order:** store → hook ingress (hooks apply from here) → lock and `hook.url` → `reconcile(start)` → API and `admin.sock` → schedulers (retention, registry, poll, probe, wake tick). The registry, poller and probe are created before the reconcile and started after the API binds, so the first snapshot already reflects the reconcile and `Snapshot.core.reconciledAt` is its end time.
- **The registry is scanned before the reconcile poll** (the arch lists poll, then rescan). Rows apply after both anyway; scanning first lets P1 give `origin=plugin` on the reconcile poll instead of one signal later. The scan reads files only (its `capabilities` call stays fire-and-forget).
- **Reconcile steps and budget:** hold the event bus → registry rescan cut at `min(500 ms, remaining budget)` (`reconcile_step_timeout {step: "registry"}`) → `pollNow(reconcilePollTimeoutMs)`, on failure once more 300 ms later, each timeout capped by the remaining 5 s budget → probe tick → close waits (empty until story 1.10) → `reconciledAt` → release with `resync {reason: "reconcile"}`. A throwing step is logged by name and the bus is always released. Runs are single-flight: a wake during a run queues exactly one more run.
- **Held frames:** while a reconcile runs, events are numbered and kept in the ring buffer (replayable) but sent to no socket; at the end each socket gets one `resync {reason: "reconcile"}`. A socket that authenticates meanwhile gets `ready` and its replay as usual, then the resync.
- **`pollNow`** kills an in-flight poll child (its result is ignored), runs one poll through the normal delivery path (a failure counts towards `agentsPoll=failing`) and resets the cadence from its start; `start()` after it waits for the normal cadence instead of polling at once.
- **X1 is unchanged:** a successful reconcile poll already makes a missing stored live session with a dead PID gone at once; with a live PID it keeps the two-miss rule.
- **H15 reasons:** a `reason` outside the contract's closed `EndReason` enum, or none, is stored as `other` (asleep). The tombstone PID is the session's PID, else the hook's header PID; a tombstone with no PID still guards H4, and P2 matches only an equal numeric row PID.
- **Wake:** a 1 s tick compares Δwall with Δmonotonic; a gap above 30 s starts `reconcile(wake)`. `POST /admin/v1/debug/clock-jump {ms}` (integer 1…86 400 000; 202 `{}`) exists only with `AGENT_HUB_DEV=1` (404 otherwise) and adds `ms` to a wall offset that only the detector reads, so it drives the real detection path.
- **OQ-E01-2 (partly answered):** a harness session (the plugin's role) parked by closing stdin sends `SessionEnd` with `reason: "other"` (recorded in `fixtures/claude-2.1.333/hooks.json` and seen live in the recovery check); the Swttch plugin's own parking value is still unrecorded. Any value outside the ended set maps to asleep.
- **Harness facts on Claude Code 2.1.333:** `--resume <id>` in `-p` stream-json mode keeps the session id and runs under a new PID, but only for a session that had at least one turn (one that never had a turn exits with `error_during_execution`). A standalone `sleep 45` in Bash is blocked ("use run_in_background"), so the recovery check's long-running turn uses a `python3` wait allowed by an exact rule.

## 2026-12-01 — Follow a conversation: build-time calls (E02 story 1)

- **Locating a session:** a roster record whose project is still registered reads with `dir` = its stored `cwd` and its `live`; otherwise the first registered project whose history list (`ProjectHistory.locate`, the same 30 s cache) holds the id reads with the entry's own `cwd`, `live: false`. An entry whose `cwd` lies outside the root (a git worktree elsewhere, listed through `includeWorktrees`) is not read (404), although history lists it; an entry without a `cwd` reads with the dir that listed it. Session and agent ids must match `^[A-Za-z0-9_-]{1,128}$`; anything else is 404 without an SDK call. Reason: C5, never read outside registered roots.
- **Mapping details the arch-epic left open:** a user `image`/`document` block is a `user_text` marker (`[image]`/`[document]`), not `unrecognized`; an unknown block becomes `unrecognized {raw: {type: <message type>, subtype: <block type>}}`; `redacted_thinking` has `chars: 0`; a message without a uuid gets item ids `noid-<index>:<block>`. The recorded fixture (Claude Code 2.1.333, SDK 0.3.333) had no system rows, so `system_notice` is proven from mutated copies.
- **`subscribe` without `after` (or `after: null`) catches up from the start**, so an empty page's subscription misses nothing; it is a `reset` when that is above 500 items or 512 KiB. The same bound applies to every live update, not only to catch-ups. Refusals besides the contract's two: `transcript_unavailable` (a history list could not be read while locating) and `internal`.
- **Read triggers:** an admitted hook of the session (debounced 300 ms, no restart on further hooks), a change of its `transcript_path` (fs.watch, only while subscribed), and a safety poll that reads only when nothing else read the session since its previous tick (≤1 per 5 s). A `transcript_path` is used only when absolute, normalized, named `<sessionId>.jsonl` and under `$CLAUDE_CONFIG_DIR/projects` (else `~/.claude/projects`); the last 512 seen are kept in the conversation hub's memory only. Record mode redacts both transcript paths although the ingress whitelists them.
- **OQ-E02-3 settled:** the largest agent-hub transcript on this Mac (5.6 MB, 560 messages) reads in 21–37 ms in full (median 25 ms) and 21 ms from `offset: count - 1`, far under 200 ms. The slow-read fallback (1000 ms debounce) stays as a guard; live reads always use the offset.
- **Web rendering (AD-48):** `react-markdown` 10.1.0 with no remark/rehype plugins (no GFM tables yet); raw HTML shows as text; only absolute `http`, `https` and `mailto` URLs keep their link (relative links are inert too, so agent text cannot point at the hub's own `/api`); Markdown images render as `[image: alt]` text. The subagent trace view re-reads on a Reload button instead of polling while the link is `running`.
- **No-spawn proof in the e2e check:** the dev core's `claudeBin` is a wrapper that logs its PID and arguments before it execs `claude`; every child PID of the core sampled during the live turn must be a logged `agents --json` poll (process titles cannot tell them apart: the CLI shows only its version).
- **Fixture recorder:** the conversation turn asks for a foreground subagent (`run_in_background: false`); a background one hands back a task notification carrying a `/private/tmp` path.

## 2026-12-01 — User answers to E03 questions

- **Desktop alerts with every hub window closed (OQ-E03-2): option (a).** E03 shows no alert then; desktop notifications come only while the hub's Mac interface runs (AD-57). Revisit in E06 together with push. Reason: an alert with no hub window needs a push service or a core-side notifier, which E06 owns.
- **Persistent "always allow" rules: option (a).** The hub offers only Claude Code's own session-scope permission suggestions (destination `session`; they change nothing on disk) and never one that writes a rule file (AD-54). E03 story 1 builds them for hub-launched agents and story 2 for prompts held through the hook. Reason: the hub must not write permission rules into client projects or the user's settings.

## 2026-12-01 — Plugin enhancer: build-time calls (E01 story 8)

- **The `capabilities` request body is `{"sessionId": <an admitted entry's sessionId>, "action": "capabilities"}`**, sent as `POST http://127.0.0.1:<control.port>/internal/session-control` with header `x-ccg-token`, timeout 2 s. Swttch 0.39.1 answers `capabilities` before it looks at `sessionId`; the plugin's own forwarder always sends one, so the hub does too. No other action, route or method is called in E01 (E02 story 5 adds `send_message` and `interrupt`: see the 2026-12-02 entry "Steer PhpStorm sessions through the plugin"). Settles the arch-epic's deferred item.
- **OQ-E01-5: Swttch 0.39.1 reports no version.** Its reply is `{"ok":true,"actions":[...]}`. `meta.swttch_capabilities` stores `{"backends":[{"ownerPid","actions","version","checkedAt"}]}` with `version: null`, and doctor (story 1.11) shows "unknown". A later version that sends `version` is kept.
- **One call per backend, keyed by owner PID, port and token hash** (in adapter memory). A failed backend is asked again after 30 s or at once when its port or token changes. A pending first call does not count as failing.
- **The registry signal carries the full state on every scan** (admitted entries without `workingDir` or token, plus `health.swttch`); the reducer is idempotent. An entry counts only while its CLI and owner PIDs are alive.
- **The registry signal also upgrades `origin`** (`unknown`/`cli` → `plugin`), not only the next poll row, so `holder` and `origin` never disagree for up to one poll. `background` and `hub` sessions are never held (FB-7, 2026-12-06: a `hub` session without a host now is). A session with no PID yet matches by `sessionId`. `origin` never goes back from `plugin`.
- **Health precedence:** `disabled` (config; the dir is never read or watched) > `absent` (dir missing, or no `*.json`) > `failing` (a dir read error other than ENOENT, a file invalid on two scans in a row, an admitted entry without `control`, or the last `capabilities` call of a current backend failed) > `ok`. One bad read is ignored because the plugin writes entries non-atomically. With no registered project the dir is not read and health stays as it was.
- **Scans:** on start, every 3 s, and ~100 ms after a file event (the watch starts once the dir exists). The periodic rescan bounds a missed file event to 3 s, inside the 5 s holder target.
- **Process-tree CPU** (for E04) is one `ps -A -o pid=,ppid=,time=` after each 10 s probe tick, summed over each live session's PID and its descendants, kept only in the probe's memory (`treeCpuMs(pid)`). A `ps` failure keeps the previous sample.
- **Tests never read the real registry:** spawned and dev cores in tests point `swttch.registryDir` at a temp dir, and test ports come from the OS (no fixed ranges; see "Test ports").

## 2026-12-01 — Installer: build-time calls (E01 story 6)

- **The installed hook command passes the state dir as the shim's third argument:** `<stateDir>/bin/agent-hub-hook <Event> <maxTimeSec> <stateDir>`, unlike the arch-epic sample (two arguments). Reason: the shim's fallback `$HOME/.agent-hub` follows the hooked `claude` process's `HOME` and ignores `AGENT_HUB_HOME`, while the core under launchd uses the plist's `AGENT_HUB_HOME`; the explicit argument keeps both on one home, and lets the criterion-9 test run a real-`HOME` `claude` against a temp install. Arguments are shell-quoted only when they need it.
- **A group is ours when every hook's `command` starts with the shim path (plain or single-quoted) followed by a space or the end.** A longer file name sharing the prefix (`agent-hub-hook-x`) is not ours. Reason: C4, never remove a foreign hook.
- **`AGENT_HUB_PORT_OFFSET` goes into the plist only when non-zero**, so the launched core and the install's `/api/meta` wait use the same ports.
- **The manifest adds `claudeDirCreated`** (additive): uninstall removes `~/.claude` again when install created it and it is empty, so an absent `~/.claude` stays absent. A re-install whose current settings hash equals the manifest's `postSha256` carries forward `preSha256`, `backupPath`, `settingsWasAbsent` and `claudeDirCreated`; every run with an existing file still writes its own backup. `version` is the CLI package version.
- **Exact restore needs a backup without an `agent-hub` group**; otherwise uninstall strips semantically. Install-time strip keeps an emptied event array or `hooks` object in place (byte-identical re-runs); uninstall drops only containers its own removal emptied.
- **The CLI mirrors three config keys** (`apiPort`, `hookPort`, `claudeBin`, with the core's defaults and the port offset) instead of importing the core, which would pull Fastify into the CLI. `claudeBin` is resolved to an absolute path (`~/.local/bin/claude`, else `PATH`) so the plist's `PATH` can name its directory.
- **Preflight passes a port held by a process whose `/api/meta` parses as `Meta`** (our core); a symlink at `~/.local/bin/agent-hub` is replaced, a regular file there fails preflight. A dangling symlinked `settings.json` fails preflight.
- **`launchctl bootstrap` is tried up to 3 times, 1 s apart**, since a service still going down after `bootout` can refuse it once. A failed bootstrap or a core that does not answer `/api/meta` within 10 s exits 1, names `logs/launchd.err.log` and leaves the installed files in place.
- **Uninstall removes the state dir only when it holds an agent-hub file** and is neither the home folder nor above it, guarding a mistaken `AGENT_HUB_HOME`. The `~/.local/bin/agent-hub` link is removed only when it points to this checkout's CLI.
- **Tests inject every system call through an `InstallContext`** (paths from `HOME`/`AGENT_HUB_HOME`, `launchctl`, node version and path, the built core), never through production environment variables.

## 2026-12-01 — Remove sessions and project history: build-time calls (E01 story 9)

- **History `lastActivityAt` and the `historyDays` cut use the merged time**, the later of the transcript's `lastModified` and the hub's `last_activity_at`. Reason: no listed item shows a time older than `historyDays`.
- **The 30 s cache holds only the SDK merge; the hub join runs on every request.** Reason: a removal or a session going live shows at once, while the SDK is still read at most every 30 s per project. A newly stored `cwd` under the root invalidates the cache.
- **`sessions.remove` sends `session.removed {user}` whenever the call newly sets the flag**, even for a session already past the roster window. Reason: a session that crossed the window after the last sweep is still shown on clients, and setting the flag stops the next sweep from sending `aged_out`. Clients ignore removals of rows they do not hold. Removing an already removed session is accepted silently and keeps the first `removed_at`. A removed session keeps its flag through polls and restarts; only row R1 clears it.
- **`aged_out` is decided against the previous sweep.** The roster remembers when it last swept (starting at load); each hourly sweep emits for sessions that were in the roster then and are not now. A session already outside the window at start gets no event, and a snapshot taken between sweeps already leaves it out.
- **The sweep prunes roster memory with retention's rule** (not live, `lastActivityAt` older than `historyDays`). Reason: closes story 1.4's open finding without a hook from retention into the roster.
- **`health.history` lives in the roster beside `agentsPoll`.** The history service reports each SDK read's outcome as a `historyHealth` signal, so one health getter and one `health.updated` path serve snapshots and events.
- **A history item the hub knows under another project is left out**, and an unknown session's `relativeCwd` comes from its own `cwd` when that is under the root, else from the directory it was listed under (a git worktree outside the root). Reason: `includeWorktrees: true` can list sessions of other worktrees.
- **The SDK is a dependency of `packages/core` (runtime, imported lazily on the first history read) and of `e2e` (the fixture recorder), pinned to exactly 0.3.333.** npm also installs its declared peer dependencies.

## 2026-12-01 — User approvals during the E01 build

- **Story 1.6 (installer) approved** by the user at its plan checkpoint, as written.
- **Permission prompts of hub-launched agents until E03:** option (a). They show as waiting and can only be interrupted until E03 adds answering; E02 adds no allow/deny of its own.
- **E02 defaults accepted by the architect:** an idle hub agent stops after 60 min (its host stays), at most 12 hosts, launches inherit the user's permission mode, `bypassPermissions` stays off, no separate UX design (the conversation is a panel beside the sidebar), and `agent-hub uninstall` leaves running hub agents alone unless `--stop-hosts` is given.
- **Standing permission:** the user allows all operations on this project that do not break unrelated functionality. BMad checkpoints for people (high-risk plan approvals, manual acceptance) still apply, and nothing is pushed without asking.

## 2026-12-01 — Hook fast path: build-time calls (E01 story 5)

- **The census and `health.lastHookAt` count admitted hooks only.** A hook whose `session_id` is unknown and whose `cwd` is under no registered root leaves no trace: no row, log line, census entry, `lastHookAt`, event or record line. Reason: AD-4, outside sessions are never stored or logged.
- **`health.updated` carries a new `lastHookAt` at most once per 60 s** (and for the first hook after start). The snapshot always has the current value. Reason: a heartbeat per hook would fill the 2,000-event replay buffer, and the 10-minute no-hook banner only needs minute precision.
- **A core with no valid `hook.token` creates one** (`Authorization: Bearer <43-char base64url>`, mode 0600) and keeps it across restarts; `agent-hub install` (story 1.6) reuses it. Reason: dev and end-to-end homes work without the installer.
- **Any hook with a non-empty `session_title` sets `title`**, not only `SessionStart` (arch-epic title precedence: hook title first).
- **Dev record mode:** with `AGENT_HUB_DEV=1` and `AGENT_HUB_HOOK_RECORD_DIR`, the ingress appends each admitted payload as a JSON line, keeping whitelisted values and replacing every other top-level value with `"<redacted>"`. `e2e/src/record-fixtures.ts` keeps `$SANDBOX` paths only. Ignored on a non-dev core.
- **Shuffle model for reducer replays:** each hook is delivered at its fire time plus a random delay in [0, 500 ms); a synchronous `PermissionRequest` is delivered before any hook fired after it, because Claude Code waits for its answer. Under this model the recorded sequences end in the same state in any order. A fully free permutation is not order-independent (a `PermissionRequest` after its own `PostToolUse` would leave a false wait), and that cannot happen.
- **Only the 11 E01 event names are accepted on `/hook/v1/<Event>`** (any other name gets 404). The core keeps them as a constant list, and a test keeps it equal to `packages/hook-shim/events.json`.
- **A hook-created session gets `startedAt` from its first poll row.** H1, H3 and H5 create or revive a session without it, so P4 also fills `startedAt` while it is null. Rows X1 and X2 drop the gone process's open tools and wait owner.

## 2026-12-01 — Poll-driven roster: five build-time calls (E01 story 4)

- **A session's `cwd` and `relativeCwd` are fixed at first sight**, like its `projectId` (AD-34). Later poll rows do not change them. Reason: history (story 1.9) lists sessions by their start directory, and a moving `cwd` would split one session across directories.
- **`health.updated` fires only when `agentsPoll` changes.** `lastPollAt` (wall start of the last successful poll) refreshes silently; it shows in snapshots and in the next `health.updated`. Reason: a 4 s heartbeat event would fill the 2,000-event replay buffer with noise.
- **No `claude agents --json` poll runs while no project is registered.** Reason: nothing could be admitted, and the output lists every session on the Mac, so reading it for nothing only adds exposure and CPU.
- **Recorded fixtures replace the `<repo>/sandbox` prefix with `$SANDBOX`.** Tests substitute a temp root. Reason: fixtures stay portable and carry no user path.
- **A failed write-through still publishes the events.** The roster's memory, and so the snapshot, already holds the change; `roster_write_failed` is logged. Reason: clients must stay consistent with the snapshot they can load. Known effect: `projects.remove` lists the sessions to remove from `hub.db`, so a session whose insert failed gets no `session.removed` (clients still drop it on `project.removed`).
## 2026-12-01 — E03 technical design (AD-50…AD-60)

The [E03 arch-epic](../_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md) and its `contract.yaml` (additive API v1: attention requests, the `attention.answer` command, the ingress hold protocol) settle what the spine deferred to E03. The [e03-probe spike](../spikes/e03-probe/README.md) supplies the facts.
- **AD-50:** one attention domain; requests move only by compare-and-set (`open → answered_in_hub | answered_elsewhere | gone`); hook requests are matched to their `tool_use_id` through the preceding `PreToolUse`.
- **AD-51:** events and the snapshot carry request metadata only; the text a card shows is fetched by request and stored only while the request is open.
- **AD-52:** `PermissionRequest` is held for up to 24 h (`timeout: 86400`) and released by the hub as soon as the prompt is answered elsewhere. At expiry Claude Code cancels the hook and the prompt stays at its own host.
- **AD-53:** "answered elsewhere" comes from resolution hooks with the matched `tool_use_id`, the agent's next hook, or the poll. A closing hook connection alone is not an answer.
- **AD-54:** answers are routed by channel (host socket, held hook, plugin route). The hub offers allow once, deny with a message, and only session-scope suggestions; it never edits tool input and never writes permission rules.
- **AD-55:** `AskUserQuestion` is answered through `updatedInput.answers` on every channel.
- **AD-56:** after a restart, wake or hook expiry, open requests are re-classified; released plugin prompts may use the plugin's `answer_tool` route; the hub never answers on its own.
- **AD-57:** desktop notifications come from the hub's own Mac interface (content-free, Dock badge), with no push service.
- **AD-58:** a turn that ended in error is a session mark, not an attention request.
- **AD-59:** attention requests are the OKR-1 and OKR-2 source for approvals and questions, with a "desk" flag.
- **AD-60:** doctor and the end-to-end check gain E03 steps.

## 2026-12-01 — E03 validation: poll-only questions and the `answer_tool` check

- **A poll-only "input needed" wait is a question answered at its host** (architect, binding). Claude Code reports an open `AskUserQuestion` as `waitingFor: "input needed"`; when no held hook or host request exists, the hub lists it as `kind: question` with no answer payload and shows where to answer. The E03 arch-epic (AD-50, AD-55) and its contract say so.
- **OQ-E03-1 approved:** the E03 manual acceptance may call the plugin route `answer_tool` once on agent-hub's own PhpStorm session, under the standing permission above ("User approvals during the E01 build").
- **The first-week OKR-2 reading belongs to E03's closure**, not to its last story.

## 2026-12-01 — The hub never treats a closed hook connection as an answer

When the user answers a permission prompt in PhpStorm (the session's stdio host), Claude Code keeps the hub's `PermissionRequest` hook running until the hook times out or the CLI exits, and a hook answer sent after that is ignored (e03-probe b1, b1b). A deny in PhpStorm fires no `PostToolUse`, `PostToolUseFailure` or `PermissionDenied` (b3). So the hub detects answers given elsewhere from the matched `PostToolUse`, the agent's next hook and the poll, and releases its held hook itself. This refines the spine AD-10 signal list.

## 2026-12-01 — E02 technical design (AD-37…AD-49)

The [E02 arch-epic](../_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md) and its `contract.yaml` (additive API v1 and the session-host socket protocol) settle what the spine deferred to E02. The [e02-probe spike](../spikes/e02-probe/README.md) supplies the facts.
- **AD-37:** two new workspaces, `session-host` and `mcp-share`; host protocol schemas live in `contract`.
- **AD-38:** conversations are read through the SDK on demand and streamed only to subscribed clients, as unsequenced frames. The SDK reads spawn no CLI and take about 2 ms.
- **AD-39:** each session host runs detached in its own process group with a clean environment and a socket that doubles as its lock. It stops after 60 min idle, but never while a permission request is pending.
- **AD-40:** holder `host` is added. The router table is concrete, and every session carries `steer` (what the hub can do with it). Terminal and `--bg` sessions stay unsupported.
- **AD-41:** launch happens only at a registered project root, with a session id picked up front, at most 12 hosts, and a 20 s timeout.
- **AD-42:** continue only when nothing live holds the session.
- **AD-43:** for hub-held sessions, host frames drive the state (reducer rows HL1–HL6).
- **AD-44:** the host is the socket server, keeps pending requests while the core is away, and replays them.
- **AD-45:** artifacts are recorded from the `PostToolUse` hook and served read-only, confined to the session's project.
- **AD-46:** answer origin for OKR-1 is matched by prompt hash. No text is stored.
- **AD-47:** the installer adds the MCP server through `claude mcp`, adds the allow rule, and sets `AbandonProcessGroup` in the plist.
- **AD-48:** one safe Markdown renderer.
- **AD-49:** doctor and the end-to-end check gain E02 steps.

## 2026-12-01 — A second writer is detected, not prevented

The Claude CLI does not refuse a second process on a session that is already live. A terminal `claude -p --resume` of a session held by a session host ran its own turn, and the conversation forked without any warning (e02-probe spike e). So the hub never starts a second writer itself: it continues a session only when nothing live holds it. When a second writer appears anyway (for example the user resumes the session in PhpStorm), the hub flags the session with `warning: second_writer` and stops neither process. Settles the spine's deferred second-writer row.

## 2026-12-01 — Hub-launched agents start with a clean environment

The session host strips every `CLAUDE_CODE_*`, `CLAUDECODE`, `CLAUDE_AGENT_SDK_*`, `CLAUDE_PROJECT_DIR` and `AGENT_HUB_*` variable before it starts the CLI. The SDK passes the parent's environment through unchanged: a host started from inside a Claude Code session handed that session's id and messaging socket to the new agent (e02-probe). Without the strip, a dev core started inside Claude Code would break isolation (INV-4).

## 2026-12-01 — Plugin route `send_message` proven on agent-hub's own session (UQ-4)

The plugin's `/internal/session-control` `send_message` delivered a test message to agent-hub's own idle PhpStorm session. The agent answered within 3 s, and the transcript shows the message as a plain user message. The auto-mode classifier did not refuse the call this time. The hub uses the route to message and interrupt plugin-held sessions, gated by `capabilities` (AD-40).

## 2026-12-01 — The web client redials a silent event socket (extends AD-31)

After 60 s without any frame the client shows `stale` and sends a `ping`. If nothing arrives within 10 more seconds, it drops the socket and reconnects with `resume`. Reason: the core pings every 25 s, so that much silence means the link is dead (for example a sleeping Mac or a dropped tunnel). A dead link can stay "open" in the browser for minutes, and without a redial a phone would show stale data indefinitely.

## 2026-12-01 — E01 technical design (AD-24…AD-36)

The [E01 arch-epic](../_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md) and its `contract.yaml` (API v1 for E01) settle what the spine deferred to E01:
- **AD-24:** npm-workspace repo; Biome for lint, Vitest for tests.
- **AD-25:** one state reducer whose transition table alone defines session state.
- **AD-26:** the sidebar shows live sessions and those active in the last 48 h.
- **AD-27, AD-28:** the hook shim and ingress protocol, plus the installer and LaunchAgent `local.agent-hub.core`.
- **AD-29:** a Unix admin socket for the CLI.
- **AD-30:** the pairing and token rules.
- **AD-31:** the event stream replay buffer.
- **AD-32:** the SQLite store with STRICT tables and forward-only migrations.
- **AD-33:** the metrics schema.
- **AD-34:** project registration rules.
- **AD-35:** the doctor drift baseline.
- **AD-36:** the end-to-end check runs its own `claude -p` sessions in an ignored `sandbox/`.

## 2026-12-01 — Polling cadence amended (spine AD-4)

`claude agents --json` is polled every 4 s while a registered session is busy and every 15 s otherwise, down from 2 s / 10 s. A poll is also triggered 300 ms after attention hooks. The CPU of the poll calls (~0.12 s each) now counts toward the hub's ≤5% load budget. Hooks keep fast transitions within OKR-4 Good; the poll path stays within Passable (≤5 s).

## 2026-12-01 — User answers to the architecture questions (UQ-1…UQ-8)

- **Tunnel (UQ-1):** Tailscale with `tailscale serve`; the Mac gets a neutral machine name. Never Funnel.
- **Phone (UQ-2):** Android. The mobile interface is the PWA (AD-21), installed from Chrome. No native app.
- **Install rights (UQ-3):** the hub installer may change `~/.claude/settings.json` (hook block, allow rule), add the user-scope MCP server and the LaunchAgent.
- **Plugin route test (UQ-4):** allowed at E02 start, limited to agent-hub's own PhpStorm sessions.
- **Hub-launched agents (UQ-5):** they run in the session host and are not visible in PhpStorm; accepted.
- **Isolation (UQ-6):** `crossSessionInbound: "refuse"` set in `~/.claude/settings.json`; session listing stays on.
- **Phone alerts (UQ-7):** content-free pushes through the platform push service (on Android: Web Push via Google's service) are accepted.
- **History (UQ-8):** `cleanupPeriodDays: 90` set in `~/.claude/settings.json`.

## 2026-12-01 — Initiative architecture spine adopted

The [architecture spine](../_bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md) fixes the stack, the module boundaries and decisions AD-1…AD-23 for all epics. Each epic's arch-epic builds under it and settles only what the spine defers. Questions UQ-1…UQ-8 there were answered by the user (entry above).

## 2026-12-01 — Stack: TypeScript on Node 26 LTS, one web client

Core, session host, CLI, MCP server, API contract and web client are TypeScript on Node 26 LTS in one npm-workspaces repo: Fastify 5 with WebSocket, built-in `node:sqlite`, zod, React 19 with Vite, and the Claude Agent SDK. The hook shim is POSIX `sh` + `curl`. One language keeps the API contract a single shared package; the Agent SDK and MCP SDK are TypeScript-first; Node is already on this Mac. Spine AD-23.

## 2026-12-01 — Hub-launched agents run in a detached session host

The hub launches and continues agents through a separate session-host process per session, driving the official Claude Agent SDK with cwd at the project root and the project's settings loaded. It does not launch through `claude --bg`, a child process of the core, or the plugin's `start_session`. Reason: `--bg` has no documented way to message, interrupt or approve without a TTY; a core child dies with the core (INV-6); `start_session` needs PhpStorm and is undocumented. Spine AD-2, AD-9.

## 2026-12-01 — Hub hooks are command hooks through a silent shim

The hub installs one hook block in `~/.claude/settings.json`, all `command` hooks calling `agent-hub-hook`, which exits 0 silently when the hub is down. Only `PermissionRequest` blocks. `http` hooks are not used: the launch probe showed they put a visible "hook problem" notice into every session when the hub is down. Spine AD-5, AD-6.

## 2026-12-01 — Sources of truth for agent state

`claude agents --json` is authoritative for liveness and waiting state; hooks give fast transitions; the Swttch registry tells who holds a session; conversation content is read through the Agent SDK's session functions inside one transcript adapter. Sessions are keyed by session id, and a missing process means asleep, not ended. `~/.claude/sessions/` is not read, and JSONL is not parsed outside the adapter. Spine AD-3, AD-4, AD-7, AD-8.

## 2026-12-01 — Core interface: HTTP commands, one WebSocket stream, device keys

Interfaces use `/api/v1`: JSON queries and idempotent commands over HTTP, and one WebSocket event stream with boot epoch and sequence numbers for resume. Inside v1 only additive changes are allowed. Every interface, including the Mac's own UI on loopback, authenticates with a device key pair paired through a one-time code; loopback gets no trust, so agents on the Mac cannot call the API. Settles PRD OQ-1. Spine AD-11, AD-12.

## 2026-12-01 — The core listens on loopback only

The interface API and the hook ingress bind `127.0.0.1` on separate ports; only the interface API may sit behind a tunnel, which terminates TLS. Tailscale Serve is the reference setup; the final tunnel choice is the user's (UQ-1). Spine AD-13.

## 2026-12-01 — Artifacts are shared through a user-scope MCP tool

Agents share files with the hub by calling `share_artifact` on a user-scope MCP server `agent-hub`. The core records the share from the tool's `PostToolUse` hook, accepts only paths inside the calling session's project, and stores an index, not file copies. Nothing is written into client projects. Settles PRD OQ-2. Spine AD-14.

## 2026-12-01 — Watchdog, push and metrics rules

- The watchdog tracks only subagents with a `SubagentStart`. A tool call whose process tree still uses CPU is not silence. It asks for status only through a live, non-asleep session's own channel, and keeps ask and flag within the 10-minute OKR-3 band. Spine AD-15.
- Push notifications carry no session content. Spine AD-19.
- The core records every OKR measure itself. Spine AD-22.

## 2026-12-01 — MVP scope, epic order and acceptance floor (PRD)

The agent-hub MVP is defined in the [initiative PRD](../_bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md). Acceptance floor: the user leads several agents in different projects through the hub without opening PhpStorm. Epic order:
1. E01 Session roster.
2. E02 Steer & launch.
3. E03 Attention & approvals.
4. E04 Subagent watchdog.
5. E05 Meadow view (later).
6. E06 Remote interfaces & mobile app (last).

The user alone judges success; OKR bands are a starting point to tune in practice.

## 2026-12-01 — One core on the Mac, every UI is a network client

All hub logic lives in a core that runs where the agents run (the Mac) and reads them directly. Interfaces hold no logic and talk to the core only over the network: the Mac UI, a Windows PC, the mobile app, and later richer visualisations. This replaces the earlier idea of hubs switching between sending and receiving modes. Each epic carries both its core and its interface part. Reason: one protocol for every device, and a UI can be replaced later without touching the logic.

## 2026-12-01 — The hub is a full conversation client

The hub shows each agent's full conversation stream, not only its status. Remote interfaces can answer agents and grant permissions, not only watch.

## 2026-12-01 — Answer anywhere

The user may answer an agent in the hub or in PhpStorm. The first answer wins, and the hub picks up an answer given elsewhere within seconds (PRD OKR-4). Verified feasible: a `PermissionRequest` hook decision resolves the plugin's card (`spikes/hook-probe/README.md`).

## 2026-12-01 — Artifacts are shared explicitly by the agent

The hub shows only the artifacts an agent chooses to share for review: a results document, or documents it refers to in chat. It never lists every changed file, since there can be countless and they would overload the hub.

## 2026-12-01 — Agents never depend on the hub

Agents do not react to the hub's state. When the hub fails or restarts, or the Mac sleeps, agents behave as if there were no hub. On recovery the hub re-reads agent processes and restores statuses. It never resumes an agent on its own: an agent asleep after Mac sleep is shown as asleep.

## 2026-12-01 — Stuck detection asks before it flags

Long silent work is normal: database imports take about 40 min, and autonomous runs about 30 min. The user grows uneasy around 60 min. Before flagging a working agent as stuck, the hub asks it for its status where possible, and it never messages an asleep agent. Thresholds are tuned in practice.

## 2026-12-01 — Meadow view comes after the base epics

The planned rich UI is a 2D meadow:
- agents appear as slimes coloured by project, and subagents as small slimes circling them;
- animations show thinking, writing, searching, sleeping, calling the user, and appearing or vanishing;
- a sidebar groups agents by project.

Until then the MVP UI is the structured sidebar alone. The core must expose each agent's activity kind and each project's colour.

## 2026-12-01 — Hub start at login is configured by the user

The hub must start cleanly at login. The user sets up the macOS autostart separately.

## 2026-12-01 — Global access only through a private tunnel

Remote interfaces (another PC, the mobile app) must work from anywhere, or they lose their point. They connect through a private tunnel authenticated by keys, e.g. self-hosted WireGuard on the user's static IP, or Tailscale. The hub never listens on a public port. Refines "Anthropic Remote Control is not used".

## 2026-12-01 — Anthropic Remote Control is not used

Remote Control stores the session transcript on Anthropic servers while connected. The user's sessions handle security-sensitive client data, so phone access must come from the hub itself over a private network. See G2 in [requirements.md](requirements.md).

## 2026-12-01 — Discovery is scoped to registered project directories

The user registers project directories in the hub. The hub picks up any agent started in those directories automatically; it does not need to track sessions elsewhere.

## 2026-12-01 — Local untracked project files may be changed

For hub integration, agents may add or change local, untracked files in client projects (e.g. `.claude/settings.local.json`). Tracked files stay untouched. Name the project before touching it.

## 2026-12-01 — The PhpStorm entry point is the "Claude Code with GUI" plugin

The user works through this plugin, not the IDE terminal. Integration must support the sessions it spawns (see [environment.md](environment.md)).

## 2026-12-01 — Research before building

Adopt an existing tool where one fits; build only the gaps. Hub tools research: `_bmad-output/research-claude-code-agent-hub-tools/`.

## 2026-12-01 — Languages

Code, comments, commits and documents in English; conversation with the user in Ukrainian.

## 2026-12-01 — Global machine changes are allowed

Agents may install global tools and change `~/.claude/` settings, hooks and MCP config without asking first.

## 2026-12-03 — Subagent permission pause also ends when the roster leaves the prompt

Amends E04 AD-64: besides the subagent's own end hooks and the E03 resolution, a roster record leaving `waiting`/`permission_prompt` ends every subagent pause of that session, because approvals in a terminal or PhpStorm send no hook.

## 2026-12-03 — Doctor's remote section and the `projectNames` census field

E06 AD-78: live `agent-hub doctor` appends `remote.*` checks that run only `tailscale status --json`, `tailscale serve status --json`, `tailscale funnel status` and `lsof -nP -iTCP -sTCP:LISTEN -a -p <corePid>` through one allowlisted exec seam; `agent-hub remote setup` only prints the steps. The census gains an optional `projectNames` list so doctor can compare the tunnel machine name with registered project names locally; the names are never printed.

## 2026-12-03 — E03 story 2: held PermissionRequest, build-time calls

Builder decisions for the held hook (AD-50, AD-52, AD-53, AD-54), none of which changes the contract:
- **TTY probe (risk 1) passed, so the D2 (a) variant is not built.** In a pseudo-terminal (`script -q /dev/null`, Claude Code 2.1.335, haiku, default mode) the terminal's own "Do you want to proceed?" dialog was on screen when the hub's request opened (`channel hook`) and stayed answerable while the hook was held; answering `1` at the terminal resolved the request `answered_elsewhere`. The domain keeps the `holdTerminal` option (default true) so the variant is a one-line switch if a later Claude Code release makes the terminal wait for its hooks.
- **AskUserQuestion hooks are released at once until story 3.3.** A `PermissionRequest` for `AskUserQuestion` opens nothing and answers `204`; its wait shows up as a poll-only `question` (`channel none`, empty `questions`).
- **A held request opens once matched, or after `attentionMatchWaitMs` (500 ms) unmatched.** An unmatched request gets its `toolUseId` later through `attention.updated`. Matching treats a missing prompt id or input hash on either side as "cannot contradict".
- **The hold is keyed by a `hold_<n>` id, not the `att_` id**, because the connection exists before the request does; the domain stores it per request. `HeldHooks` (`adapters/hook-ingress/held.ts`) is the only owner of held connections; the core releases all of them before any listener closes, on shutdown and on every boot failure path.
- **AD-53 side effects accepted.** A later `PreToolUse` or `PostToolUse` of another tool call of the same agent resolves the request as answered elsewhere, as the arch lists it; parallel tool calls can therefore resolve a still-open request early. The poll then re-opens it as a poll-only request (`channel none`) while the session still waits.
- **Not-live and asleep sessions end non-host requests as `gone`/`session_end`** (checked after every signal, after the roster). Host requests keep story 1's HL4 handling.
- **`answerAt`** (only while `channel none`): holder `host` → `host`; holder `plugin` or origin `plugin` → `phpstorm`; origin `background` → `background`; anything else → `terminal`. Computed from the roster in the summary, never stored.
- **Poll-only requests** open when a poll lists a live, non-host session as `waiting` with `permission_prompt` (kind permission, tool from the last `PreToolUse` else `unknown`) or `input_needed`/`question` (kind question), no request of that kind is open, the last state hook is at least `hookGraceMs` old and the poll started after the session's last resolution. They resolve as answered elsewhere when a later poll no longer shows the wait.
- **`attentionHoldSec` is not a config key**: the hold length comes from `events.json` (`timeoutSec`/`maxTimeSec`), which the installer writes and doctor compares; `attentionMaxHeld` (200) and `attentionMatchWaitMs` (500) are config keys.
- **Doctor `install.hold`** ("PermissionRequest is held 24 h") joins the install checks: the installed agent-hub `PermissionRequest` hook must carry `timeout` equal to `events.json` `timeoutSec` and must not be `async: true`. `doctor --fixture` reads an optional `settings.json` in the fixture dir and runs only this check on it; without it the check is skipped like the other install checks.
- **e2e hygiene.** The harness, the dev core and the TTY probe drop inherited `CLAUDE*` variables (`cleanClaudeEnv`): a child `claude` that inherits `CLAUDE_CODE_CHILD_SESSION` is not registered in `claude agents --json`, so the roster would mark it asleep. Raw `hub.db` bytes are not scanned for the tool input (SQLite keeps freed page bytes until overwritten); the scan covers every row through SQL, the logs, events and the replay buffer, and the raw file only for text that is never stored (the typed deny message), as in story 1.

## 2026-12-03 — HL6 amended: the wire shows the second writer's state while the host is idle (FB-8)

Fixes backlog FB-8 (branch `fix-fb8-state`). Root cause, from the live hub's log and store: the user continued a session in the hub, then answered it in PhpStorm, which resumed it in a second `claude -p --resume` process; HL6 kept "state still follows the host", so that process's hooks and its `busy` poll row were dropped and the session stayed `idle`. The stored record keeps the host's state, `pid` and holder (a second writer's hooks and poll rows never change them). The roster also tracks the second writer's own state from its main-agent hooks and its poll row (same grace rule as P6/P7; any live foreign-PID hook adopts it as the writer when none is set), and `wire()` and `anyBusy()` show it while a host-held session's record is `idle`. Host `working`/`waiting` always wins; the overlay drops when the writer is cleared.

## 2026-12-03 — E03 story 3: questions answered in the hub, build-time calls

Builder decisions for AD-55; none changes the contract (`answers`, `questions` and `invalid_answers` already existed). This supersedes story 2's "AskUserQuestion hooks are released at once".
- **Answers are validated as an exact key set by question text**: allow needs one non-empty text per question and no other key, else `400 invalid_answers` (the request stays open, nothing is sent). Values are free text, so "Other" is accepted; a request with no parsable question can never be allowed.
- **Joining is the client's job.** The web form builds the strings (single: the label; multi: labels joined ", " in option order; "Other": the trimmed text); the core never interprets values.
- **Deny plus `answers` is `400 bad_request`**, as is `answers` on a permission request. Decline is a plain deny with the default message.
- **The domain builds the routed input** (`{...input, answers}`), so the host and hook channels share it and `approval-responder` is unchanged.
- **P5′ is a late-bound guard**: the roster option `hasOpenQuestion(sessionId)` reads the attention domain (host or held-hook question, also one still waiting for its `PreToolUse`; not a poll-only question). A poll `waiting`/`input needed` for such a session keeps or sets `waitingFor: question`, in the agree branch and the P6/P7 move; writer rows (FB-8) are untouched.
- **The conversation view pins one card per open request of the session** (subagents' included) above the composer, rendered by the same `AttentionRequest` component as `/attention/:id`; the session row mark is `?` while `waitingFor` is `question` or `input_needed`, else `!`.

## 2026-12-03 — E03 story 4: prompts survive restart, wake and hook expiry, build-time calls

Builder decisions for AD-56 (and the D1 answer recorded above: `pluginAnswerFallback` defaults to `false` until story 3.6's manual acceptance); none changes the contract (`route` and `AnswerAt` already existed).
- **Raw input is stored while a request is open: `input_json` (migration `0011`).** It holds `{input, suggestions}` (the tool input and Claude Code's suggestions as received), is written on insert and reopen, and is nulled in the resolving statement and by retention, exactly like `detail_json` (AD-18). A row written before `0011` reloads with `input: {}` and is never route-eligible; its host row is refreshed from the host's `ready.pending`.
- **Boot reloads instead of sweeping.** `AttentionDomain.boot()` loads every open row into memory (source `host` / `hook` / `poll` from its columns, `holdId` null, `reloaded: true`), emits nothing and sends nothing; `sweepOpenAttention` is gone. Reloaded rows are skipped by the poll rules and the liveness check until the reconcile settles them.
- **The reconcile gains a step `attention`**, after `subagents` and before `waits`, sync and send-nothing. A reloaded row whose session is not live, asleep or ended is `gone`; with a successful reconcile poll, a non-host row whose session is not `waiting` (or waits for the other kind) is `answered_elsewhere`; both with `resolvedBy: reconcile`, which is used only when the poll succeeded for the second case. A failed or skipped poll keeps the row open (AD-53 rules apply later, `closedMono` = boot). Live host rows are left to E02's `ready.pending` rule.
- **Channel classification (AD-56):** `hook` while a connection is held, else `route` when eligible, else `none` (`answerAt` computed as before). It runs at the reconcile step (also on wake, where held hooks stay `hook`), when a held connection closes (hook expiry or a lost shim), on every registry signal for released rows, and when a late `PreToolUse` gives a request its `toolUseId`.
- **Route eligibility is a pin set**, checked at classify time and again in `SwttchRegistry.send`: roster holder `plugin`; route state `ok`; `answer_tool` in the backend's `capabilities`; backend version `0.39.x`, read from the entry's `owner.argv1` path (`…/claude-code-gui/<version>/backend/…`; the `capabilities` reply's `version` is optional and unproven on 0.39 (OQ-E01-5), so the pin reads the backend path in `owner.argv1`); the call's `toolUseId` known; `pluginAnswerFallback` on; no route failure on this request. Any other or unreadable version fails closed to `none` (`answerAt: phpstorm`).
- **Route failures are sticky except busy.** `409` (busy) keeps `route`; `404` (`not_holding`) rescans the registry and marks the request `gone`; any other failure (5xx, refused, timeout, `missing`, `failing`) answers `502 channel_failed`, sets the request to `channel none` for good and publishes `attention.updated`. No other route action is added.
- **A route request offers no session-scope suggestions.** The route body has no place for `updatedPermissions`, so an allow sends none and a `suggestionId` is `400 bad_request`; the web card hides the suggestion buttons on `channel route`.
- **Body and token.** `{sessionId, action:"answer_tool", toolUseId, approved:true, updatedInput}` or `…approved:false, reason}` (the user's message or the default), header `x-ccg-token`; the token, input and reason are never logged.

## 2026-12-04 — E03 story 6: waits are measured and the E03 gate passes, build-time calls

Builder decisions for AD-59 and AD-60; none changes an existing contract name (the additions are `WeeklyMetrics.attention` and the `approval` and `question` kinds of `answers.byKind`).
- **Attention retention is 90 days, not 400.** Rows cascade with their session, which retention deletes `historyDays` (90) after its last activity; keeping the job's limit at 400 would let a week between 90 and 400 days old show only the rows of sessions still in use, a wrong median. `attentionMs` is 90 days, so with the default `historyDays` weeks younger than 90 days are complete and older ones are gone; the week that crosses the cutoff is partial while it expires, and a smaller `historyDays` shortens the range. The `answer.*` metric rows stay 400 days, so the hub's share keeps its long range. No migration.
- **The answer metrics are written at the one exit from `open`.** `AttentionDomain.resolve()` writes `answer.approval` (permission) or `answer.question` through `AnswerLedger.attention()` after the store write: origin `hub` for `answered_in_hub`, `elsewhere` for `answered_elsewhere`, nothing for `gone`; `detail` is the row's channel, or for a `none` row the source that raised it (`hook`, `host`, `poll`), and `started_at` = `ended_at` = `resolved_at`. A write error is logged by code and never reaches the resolve. A request answered elsewhere after its hold was released still names `hook`; a poll-only one names `poll`.
- **The weekly `attention` block reads `attention_requests` by `opened_at`.** `count`, `medianMs`, `p90Ms` and `deskCount`/`deskMedianMs` are over answered rows (hub and elsewhere); `byResolution` is over every resolved row, `gone` included; open rows are left out; `byKind` always lists `permission` and `question`.
- **`hooks.fields` also requires `prompt_id`, `tool_name` and `tool_input` of `PermissionRequest`** (`permission_suggestions` is absent when there are none, so it is not required). The census keeps every top-level field name, so `tool_input` is a legal name there.
- **`permission.prompt` is a new doctor check on the CLI's `can_use_tool` request keys** (`tool_name`, `input`, `tool_use_id`). Its source is `packages/core/fixtures/claude-<installed>/can-use-tool.json` (live, WARN when the installed version has no recording) or `can-use-tool.json` in a `--fixture` dir (WARN when absent; invalid JSON or shape exits 2). The file holds key names only, values `"<redacted>"`, and is written by `e2e/src/run-e03.ts` only with `AGENT_HUB_RECORD=1`, after its porcelain check.
- **The E03 gate stays independent of model choices.** Its request under test is the first of a session and every later prompt is denied at once (the harness denies its own, a snapshot sweep denies the hub sessions'); no step awaits a turn result after a deny, and answers are checked in the `tool_result`. Its hub-launch step uses two launches instead of two turns of one session, so no turn end is awaited. The gate takes 10 turns, the budget.

## 2026-12-04 — E06 story 3: phone alerts approved

The user approved the plan of 6.3 ("Phone alerts without session content") and allowed Google to see the hub's address: when alerts are turned on, Chrome registers the browser with Google's push service, and the registration includes the page's origin (for example `https://desk.<tailnet>.ts.net`). The address names no client or project and opens only from the user's own Tailscale devices. Nothing is sent until alerts are turned on for a device. The migration is `0012`.

## 2026-12-04 — E06 story 3: phone alerts, build-time calls

Builder decisions for AD-74 and AD-75; the contract additions are `Device.push`, `PushKey`, `PushSubscriptionIn`, `PushPayload`, `push.subscribe`/`push.unsubscribe`/`push.test`, `device.updated` and the error codes `push_endpoint_invalid`, `push_not_subscribed`, `push_disabled`.
- **`web-push` 3.6.7 is pinned in core** (`jws` resolves to 4.0.1, `npm audit` reports no findings). Local types live in `src/types/web-push.d.ts`. The library does not follow redirects, so a 3xx counts as a failed attempt; it is called with TTL from `pushTtlSec`, `urgency: high`, no `topic`, a 10 s timeout and the VAPID `sub` `mailto:agent-hub@localhost.invalid`.
- **The plaintext is padded by the hub, not the library:** `{"v":1,"t":…,"id":…}` plus spaces to 128 bytes, so every push body is 231 bytes (86 header + 128 + 1 delimiter + 16 tag). The e2e decrypts with `node:crypto` only.
- **The sender takes ids and times only.** `main.ts` hands it a closure that maps `AttentionDomain.openSummaries()` to `{id, openedAt}`; it re-asks whether the request is still open when `pushDelayMs` ends and does not rely on `attention.resolved`. It rescans on `attention.opened`, `attention.resolved` and the bus's release after a reconcile. At boot, open requests older than 60 s are marked as already handled and younger ones are scheduled again (same tag, so a duplicate replaces the first).
- **Failure rules:** one retry after 30 s while the request is open and the row still exists; each failed attempt adds one to `failures`, a success resets it; 404/410 delete the row and emit `device.updated`. `failing_since` (migration `0012`, beyond the arch-epic's columns) is the start of the current run of failures, and `agent-hub doctor` (`push.delivery`, from `health.push` of the admin status) warns when one is a day old. `push.test` makes one attempt and answers `{delivered}`.
- **A browser's subscription moves with the browser.** `push.subscribe` with an endpoint another device holds moves the row to the caller and emits `device.updated` for both. A new or unreadable `vapid.json` (0600) and `pushEnabled: false` drop every subscription at boot; `GET /push/key`, `push.subscribe` and `push.test` answer `409 push_disabled`, so the page shows the note instead of failing on an empty key.
- **The in-page notifier follows the core.** A device whose `Device.push` is `on` shows no in-page notification; a device the core dropped gets in-page alerts again, and re-subscribes on open when its IndexedDB record says `alerts` (the layout it turned alerts on from) and the browser permission is still granted.
- **Tap target.** The service worker's `push` and `notificationclick` live in `sw-push.js` (imported by `sw.js`, never cached). A push opens `/m/a/<id>`, or `/attention/<id>` when the record says `alerts: desktop`; a malformed or test push opens the entry's start page. Only a window of the same layout is focused; otherwise a new window opens. A tapped request that was answered meanwhile shows "Already answered" above its card.

## 2026-12-04 — FB-16, FB-17: conversation view

Builder decisions; the contract addition is `ConversationOutline` / `ConversationOutlineEntry` (additive, `schema/v1.json` regenerated).
- **New read-only route `GET /api/v1/sessions/:sessionId/conversation/outline[?q=]`.** Same auth, scoping and errors as the page route. Without `q`: the user's messages in order (latest 1000, `text` = first line, at most 160 characters). With `q` (2–200 characters after trimming, else 400 `bad_request`): case-insensitive matches newest first, at most 200 with `more: true`, `text` = a snippet of at most 160 characters around the first hit. It reads the whole transcript on every call and keeps nothing: no index, no cache, no content in logs.
- **What the outline covers:** the user's typed text and the agent's text to the user in the main transcript only. Tool calls and results, thinking, notices, subagent traces and `parent_tool_use_id` items are out, and so is text Claude Code injects as a user message (a user text starting with a hyphenated lowercase tag such as `<task-notification>`, `<system-reminder>`, `<command-…>`, `<local-command-…>`).
- **Client:** the conversation has its own scroll area (opens at the end, follows within 80 px of the end, "New messages ↓" otherwise, position kept by hand when older items go on top). `ConversationStore.loadUntil(itemId)` reads 500-item pages until the item is held; a reload or a newer jump makes the older run stale. Previous/next message, "My messages" and search call the outline route, so they reach pages not loaded yet. Subagent traces get the scroll area only.
- **Close with the session (FB-16):** a `session.removed` with reason `user` or `project_removed` for the open session (also from one of its subagent traces) replaces the history entry with `/` (desktop) or `/m/sessions` (phone); `aged_out` leaves it open.

## 2026-12-04 — FB-15 1/3: provider interface and configured plugins

- **Each provider plugin runs in its own worker thread.** An in-process plugin that loops or throws in a timer would freeze or kill the core; on this Mac with Node 26.13 `terminate()` ends a synchronous endless loop and a late throw ends only the worker. One that does not finish `start` in 10 s, throws or exits is terminated, its sessions go asleep, and one `provider_off {index, provider, reason}` line says why. No automatic restart.
- **Plugins are watch-only.** A plugin reports `session` and `ended` and gets no roster, store, event bus or other sessions. Its sessions have `steer.reason: "watch_only"` and no conversation (503 `transcript_unavailable`). Conversation, history, send, interrupt, launch, approvals and subagents come with the first plugin that needs them.
- **Prefixed ids.** The core puts the provider id in front of every session id a plugin reports (`demo:s1`); Claude's ids carry no prefix and no `:`, and hooks, host frames and poll rows with a `:` are ignored. AD-3 in the architecture spine is amended.
- **Config and trust.** `providers` in `config.json` lists absolute module paths; nothing is discovered, downloaded or taken from the environment. A plugin runs with the user's rights (`docs/providers.md`). The contract is a subpath, `@agent-hub/contract/provider`, not a new package; `Session.provider` is optional (absent means `claude`) and migration `0013` adds the column.

## 2026-12-04 — FB-15 2/3: Claude monitoring moves to `providers/claude`

- **The roster class is split in two.** `domain/roster.ts` (`Roster`) is the store every provider shares: the map of sessions, the roster window, removal, the sweep (`sweep(at)`), the wire form and the one `touch`/`finish` that makes changes (AD-25). It names no hook, poll, registry, host view or Claude status. Claude's rules (hooks, polls, probe, registry, host frames, second writer, health) are `ClaudeSessions` in `providers/claude/sessions.ts`, with `ClaudeEntry` for its memory-only fields.
- **A provider sees only its own sessions.** `Roster.provider(id, view)` returns `OwnSessions` (`get`, `all`, `add`, `touch`, `finish`); `ProviderView` adds `steer`, field overrides and `warning` to the wire form. Claude works on its own records through it instead of `ctx.report`, because its rules need the previous record, grace times and miss counts; `report` stays the plugin's narrow form of the same store.
- **One generic commit.** `domain/roster-sink.ts` `commitChanges` writes rows, feeds metrics and publishes under the origin, then runs `after`; Claude's `providers/claude/sink.ts` passes the prompt ledger, hook census, `lastHookAt` heartbeat, poll request, watchdog and attention hooks there. Sweep and plugin reports commit without `after`. `Metrics` reads a structural `MeasuredSignal`.
- **Moved files.** `adapters/{agents-poller,hook-ingress,swttch}`, `process-probe` and `supported-versions.json` now live in `providers/claude/`; `domain/signals.ts` split into `domain/clock.ts` (stamps, clock, timers) and `providers/claude/signals.ts`. Host link, transcript, actuators, attention and watchdog stay put until plan 3 and import from `providers/claude`.

## 2026-12-04 — FB-15 3/3: conversation, approvals and control move to `providers/claude`

- **Moved whole.** `adapters/host-link`, `adapters/transcript`, `actuators/*` (now `control/`), `domain/attention` and `domain/watchdog` live in `providers/claude/`; `adapters/` and `actuators/` are gone. Attention and the watchdog are driven by Claude hooks throughout (held `PermissionRequest`, subagent events, trace growth), so they were not split into a generic and a Claude half: there is no second provider to shape the generic half, and it is split when one needs approvals. `attention/domain.ts` has no logic change (AD-10, AD-50 to AD-60 stand).
- **The domain gets the few types it needs.** `domain/transcript.ts` holds `HistoryEntry`, `TranscriptReader`, `MappedMessage`, `ConversationReader` and `flatItems` (the Claude adapter re-exports them); `domain/artifacts.ts` holds `ShareFields` and a structural `ShareSignal` that the hook signal fits. The transcript path rule (`conversation-hub.ts`) and the injected-text pattern (`conversation.ts`) are still Claude knowledge without an import; they move when a second provider has conversations.
- **Provider interface for Claude.** `providers/claude/index.ts` `claudeProvider(parts)` starts (registry, poller, probe, watchdog, host watcher) and stops (poller, probe, registry, watchdog, host watcher before the links close, attention before held hooks are released). `main.ts` still builds the parts in boot order, because the hook port is the second single-instance lock, hooks apply before the reconcile and the reconcile ends before the API binds.
- **Boundary test.** `domain/boundary.test.ts` follows imports from every non-test domain file and fails with the chain on any path into `providers/`, `@anthropic-ai/*` or `@agent-hub/contract/host`. `api/` may import types from `providers/claude`.

## 2026-12-06 — E06 story 4: away-from-desk measures and the E06 gate module

- **`attention.wait` is its own metric row.** Each attention request answered in the hub or elsewhere writes one `attention.wait` row (`started_at` = opened, `ended_at` = resolved, origin `hub` or `elsewhere`) next to the `answer.*` row. `answer.*` keeps `started_at = ended_at` (E02 semantics unchanged); the wait needs both times. Migration `0014` adds `metric_events.device_kind` (`desk|remote|phone`, NULL without a device); the kind is stored when the row is written, so it survives a revoke.
- **Who counts as the desk.** `byDeviceKind.waitMedianMs.desk` takes `attention.wait` rows of kind `desk` plus origin `elsewhere` (answered at the Mac outside the hub); `away` is kind `remote` or `phone`. `byDeviceKind.answers` counts hub `answer.*` rows per kind; rows without a device (admin socket, CLI, watchdog, answers outside the hub) and pre-migration rows are counted nowhere.
- **`run-e06.ts` is a gate module of `npm run e2e`** (the fifth, after E04), running AD-81 steps 1-8 and a clean-up step in both Host variants against one core with a per-run certificate and the fake push service. The vitest suites `remote.e2e.test.ts` and `push.e2e.test.ts` stay as the fine-grained checks beside it.

## 2026-12-06 — E06 story 4: manual acceptance and `trustForwardedHost`

- **Serve keeps `Host` (spike U1/U2).** With `trustForwardedHost: false` every request through `tailscale serve` is served, so the user's `~/.agent-hub/config.json` sets `trustForwardedHost: false`: the forwarded-host branch of AD-71 is off on this Mac. The code default stays `true`, because another private tunnel (AD-13) may rewrite `Host` and e2e variant B relies on it.
- **Funnel stays off for the whole tailnet (OQ-E06-4).** The user removed the `funnel` node attribute from the tailnet policy; doctor's `remote.funnel` check stays as the guard on this machine.
- **Machine name (OQ-E06-1)** chosen by the user, neutral; the random tailnet name is kept. **Mac Tailscale variant (OQ-E06-2):** the Standalone app.


## 2026-12-06 — FB-19: one "Pair another device" button

- **One remote button.** Settings shows "Pair a device" (local, unchanged) and, when the core has a `remoteOrigin`, "Pair another device" instead of "Pair a phone or another computer" with a Phone/Computer choice, which looked identical to the user. It creates a `remote` code without `formFactor`, so its link is `<remoteOrigin>/pair#code=…` (AD-72 otherwise unchanged).
- **The phone is found on the device, not chosen in Settings.** Before the web client mounts, `/pair` opened on a phone is replaced in history by `/m/pair` with the same `#code=…`, so the phone pairs with `formFactor: phone` and lands in the phone app (AD-73: the layout still follows the path; only this one entry redirect reads the device). A phone is `navigator.userAgentData.mobile` when the browser has it, else a coarse pointer with the screen's shorter side ≤ 820 px (`packages/web/src/phone/device.ts`). A desktop stays on `/pair` and pairs as `desktop`. An unpaired phone that opens any other desktop path (such as `/`) is sent to `/m/pair` too, instead of `/pair`. A tablet with a short side up to 820 px and no `userAgentData` (iPad) counts as a phone.
- **Unchanged:** the contract (`formFactor` stays optional, additive only), the core (`/m/pair` still chosen for `formFactor: phone`), and `agent-hub pair --remote [--phone]`.

## 2026-12-06 — FB-4/FB-6: GFM, code highlighting, HTML comments dropped

- **Dependencies (exact, all older than two weeks).** `remark-gfm` 4.0.1, `lowlight` 3.3.0, `highlight.js` 11.11.2 (inside lowlight's `~11.11.0`, one copy in the lockfile). They run inside the one renderer `Markdown.tsx` (AD-48); raw HTML stays text, `safeUrl` and the `a`/`img` components apply to autolinks and footnote links too, and the CSP scan (AD-80) is clean.
- **Why not `rehype-highlight`, Shiki or Prism.** `rehype-highlight` imports lowlight's 37-language `common` set unconditionally; Shiki and Prism are heavier and not needed. `markdown-plugins.ts` calls lowlight directly and only emits hast elements with `hljs-*` classes (no `dangerouslySetInnerHTML`, no `rehype-raw`).
- **Registered languages.** bash, typescript, javascript, json, xml (html), css, yaml, markdown, diff, python, php, sql, go, rust, plaintext; aliases come from the definitions (`ts`, `js`, `sh`, `html`, `yml`, `md`, `py`). No auto-detection: a fence without a language or with an unknown one stays plain.
- **Comments are dropped in mdast** (FB-6): `<!--...-->` is removed from every `html` node before rehype; a node left empty is deleted, otherwise the rest shows as text. Code and inline code are never touched.
- **Task-list checkboxes stay disabled** (not interactive). Highlight colours are `--hl-*` tokens in `:root` with a dark override.
- **Bundle delta** (against d590f5d): the Markdown code (GFM, lowlight, 15 grammars) sits in the shared lazy chunk named `ArtifactPage`, loaded on first open of a conversation or artifact, so the conversation and phone views load it too. The initial `main` chunk is unchanged. `ArtifactPage` 124.13 kB (gzip 37.79) to 248.50 kB (76.83): +124.37 kB raw / +39.04 kB gzip. CSS 14.21 kB (gzip 3.54) to 15.91 kB (4.08).

## 2026-12-06 — Claude Code 2.1.337 supported; WatchdogDomain memory is pruned

Maintenance story, plan `_bmad-output/initiative-agent-hub-mvp/plan-maint-claude-2137-watchdog-prune.md`.

- **2.1.337 added to `supported-versions.json`** after recording `packages/core/fixtures/claude-2.1.337/`: `agents-json.json`, `hooks.json`, `list-sessions.json`, `conversation/session.json` (`e2e/src/record-fixtures.ts`, run with `ANTHROPIC_MODEL=haiku` to save usage; earlier recordings used the default model), `can-use-tool.json` (`AGENT_HUB_RECORD=1 npm run e2e`, all 54 gate steps passed on 2.1.337) and `subagent-meta.json` (key names of the 2.1.337 sandbox subagents' `meta.json`, values redacted). `doctor --fixture` on it has no fail.
- **Drift against earlier recordings, none breaking:** hook payloads lost `scratchpad_dir` (every event; not in `events.json`, read nowhere); `listSessions` items no longer carry `customTitle` for these `-p` sessions (optional in the SDK; history falls back to `summary`); background subagent `meta.json` gains `launchedWithDefaults` and `stoppedByUser`. `agents --json` row keys, `can_use_tool` key sets (same as 2.1.336) and SDK conversation message and block keys are unchanged. The recorder provokes no subagent, so `hooks.fields` warns `SubagentStart`/`SubagentStop` not observed; the gated `watchdog`/`subagents` e2e and the E04 gate steps cover those hooks live on 2.1.337.
- **2.1.336 not added:** its only fixture is `can-use-tool.json`; the recorders always use the installed `~/.local/bin/claude` (now 2.1.337), so recording 2.1.336 would need a binary override in the e2e support code. 2.1.335 stays listed although it has no fixture of its own (added in FB-8).
- **Watchdog prune (deferred from E04 story 4.1).** `tick()` prunes memory on its first run and then every 5 minutes (monotonic): a session the roster no longer holds (sweep after `historyDays`, or project removal) loses all its subagents and every per-session key; a `finished` subagent of a not-live session goes once its `lastSignAt` is older than `RETENTION.subagentsMs` (the store's own rule). The prune never writes the store or publishes; `commit()` ignores a subagent no longer held, so an ask settling after a prune writes nothing. An open silence metric of a pruned subagent stays open until the next core start (`closeOrphans`).

## 2026-12-06 — FB-5: readable session titles

Supersedes the E01 "Title precedence" (hook title, else poll `name`) and the "any hook with a non-empty `session_title` sets `title`" line for storage.

- **Precedence (read time).** `customTitle` (SDK) → hub launch title (the only stored one) → hook `session_title` → null. The live roster never uses the SDK `summary`: in SDK 0.3.x `summary = customTitle || lastPrompt || compaction summary || firstPrompt`, so without a title it is the last prompt verbatim (the e2e "no content gets in" check caught it), while `customTitle = custom-title || ai-title` is the title Claude Code generated. The web client shows "<project name> · <first 8 of id>" for null, never the poll `name`. The hub generates no title.
- **Memory only.** `sessions.title` holds only the title typed into the hub's launch form. Hook and `customTitle` values live in `ClaudeEntry.titles` and never reach the store or a log line. Migration `0016-fb5-titles.sql` nulls `title` where `origin <> 'hub'`; the boot refresh refills it from the SDK.
- **Refresher.** `getSessionInfo(sessionId, {dir})` with `dir` = the stored `cwd`; only `customTitle` is read (never `summary` or `firstPrompt`). Triggers: session `added`, admitted hooks `SessionStart`, `UserPromptSubmit`, `Stop` (debounced 3 s per session), every roster session at boot, and a 5-minute sweep of live sessions. Concurrency 2, one read in flight per session; the reducer ignores an unchanged result. The result enters the reducer as a `title` signal (the reducer stays synchronous); a failure logs `title_read_failed` with ids and the error name only.
- **History.** Item title = `customTitle`, else the hub's memory title (launch or hook), else `summary` (history keeps its 2026-12-01 rule; it may echo a prompt).
- **Source findings (Claude Code 2.1.333/334, SDK 0.3.333).** Poll `name` is `<cwd basename>-<2 hex>` for every kind: not a title. Hook `session_title` is absent for untitled `claude -p` sessions; a hub launch with a title gets it on `UserPromptSubmit`; a `--bg` terminal session sends it on `SessionStart` and `UserPromptSubmit`. After one turn an untitled `-p` session has an SDK `customTitle` generated by Claude Code (`ai-title`), so `customTitle` is not only `/rename`. Swttch carries no title. The SDK read is therefore the main source for plugin and terminal sessions.

## 2026-12-07 — E05 Meadow view planned

Technical design: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md` (AD-82…AD-98); spine updates applied the same day (AD-16, AD-20, contract index, deferred row).

- **Renderer (AD-83).** PixiJS 8.23.0 behind a `MeadowRenderer` interface in a lazy chunk, Canvas 2D as the fallback. Research: `_bmad-output/research-meadow-rendering/research-meadow-rendering.md`.
- **CSP amendment (AD-84).** E06 AD-80 stays, with a narrow allowlist for PixiJS's guarded `Function` call sites in `meadow-pixi*` chunks only (by pattern and count, runtime no-violation check); `eval` stays forbidden.
- **Art and atlases (AD-85).** The procedural art is the single source; atlases are baked at runtime per shape, colour and size.
- **Smoothing (AD-87).** Presentation only: hold up to 2 s, latest wins, calling the user and ending shown at once.
- **`Project.shape` (AD-93).** Core data (`dome | drop | cube | eared`, default `dome`), editable by the user, additive to API v1.
- **Settings (AD-94).** Meadow settings are per device, kept in the browser.
- **Desktop only (AD-96).** The phone and narrow windows keep the list; pending the user's answer to OQ-E05-1.
- **Open user questions, with recommended answers.**
  - OQ-E05-1 meadow on the phone: desktop only now; revisit after the benchmark runs on the user's phone.
  - OQ-E05-2 animation picks: answered 2026-12-07 (`docs/backlog.md` FB-14): several variants per state, one picked at random on each entry (seeded); Lifted = lift + drag in one motion. S1–S3 build with variant 1 as a stand-in; S5 wires the picks.
  - OQ-E05-3 "stuck" for a main agent: show `stuck` for an idle session with `alert: turn_error`.
  - OQ-E05-4 status prompt text: one fixed English line, "Status check from the hub: in one or two sentences, what are you doing and are you blocked?"
  - OQ-E05-5 waking an asleep agent: allow behind a 3 s "Wake <title>?" bubble for sessions not started from PhpStorm; PhpStorm sessions only bounce with "open it in PhpStorm".
- **Gating.** E05 story 1 waits for FB-1's merge and for the user's acceptance of E01–E03 in the ticket tree.

## 2026-12-07 — Ukrainian interface (FB-1)

Plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-1-ukrainian-interface.md`. Web client only (desktop and `/m/` phone take strings from the same module, AD-73); core, CLI, contract, hooks and e2e stay English.

- **One module, one lookup.** `packages/web/src/i18n/uk.ts` holds `messages` (`as const`, flat dotted keys by area: `attention.*`, `conversation.*`, `errors.*`, `phone.*`, `sw.*`, `manifest.*`, `app.*`...). A value is a string or a function of named params. `t(key, params?)` is typed from `typeof messages`, so a misspelt key or a missing/extra param fails `npm run typecheck`. `PlainKey` (params-free keys) types the code-to-message tables; `openLabel(group, value)` labels an open-enum value (session state, activity kind, `waitingFor`) and shows any value it has no key for as the core sent it. No i18n library, no runtime locale switch, no English fallback table.
- **Plurals.** `plural(n, {one, few, many, other?})` over one module-level `Intl.PluralRules("uk")` (1 сесія, 3 сесії, 5 сесій, 21 сесія, 0 сесій; `other`, used for fractions, defaults to `many`).
- **Formatting.** `i18n/format.ts` is the only place that formats: `uk-UA` date-time, date, time, short date-time, number (two decimals at most), megabytes, and elapsed/duration units ("5 хв", "3 год", "2 д", "3 хв тому"). No `Intl`/`toLocale*` call without the locale. The metrics page shows a whole number as the core sent it and a fraction with the decimal comma.
- **Agent content is never translated:** conversation text, tool names and inputs, paths, project names, session titles, question and option text, the core's error `code` (still shown in parentheses). The `<project> · <short id>` fallback title keeps its shape.
- **Errors by code.** Every failure text is `Record<code, MessageKey>` plus a generic Ukrainian sentence (`errors.coreRefused`) for an unknown code, composed as "<sentence> (<code>)." through `errors.withCode`; the core's English `message` is never shown. A network failure is "Ядро недоступне.". The pairing page is the exception: its known errors are full instructions ("Запустіть `agent-hub pair`...") and show no code; only an unknown code shows `(code)`.
- **Static files mirror the module.** `public/sw-push.js` (push titles only; still no body, AD-74), both manifests (`name` "agent-hub" / "agent-hub мобільний", `short_name` "Хаб" / "Хаб мобільний", `description`, `lang` "uk") and both `index.html` (`lang="uk"`, `<title>`) cannot import TypeScript and hold literal copies. `i18n/static-files.test.ts` fails when a copy drifts from the module. AD-73's name "agent-hub mobile" is replaced by "agent-hub мобільний".
- **Leftover-English test.** `i18n/no-literal-ui.test.ts` scans the non-test `.ts`/`.tsx` under `src/` (outside `i18n/` and `testing/`; `testing/` holds test helpers that are never shipped) line by line: JSX text with a Latin word, `title`/`placeholder`/`aria-label`/`alt`/`label` props with a literal, and string or template literals that read like English prose; it names `file:line`. Allowlist (`file:string`, each with a reason): shell commands shown in `<code>` (`claude agents --json`, `agent-hub install`, `agent-hub pair`) and the shape of a pairing code (`K7QM-2XRT`). Comments, imports, `className`, `data-*`, `key`, `href`, `console.*`, `Error` messages and `throw` are skipped. It is a heuristic, not a parser: it does not see English built from several pieces.
- **Terms.** агент, субагент, сесія, запит, проєкт, схвалити / відхилити, пристрій, сповіщення; the apostrophe is `’` (U+2019).
- **Small behaviour changes.** The default device name of a browser is "Браузер Mac/Windows/Linux" and of the phone "Телефон"; the device-kind chip keeps `data-kind` as the raw kind (`desk`, `remote`, `phone`) and shows the Ukrainian label; the sidebar project header wraps instead of squeezing the name.
- **Outside `packages/web`:** the only file touched is `packages/core/test/api/notify-timing.test.ts` (a core test that imports the web notifier); test-only, it now expects the body through `t("notify.kind.permission")`.
