---
title: 'FB-18 Inactive projects'
type: feature
ticket: 'FB-18'
created: '2026-12-06'
status: built
baseline_revision: 'd590f5d64b08b9b268fc68a98b20c543d1038c0d'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/docs/backlog.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** Many registered projects have no working agents, yet each fills the sidebar and alerts the user. The user wants a per-project "not active" switch (FB-18; decision 2026-12-04 "Inactive projects send no notifications").

**Approach:** A stored `active` flag per project (column, `Project.active`, command `projects.setActive`, announced by the existing `project.updated` event). Clients move inactive projects and their requests into an "Inactive projects" section at the bottom of each list, showing how many requests wait there; the core skips Web Push and the web client skips desktop notifications and badge counts for them. Recording (sessions, hooks, attention, metrics) is unchanged.

## Boundaries & Constraints

**Always:** API v1 grows additively only (`npm run contract:check` passes and rewrites `schema/v1.json`). Migration `0015-fb18-inactive.sql`, forward-only, default active. An inactive project's requests stay answerable in the hub (desktop and `/m/`). Unknown project ids count as active. UI strings in English like the rest of the client (FB-1 not built).

**Never:** Change the roster reducer, hooks path, attention domain, metrics or session host. Send anything to an agent on a switch. Touch the session host / Swttch registry (FB-7), Settings pairing / `/pair` (FB-19), the Markdown renderer (FB-4/FB-6). Build the meadow (E05): only `Project.active` in the snapshot.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Switch off | `projects.setActive {projectId, active:false}` | 200 `{project}` with `active:false`; `project.updated` emitted; snapshot shows it | No error |
| Unknown project | bad `projectId` | 404 `project_not_found`, no event | Rejected |
| Same value | active already equals input | 200 `{project}`, no event, `updatedAt` unchanged | No error |
| Push, inactive | request opens in inactive project | no push to any device, ever (even if reactivated later) | — |
| Push, switched off during delay | active at open, inactive when the delay ends | no push | — |
| Desktop notification | `attention.opened` for inactive project, window unfocused, opted in | no notification; badge/title count excludes it | — |
| Switch back | `active:true` | project returns to the active list with all sessions and open requests | — |

</intent-contract>

## Code Map

