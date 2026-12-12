---
title: 'FB-54: a session waiting on background work shows the hourglass and lists its background tasks'
type: feature
ticket: ''
created: '2026-12-12'
status: planned
baseline_revision: '1f334cc'
route: full
route_source: orchestrator
risk: medium
review: quick
review_source: pinned
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/AGENTS.md'
  - '{project-root}/spikes/fb54-probe/README.md'
  - '{project-root}/docs/backlog.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** An agent that has armed background work that will wake it (a background `Bash`, a `Monitor`, a `ScheduleWakeup`/cron wake) shows as plain `idle`, exactly like one waiting for the user. The hub also lists none of those background tasks. Backlog FB-54 (`docs/backlog.md`, section "FB-54", including the user report about two background shell tasks in an AtlantMarket session). User decision 2026-12-11: a real wait shows the hourglass, which is the `sub-silent` art scaled for a main slime. No new animation.

**Facts (spike `spikes/fb54-probe/README.md`, Claude Code 2.1.346):**
- **`Stop` payload.** Each `Stop` hook payload carries `background_tasks[]` (`{id, type: "shell"|"monitor", status: "running", description, command}`) and `session_crons[]` (`{id, schedule, recurring, prompt, loop?}`). The list is authoritative at each turn end.
- **Task start.** A `PostToolUse` of `Bash` with `tool_response.backgroundTaskId` starts a task, and so does a `PostToolUse` of `Monitor` with `tool_response.taskId`. `tool_input.description` holds the description. A `PostToolUse` of `ScheduleWakeup` has `tool_response.scheduledFor` (epoch ms), and a `PostToolUse` of `CronCreate` has `tool_response.nextFireAt`.
- **Task end.**
  - A `PostToolUse` of `TaskStop` with `tool_response.task_id` or `tool_input.task_id` ends a task.
  - A `UserPromptSubmit` whose `prompt` is a `<task-notification>` with `<task-id>X</task-id>` and a `<status>completed|failed|killed</status>` ends task X. A Monitor event notification has no `<status>` and does not end the task.
  - `SessionEnd` ends every task, because tasks die with the process.
- **Wake turn.** A finished task wakes the idle session into a new turn: `UserPromptSubmit` (notification), then the assistant turn, then `Stop`.
- **No timestamps.** Hook payloads carry no start time. Use the core's receive time of the first signal that showed the task.

**Approach:** The core keeps a per-session set of pending background items in memory only, derived from those hook fields. When the session is `idle` and the set is non-empty, the core derives a new activity kind `waiting_background` (AD-16: activity is core data). The session carries the items on the wire as `backgroundTasks`. Clients then render it in three places:
- **Sidebar row:** "чекає фонову задачу" with the count.
- **Conversation tools:** a "Фонові задачі (N)" list beside the subagents, each item with its description and running time, or its wake time for a scheduled wake.
- **Meadow:** a new status-map row `idle` + `waiting_background` → a main-size hourglass.

## Boundaries & Constraints

**Always:**
- **Ingress whitelist (AD-18, AD-27, C9).** Payload content still never leaves the ingress handler. Add a derived `background` field to the hook signal, beside `promptSha256`, computed in `hook-ingress/ingress.ts` (or a helper next to `meta.ts`). It holds only:
  - **On `Stop`/`StopFailure`:** `snapshot: Array<{id, type, description}>` from `background_tasks`, plus `{id, kind: "wakeup", recurring, description}` per `session_crons` entry. The cron entry's `prompt` serves as the description, cut to 120 characters, or empty when absent.
  - **On `PostToolUse`:** `started: {id, type, description, wakeAt?}` from Bash `backgroundTaskId`, Monitor `taskId`, ScheduleWakeup `scheduledFor` or CronCreate `nextFireAt`. Take the ScheduleWakeup id from the response if present; if not, the next `Stop`'s `session_crons` reconciles it, so a synthetic id `wake:<tool_use_id>` is acceptable. `stopped: id` comes from TaskStop.
  - **On `UserPromptSubmit`:** `ended: id` only when the prompt starts with `<task-notification>` and has a final `<status>`. Add `notification: true` whenever the prompt is a task notification, with or without a status. Extract both with a bounded regex. The prompt text itself is still never kept.
  - **Limits:** ids up to 128 characters matching `^[A-Za-z0-9_:.-]+$`, descriptions up to 200 characters (cut, not dropped), at most 32 items. Never keep `command`, `prompt` beyond that cut, output paths or `tool_input` otherwise. Descriptions are model-written labels like session titles. They stay in memory and on the wire only, never in the store, a log line or the hook recorder's redacted payload beyond what it already keeps.
