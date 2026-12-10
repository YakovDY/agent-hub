---
id: 11
type: story
title: "Doctor and the end-to-end gate prove E01"
parent: epic-session-roster
covers: [R2, R3, R4, R8, R9]
after: [6, 7, 8, 9, 10]
refined: true
hitl: true
risk: medium
---

# Doctor and the end-to-end gate prove E01

## Description

A doctor command reports drift in the Claude Code and plugin signals E01 relies on, and one scripted end-to-end run plus the user's one-time manual acceptance on this Mac prove the epic's Done when.

It delivers R9 (doctor, the admin census route, `supported-versions.json`) and the epic's pre-ship gate: `e2e/src/run.ts` over the harness from story 4, and the manual acceptance only the user can do — two PhpStorm chats, a real Mac sleep and wake, a real login start, and the real install and uninstall (R2, R3, R4, R8 on the real Mac). The person's step: the user runs the manual acceptance checklist and records the result in this story's plan.

## Requirements

1. **Doctor checks the signals** (R9; AD-35)
   **Given** Claude Code 2.1.333 and Swttch 0.39.1 installed and a running core
   **When** `agent-hub doctor` runs
   **Then** it compares the versions with `supported-versions.json` (another version is a warning and the checks still run)
   **And** it checks `claude agents --json` output and the census's last row keys against the `AgentRow` schema (a missing required key fails, an unknown key or value warns)
   **And** it checks the hook census against `events.json` `requiredFields` (events not yet seen are reported "not observed")
   **And** it checks that Swttch `capabilities` holds `interrupt`, `send_message`, `answer_tool`, `activity` (a missing one warns, naming the epic that needs it)
   **And** it checks that `listSessions({dir: <first root>, limit: 1})` returns `sessionId`, `summary`, `lastModified`
   **And** `--json` prints the same result as JSON.

2. **Doctor checks the install** (R8, R9; AD-35)
   **Given** the hub installed by the user with `agent-hub install`
   **When** `agent-hub doctor` runs
   **Then** it confirms the hook block equals `events.json`, the plist is loaded, its node path exists, `/api/meta` answers and the shim is executable, and exits 0 when every check passes
   **And** against a home with no install (a dev or end-to-end home) it reports the install checks as warnings, not drift.

3. **Doctor reports drift** (R9; AD-35)
   **Given** recorded fixtures in which `session_id` is renamed in one hook payload
   **When** `agent-hub doctor --fixture <dir>` runs
   **Then** it exits 1 and names the event and the missing field; when doctor itself cannot run it exits 2.

4. **Census route** (R9; AD-29)
   **Given** a running core
   **When** doctor calls `GET /admin/v1/census` over `admin.sock`
   **Then** it gets the hook field census, the last poll row keys and the Swttch actions per backend — names only, no values.

5. **Scripted end-to-end check** (Done when; AD-36)
   **Given** a built repo on this Mac
   **When** `npm run e2e` runs
   **Then** all 14 steps of the arch-epic's scripted check pass against a dev core in a temp home on offset ports with harness sessions under `sandbox/e2e/`: pairing, registration, discovery with `outside` never shown or stored, the state walk, park and resume on one row, kill and clock-jump recovery within 5 s with no hub-sent input, remove and history, Swttch absent and failing, silent hooks with the core down, auth refusal, revoke and resume, metrics rows, `doctor --fixture` reporting drift and live `doctor` passing its signal checks (install checks as warnings in the dev home), and an unchanged `git status --porcelain` of agent-hub
   **And** the run uses about 8 short model turns or fewer, and prints the measured gap between the harness's hook event time and the ingress receipt.

6. **Ended path if the harness cannot end that way** (R3; OQ-E01-4)
   **Given** the harness in stream-json mode
   **When** it cannot produce a `clear` or `prompt_input_exit` end
   **Then** the e2e report says so and the ended path counts as covered by story 7's fixture-driven reducer tests.

7. **Manual acceptance** (R2, R3, R4, R8; Done when) — the user's step
   **Given** the hub installed by the user with `agent-hub install` and two registered client projects
   **When** the user works through the checklist once
   **Then** two PhpStorm chats in the two projects appear within 5 s with the right states; after a real Mac sleep, statuses are right within 5 s of wake; after a login, within 5 s of the core being up; `agent-hub uninstall` leaves `~/.claude/settings.json` with an empty diff against before install; `git status` in each registered client project is unchanged; `agent-hub doctor` on the installed hub exits 0; one real registry entry from a Swttch chat opened on agent-hub is recorded (tokens replaced) as story 8's reference fixture.

## Constraints

- `~/.claude/settings.json` changes only through `agent-hub install` and `uninstall` run by the user (UQ-3); the scripted check never touches it and passes hooks with `--settings`.
- Never read or change tracked files in other folders under `~/Projects/`; the user, not an agent, runs `git status` in the client projects.
- Test fixtures come only from agent-hub's own sessions (C15); the end-to-end check runs only under `<repo>/sandbox/e2e/`.
- No session content in logs or the store (C11, AD-18).
- The web client holds no hub logic (INV-1).

## Boundaries

- Must not add: checks for E02–E04 signals (each epic adds its own doctor checks).
- Must not change: the behaviour proven by stories 1–10; a failing step is fixed in the story that owns it.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R2, R3, R4, R8, R9), Done when
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Local admin socket (AD-29, census), Doctor (AD-35), Verification gates and end-to-end check (scripted check, manual acceptance), Open questions (OQ-E01-4, OQ-E01-5, OQ-E01-6), Invariants and decisions (AD-35, AD-36)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, section Structural seed and operations (pre-ship gates)

## Notes

- Assumption: the story is done when the scripted check and the manual checklist pass; the OKR-2 baseline read after one week of use is logged on the epic later and does not hold this story open.
- Assumption: the epic's load bound (10 live sessions, ≤5% CPU, ≤300 MB) is proven by story 10's load gate, not by the user running 10 sessions by hand; the first week's weekly read confirms it under real use.
- Assumption: the hook dispatch gap is printed by the end-to-end run rather than stored, since the contract's weekly read has no field for it.
