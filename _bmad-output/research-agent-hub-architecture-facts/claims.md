---
topic: 'agent-hub architecture facts: Claude Code session control surfaces, client UI and private access stack, core runtime'
type: technical
decision: Fix the initiative architecture of agent-hub (local Mac core + thin clients over private tunnel; no third-party relays)
preset: 'standard (modest: ~8-12 sources per question group, 1 round)'
created: 2026-12-01T17:28
---

- (decision) Plan (headless, auto-approved): type=technical, shape=explore, topology=breadth-first over 6 caller-defined question groups Q1-Q6; dimensions = the question groups, not pack dimensions; validation=normal; red_team=off; output_format=auto (headless => md only); 1 round per group with at most one follow-up for contradictions; ~8-12 sources per group.
- (assumption) Run folder path given by caller (_bmad-output/research-agent-hub-architecture-facts/) overrides run_folder_pattern and initiative subfolder.
- (assumption) Subagents: 4 researchers (A=Q1+Q3 Claude Code sessions/messaging/background, B=Q2 hooks, C=Q4+Q6 SDK session reading + Node core runtime, D=Q5 UI and private access) instead of preset 3, because groups are independent and Q5 is wide.
- (assumption) Local 'claude --help' / subcommand '--help' output of installed CLI v2.1.333 is admissible primary evidence for CLI flags; no 'claude agents --json' run (would list other projects' sessions).
- (assumption) Prior research open questions read only (per caller); settled items not re-researched.
- (assumption) Workflow orchestration not used; plain parallel Agent fan-out.
- (source) Batch Q1+Q3: code.claude.com cross-session-messaging, settings(-reference), env-vars, agent-view, headless, hooks, tools-reference, errors; CHANGELOG 2.1.333; local claude --help; GH issues #103048 #93720 #88698 #99964 #85886; cc-peer README (digests/q1-q3-sessions-r1-1.md, local-cli-r2-1.md)
- (source) Batch Q2: hooks.md, headless.md, sdk.d.ts 0.3.333, CHANGELOG, #99964, t3code #24690 (digests/q2-hooks-r1-1.md)
- (source) Batch Q4+Q6: npm/PyPI agent SDK packages, agent-sdk sessions/typescript/python docs, sessions.md, nodejs sqlite + release schedule, npm registry, man launchd.plist/launchctl, Apple SMAppService (digests/q4-q6-sdk-runtime-r1-1.md)
- (source) Batch Q5: npm electron/tauri, Tauri docs, MDN PWA, WebKit blogs, RFC 8030/8291/8292, two third-party PRs, Tailscale KB 1065/1312/1153/1232/1242, Tailscale 2020 blog, wireguard.com protocol, headscale repo/docs (digests/q5-ui-access-r1-1.md)
- (source) Verification batch: settings.md, settings-reference.md, cross-session-messaging.md, hooks.md, sessions.md, agent-sdk/sessions.md, nodejs previous-releases, sqlite docs, Tailscale KB 1065/1242, WebKit Safari 26.0 (digests/verify-r1-1.md)
- (claim) ref=[1] status=verified class=wire-format pub=2026-12 — Inbox socket auth line {"type":"auth","token":...} optional on macOS; line-delimited, 30 s complete-line timeout
- (claim) ref=[12] status=unverified class=wire-format pub=2026-11 — Message line after auth is undocumented; user-reported {"type":"user","message":{"role":"user","content":...}} works; no ack
- (claim) ref=[1] status=verified class=config pub=2026-12 — ListAgents/SendMessage disabled only via permission deny rules (bare tool names); no dedicated setting
- (claim) ref=[3] status=verified class=config pub=2026-12 — crossSessionInbound accept|hold|refuse; managed > --settings > user; project/local only when stricter
- (claim) ref=[1] status=unverified class=behavior pub=2026-12 — Idle -p stream-json session starts a new turn on inbox message (docs generic, user reports)
- (claim) ref=[7] status=verified class=schema pub=2026-12 — PermissionRequest hook input has no tool_use_id; PostToolUse/PermissionDenied/PostToolUseFailure do
- (claim) ref=[7] status=unverified class=behavior pub=2026-12 — No documented maximum hook timeout; default 600 s command/http
- (claim) ref=[7] status=verified class=behavior pub=2026-12 — http hook failure is non-blocking (fail-open) unless onFailure:block (2.1.295+); visible in stream-json only via --include-hook-events
- (claim) ref=[7] status=verified class=config pub=2026-12 — http hook headers interpolate env vars listed in allowedEnvVars (bearer token possible)
- (claim) ref=[15] status=unverified class=behavior pub=2026-10 — When a PermissionRequest hook decides first, CLI sends control_cancel_request to stdio host (user reports only)
- (claim) ref=[11] status=verified class=lifecycle pub=2026-12 — claude daemon service install disabled in 2.1.333; supervisor on demand; no autostart after reboot
- (claim) ref=[5] status=verified class=behavior pub=2026-12 — No documented non-TTY way to prompt, interrupt or answer permission prompts of a --bg session
- (claim) ref=[14] status=unverified class=behavior pub=2026-10 — PermissionRequest hook decision discarded in --bg sessions (open bug #88698)
- (claim) ref=[5] status=verified class=config pub=2026-12 — worktree.bgIsolation default worktree writes <project-root>/.claude/worktrees/
- (claim) ref=[19] status=verified class=api pub=2026-11 — Agent SDK TS 0.3.333 exports listSessions/getSessionInfo/getSessionMessages/listSubagents/getSubagentMessages, not alpha
- (claim) ref=[24] status=verified class=stance pub=2026-12 — Transcript JSONL entry format is internal and changes between versions
- (claim) ref=[40] status=disputed class=behavior pub=2026-11 — iOS Home-Screen Web Push works from *.ts.net Tailscale Serve origin (contradictory anecdotes)
- (claim) ref=[42] status=verified class=behavior pub=2026-01 — Only open-source tailscaled runs before login on macOS
- (claim) ref=[49] status=verified class=config pub=2026-01 — tailscale serve --bg persists and resumes after reboot
- (claim) ref=[44] status=verified class=security pub=2025-12 — ts.net cert names appear in public CT logs
- (claim) ref=[48] status=unverified class=version pub=2026-11 — Headscale v0.29.8 supports Serve, not Funnel; certs need own domain ACME DNS-01
- (claim) ref=[27] status=verified class=version pub=2026-11 — Node v26/v24/v22 LTS, v25/v20 EOL
- (claim) ref=[26] status=unverified class=version pub=2026-11 — Node 26 Active LTS, 24/22 Maintenance (schedule.json only)
- (claim) ref=[25] status=verified class=version pub=2026-11 — node:sqlite Stability 1.2 Release candidate in v26.14.0
- (claim) ref=[28] status=unverified class=version pub=2026-11 — fastify 5.12.8, @fastify/websocket 11.3.8, hono 4.13.23, @hono/node-ws 1.3.2, ws 8.23.1
- (claim) ref=[32] status=unverified class=version pub=2026-11 — Tauri 2.13.0, Electron 45.5.0 current
- (claim) ref=[38] status=verified class=security pub=2017-11 — RFC 8291 hides payload; push service sees endpoint, timing, size, TTL/Urgency/Topic, VAPID key
- (assumption) Verifier spot-check done: items 1,2,3,5 verified; Node Active/Maintenance split single-source; Q5 serve persistence contradiction (kb/1312 silent) resolved by kb/1242.
- (assumption) doc_standards polish (bmad-review structure,prose) and semantic citation subagent replaced by lead self-pass + landing verifier, per caller's modest-effort instruction.
- (event) Correction: previous 'Verifier spot-check done' line is an event, mislabeled assumption.
- (event) Report assembled, citations check ok, staleness computed; run complete (headless, md only).