- **Per-session set (claude provider, `providers/claude/sessions.ts` hook path).**
  - `Stop`/`StopFailure` replaces the set wholesale with the snapshot. Keep the `since` of ids already present. New ids get `now`.
  - `started` adds or updates an item, and `stopped`/`ended` removes one.
  - `SessionEnd`, a session that stops being `live` (ended/asleep) and a process exit clear the set.
  - A `SubagentStop`/`Stop` that belongs to a subagent (the existing `agent_id` rule) does not touch the main set.
  - Memory only: after a core restart the set is empty until the next hook, just like `toolErrorAt`.
- **Notification turns.** A notification `UserPromptSubmit` is not user activity. It must not:
  - count as "the session got a prompt" for FB-34 (prompt-less ghosts),
  - clear or set the FB-26 unseen marker in a way a real user prompt would not,
  - change the AD-46 hub-answer matching.
  It still moves the session to `working`, because the agent really works a turn. Check every place `UserPromptSubmit` is read in the core (both hook switch blocks in `sessions.ts`, the attention and poll logic) and decide each one against this rule. Cover the ones that matter with a test.
- **Activity (`domain/activity.ts`).** Extend the AD-16 table: state `idle` with a non-empty background set → `{kind: "waiting_background", tool: null}`. Thread the "has background work" flag through `activityKindOf`/`deriveActivity` and every caller. `since` follows the existing rule. Neither `waiting`, `working` nor `asleep` is affected.
- **Contract (`packages/contract/src/v1/sessions.ts`).**
  - Add `"waiting_background"` to `ActivityKind`.
  - Add optional `backgroundTasks: z.array(BackgroundTask).optional()` to `Session`, where `BackgroundTask = {id, kind: "shell"|"monitor"|"wakeup"|string (open), description: string, since: Time, wakeAt: Time.nullable()}`. Absent from an older core means none.
  - Fire `session.updated` when the set or the activity changes.
  - Follow the repo's contract rules: run `npm run contract:check`, and update any generated schema/snapshot and the contract docs it requires. A wire change that `contract:check` reports as breaking must be resolved its way, not suppressed.
  - Verify the web client tolerates the new enum value. The AD-86 status table falls back to `idle` for unknown kinds, and the client parses snapshots with the same contract build.
- **Web sidebar row (`components/SessionRow.tsx` and the `/m/` list row).** When `activity.kind === "waiting_background"`, show the status text "чекає фонову задачу". Add the count when there is more than one ("чекає фонові задачі (2)"), using the i18n plural helpers in `packages/web/src/i18n/`. Put all strings in `i18n/uk.ts` (FB-1). Keep the FB-26 unseen dot behaviour unchanged.
- **Web conversation tools.** Beside the subagents list (FB-17/FB-22 tools panel, desktop and `/m/`), add a "Фонові задачі (N)" section listing `backgroundTasks`: a kind label ("Команда", "Монітор", "Пробудження"), the description (or the kind label alone when it is empty), and the running time since `since` (reuse the existing duration formatter in `i18n/format.ts`) or "о HH:MM" for a `wakeAt`. Hide the section when the list is empty. Use theme tokens only (FB-43): no raw colours.
- **Meadow (`meadow/model/status-map.ts`, `meadow/art/`).**
  - Add a main-slime row keyed on contract fields: state `idle` and `activity.kind === "waiting_background"` → a new main animation id `wait` (or an equally clear name).
  - Draw it with the `sub-silent` art (page 2 "Пісочний годинник") at main size, through the kit's `R`, the same way the gesture rows serve both sizes.
  - Add it to the main atlases (plain and `sel`), `VARIANTS`, the every-enum unit test and `meadow:golden` (regenerate the golden only for the new row; the existing rows must not change).
  - Unseen-dot rules (FB-26 / E05 story 2) treat `wait` like `idle`.
  - Smoothing (AD-87) is unchanged. `wait` is not urgent.
  - Amend the AD-86 table in the meadow arch doc with the new row, dated 2026-12-12 (FB-54).