- `packages/core/migrations/0015-fb18-inactive.sql` -- new: `ALTER TABLE projects ADD COLUMN active INTEGER NOT NULL DEFAULT 1;` with the header comment style of 0013.
- `packages/core/src/store/projects.ts` -- `ProjectRow`/`RawProjectRow`/`fromRaw`/`toWireProject`/`insertProject`; add `setProjectActive(db, id, active, updatedAt)`. Keep `insertProject` callers' fixtures compiling (make `active` optional on insert, default true, if many test fixtures build `ProjectRow`).
- `packages/contract/src/v1/projects.ts` -- `Project` gains `active: z.boolean()` (doc: FB-18, inactive projects are recorded but send no notifications).
- `packages/contract/src/v1/commands.ts` -- `CommandNames.projectsSetActive = "projects.setActive"`, `ProjectsSetActive` (`projectId`, `active: boolean`), `ProjectsSetActiveAccepted` = `{project}`; register in `packages/contract/src/v1/index.ts` the same three places `ProjectsUpdate` appears. `events.ts`: update `ProjectUpdatedData` doc ("rename, recolour or active switch").
- `packages/core/src/api/project-commands.ts` -- new `registerCommand` after `projectsUpdate`, same shape.
- `packages/core/src/api/push/sender.ts` -- `OpenRequest` gains `quiet?: boolean`; `isOpen` used by `fire` and the retry becomes "open and not quiet". Scheduling/`known` bookkeeping unchanged, so a quiet request is never pushed later on reactivation. Keep the "no summary" rule: only a boolean crosses.
- `packages/core/src/main.ts` ~L524 -- `openRequests` sets `quiet` from a set of inactive project ids (`listProjects(db)`), per call.
- `packages/web/src/api/projects.ts` -- `setProjectActive(token, projectId, active)` like `updateProject`.
- `packages/web/src/state/inactive.ts` -- new pure helpers: `isProjectActive(projects, id)`, `splitByProject(items, projects)` → `{active, inactive}`, used by every list below.
- `packages/web/src/notify/desktop.ts` + `packages/web/src/app-state.ts` -- `DesktopNotifierDeps.projectActive?(projectId): boolean`; `opened` skips when false. `App.tsx` badge count = open requests of active projects.
- `packages/web/src/pages/HomePage.tsx` -- active groups as now; then, when any project is inactive, `<details className="inactive-projects">` with summary `Inactive projects (k) · n waiting` holding the same groups. Group header gains a small button "Set inactive" / "Set active". `AttentionLink` count = active only. Extract the group `<li>` into a component rather than duplicate it.
- `packages/web/src/pages/AttentionPage.tsx` -- active requests as now; inactive ones below under `<h3>Inactive projects (n)</h3>` (still open their cards). Counts in links/headings = active.
- `packages/web/src/pages/ProjectsSettings.tsx` -- per-project "Active" checkbox calling `setProjectActive`; errors through `projectFailureText`.
- `packages/web/src/phone/PhoneApp.tsx`, `PhoneAttention.tsx`, `PhoneSessions.tsx` -- tab count active only; each list shows active items, then a `<details>` "Inactive projects (n waiting)" with the rest. No switch on the phone.
- `packages/web/src/styles.css`, `packages/web/src/phone/phone.css` -- minimal styles for the section.
- Read-only: `packages/web/src/state/roster.ts` already upserts on `project.updated`; `packages/core/src/api/snapshot-route.ts` maps via `toWireProject`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/{projects,commands,events,index}.ts` -- field, command, docs; run `npm run contract:check` to regenerate `schema/v1.json` -- additive API.
- [x] `packages/core/migrations/0015-fb18-inactive.sql`, `packages/core/src/store/projects.ts` -- column and store -- persistence.
- [x] `packages/core/src/api/project-commands.ts` + `packages/core/test/api/projects.test.ts` -- command and tests for matrix rows 1–3 (incl. snapshot) -- core surface.
- [x] `packages/core/src/api/push/sender.ts` + `sender.test.ts`, `packages/core/src/main.ts` -- quiet requests -- matrix rows 4–5.
- [x] `packages/web/src/api/projects.ts`, `packages/web/src/state/inactive.ts` (+ test) -- client API and helpers.
- [x] `packages/web/src/notify/desktop.ts` (+ `desktop.test.ts`), `app-state.ts`, `App.tsx` -- no desktop notification, badge excludes inactive -- matrix row 6.
- [x] `HomePage.tsx`, `AttentionPage.tsx`, `ProjectsSettings.tsx` (+ tests in `HomePage.test.tsx`) -- sidebar section, counts, switches.
- [x] `phone/*.tsx` (+ `phone.test.tsx`) -- phone lists follow the same rule.
- [x] Fix every fixture that builds a wire `Project` (web/core tests) with `active: true`.
- [x] `docs/decisions.md` (new 2026-12-06 entry: `Project.active`, `projects.setActive`, reuse of `project.updated`, badge/Attention counts exclude inactive, quiet push never sent later), `docs/backlog.md` FB-18 row + section: built, awaiting acceptance.

**Acceptance Criteria:**
- Given a project switched inactive, when the sidebar renders, then it is absent from the active groups and listed under "Inactive projects" at the bottom with the number of open requests in inactive projects; switching it active puts it back with its sessions.
- Given an open request in an inactive project, when the user opens it from the inactive section (desktop or `/m/`), then it can be answered as before.
- Given a restart of the core, when the snapshot loads, then each project still carries its `active` value.

## Implementation Notes

## Plan Change Log

## Review Triage Log

### 2026-12-06 — Review pass
- verdicts: 8 findings — high 0, medium 1, low 7, false 0, maybe-false 0
- findings:
  - `[medium]` `patch` Sidebar FB-18 behaviour (inactive section, summary count, AttentionLink count, Set inactive/active button) untested in `HomePage.test.tsx` — render tests added.
  - `[low]` `reject` Attention page `<h3>` section and Settings "Active" checkbox have no test — thin JSX over the tested `splitByProject`; adding render harnesses for both pages is more than a direct correction.
  - `[low]` `reject` Badge/title count in `App.tsx` not tested — a one-line call to the tested `splitByProject`; App has no render harness.
  - `[low]` `reject` A request opened quiet can be pushed if the project is reactivated and the core restarts within 60 s of the request opening (`start()` restart window) — needs a reactivation plus a restart inside one minute; fixing it needs persisted per-request quiet state.
  - `[low]` `patch` Phone Sessions renders an empty list with no text when every session is in an inactive project — empty-state text shown for the active half.
  - `[low]` `reject` Phone Sessions inactive "n waiting" sums `session.attentionCount` while Attention tab counts summaries — both are core-reported counts of the same requests; divergence only while one lags an event.
  - `[low]` `patch` `HomePage`/`splitByProject` treat a missing `active` as inactive while `isProjectActive` treats it as active — all filters now use `active !== false`.
  - `[low]` `patch` Stale module doc in `project-commands.ts` and `projects.setActive` missing from the auth/logging test loops in `projects.test.ts` — doc updated, command added to both loops.

## Design Notes

- Reusing `project.updated` instead of a new event: clients already upsert the full project on it; a new event would add a second handler for the same upsert.
- Push stays project-blind: main.ts turns the project flag into `quiet` before the sender sees it.
- The Dock badge and "Attention (n)" are notification surfaces (AD-57), so they count active projects only; the inactive section carries its own count.

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: exit 0
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: exit 0, `schema/v1.json` gains only additive entries
- `npm test` -- expected: all pass
- `AGENT_HUB_E2E=1 npx vitest run e2e/src/push.e2e.test.ts e2e/src/attention.e2e.test.ts e2e/src/roster.e2e.test.ts --no-file-parallelism` -- expected: pass

## Auto Run Result

Status: built

- Summary: per-project `active` flag (migration 0015, `Project.active`, `projects.setActive`, announced by `project.updated`). Inactive projects and their requests move to a closed "Inactive projects" section at the bottom of the sidebar, the Attention page and the phone lists, each with a waiting count. The core sends no Web Push for them. The web client shows no desktop notification for them and leaves them out of the badge, title and "Attention (n)" counts. Recording is unchanged.
- Files: contract `v1/{projects,commands,events,index}.ts` + `schema/v1.json`; core `migrations/0015-fb18-inactive.sql`, `store/projects.ts`, `api/project-commands.ts`, `api/push/sender.ts`, `main.ts`, plus tests; web `state/inactive.ts`, `api/projects.ts`, `notify/desktop.ts`, `app-state.ts`, `App.tsx`, `pages/{HomePage,AttentionPage,ProjectsSettings}.tsx`, `phone/{PhoneApp,PhoneAttention,PhoneSessions}.tsx`, CSS, tests; `docs/decisions.md`, `docs/backlog.md`.
- Review: 1 quick pass with 8 findings. 4 were patched (1 medium, 3 low). 4 low findings were rejected, with the reasons in the triage log. Nothing was deferred.
- Follow-up review recommended: false (patched: 0 high, 1 medium).
- Verification: build OK, typecheck OK, biome clean, contract:check unchanged after regen, npm test 180 files / 1840 tests passed (59 skipped), gated e2e push+attention+roster 9/9 passed.
- Residual risks: one rejected low finding. A request opened quiet can still be pushed if the project is reactivated and the core restarts within 60 s of the request opening. Nobody has checked the result in a browser yet.