- **Docs.** Add an FB-54 entry to `docs/decisions.md` (detection rule, memory-only set, ingress fields kept, descriptions shown but commands never kept, restart behaviour, the new activity kind and the meadow row). Set the FB-54 backlog row status to "Built 2026-12-12; awaiting the user's look" and add a short "As built" note under its section.

**Ask First:** none. The orchestrator owns technical choices. If something in the code contradicts these facts (e.g. the hook path never sees `Stop` payload arrays because of an earlier filter), stop and report it rather than inventing another mechanism.

**Never:**
- Reading transcripts to reconstruct tasks (not in this story).
- Sending a message to the session.
- A hub-side timer that marks a task done.
- Storing tasks in the store.
- Showing or keeping `command`.
- A new animation design.
- Touching other folders under `~/Projects/`.
- Running two real-`claude` runs at once.

</intent-contract>

## Acceptance criteria

1. Hook sequence `PostToolUse` Bash with `backgroundTaskId: "b1"`, description "Feed generation", then `Stop` with `background_tasks: [{id:"b1",type:"shell",…}]`: the session is `idle`, with `activity.kind === "waiting_background"` and `backgroundTasks = [{id:"b1", kind:"shell", description:"Feed generation", since:<PostToolUse time>, wakeAt:null}]`.
2. Next, a notification `UserPromptSubmit` (`<task-notification><task-id>b1</task-id>…<status>completed</status>…`): `b1` is removed and the session is `working`. The FB-34 prompt rule does not count it as a user prompt. The following `Stop` with `background_tasks: []` gives `idle` / `idle`.
3. A Monitor event notification (no `<status>`) leaves the task in place. `TaskStop` removes it. `SessionEnd` clears all tasks.
4. `Stop` with `session_crons: [{id:"c1", recurring:false, loop:true, prompt:"check CI"}]` and no tasks gives `waiting_background` with one `wakeup` item. `wakeAt` comes from the preceding `ScheduleWakeup` `scheduledFor` when seen, else null.
5. A subagent's `Stop`/`SubagentStop` never changes the main set.
6. A unit test on the ingress proves that no `command`, output path or prompt text reaches the signal, the store, logs or the redacted recorder payload, and that the bounds (ids, 200-character description, 32 items) hold.
7. Sidebar (desktop and `/m/`) shows "чекає фонову задачу" for such a session. The conversation tools list the tasks with running time. The meadow shows the main-size hourglass. The every-enum status-map test covers `waiting_background`.
8. Build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run meadow:golden -- --check` (or the repo's equivalent) all pass. Run `npm run e2e:changed` once at the end (real `claude` runs on haiku; never two at once; do not edit tracked files while it runs).

## Notes for the implementer

- Samples of every payload are in `spikes/fb54-probe/out/*.hooks.jsonl`. Build test fixtures from them; they come from a scratch project.
- The hook path in `providers/claude/sessions.ts` has two switch blocks over hook events (about lines 820–870 and 1340–1440). Find out which one handles which origin (host-held vs hook-only sessions) and apply the rules in each place a session's state is derived. A hub-hosted (SDK) session also gets hooks, so hooks alone cover every origin.
- `toolErrorAt` (E05 story 5) is the closest precedent for a memory-only, hook-derived session field carried on the wire. Follow its path end to end: ingress → signal → sessions → contract → web store → meadow.
- Work in the worktree you are given. Commit on its branch in logical commits that end with the attribution line `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Do not merge, push or touch `master`.
