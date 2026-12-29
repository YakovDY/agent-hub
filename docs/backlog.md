# Backlog: user feedback to schedule

Feedback the user gave on the running hub. Each item is planned, not built: it is taken up only when the user says to continue and the trigger below is reached. When an item is built, move it to the story that delivered it and delete it here.

| # | Item | Where it belongs | Take up when |
|---|---|---|---|
| FB-1 | Ukrainian interface | All web client strings | Accepted by the user 2026-12-07 |
| FB-2 | Attention list stays empty for PhpStorm prompts | E03 stories 3.2 and 3.3 (already planned) | E03 story 3.2 is approved and built |
| FB-3 | Group tool calls and results in the conversation ("Actions"); hide injected messages | E02 conversation view (web) | Accepted by the user 2026-12-06; follow-up 2026-12-18 (subagent reports show as "Ви" again): built 2026-12-19, awaiting the user's look |
| FB-4 | Full Markdown in the conversation (tables and the rest) | E02 renderer (AD-48) | Accepted by the user 2026-12-07 |
| FB-5 | Readable session titles | E01 roster titles (AD-25 title precedence), E02 history | Built 2026-12-07; accepted by the user 2026-12-07 |
| FB-6 | Hide HTML comments in rendered Markdown | E02 renderer (AD-48), artifact Markdown view | Accepted by the user 2026-12-07 |
| FB-7 | A session answered in two places forks and PhpStorm stops showing it | E02 session host / plugin route (AD-37…AD-40); researched in `spikes/fb7-probe` | Both stories built and accepted by the user 2026-12-07 (holder; "Continue in hub" through Swttch `release`); Swttch 0.39.4 added to `supported-versions.json` |
| FB-8 | Missed state update: PhpStorm reply leaves the session `idle` in the hub | E01 roster (hooks H1–H17, poll) — a bug | Fixed 2026-12-03 (`docs/decisions.md`, "HL6 amended", FB-8) |
| FB-9 | Subagent status shown only for the selected session | E04 sidebar (story 4.1 web) | Accepted by the user 2026-12-06 (E04 story 4.3) |
| FB-10 | Menu-bar status icon (idea from pixel-office) | New desktop surface outside the PWA | Not built (2026-12-19): the installed app's icon badge, the tab title and the system notifications already do this job, and a menu-bar icon would not make updating easier, the user's condition for it. Updating is FB-64 |
| FB-11 | Author → reviewer pairing between sessions, diff only (idea from pixel-office) | New capability; never passes transcripts between sessions (AGENTS.md) | Closed by the user 2026-12-19: not built. Reviews belong to the agents' own workflow (BMad skills, project rules) and to the user |
| FB-12 | Tool → character-state mapping for the meadow (idea from pixel-office) | E05 Meadow view | Done in E05 (status → animation map, AD-86); epic accepted 2026-12-10 |
| FB-14 | Meadow requirements from the user | E05 Meadow view | Done in E05 (all picks wired, story 5); epic accepted 2026-12-10 |
| FB-15 | Plugin interface for other kinds of agents, Claude moved behind it | Core: adapters and roster; brief in `_bmad-output/initiative-agent-hub-mvp/brief-agent-providers.md` | Accepted by the user 2026-12-07 |
| FB-16 | Removing a session from the hub closes its open conversation | E01/E02 web client (sidebar remove, conversation panel), small fix | Accepted by the user 2026-12-05 |
| FB-17 | Conversation: own scrolling, opens at the latest message, anchors, search | E02 conversation view (web), search also in the core | Accepted by the user 2026-12-05 |
| FB-18 | Inactive projects: a switch that moves a project out of the active list | E01 sidebar and project settings; also the meadow (E05) | Accepted by the user 2026-12-07 |
| FB-19 | One "Pair another device" button instead of the Phone/Computer choice | E06 pairing (Settings, `/pair` page) | Accepted by the user 2026-12-06 |
| FB-20 | Project actions in one dropbutton (Drupal-style split button) | E01 sidebar project header | Built 2026-12-09; accepted by the user 2026-12-09 |
| FB-21 | Single line breaks in messages are lost | E02 conversation renderer (AD-48) | Built; accepted by the user 2026-12-10 |
| FB-22 | Compact conversation header; tools in a collapsible panel | E02 conversation view (FB-17 search and anchors, E04 watchdog tab, artifacts) | Built 2026-12-09; accepted by the user 2026-12-09 |
| FB-23 | Compact permission card that fits the visible area; shorter button labels | E03 approval card in the conversation | Built 2026-12-09; accepted by the user 2026-12-09 |
| FB-24 | Skill and command autocomplete with short descriptions in the composer | E02 composer (web, desktop and `/m/`), core: the session's command list | Built 2026-12-09; fix built and accepted by the user 2026-12-09 |
| FB-25 | Hub notices as dismissible toasts over the layout, not banners that push it | Web client shell (desktop and `/m/`): hook silence, reconnecting and other status notices | Built 2026-12-09; accepted by the user 2026-12-09 |
| FB-26 | Unseen-update marker: a project-colour dot when an agent finishes and goes idle, cleared when viewed in the hub | Core (seen state per session, synced across devices) and web sidebar, `/m/` lists; meadow dot in E05 story 2 | Built 2026-12-09; accepted by the user 2026-12-09 (meadow dot in E05 story 2) |
| FB-27 | False empty question for an idle PhpStorm session (Cedar) | E03 poll-only requests (decisions 2026-12-01/03), roster P6/P7 — a bug | Built; accepted by the user 2026-12-10 |
| FB-28 | Phone: a persistent quick switch between the phone layout and the desktop layout | Web client shell (`/m/` header and the desktop layout on a phone), no core change | Built 2026-12-09; rework built and accepted by the user 2026-12-09 |
| FB-29 | One on/off toggle switch for every boolean control (settings checkboxes, project active/inactive, the phone layout switch) | Web client: shared `Toggle` component, settings page, sidebar project header (FB-20 dropbutton), FB-28 switch | Built 2026-12-09; accepted by the user 2026-12-09 |
| FB-30 | Meadow polish: sleep "Z" half size, smooth movement, a walk animation and which states may move, the end animation when the hub removes a session | E05 meadow (S1 engine and art); art round 4 for the walk | Built; accepted by the user 2026-12-10 |
| FB-31 | Meadow without project zoning: all projects share the whole field | E05 meadow layout (AD-88) | Built; accepted by the user 2026-12-10 |
| FB-32 | Meadow atlas memory: ~34 MB page + ~34 MB GPU on a typical hub after the story 5 fix | E05 meadow renderer (AD-85, AD-95) | Superseded by FB-46 (2026-12-10) |
| FB-33 | Hovering a slime highlights its session row in the sidebar and scrolls it into view (one direction only) | E05 meadow + web sidebar | Built; accepted by the user 2026-12-10 |
| FB-34 | Sessions that ended without ever getting a prompt (IDE plugin ghosts) are hidden | core roster | Built 2026-12-10; awaiting the user's look |
| FB-35 | Faster, cheaper test runs (haiku everywhere in e2e, suites mapped to changes, batched merges, parallel suites, narrow tests in builds) | Test infra: `e2e/`, harness, merge routine | Built 2026-12-10 (items 1, 2, 4, 7, 8 as code, see `docs/decisions.md`; 3, 5, 6 are routine in `AGENTS.md`) |
| FB-36 | Tool-error flinch for failed shell commands | Core hook ingress (`toolErrorAt`), E05 | Closed by the user 2026-12-10: failing Bash already arrives as PostToolUseFailure (spike fb36-probe); the flinch works |
| FB-37 | Shake: the dizzy stars and wobble linger 2–5 s after the shake (the slime comes to its senses) | E05 meadow art + gesture overlay | Built 2026-12-10 (with the in-air refinement); accepted by the user 2026-12-10 |
| FB-38 | Think: dots in the cloud cycle 0,1,2,3,2,1 (today 1,2,3,2 and restarts) | E05 meadow art (think v1) | Built; accepted by the user 2026-12-10 |
| FB-39 | Sidebar width by dragging its edge; sidebar side left or right in Settings | Web shell (`HubLayout`), meadow settings store | Built 2026-12-10; width accepted; fix built, awaiting the user's look (side choice now in Вигляд) |
| FB-40 | Agent questions in a pop-up window over the session view (a long question no longer overflows the card) | Web attention card / conversation (E03) | Built 2026-12-10; awaiting the user's look |
| FB-41 | Project settings rows are cramped (path wraps per letter); give the row a readable layout | Web Settings → Projects | Built; accepted by the user 2026-12-10 |
| FB-42 | Conversation search stays fixed while the results scroll; highlight the matches in the messages | Web conversation tools (FB-17/FB-22) | Built 2026-12-10; fix built, awaiting the user's look (marks in the results list) |
| FB-43 | Interface themes for the sidebar (today it looks like an old console; elements merge, e.g. the conversation header's five controls read as one block) | Web client styles, UX design first | Built; accepted by the user 2026-12-10 |
| FB-44 | Research a lighter client than Chrome for the hub UI (one Chrome window takes 400 MB–1 GB) on Android, Mac and Windows; estimate and demo for approval | Research (`bmad-deep-recon`), then a decision | Closed 2026-12-10: the user stays on Chrome; no own shells; app optimisation is FB-46 |
| FB-45 | Skill autocomplete also in the first message of a new chat (launch form) | Web launch form + FB-24 command list per project folder | Built; accepted by the user 2026-12-10 |
| FB-46 | Optimise the hub app's own resource use (meadow on/off per device, free the meadow while hidden, meadow memory diet, `npm run memory` check) | Web client, meadow (FB-32 superseded) | Future plan (user, 2026-12-10) |
| FB-47 | Freeze the meadow while the sidebar is resized (and debounce window resizes): no relayout or redraw per pointer move | E05 meadow engine + `HubLayout` drag handle | Built; accepted by the user 2026-12-10 |
| FB-48 | Phone conversation after the themes: horizontal scroll, the tools panel sits below the my-messages arrows; drop the card borders in the phone chat | Web `/m/` conversation (FB-43 styles) | Built; accepted by the user 2026-12-10 |
| FB-49 | Full provider plugins: any agent (another LLM's CLI) plugs into the core and works like Claude does today; Claude itself moves out of the core into such a plugin | New epic: provider API v2, Claude as a plugin, reference plugin, docs, e2e | Built 2026-12-18 and 2026-12-19 (P1 to P14); accepted by the user 2026-12-19. The rest is FB-94 |
| FB-50 | Per-project idle and noise settings: ignored subfolders, auto-sweep of asleep sessions after N, a collapsed "Сплячі (N)" group | Core roster/sweep + store + web Settings → Проєкти | Built 2026-12-10; awaiting the user's look |
| FB-51 | "Історія" and "Метрики" pages were left out of the themes (FB-43) | Web `HistoryPage`, `MetricsPage` (theme tokens) | Built 2026-12-14; awaiting the user's look |
| FB-52 | A conversation shows only its last messages: a full disk left a turn's final reply unwritten, the next prompt's parent is missing, and the SDK chain stops there | Core conversation reader (`providers/claude/transcript/conversation.ts`) | Built 2026-12-14; awaiting the user's look |
| FB-53 | Project action menu of a project with no agents is clipped by its card, and the card scrolls | Web sidebar project header (FB-20 dropbutton) | Built 2026-12-14; awaiting the user's look |
| FB-54 | An agent that says it waits for a long job shows plain `idle` on the meadow; wanted: an animation for waiting on background work | Core activity (background tasks of a session) + meadow AD-86 map | Built 2026-12-12 (both parts); accepted by the user on the desktop 2026-12-12; phone check is FB-67 |
| FB-55 | No ground shadow while a dropped slime lands; audit every animation for its shadow | Meadow engine (lift/land) and art rows | Built 2026-12-14 (landing shadow; puddle `appear` shadow from frame 13, GIF `ux-slimes/gif/fb-55-puddle-appear-shadow.gif`); awaiting the user's look |
| FB-56 | A click on empty meadow ground clears the selection and closes the conversation | Meadow click handling (AD-90), web routing | Built 2026-12-14; awaiting the user's look |
| FB-57 | Rename a session from the hub | Core roster titles (AD-25 title precedence) + web sidebar and conversation header | Built 2026-12-14; awaiting the user's look |
| FB-58 | Asleep slimes gather in one spot on the meadow: a yawn on falling asleep, a walk to the largest asleep group, then the sleep animation | Meadow motion and art (AD-86, AD-89), new `yawn` row | Built 2026-12-15 (S2 dynamic pile, S3 yawn takes 1 and 3 before the walk); awaiting the user's look |
| FB-59 | Finished subagents missing from the sidebar row until later | Core watchdog snapshot/events (E04 AD-69) and the web roster store | Built 2026-12-14 (a returning session gets its subagents again; the cause the user saw is not proven, `subagents_loaded` logged at boot); awaiting the user's look |
| FB-60 | Drop the "agent-hub" app name from the hub's header to free space | Web shell header (desktop and `/m/`) | Built 2026-12-14; awaiting the user's look |
| FB-61 | Show the project name in the open chat (session titles can repeat) | Web conversation header (desktop and `/m/`) | Built 2026-12-14; awaiting the user's look |
| FB-62 | Upload files, screenshots and videos into a session from the hub; the hub's copy is deleted after 12 h | Core (upload route, temp store, sweep) + composer and launch form (web, `/m/`) + message routing | Built 2026-12-14; awaiting the user's look |
| FB-63 | Progress updates an agent shows mid-turn (Claude Code's `thinkingDisplay: "updates"`) are missing from the hub's chat | Core conversation mapper (`transcript/conversation.ts`) + web conversation | Built 2026-12-14; awaiting the user's look |
| FB-64 | A skill that updates a provider plugin when its LLM agent changes; research automatic updates of plugins and the core (GitHub releases, npm) for the public release | Provider plugins (after FB-49), release and distribution | Built, merged and accepted by the user 2026-12-22 |
| FB-65 | The hub does not say when remote access is down (Tailscale stopped after a reboot) | Core health (`status`, `doctor`) + a notice in the desktop client | Built 2026-12-14; awaiting the user's look |
| FB-66 | Ignored folders match only a path from the project root, so `sandbox` misses the e2e sandboxes inside worktrees | Core membership (`isInIgnoredFolder`) + Settings → Проєкти hint | Built 2026-12-14; awaiting the user's look |
| FB-67 | Check that the background-wait state (FB-54) shows in the phone layout | Web `/m/`: sessions list, conversation tools, meadow if shown | Fix built 2026-12-12 (the chip itself reads "чекає фонову задачу"); awaiting the user's look on the phone |
| FB-68 | Launch form: pick the model and effort from a list, the project's default model preselected; provider-neutral for FB-49 plugins | Core (model/effort list per project and provider) + web launch form (desktop and `/m/`) | Built 2026-12-14; awaiting the user's look |
| FB-69 | Rename follow-up: the row's "Перейменувати" button covers the session title; rename only from the row's action menu; in the chat a double click on the title renames, no visible label | Web `SessionRow`, `RenameForm`, conversation header (desktop and `/m/`) | Built 2026-12-14; awaiting the user's look |
| FB-70 | Session and project names must fit on screen in full; the sidebar and the chat look cluttered: a UX design of both (UX designer skill) | Web sidebar, conversation header and layout (desktop and `/m/`) | Built 2026-12-15 (S1–S7 of `ux-fb-70-sidebar-chat.md`; compact-on-scroll on the phone not built); awaiting the user's look |
| FB-71 | Project colour: besides the presets, an advanced picker (an RGB palette from a ready-made component) | Web Settings → Проєкти colour, meadow per-colour atlases | Built 2026-12-14 (react-colorful picker under the presets); awaiting the user's look |
| FB-72 | Model and effort switch in the open chat; one designed picker for the chat and the launch form | Core (switch on a running session) + web composer/chat header and launch form | Built 2026-12-15 (S1 picker, S2a core + host 0.3.0, S2b chat chip and change item; PhpStorm switching stays read-only until `set_model` is verified — verified 2026-12-15, `spikes/fb72-probe/README.md` 4c; turning it on waits for the user's continue); awaiting the user's look |
| FB-73 | Launch page and the sessions page (history list) look raw: redesign | Web `LaunchPage`, `HistoryPage` (desktop and `/m/`) | Built 2026-12-15 (S3/S4 launch page, S5 history; phone S9/S10 later); awaiting the user's look |
| FB-74 | Metrics page redesign; some figures as charts | Web `MetricsPage` (+ core metrics API if a chart needs a series) | Built 2026-12-15 (S6–S8 cards and charts, S11 core series, S12 charts for them); awaiting the user's look |
| FB-75 | Polish after FB-72/FB-70: change items look ragged, the model picker is clipped by the chat, a horizontal scroll in the composer, big Send/Interrupt/Stop buttons, centred row-menu items | Web composer, conversation items, ModelEffortPicker, DropButton menu | Built 2026-12-15 (Opus; icon buttons, picker in a top layer, tidy change items, left menus; effort glyph ladder fixed); awaiting the user's look |
| FB-76 | Metrics chart tooltips are clipped by their card and covered by the next card | Web `components/charts/*` tooltips | Built 2026-12-15; awaiting the user's look |
| FB-77 | Long text in the launch prompt widens the form past the card and the sidebar scrolls sideways; no horizontal scroll in the sidebar anywhere | Web launch form, sidebar layout, conversation content | Built 2026-12-15 (cause fixed; sidebar scrollWidth = clientWidth on every page at 320/440/720 px; auto-widening not built, the user decides); awaiting the user's look |
| FB-78 | Phone conversation at 320 px: "Перервати" breaks mid-word and the status chip is cut to "актив" | Web `/m/` conversation header (FB-48/FB-70 S7) | Fixed 2026-12-15 in FB-81 A (Interrupt is the pause icon; the chip fits at 320 px) |
| FB-79 | Composer drafts per session: typed text and attached files stay when the user leaves a chat and comes back | Web composer (desktop and `/m/`), FB-62 attachments | Built 2026-12-15 (localStorage per session id; per device); awaiting the user's look |
| FB-80 | A monitor that ended by its timeout stays as a background task: the slime shows the spyglass while the agent does nothing | Core background tasks (FB-54, `hook-ingress/meta.ts`) | Fixed 2026-12-15 (monitors expire at start + timeout + 60 s; one-shot wakeups at wakeAt); host-stream follow-up built 2026-12-23 (hosted sessions drop an ended task at once; needs a release and a new host process) |
| FB-81 | The phone layout (`/m/`) lacks recent additions: launch, History, metrics, project settings (colour, ignored folders), pairing; FB-78 header fix | Web `/m/` (phone routes, PhoneApp, PhoneSessions, PhoneSettings) | Built 2026-12-15 (A–F; Opus, checked at 320/390 px); projects section under the sessions accepted by the user; awaiting the user's look |
| FB-82 | The core runs on macOS, Windows and Linux through cross-platform utilities | Core and provider-claude platform layer (service start, process probing and CPU, paths, sockets, hook shim, CLI install/doctor), research first | X1 to X10 and the Linux half of X11 built 2026-12-17 to 2026-12-19; Windows and WSL checked by the user on their PC 2026-12-19 (X12). Left: the Windows half of X11 (the CI job blocks), a Windows profile outside ASCII (read through 2026-12-23, `agent-hub.cmd` fixed, the CI job `cyrillic` not yet run, `docs/environment.md`), `uninstall` on the PC. Researched 2026-12-16 (`_bmad-output/research-fb82-cross-platform-core/`): 12 stories X1–X12, ~7 550 lines, 15–19 h agent time; user answered 2026-12-16: native Windows AND WSL (via Linux), per-user autostart, CI matrix on 3 OSes, Linux by CI only; Swttch macOS-only |
| FB-83 | One hub interface over several cores: a core on another machine (first the Windows PC) appears in the Mac hub as a provider plugin | Core-to-core pairing, a remote-core provider plugin on API v2 (FB-49), web machine label and offline states, two-core e2e | Design accepted, the five questions answered 2026-12-19 (all projects; same colour; Windows and WSL; no hub page on the PC; pause after the first stage). **First stage built 2026-12-22 (R1, R2, R3, R4, the label part of R7), the connection of the Windows hub confirmed by the user the same day, the rest waits for the check.** Next on the user's word: R5 (launch and write), R6 (files), the rest of R7, R8. **R5 released in 0.4.0, R6 to R8 in 0.5.0 (2026-12-23).** Left: the user's check on the PC (`plan-fb-83-r6-r8.md`, section 8) |
| FB-84 | Model picker missing on the launch form and read-only in the chat after one failed model listing (seen in Maple Studio 2026-12-17; gone after the session was stopped) | provider-claude `commands/service.ts` + `models.ts` (listing timeout, 30 s backoff), web `LaunchPage` (hides the field, no retry), `project-models.ts` (keeps a `source: "none"` answer 60 s) | Built 2026-12-18 (branch of the FB-84 fix; see `docs/decisions.md` 2026-12-18); awaiting the user's look |
| FB-85 | The chat does not show questions the agent asked (`AskUserQuestion`) and what the user chose | provider-claude transcript mapping (`transcript/`), contract conversation items, web conversation view (desktop and `/m/`) | Built 2026-12-18 (questions and answers as one card in the chat, desktop and `/m/`; also in the reference plugin); awaiting the user's acceptance |
| FB-86 | Resumed session's slime appears with the arrival animation | web meadow (`model/scene.ts`, `engine.ts`) | Built 2026-12-17; awaiting the user's look |
| FB-87 | Status ask: also for a waiting agent; the ask text in English with "reply in the conversation's language"; status asks hidden from the hub's conversation view (answers stay) | Web meadow `model/prompt.ts` (`decide`, `STATUS_PROMPT`), core watchdog `askText`, provider-claude transcript mapping, web conversation view (desktop and `/m/`) | Built 2026-12-18 (English text with the language clause, also for the watchdog; hidden in the hub's chat; a waiting agent opens its request, one waiting on background work gets the ask); awaiting the user's acceptance |
| FB-88 | A removed hub-hosted session comes back after a core restart (its host stays alive and relinks); the user also saw another session missing from the sidebar for a while (not confirmed) | provider-claude `sessions.ts` host link (`removedAt = null` on link), core `sessions.remove`, session host idle stop | Part 1 fixed 2026-12-18 (removal holds until real work, see `docs/decisions.md`); part 2: no defect found, two designed hides (2 h sleep sweep, collapsed asleep group); awaits merge. Follow-up fixed 2026-12-18: a process that starts and ends with no work (PhpStorm's short `claude` for an old tab) no longer clears a removal or moves `lastActivityAt` (see `docs/decisions.md`) |
| FB-90 | A removed session that still runs (its host or CLI lives) is in neither the sidebar nor the history; it needs a way back | web history list, core history join (`history.ts` skips live records), a "return to the list" action clearing `removedAt` | Built 2026-12-18 ("Повернути в список" in the history and in the chat, `sessions.restore`); awaiting the user's acceptance |
| FB-91 | The usage battery sits in the composer row and crowds the model chip; it shows the weekly limit instead of the session's | chat header (`ConversationTitle`), `UsageIndicator`, composer row CSS, `usage/snapshot.ts` | Built 2026-12-18; awaiting the user's look |
| FB-92 | The think bulb animation looks jerky on repeat: split it into an unlit eye-sweep loop while thinking and a lit, happy exit when thinking ends | web meadow art (`art/variants.ts` `think.2`, new `think-out` row), `model/wait.ts`, `model/scene.ts`, `engine.ts` | Built 2026-12-18; awaiting the user's look |
| FB-93 | The chat shows only what came after the last context compaction; everything earlier is unreachable, and nothing says so | Claude plugin transcript reading (beside the FB-52 stitching), conversation view and outline | Built and accepted by the user 2026-12-19 |
| FB-94 | Finish moving Claude out of the core: the Claude plugin uses the same protocol as any other plugin | Core (`claude-seam.ts`, `main.ts`, `config*.ts`, history, attention, watchdog), `packages/provider-claude`, `session-host`, web legacy texts | Agreed by the user 2026-12-19. **A1 to A4 released in 0.6.0 (2026-12-23)**: default provider as data, settings, session host, history and conversation. **A5 released in 0.6.1**: health, logs, census, the hook port. That ends part A. **B1 (sending, launching, continuing, model and effort) is in 0.13.0 (2026-12-28)**; B2 and B3 (requests, watchdog) and C1, C2 (the plugin in its own process, web texts) go one by one with days of use between them (plan `plan-fb-94-claude-as-plugin.md`) |
| FB-95 | An agent that is not signed in, or asks to trust a new folder, is not shown as such | Claude plugin (host frames, sessions), provider contract, web chat, row and launch form | Built, merged and accepted by the user 2026-12-22 |
| FB-96 | Registering a project: a path in the wrong form gets only "Ядро не може прийняти ці дані (bad_request)" | Web project form (Settings), `projects.register` refusal, `docs` guide for WSL | Built, merged and accepted by the user 2026-12-22 |
| FB-97 | Registering a project: choose the folder in a folder browser, not only by typing its path | Core (a folder listing for the signed-in user), web project form (desktop and `/m/`) | Built, merged and accepted by the user 2026-12-22 |
| FB-98 | A simple installation of the hub on every system: installer scripts or packages for macOS, Windows, WSL and Linux | Release bundle, `agent-hub install`, docs; planned together with FB-64 | Built, merged and accepted by the user 2026-12-22 |
| FB-99 | Easy and quick pairing between cores | FB-83 stories R2 and R7 (replaces the CLI-only step of design section 3.2) | From the user 2026-12-19; built 2026-12-22 with the first stage of FB-83, waits for the user's check |
| FB-100 | The command and skill autocomplete works only when the message is nothing but the command; it must pick up a `/` anywhere in the message | Web `components/command-complete.ts`, `CommandTextarea.tsx` (chat and launch form, desktop and `/m/`) | Built and accepted by the user 2026-12-21 |
| FB-101 | A chat opened from Історія draws the limit battery and the status at the left, unlike a live chat; the project name and the session title are missing too | Web `ConversationTitle`, `ConversationPage`, `PhoneConversation`, header styles; the history item's project and title | Built and accepted by the user 2026-12-21 |
| FB-102 | Keyboard hints show Mac keys (⌘, ⌥) on Windows and Linux too | Web `launch.hint`, launch button tooltip, `chip.tooltip` / `SessionModelChip`; one platform helper (from `PairPage`) | Built 2026-12-22, in 0.4.0; awaits the user's look |
| FB-103 | Opening a chat shows the model's machine id ("claude-opus-5-5") in the chip; it turns into "Opus 5.5" only after a message is sent | Web `composer-chip-model.ts` (`chipView`), Claude plugin `wiring.ts` (session model display name from the models cache) | Built 2026-12-22, in 0.4.0; awaits the user's look |
| FB-104 | From the Mac's hub, add a project that lives on another computer (choose the computer first) | With FB-83 R5: a computer picker in the project form, `projects.register` and the folder listing (FB-97) through the link, the `core` role's allowlist | Built 2026-12-22 with FB-83 R5, in 0.4.0; works once the hubs on Windows and WSL are updated; awaits the user's look |
| FB-105 | Prepare the project for the public: README with a comparison, guides where users build their own things, private data out of files and history, licence | `README.md`, `docs/`, READMEs of `packages/*` and `examples/*`, repository history | From the user 2026-12-22. **Done: the repository is open since 2026-12-23** (Apache License 2.0, cleaned history, release 0.6.3) |
| FB-106 | A client can build a completely different interface from zero, by hand or with AI, through a described API of the core | `packages/contract` (routes), core config and CLI (folder of one's own interface), a client library, `examples/`, a guide | Corrected by the user 2026-12-22 (no settings, no tie to the meadow or the sidebar). S1 to S3 in 0.4.0: the API description, `/own/`, `agent-hub interface`. **S4 to S7 built 2026-12-22**: the client library, the start kit, the example, the guide `docs/interface/README.md` with a brief for an AI. The trial by an agent that saw only the kit succeeded and its corrections are in 0.5.0. Left: the user's check (plan `plan-fb-106-own-interface.md`) |
| FB-107 | A security audit of the whole code with the user's `security-audit` skill, and the fixes | All packages, installers, updates, the link between hubs, `/own/` | From the user 2026-12-22. **Done, all confirmed findings fixed in 0.5.0** (nothing critical or high; 6 medium, 3 low). Four low leftovers below |
| FB-108 | Updates install themselves while nobody uses the hub | `core`, `contract`, `web` | From the user 2026-12-23. **Built 2026-12-23; awaits the user's look.** A switch in the Оновлення card, off by default; design below |
| FB-109 | The chat shows only the time of a message; the date should show on hover, and the chat should be divided by days, as in Telegram | Web conversation view (desktop and `/m/`): item time, day dividers, `i18n/format.ts` | From the user 2026-12-23; built 2026-12-23 on the branch `fb-109`, awaiting the user's look |
| FB-110 | Switch the agent's permission mode from the chat | Contract (session `permissionMode`, a `sessions.setPermissionMode` command), core and the Claude plugin (host frame `set_permission_mode` exists; Swttch lists `set_permission_mode`), web chat (desktop and `/m/`) | Built 2026-12-23, in 0.8.0; awaiting the user's look |
| FB-111 | Permissions granted in the hub for a PhpStorm session in auto mode were denied ("Дозвіл не надійшов") | Claude plugin `control/approval-responder.ts` (hook decision body) | Fixed 2026-12-23 on the user's word, released in 0.7.1; awaiting the user's look |
| FB-112 | An update in WSL stopped the hub and could not start it again; "Remote access is off, Tailscale not found on this Mac" | Update run (`packages/platform/src/update-run.ts`, `packages/cli/src/install/update-deps.ts`), doctor, web banner texts | Built 2026-12-23, in 0.8.0; awaiting the user's look |

## FB-1 — Ukrainian interface (2026-12-02)

The hub has one user, so its interface is in Ukrainian: every visible string in the web client (sidebar, conversation, attention, metrics, settings, launch, pairing pages, errors shown to the user, notification titles). Code, identifiers, logs, API error `code`s, docs and commits stay in English (AGENTS.md). Plan: move the strings into one Ukrainian message file in `packages/web` with a single lookup function, so no component holds literal UI text; date, time and number formatting use `uk-UA`. Agent content (conversation text, tool names, file paths) is shown as the agent wrote it, never translated.

**Status: Built 2026-12-07; awaiting the user's acceptance.** `packages/web/src/i18n/` (`uk.ts`, `format.ts`, tests); see `docs/decisions.md` (2026-12-07 Ukrainian interface) and `_bmad-output/initiative-agent-hub-mvp/plan-fb-1-ukrainian-interface.md`.

## FB-2 — Attention list empty while an agent waits (2026-12-02)

Observed in E01 manual acceptance: a PhpStorm session waited for a permission, the sidebar showed it as waiting, and the Attention list stayed empty. This is expected at this stage. The Attention list built so far (E03 story 3.1) holds only prompts of agents the hub launched. PhpStorm and terminal prompts enter it through the held `PermissionRequest` hook and the poll-only waits of E03 story 3.2, which waits for the user's plan approval. Their questions come with story 3.3. No new work: check it again in E03's manual acceptance.

## FB-3 — Tool calls and results grouped as "Actions" (2026-12-02, built 2026-12-05)

The conversation shows every `Tool · Bash`, `Tool · Read` and `Result` item on its own line, which buries the agent's text. Wanted: consecutive tool calls and their results between two text messages fold into one collapsed group, "Actions (N)", that opens to the full list; user and assistant text stays in the main flow. A tool call that waits for the user (permission or question) stays visible outside the group. Plan: a pure grouping step over `ConversationItem`s in the web client (no core or contract change), with render tests.

2026-12-05: the user named the group "Actions" and asked to hide `<agent-message from="…">` texts, which other agents send into a session and the user never typed. Built: see `docs/decisions.md` (2026-12-05, FB-3) and `_bmad-output/initiative-agent-hub-mvp/plan-fb-3-actions-group.md`.

**Follow-up 2026-12-18 (built 2026-12-19): subagent reports are visible again.** From the user: subagents' answers show in the chat signed "Ви", and the navigation through the user's messages stops on them. Decision (the user): keep to FB-3 and hide them; no "Субагент" label.
- Cause: a report that starts a turn now opens with the line "Another Claude session sent a message:" before `<agent-message`, so `injectedTag` (`packages/contract/src/v1/conversation-text.ts`) does not match; the web shows it as the user's message, and `isOutlineItem` (`packages/provider-claude/src/conversation.ts`) puts it in the outline behind the navigation, "My messages" and search. A report delivered in the middle of a turn still opens with the tag and is hidden.
- Fix: hide by the record's own marker, not by wording that can change again: `origin.kind: "peer"`, which the SDK's `getSessionMessages` returns (checked on a hub session, 2026-12-18). The text rule, extended with the new first line, stays as the fallback for records without `origin`. Hidden in the view (desktop and `/m/`) and left out of the outline, as FB-3 does for every message another agent sends; the agent's own answer to the report stays.
- Tests: both delivery forms are hidden and not in the outline; a message the user typed that quotes `<agent-message` stays visible.
- Built 2026-12-19: see `docs/decisions.md` (2026-12-19, FB-3 follow-up).

## FB-4 — Markdown like Claude's default (2026-12-02)

An agent's table came out as raw text. The E02 renderer (AD-48, `react-markdown` 10.1.0) has no GitHub-flavoured Markdown. Wanted: the formatting Claude shows by default — tables, strikethrough, task lists, autolinks, fenced code with syntax highlighting, headings and lists — while keeping AD-48's rules (raw HTML off, links not auto-followed, file paths only through `/file`). Plan: add `remark-gfm` and a code-highlighting plugin that needs no raw HTML, pinned in the lockfile, with render tests for a table and a code block.

## FB-5 — Readable session titles (2026-12-02)

Sessions in the hub should carry readable names wherever possible, not ids or the random names `claude agents --json` gives. Pull the best title Claude Code already has, in this order: a title the user set (plugin rename, `customTitle`), the `session_title` Claude Code generates (hooks, SDK), the SDK `summary`; only then fall back to "project · short id". Constraints: the hub runs no model of its own (spine, AI boundaries), so it never generates titles itself; a title that may echo prompt text stays out of the store and logs, as decided for history titles (AD-18). Check which of these sources fill for plugin, terminal and hub-launched sessions before building.

**Status: Built 2026-12-06; awaiting the user's acceptance.** See `docs/decisions.md` (2026-12-06 FB-5).

## FB-6 — HTML comments shown in rendered Markdown (2026-12-03)

E02 manual acceptance: sharing `AGENTS.md` rendered it well, but `<!-- bmad:context -->`-style comments appeared as text. The renderer keeps raw HTML off (AD-48), so comments must be dropped from the Markdown tree, not rendered. Same for the conversation renderer.

## FB-7 — Second writer: hub-launched session answered in PhpStorm (2026-12-03)

E02 manual acceptance: a session the hub launched (the hub's session host holds it) was answered from PhpStorm. The hub then showed "Another process is also writing to this session. Its conversation may fork; the hub stops neither process.", and PhpStorm stopped showing new messages. The user wants one session viewable and answerable everywhere. Known from `spikes/e02-probe` (second writer): two `claude` processes on one session id fork its transcript. Research first: is the stop in PhpStorm the plugin's own behaviour, can the plugin attach to a hub-hosted session (or the hub hand the session over to the plugin, or route PhpStorm input through the host), and what Claude Code allows. Then a design decision.

**Finding (2026-12-03, `spikes/fb7-probe/README.md`).** PhpStorm resumed the session in a second `claude -p --resume <id>` (Swttch forwards to another holder only when that holder is in its CLI registry; the hub's host is not, and the CLI 2.1.335 still accepts a second writer). The transcript forked. PhpStorm then stopped showing new messages because Swttch ignores transcript growth for a session whose CLI it holds, and the hub's turns went on the host's branch. Claude Code has no multi-client attach for a stream-json/SDK session; sharing works only through one holder plus routing, or a handoff at a turn boundary (verified: linear chain, no fork). Swttch already has that holder protocol between its own backends (registry entry + `/internal/session-control`: forwards messages and stops, refuses a second writer, offers "Take over" via `release`). Recommendation: the hub's session host registers as a Swttch holder and serves `capabilities`, `activity`, `send_message`, `interrupt`, `await_turn_end`, `release` on 127.0.0.1 (prototype `holder-shim.mjs` passed its hub-side selftest). User decisions: run the manual PhpStorm check in the README; approve writing into `~/.claude-code-gui/cli-registry` and using the plugin route's `release` for "Continue in hub" (reverses AD-42's MVP exclusion).

## FB-9 — Subagent status only for the selected session (2026-12-03)

E04 check: subagents appear under a session row, but their status shows only while that session is selected. Show the counts/flag glyph on every session row and the status in the tree whether or not the session is selected.

## FB-10…FB-12 — Ideas from pixel-office (2026-12-03)

Reviewed `_bmad-output/pixel-office.zip` (Go TUI/menu-bar launcher; no licence, so ideas only, no code): a menu-bar icon with one tiny desk per agent showing its state (FB-10); an author → reviewer loop where a second session reads only the diff and answers `VERDICT: APPROVED|CHANGES_REQUESTED`, three rounds then the user decides (FB-11); a tool → activity mapping (Read/Grep → reading, Edit/Write → typing, Bash → running, else thinking; done/error) with a one-line bubble, for the meadow (FB-12).

## FB-14 — Meadow requirements (2026-12-04)

From the user, for E05 planning:

- The meadow is the hub's main screen, inside the hub's own window (corrected by the user on 2026-12-06; not a separate window). The sidebar stays on its left with the projects and their working agents.
- Selecting a slime, on the meadow or in the sidebar, gives it a golden glow and opens that agent's or subagent's session in the sidebar: the conversation covers the projects-and-agents list. Closing the conversation brings the list back, and the glow goes.
- Settings and metrics also open in the sidebar, over the list, and the meadow stays in view.
- It must cope with hundreds of agents (the hub once showed 500), not about 20.
- Pixel style for the slimes and the field. Every status has an animation of at least 5 frames; perfect smoothness is not needed. Random extra animations per status may come later.
- Statuses change several times a second while an agent works, so the meadow smooths them over time and animations do not flicker.
- Slimes are interactive. Clicking one selects it (golden glow, above) and draws it above the slimes covering it.
- A slime can be picked up (left button held) and slammed on the ground, where it bounces, or shaken in the air. Either sends its session a prompt asking for its status, to wake a sleeping agent or restart a stuck one.
- A light shadow shows height: it always follows the mouse on X; on Y it stays put until the slime is lifted past a set height, then follows it up, and it follows the slime down when the mouse goes below it.
- Subagents are small slimes that come out of their agent's slime. They move 1.5 times faster than it and stay within a set radius of it, so it is clear whose they are.
- Finished subagents disappear from the meadow. The sidebar may keep listing them.
- A settings tab for the visible numbers of the interface, so the field can be tuned without code changes: slime sizes, movement speed, the subagents' radius, animation speed and the like. Only plain numeric values.

  Built in E05 story 4 (2026-12-09, awaiting the user's check): a "Галявина" section on the Settings page (not a tab) with one number field per setting, applied live and kept per device; the four shapes are chosen per project in Settings → Projects. See decisions "E05 story 4".

How the art is made (the user, 2026-12-04): several variants of each element (slimes, subagent slimes, status effects) are shown side by side; the user picks one or sends screenshots with changes drawn on them; the corrected assets are shown again until accepted. The slime's shape is settled first, then all its animations.

Shapes chosen by the user on 2026-12-05 (`_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-shapes-2.html`): all four shapes (dome, drop, jelly cube, eared) stay selectable, like the project colour; the dome (1) is the default. Slimes are slightly translucent, 10% by default, as one of the meadow's numeric settings; outline and face stay opaque. The subagent slimes stay as drawn. Next: the animations of every status for the chosen shapes.

Animation round 1 (2026-12-06): `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html` — three variants per state (thinking, writing, searching, running, calling the user, idle, asleep, stuck, ending, selected, lifted/shaken/slammed, subagent appear/work/done/failed), 5–8 frames each, waiting for the user's picks. Picks, 2026-12-07 (variant numbers of `slime-animations-1.html`). Where the user picked several, the meadow plays one of them at random each time the state is entered, so the field looks alive:

| State | Variants |
|---|---|
| Thinking | 1, 2 |
| Writing | 1, 2 |
| Searching | 1, 2 |
| Running a command | 3 |
| Calling the user | 1 |
| Idle | 3, 1 |
| Asleep | 1, 2 |
| Stuck | 1, 2, 3 |
| Ending | 1, 2, 3 |
| Selected | 2 |
| Lifted | 1 + 2 combined: lifting (1) and moving while held (2) are one continuous motion; the slime follows the pointer smoothly and never jumps up at once |
| Shaken | 1 |
| Slammed | 1 |
| Subagent appears | 1, 2 |
| Subagent works | 1, 3 |
| Subagent done | 1, 2, 3 |
| Subagent failed | 2, 3 |

Animation round 2 picks (2026-12-07, `slime-animations-2.html`):

- **Appear:** variants 2 and 3. Variant 1 is liked too if the slime gathers itself from a puddle of liquid at ground level; a reworked sample is to be drawn (round 3), and the meadow uses 2 and 3 if it does not work out. Variant 2 (dropping from the air) needs a source: a small cloud fades in and the slime falls out of it.
- **Lift and carry:** all three variants, picked at random.
- **Silent subagent:** variant 3.

E05 answers (2026-12-07, `docs/decisions.md`):

- The meadow is desktop only for now; a phone design comes later.
- No `stuck` for a main agent after a turn error: agents hit errors often (Bash especially). A tool error plays a short, unemphasised error animation, then the slime goes on to its next action's animation (idle if it stays idle).
- Idle variants alternate every 2–4 minutes (random) while the agent stays idle.
- Selecting a slime, or opening its conversation in the sidebar, shows it awake (idle, waiting for the user); 10–30 s after the conversation closes it falls asleep again (presentation only).
- Status prompt text: see `docs/decisions.md` 2026-12-07 "E05 answers".

Animation rounds 3 to 5 (2026-12-09): appear = round 3 puddle take 1 and cloud take 3 (replacing the round-2 appear variants 2 and 3); walk = round 4 hop and creep (built in FB-30 part 2); tool error = round 5 take 3 "Осідає". **Built in E05 story 5 (2026-12-09, awaiting the user's manual acceptance):** every state plays the variants picked above, drawn at random on each entry from the slime's seeded generator; idle turns every 2 to 4 minutes; the arrival and the flinch; the three lift variants. See `docs/decisions.md` "E05 story 5: chosen animations".


Status prompt rules, approved by the user on 2026-12-04: send it only to idle, sleeping and stuck agents (a working one just bounces; one waiting on the user opens its request); a 3 s "Cancel" bubble before sending; one prompt per agent per minute; a subagent's slime asks through its main session, as E04 story 4.3 does. It uses the existing send, continue and ask commands, so nothing meadow-only is added to the core.

Proposed, not decided (the E05 architecture decides): the hub's installed PWA window (Tauri shell only if a menu-bar icon (FB-10) or always-on-top is wanted); PixiJS 8 (MIT; its `pixi.js/unsafe-eval` entry works without `unsafe-eval` in the page policy) with one grey sprite sheet tinted per project; each animation holds for about 2 s, except calling the user and ending, which show at once. Smoothing is presentation only: the sidebar keeps the exact status.

## FB-16 — Removing a session leaves its conversation open (2026-12-04)

With a session open, removing it from the hub keeps its conversation on screen until "Close" is pressed. Expected: the conversation closes by itself when its session is removed. Cover both ways of removing (one session, "Remove all asleep") and check the phone view.

**Built (2026-12-04):** `useCloseOnRemoval` on the desktop panel and the phone page; see `docs/decisions.md`.

## FB-17 — Conversation view (2026-12-04)

- The conversation scrolls on its own. Today a long one scrolls the whole page, and the projects' sessions in the sidebar go out of sight.
- Opening a conversation shows the latest messages. Today it opens at the first one, and a long session takes long scrolling to reach the end.
- Anchors tied to the user's messages, to jump quickly between the points where answers begin.
- A simple text search in the conversation. It covers only what the user typed and what the agent said to the user, not tool calls or their results.

For the builder: older messages load in pages, so the anchors and the search must also cover pages not loaded yet. Check the phone view too.

**Built (2026-12-04):** own scroll area, previous/next message, "My messages" and search over the whole transcript through `GET …/conversation/outline`; see `docs/decisions.md`.

## FB-18 — Inactive projects (2026-12-04)

Many projects can be registered while only some have active agents. The user can switch a project to "not active":

- It leaves the active list and moves to a tab of inactive projects at the bottom of the sidebar. Its agents also disappear from the meadow.
- Nothing happens to its sessions: a working agent keeps working and does not notice the switch. Switching back returns everything.

Approved by the user on 2026-12-04: the core keeps recording the project in the background, so switching back shows the right state at once. Its requests send no notifications, but the inactive tab shows how many are waiting; they can still be answered in PhpStorm or the terminal.

Built 2026-12-06, awaiting acceptance: `Project.active`, `projects.setActive`, an "Inactive projects" section in the sidebar, Attention page and phone lists, an "Active" checkbox in Settings, no push or desktop notification for inactive projects. The meadow (E05) will read `Project.active` from the snapshot.

## FB-19 — One "Pair another device" button (2026-12-06, built 2026-12-06)

From the E06 manual acceptance: Settings offers "Phone" and "Computer" when pairing a remote device, but to the user both give the same result. Proposal: drop the choice and name the button "Pair another device".

What the choice does today: it only picks the link in the QR, `/m/pair` (the phone app, device kind `phone`) or `/pair` (the desktop layout, kind `remote`). The kind feeds the desk/away split of OKR-1 and OKR-2 (AD-79), so it must still be right.

Proposed build: one button creates a `remote` code whose link is `/pair#code=…`; the `/pair` page, opened on a phone (`navigator.userAgentData.mobile`, else a coarse pointer on a narrow screen), moves to `/m/pair` with the same code, so the phone pairs as `phone` and lands in the phone app. The local "Pair this browser" button and `agent-hub pair --remote [--phone]` stay as they are.

Built and accepted by the user 2026-12-06: see `docs/decisions.md` (2026-12-06, FB-19) and `_bmad-output/initiative-agent-hub-mvp/plan-fb-19-pair-another-device.md`.

## FB-20 — Project actions in one dropbutton (2026-12-07)

From the user: the project header in the sidebar shows "Історія", "Запустити", "Прибрати всі сплячі" and "Зробити неактивним" as separate links and buttons, which is visually heavy. Group them into one split button like Drupal's content operations (a primary action with a caret that opens the rest). Design by the UX designer (BMad `bmad-agent-ux-designer`), built with FB-22 and FB-23 as one UI compaction story.

**UX design (2026-12-07):** `_bmad-output/initiative-agent-hub-mvp/ux-fb-20-22-23.md` covers FB-20, FB-22 and FB-23 (layouts, labels, ARIA, files, acceptance criteria).

**Status: Built 2026-12-09; accepted by the user 2026-12-09 ("виглядає значно краще").** See `docs/decisions.md` (2026-12-09, UI compaction: FB-20, FB-22, FB-23, FB-25).

## FB-21 — Single line breaks are lost (2026-12-07)

From the user: in PhpStorm's Claude plugin they separate parts of a message with single newlines; the hub glues those lines into one paragraph. Cause: the conversation renders CommonMark, where a single newline is a soft break (a space). Fix: in the conversation (user and assistant messages) every newline is a line break, as in GitHub comments; artifact Markdown keeps CommonMark soft breaks because files are often hard-wrapped.

## FB-22 — Compact conversation header (2026-12-07)

From the user: above the conversation the title, the "Розмова/Сторож" tabs, "Надані файли", the status line and the navigation row ("Раніше", "Далі", "Мої повідомлення", search) take so much height that little is left for the messages and even less for an agent's request. Make them compact and put the tools in a collapsible area, like the "Filters" panel of mobile shop pages.

**Status: Built 2026-12-09; accepted by the user 2026-12-09 ("виглядає значно краще").** See `docs/decisions.md` (2026-12-09, UI compaction: FB-20, FB-22, FB-23, FB-25).

## FB-23 — Compact permission card (2026-12-07)

From the user: the permission card in the conversation often has its own scrollbar and does not fit the visible area. Make it compact so the request and its buttons are visible at once, and shorten the button labels.

**Status: Built 2026-12-09; accepted by the user 2026-12-09 ("виглядає значно краще").** See `docs/decisions.md` (2026-12-09, UI compaction: FB-20, FB-22, FB-23, FB-25).

## FB-24 — Skill autocomplete in the composer (2026-12-07)

From the user: when typing a skill or command for a project (a message starting with `/`), show an autocomplete list of the matching skills with their short descriptions, as the PhpStorm Claude plugin (Swttch) does; it makes the needed skill easy to find.

Constraints for the design:

- The list must come from the session's own `claude` process, never from the hub reading the project's files (AGENTS.md: the hub does not read tracked files in other projects). For hub-hosted sessions the Agent SDK reports the session's commands with descriptions (`supportedCommands()` / the init message's slash commands and skills); to verify in a short spike before planning. PhpStorm-held sessions: check whether Swttch's control route exposes the list; otherwise use the last list the hub saw for that project's hosted sessions, or none.
- Filter by prefix and substring, keyboard navigation (↑/↓, Enter/Tab to insert, Esc to close), the description on one line with an ellipsis; works in the desktop composer and `/m/`.

**Status: Built 2026-12-09.** See `docs/decisions.md` (2026-12-09, FB-24: skill autocomplete). Spike: `spikes/fb24-probe/README.md`.

**Fix asked by the user (2026-12-09):** the autocomplete list is there, but its box is so small that not even the first skill fits visibly. Make the list readable: anchored to the composer, opening upward when there is no room below, wide enough for the name and a one-line description (full composer width), several rows visible (about 6–8, its own scroll beyond that), on desktop and `/m/`.

**Fix built 2026-12-09; awaiting the user's look.** Root cause and change in `docs/decisions.md` (2026-12-09, FB-29 toggle switch; FB-28 and FB-24 fixes).

## FB-25 — Hub notices as dismissible toasts (2026-12-07)

From the user: the notices that appear at the top of the hub (no hook events, reconnect attempts and the rest) push the whole layout down. Turn them into the hub's own pop-up notifications that float over the page, each with a close button (×).

Design notes (decided by the orchestrator; built from the FB-25 section of the UX spec `_bmad-output/initiative-agent-hub-mvp/ux-fb-20-22-23.md`, added 2026-12-09):

- In-page toasts in a fixed stack (top right on the desktop, top on `/m/`), above the content, never changing the layout; `role="status"` (`role="alert"` for errors), the × has an `aria-label` ("Закрити") and Esc closes the focused toast.
- A notice tied to an ongoing condition (hooks silent, reconnecting, core unreachable) stays until it is closed or the condition ends; once closed it stays hidden while that condition lasts and shows again only when the condition comes back or gets worse. One-off notices fade after a few seconds.
- They are not OS push notifications (those stay for agents' requests, E06); the existing notice texts and their sources are kept, only the presentation moves.

**Status: Built 2026-12-09; accepted by the user 2026-12-09 ("виглядає значно краще").** See `docs/decisions.md` (2026-12-09, UI compaction: FB-20, FB-22, FB-23, FB-25).

## FB-26 — Unseen-update marker (2026-12-07)

From the user: when an agent finishes its work and turns idle, show a dot in the project's colour before its status, so it is plain which agents have finished, posted their update and are waiting. Viewing the session in any hub interface (desktop or phone) clears it; viewing it in PhpStorm does not. On the meadow, an idle slime with an unseen update gets a blinking dot in the project's colour above it.

Design notes (decided by the orchestrator, refined when planned):

- **Set:** a turn of a main agent ends and the session becomes `idle` (not `waiting`: a request for the user already has its own attention marker). The marker stays through `asleep` until seen.
- **Cleared:** the session's conversation is shown in a hub client while the page is visible (desktop sidebar or `/m/`), or the user sends it a message from the hub. A turn that ends while its conversation is open and visible sets no marker. PhpStorm views do not clear it (the hub cannot see them, and the user wants it so).
- **Shared across devices:** the core keeps the seen state per session (the turn end the user last saw), a command marks it seen and an event updates every client, so seeing it on the phone clears it on the Mac. API v1 grows additively. Nothing of the conversation's content is involved.
- **Meadow:** a blinking dot in the project's colour above the slime, built with E05 story 2 (selection); honours reduced motion with a steady dot.

Status: Built 2026-12-09 (meadow dot in E05 story 2); accepted by the user 2026-12-09. See `docs/decisions.md` (2026-12-09 FB-26).

Meadow dot status (E05 story 2, built 2026-12-09 on `epic-meadow-view-s2`, awaiting review): a 5x5 dot in the project colour stands 3 px above an `idle` or `sleep` slime whose session has `unseenTurnEndAt` set (decided with the plan: over asleep slimes too, since the sidebar keeps the marker through `asleep`), blinking 600 ms on and 600 ms off, steady under `prefers-reduced-motion: reduce`; never a click target. See `docs/decisions.md` (2026-12-09 "E05 story 2: subagents and selection").

## FB-27 — False empty question for an idle session (2026-12-08)

Seen by the user in project Cedar: the hub listed a question for a PhpStorm (Swttch) session that had simply finished its turn.

Evidence (core log and store, 2026-12-08 15:16–15:30 EET): four `attention_opened` rows `kind: question`, `source: poll`, `channel: none`, empty input, each a few seconds after the session's `Stop` hook or prompt; the transcript shows no `AskUserQuestion`, both turns ended with a plain answer. The session's own CLI (2.1.337, `entrypoint: swttch-jetbrains`) left its status file at `status: waiting`, `waitingFor: "input needed"` from its first turn end (15:16:51) on, even through a later turn, so `claude agents --json` keeps reporting the wait; another Swttch session, started on 2.1.339, reported `idle` after its turn in the same minutes. Claude Code 2.1.339 was installed at 15:17 (not yet in `supported-versions.json`); the poll tool's version did not cause it (the stale field is written by the 2.1.337 process).

Fix (orchestrator): a poll-only `input needed` wait opens a question only when the hooks do not contradict it. When the session has hook coverage and its last main-agent hook since the poll row's wait began is `Stop`/`StopFailure` (turn ended) or a `PostToolUse` with no open `AskUserQuestion` `PreToolUse`, the wait is the CLI's idle prompt: the roster shows `idle` and no request opens; an open poll-only question of that session resolves as `gone`. Sessions without hooks keep today's rule. Regression test from this trace; the gated e2e runs with the fix (roster reducer).

Status: Built 2026-12-09; awaiting the user's look. As built: only `Stop`/`StopFailure` counts as the contradicting hook (a lone `PostToolUse` does not; see decisions 2026-12-09).

## FB-28 — Quick switch between the phone and desktop layouts (2026-12-09)

From the user: on the phone the desktop layout works well in practice. Keep the phone layout (`/m/`), it is handy for a quick look, but add a switch that is always at hand, so seeing the details of an agent's work does not mean going through the settings each time. The choice is persistent: the app opens in the layout chosen last on that device.

Design notes (orchestrator):

- A compact toggle in the phone header ("Десктоп") and, when the desktop layout runs on a phone-sized screen or on a device paired as a phone, a matching toggle back ("Мобільна") in the desktop header; switching keeps the context where there is one (the open session's conversation maps between `/m/…` and the desktop route).
- The preference is a per-device convenience kept in the browser (`localStorage`, read in try/catch, phone layout when unreadable); on start `/m/` redirects to the desktop layout when the preference says so, and back. The PWA's start URL stays `/m/`.
- No core or API change; the existing "Відкрити десктопну версію" links in phone settings stay.


**Status: Built 2026-12-09; works as planned (user, 2026-12-09).** See `docs/decisions.md` (2026-12-09 FB-28).

**Rework asked by the user (2026-12-09):** the switch takes too much room. It becomes the FB-29 toggle with the text prefix "Десктоп: " (on = desktop layout), and it moves into one row with the page title so it costs no extra height.

**Rework built 2026-12-09; awaiting the user's look.** See `docs/decisions.md` (2026-12-09, FB-29 toggle switch; FB-28 and FB-24 fixes).

## FB-29 — One toggle switch for every on/off control (2026-12-09)

From the user (with a screenshot of a pill-shaped switch: a filled track with a round knob, on = coloured track and knob at the right, off = grey track and knob at the left, a focus ring around it): build one shared look for every control that only switches something on or off, with colours adjusted so the state reads at a glance.

- A shared `Toggle` component in the web client: a native `<button role="switch" aria-checked>` (or a styled `<input type="checkbox" role="switch">`), keyboard Space/Enter, visible focus ring, disabled state, colours from the `:root` tokens in both themes (on = a clear accent with enough contrast, off = a neutral grey, knob light), hit target 32px on desktop and 44px under `.phone`, an accessible name always (visible label or `aria-label`).
- **Project active/inactive:** "Зробити неактивним/активним" leaves the FB-20 project dropbutton and becomes this toggle alone, without text (accessible name "Проєкт активний"), in the project header.
- **Settings:** every checkbox in the settings pages (desktop and `/m/`) becomes this toggle.
- **Layout switch (FB-28):** the phone/desktop switch becomes this toggle with the visible prefix "Десктоп: ", placed in the same row as the page title on both layouts.

**Status: Built 2026-12-09; awaiting the user's look.** See `docs/decisions.md` (2026-12-09, FB-29 toggle switch; FB-28 and FB-24 fixes).

## FB-30 — Meadow polish after the first look (2026-12-09)

From the user, looking at E05 S1 on the real field:

1. **Sleep "Z" half size:** the Z's of the sleep animation are too big; make them two times smaller.
2. **Smooth movement:** wandering looks jerky. Cause (orchestrator): the renderer rounds positions to whole art pixels and the world is scaled by the integer scale (3 by default), so at 10 art px/s a slime jumps 3 screen px ten times a second. Fix: round to screen pixels (art px × scale), not art pixels, so motion steps 1 screen px at a time; the sprite art itself stays on its pixel grid.
3. **A walk animation and which states move** (the user asked to think it over): moving with a still sprite reads as sliding. Proposal for art round 4: a walk cycle in 2–3 takes (a hop: squash, jump, land; a creep: the body stretches forward and pulls the back in; a bounce), and a rule for which animations may move. Recommended: only `idle` wanders (with the walk cycle) and `search` may move a little (looking around); `think`, `write`, `run`, `call`, `sleep` and `end` stay in place; subagents move only in `sub-work`, near their parent.
4. **End animation on removal:** the user removed asleep sessions ("Прибрати всі сплячі") and the slimes vanished without the end animation. As built, `end` plays only when the hub observes a session end while live; a removal clears the slime at once. Decision (orchestrator, the user expected it): a session removed by a hub action (sweep of asleep sessions, project removal) plays `end` before it leaves; only a resync or a first snapshot still removes at once. The round-1 end animation was shared in the hub for a look (2026-12-09).

**Status: Built 2026-12-09; awaiting the user's look.** Part 1 (items 1, 2, 4 and the which-states-move rule of item 3; branch `fb-30-meadow-polish`) was accepted; part 2, the walk cycle (round-4 takes hop and creep, random per walk, and the search hops with the magnifier ahead; branch `fb-30-walk`), is described in `docs/decisions.md` 2026-12-09 FB-30 part 2.

## FB-31 — One shared field on the meadow (2026-12-09)

From the user: remove the zoning by project from the meadow; when one project has many agents, the others are squeezed hard and practically fall out of the visible area. Built the same day: every project shares the whole field (`docs/decisions.md` 2026-12-09 FB-31).

## FB-32 — Meadow atlas memory (2026-12-09, orchestrator)

From the story 5 review: a typical hub (4 projects, 2 with subagents, one selection) holds about 34 MB of baked RGBA atlases in the page plus the same on the GPU, after the review fix that stopped keeping a third copy. Options, none small: pack rows tighter (about 20% of each atlas is empty cells), upload from a buffer and release the canvas copy (needs a visual check of alpha handling), or bake the extra variants per state on demand. Not scheduled; take it up if the user sees memory pressure.

## FB-33 — Hover a slime, find its session in the sidebar (2026-12-09)

From the user: while the pointer is over a slime, its chat in the sidebar is highlighted; if the row is out of view (the list scrolls and the row is outside the visible part), the sidebar scrolls to it. Not the other way round: hovering a sidebar row does not highlight the slime.

Design notes (orchestrator): the meadow's existing hover hit test (story 2) publishes the hovered session id (a subagent slime maps to its parent session) to a small shared store; the sidebar row with that id gets a highlight class (colour tokens, both themes, no inline style); when the hovered id changes and stays for about 150 ms (so passing over slimes does not jerk the list), the row is scrolled into view with `scrollIntoView({ block: "nearest" })` (smooth unless reduced motion). Leaving the slime clears the highlight but does not scroll back. Nothing happens while the sidebar shows a conversation instead of the list, or during a lift/carry gesture.

## FB-34 — Ghost asleep sessions with no transcript (2026-12-10)

Built 2026-12-10; awaiting the user's look.

From the user (project Cedar): rows in the sidebar that show "спить" with an empty conversation and no transcript. The PhpStorm Claude plugin starts short `claude` processes in the project folder (they connect to the IDE's MCP server); they live about 4 s, get no prompt, write no transcript and exit, but their `SessionStart`/`SessionEnd` hooks made the hub list them. Rule and persistence: `docs/decisions.md`, "FB-34: sessions that never got a prompt are hidden".

## FB-35 — Faster, cheaper test runs (2026-12-10)

From the user: testing takes long and spends a lot of the token budget; optimise it. Observed on 2026-12-09/10: a merge round with the real-`claude` suites takes about 25 minutes (`npm run e2e` about 10 min, gated vitest e2e about 12 min, unit suite and golden about 3 min), ran about eight times in two days, and build agents ran the full `npm test` several times per story.

Plan (orchestrator; one small infra story, Sonnet build, one Opus review):

1. **Cheapest model everywhere in e2e.** Only some suites pass `--model haiku`; the gate runner (`e2e/src/run*.ts`) and the other suites use the default model. Force haiku through the harness for every real `claude` session (one place: the harness env/args), with an explicit opt-out only where a test needs a stronger model. Cap turns (`--max-turns`) and keep prompts minimal.
2. **Run only what a change can break.** A script maps changed paths to suites (hooks/ingress → hooks, held-hook, attention; session host → launch, continue, conversation; roster reducer → roster, gate E01; web/meadow-only → no real-`claude` suite at all). Merges run the mapped suites; the full gate runs once per epic gate or before merging into `main`.
3. **Batch merges.** Merge several ready branches, then run the mapped suites once for the batch instead of once per branch; never two real-`claude` runs at the same time (they share sandbox projects; E01 step 6 failed that way).
4. **Faster wall clock.** Give each suite its own sandbox dir and core ports so the vitest e2e files can run in parallel (today `--no-file-parallelism`); reuse one built core across suites.
5. **Build agents test narrowly.** During a build: the touched package's tests only (`npx vitest run <paths>`); the full `npm test` once at the end; no e2e (already the rule).
6. **Keep the repo quiet during e2e.** The orchestrator never edits tracked files while an e2e runs (the E04 "git status unchanged" step); docs edits wait until the run ends.
7. **Load-proof tests.** Tests that spawn processes time out at 5 s when another build runs (seen: `agents-poller` CPU, `session-host` host and stale socket, `cli` pair and status); give them explicit longer timeouts or make them independent of machine load.
8. **Measure.** Log tokens and minutes per run (the e2e already prints turns per step) and record before/after in `docs/decisions.md`.

Status: Built 2026-12-10. Before/after numbers and what stays serial: `docs/decisions.md` (2026-12-10, FB-35). Items 3, 5 and 6 are routine, not code: merge in batches, build agents test narrowly, and the orchestrator leaves tracked files alone while an e2e runs (`AGENTS.md`).

## FB-36 — Tool-error flinch for failed shell commands (2026-12-10)

E05 acceptance step 6: the agent ran `ls /no-such-dir` and no flinch played. A Bash command with a non-zero exit is a successful tool call, so Claude Code sends `PostToolUse` (the tool ran), not `PostToolUseFailure` (the tool itself failed, e.g. Read of a missing file). **Result (2026-12-10):** the cause above was wrong. The probe (`spikes/fb36-probe/README.md`) shows a failing Bash command already arrives as `PostToolUseFailure` on 2.1.341 and sets `toolErrorAt`; `PostToolUse` carries no failure key. No new mapping was built; why the acceptance run showed no flinch is open and needs a live look. Original plan: a short spike records the `PostToolUse` payload of a failing Bash command on 2.1.339 (which `tool_response` keys carry the exit code or error flag, without reading content), then `toolErrorAt` is also set for a main-agent Bash `PostToolUse` that reports a failure. Privacy as before: only the timestamp goes on the wire.

## FB-37 — Shake: dizziness lingers (2026-12-10)

From the user: after shaking, one expects the slime to stay dizzy for at least 2–5 s, coming to its senses. Extend the shake: after the gesture ends (landing), play a dizzy-recovery loop (stars circling, a slight wobble, eyes spiralling, then settling) for a random 2–5 s before the slime returns to its state animation. Presentation only; it never delays a status send.

**Refined by the user (2026-12-10, after the first build):** the dizziness belongs to the shake, not to the landing. Shaking starts the dizziness; when the shaking stops, a 2–5 s timer starts; while the timer runs the slime stays dizzy in the air (still held, the lift pose with the circling stars and spiral eyes) and, if released, on the ground; when the timer ends the dizziness stops wherever the slime is, in the air or on the ground. Shaking again restarts it.

## FB-38 — Think: full dot cycle (2026-12-10)

From the user: the think animation feels cut: dots appear 1, 2, 3, 2 and it restarts. Wanted: 0, 1, 2, 3, 2, 1, then repeat. Change the think v1 frames on the art page and in the port (goldens regenerated).

## FB-39 — Sidebar width and side (2026-12-10)

From the user: adjust the sidebar width (today a number in Settings → "Галявина"; add a drag handle on the sidebar edge that writes the same setting) and choose the sidebar side, left or right, in Settings (per device, with the meadow settings).

## FB-40 — Agent questions in a pop-up window (2026-12-10)

From the user: a long question from an agent does not fit the card's frame. Show the question and its options in a full pop-up window (modal dialog) over the session view, opened from the pinned card; accessible (focus trap, Esc closes without answering, the answer buttons as today). Phone: a full-screen sheet.

## FB-41 — Cramped project settings (2026-12-10)

From the user's screenshot: in Settings → Projects each row squeezes the name, a path that wraps letter by letter, the toggle with "Активний", "Змінити" and "Прибрати" into one line. Give the row a two-line layout (name and actions on top, the full path below in one line with an ellipsis and a title tooltip), or a compact action menu.

## FB-42 — Conversation search (2026-12-10)

From the user: with many search results, scrolling down also scrolls the search field away. Keep the search field (and its result navigation) fixed at the top of the tools area while results scroll; highlight the matched text in the messages (the current match stronger than the others).

**User's look (2026-12-10), FB-39 and FB-42:** FB-39: the width works; the side choice could not be found (it sits as a select in Settings → Галявина) — move it to the Вигляд card as a segmented control (Бічна панель: Ліворуч / Праворуч), desktop only. FB-42: the highlight shows in the main chat, but the user meant the search results list (the drop-down of matching message snippets): highlight the searched text there too.

## FB-43 — Interface themes with clear element boundaries (2026-12-10)

From the user: the sidebar (the chat with agents and the settings above all) looks like an old console; many elements merge, so it is hard to see where an element begins and ends (screenshot: the conversation header looks like one block but holds five separate controls). Wanted: additional themes for the interface. Plan: the UX designer proposes 2–3 themes (tokens for surfaces, borders, elevation, spacing, control states) with mock-ups of the sidebar list, the conversation header and Settings, for the user's pick; then one build that moves the client onto theme tokens with a theme switch in Settings.

**Status: Built 2026-12-10; awaiting the user's look.** The user picked all three themes (decisions 2026-12-10); built on branch `fb-43-themes`, see "FB-43: three themes (as built)" in `decisions.md`. UX design: `_bmad-output/initiative-agent-hub-mvp/ux-fb-43-themes.md` (diagnosis, token system, three themes Ясна / Контрастна / Тепла in light and dark, grouping rules, Settings → "Вигляд" per device, build plan) and the mock-up `ux-fb-43-themes-mockup.html`.

## FB-44 — A lighter client than Chrome (2026-12-10)

From the user: one Chrome window with the hub takes 400 MB to over 1 GB of memory. Think about another way to show the hub on the user's devices: an own simple client that runs on Android, Mac and Windows. First research and estimate the options and the amount of work, then demonstrate them to the user for approval before any build.

**Status: Researched 2026-12-10; awaiting the user's choice.** The meadow, not Chrome, is the largest share: a 4-colour meadow adds 200 to 360 MB in every host, while the hub UI alone takes 247 MB in a Chrome tab, 163 MB in a Chrome `--app` window, 199 MB in Safari and 111 MB in a WKWebView shell. Recommended: a meadow memory diet with a per-device switch and a memory gate (about 4 stories), then optionally a hub-owned macOS WKWebView shell (about 2 stories); no Tauri, Electron or native client. See `_bmad-output/research-fb44-lighter-client/research-fb44-lighter-client.md` and `spikes/fb44-probe/README.md`.

**User's clarification (2026-12-10):** the problem is not the hub app's own memory but Chrome itself: launching the installed app brings up Google's own processes (background services, Gemini in the background) that eat memory. So the direction is a host without Chrome's services: an own thin shell per platform around the system web view (macOS WKWebView — the 40-line prototype in `spikes/fb44-probe/webview-shell/` measured 111 MB for the hub without the meadow; Windows WebView2; Android WebView), with a native notification bridge where web push does not work inside a web view. Next: an estimate per platform and a demo for the user's approval. Optimising the app itself (the research's phase 1: meadow switch, meadow memory diet, a memory check) is worth doing but goes to the future plan (FB-46).

**Decision (user, 2026-12-10):** stay on Chrome for now (anyone who uses it will not have much trouble with its memory); no own shells. Plan only the optimisation of the obvious rendering costs and the like (FB-46).

## FB-45 — Skill autocomplete in a new chat (2026-12-10)

From the user: when starting a new chat, the message field has no skill autocomplete, and they often start a chat with a skill. Add the FB-24 autocomplete to the launch form's first message: the list comes from the project folder (the FB-24 listing run at the project's root, cached per cwd; no session exists yet), same keyboard and ARIA as the composer, desktop and `/m/` where launching exists.

## FB-46 — Optimise the app's own resource use (2026-12-10)

From the FB-44 research (measured on this Mac): the meadow adds 200–360 MB in every host (Chrome keeps it in the GPU process, WebKit in the content process), 3–10 times FB-32's estimate. The user: worth doing, for the future plan. Scope (about 4 stories): a meadow on/off switch per device and freeing the meadow while the window is hidden; drop the second copy of the sprite images once they are on the GPU, bake extra variants only when needed, bake only the colours in use; `npm run memory` that fails above a set limit. Supersedes FB-32.

## FB-47 — Freeze the meadow while resizing (2026-12-10)

From the user: while the sidebar width changes, the meadow keeps relayouting and redrawing, which blinks and makes the resize heavy. Wanted: the meadow freezes its state during the resize. Plan: while the FB-39 handle is dragged, the meadow stops its frame loop and ignores size changes (the canvas keeps its last frame, stretched or clipped by CSS); on release it relayouts once. Window resizes are debounced the same way (relayout once the size has been still for about 150 ms).

## FB-48 — Phone conversation layout (2026-12-10)

From the user, on the phone after FB-43: the chat does not look good — it scrolls horizontally, and the tools panel sits below the arrows that step through the user's own messages. Suggestion: in the phone chat, drop the borders (cards, insets) so the conversation uses the full width. Fix: no horizontal overflow at 320–430 px (long code lines, tables and paths scroll inside their own block, not the page), the header order on the phone is the title row, then the tools toggle and panel, then the arrows (or the arrows inside the toolbar), and the phone conversation drops the card borders and side insets of messages and panels.

## FB-49 — Full provider plugins; Claude as a plugin too (2026-12-10)

From the user: the plugin idea is not a gateway that understands every LLM by itself. It is an interface in the core to which anyone with this repository can connect a plugin they wrote (by hand or with AI) that brings another LLM agent into the hub and lets it work in full, exactly as Claude agents do today. And Claude itself must also move into such a plugin, not stay built into the core.

Today (FB-15) a provider plugin is watch-only: it reports sessions and their state; Claude is built in. Scope of the new interface (each plugin declares its capabilities; the hub shows only what a plugin supports): sessions and status (working, waiting, idle, asleep, ended; subagents), conversation reading (items, attachments, shared files), steering (send a message, interrupt, continue, launch a new chat in a project), attention (permission requests and questions, answering them from the hub), the command/skill list for autocomplete, the status ask, and whatever the meadow needs (activity kinds, tool errors). Security and privacy rules stay (no third-party relays, nothing of the content in logs/store beyond what Claude's adapter keeps today).

Plan: (1) technical design (provider API v2: operations, events, capabilities, lifecycle, isolation, versioning); (2) move Claude onto that API as the first plugin, so the core holds no Claude-specific code and the interface is proven complete; (3) a reference plugin and `docs/providers.md` so a self-written plugin follows a template; (4) e2e with a test plugin driving a fake agent through every capability. A separate epic, roughly 5–8 stories plus the design. Starts with the design on the user's go.

**Added by the user (2026-12-15), as parts of FB-49.** The rule for all three: the plugin is the source of the data and of the logic; the core and the web only carry and draw it; when a plugin supplies nothing for an element, the hub hides that element entirely (no empty or placeholder control).

1. **Usage limits from the plugin (optional capability).** Like the PhpStorm Claude plugin's "Account & Usage" (a compact battery-style indicator with the share left, e.g. "91%", that opens a panel: account (auth method, plan), usage windows with a bar each (e.g. session 5 h, weekly 7 days, a per-model weekly), the percent used, "resets in …" and the reset time, "updated … ago" with a refresh). The plugin author decides what it shows, how (within the hub's generic widget kinds: an indicator value plus a panel of sections, rows and bars) and where the data comes from; the core relays it; the web renders it. No plugin data → no indicator. Account details (e-mail) stay on this Mac, never in logs.
2. **Choosing the LLM for a new session.** The launch form picks the agent kind (which plugin) from the plugins available for the project, then that plugin's options. With only one plugin registered in the hub, it is used by default (the choice is not asked).
3. **Models and effort move into the plugin.** The model list, the default, effort levels and the switch on a running session (FB-68, FB-72) become plugin operations; the picker, the chip and the change items stay in the web as display logic fed by the plugin. A plugin without them → no picker or chip.
4. **Context-window fill on the session page (2026-12-15).** A small ring with the percent used, like the PhpStorm Claude plugin's "◌ 8%" beside the mode in the composer; an optional plugin capability (no data → hidden).

User answers to the design questions (2026-12-15) are in `docs/decisions.md`.

## FB-50 — Per-project idle and noise settings (2026-12-10)

From the user: asleep agents pile up (in agent-hub: 942 of 957 sessions in two days came from `sandbox/`, the e2e and spike runs, living about 39 s each) and have to be cleared by hand. Build all three, configurable per project, in an expandable area "Ігнорування та сон" in the project's row in Settings → Проєкти:

1. **Ignored subfolders:** a list of subfolders of the project (empty by default); sessions whose working directory is inside one are not shown anywhere (sidebar, meadow, attention, push, metrics). Applied in the core where sessions are admitted (hooks, poll, plugins), so they never enter the roster.
2. **Auto-sweep asleep sessions:** a session asleep longer than N is removed from the roster like "Прибрати всі сплячі" (it stays in "Історія" and can be continued); N = 2 h / 12 h / 24 h / never / "Власний час" (the user, 2026-12-10: a custom duration set in minutes, hours and days), default 24 h (orchestrator); a session with an unseen update (FB-26) or an open request is never swept.
3. **Collapsed "Сплячі (N)" group:** the project's asleep sessions sit in one collapsed row at the bottom of its list (on by default), expandable in place.

Settings are stored in the core per project (additive API v1 and a migration), so they apply on every device.

## FB-51 — History and metrics pages without the themes (2026-12-11)

From the user: the "Історія" page is not styled; it and the "Метрики" page were missed when the client moved onto theme tokens (FB-43). Move `HistoryPage` and `MetricsPage` (desktop and `/m/`) onto the FB-43 tokens and grouping rules, and check them in all three themes, light and dark.

## FB-52 — Conversation loses its history after an unwritten reply (2026-12-11)

From the user: one agent's chat (OrionMarket, "plan-r2.md для runtime-upgrade") hung: the status looked wrong and the latest messages did not show; reloading the hub did not help. The user suspected the recent hub settings fixes; checked on 2026-12-11 (orchestrator):

- The hub sent nothing into that session (no hub messages, no permission or question holds); its hooks are not involved.
- Claude Code 2.1.341 (Swttch-held session) never wrote the final reply of the turn that ended at 11:26 local: the transcript stops at a tool result and an `api-request` row, with no `stop_hook_summary`. Until 12:13 the hub could only show that tool result as the last item.
- The next prompt (12:13) names that unwritten reply as its `parentUuid`. The Agent SDK's `getSessionMessages` (0.3.333) rebuilds the conversation by walking `parentUuid` back from the newest message, so it stops at the missing parent: it returns 8 messages out of about 465, and everything before 12:13 disappears from the hub.
- **Cause (found later on 2026-12-11):** the Mac's disk was full at that moment (merged worktrees filled it, `docs/decisions.md` 2026-12-11): the turn's last tool call failed on disk space, and Claude Code could not write the reply that followed; the user's next prompt (12:13) says the disk problem is fixed. Not a Claude Code 2.1.341 defect.
- The same break appears in one agent-hub transcript of the same day (09:47 UTC, the same full-disk window). The transcript also carries new row types (`data-flow-records`, `api-request`, `api-request-blob`, `api-request-route`, `atis-latch`, `session-owner`, `tools-used`), which the reader skips correctly.

Fix in the core reader: when the chain from the newest message reaches a `parentUuid` that is not in the file, continue from the latest message written before the orphan, in file order (stitching the gap), and mark the gap in the conversation ("відповідь не збережена Claude Code"). Add a fixture with a missing parent. Re-check whether the status was wrong beyond the missing reply once the user can describe what it showed.

## FB-53 — Project action menu clipped in an empty project (2026-12-11)

From the user's recording: in a project with no agents, opening the project's action menu (the arrow beside "Запустити", which holds "Історія") draws the menu inside the project's card. The card is too short for it, so the menu is clipped and the card scrolls, hiding the project header. The menu must open above the sidebar layout (a popover or fixed-position layer, flipped upward near the bottom edge), never inside the card's overflow.

## FB-54 — Waiting for background work looks idle (2026-12-11)

From the user: the agent in Lumen ("Планове оновлення") loads a tool, loads a monitor, and its slime plays the idle animation. Tie this to an existing animation or a new one.

Checked on 2026-12-11 (orchestrator): the agent ran `ToolSearch select:Monitor` (0.25 s, shown as `think`), one `Bash` check of a long updater script started outside the turn, then ended its turn saying it would continue once the check finished. It never called `Monitor`, a background `Bash` or `ScheduleWakeup`, so nothing will wake it: the session is truly `idle`, and the slime is right. The user's need still stands: an agent that has armed something that will wake it should look different from one that waits for the user.

Plan: (1) a short spike on how the core can see a session's pending background work (background `Bash` and `Monitor` tasks and their task notifications, `ScheduleWakeup` and `/loop` wakeups, from hooks or the transcript); (2) a new activity, for example `waiting_background` (an idle session with pending background work, with the time it expects to wake when known), shown in the sidebar ("чекає фонову задачу") and on the meadow with the existing `sub-silent` hourglass art scaled for a main slime, or a new animation if the user picks one; (3) optionally an `idle` session whose last message promises to continue with nothing armed is flagged as a hint ("обіцяв продовжити, але нічого не чекає").

**Decision (user, 2026-12-11):** a real wait on background work shows the hourglass (the `sub-silent` art scaled for a main slime); no new animation.

**As built (2026-12-12):** spike `spikes/fb54-probe/README.md`; plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-54-background-wait.md`; decision entry 2026-12-12 in `docs/decisions.md`. The core keeps a memory-only set of background items per session (hooks: `Stop.background_tasks`/`session_crons`, `PostToolUse` of `Bash`/`Monitor`/`ScheduleWakeup`/`CronCreate`/`TaskStop`, task-notification prompts). An idle session with a non-empty set has activity `waiting_background` and carries `backgroundTasks` on the wire; the sidebar row (desktop and `/m/`) says "чекає фонову задачу" (with the count), the tools show "Фонові задачі (N)" with each task's kind, description and running time (or wake time), and the meadow shows the hourglass (`wait`). Part (3) of the plan (a hint for an idle session that promised to continue) is not built.

**Part 2, animations (user picks 2026-12-12, art rounds 6 and 7; plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-54-2-waiting-animations.md`):** the hourglass stand-in is replaced by takes per kind of the newest background task. `shell` or unknown: one of «Вудка» (round 6), «Годинник» (round 7: nervous loop and a glance at the watch), «Паросток» (round 6), «Равлик-кур'єр» (round 6), drawn at random on each entry; `monitor`: «Підзорна труба» (round 7: entry, look-around loop, a look at the user now and then, exit); `wakeup`: «Будильник» (round 7: entry, waiting loop, exit). Status: Animations built 2026-12-12; awaiting the user's look. Contact sheet: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/gif/fb-54-2-waiting-takes-contact-sheet.png`; decision entry "FB-54 part 2" in `docs/decisions.md`.

## FB-55 — Landing without a shadow; shadows in every animation (2026-12-11)

From the user: when a carried slime is let go, its drop has no shadow. The shadow should stay where the slime lands; that point is already tracked while carrying (the carry's ground point), so drawing the shadow through the landing should be cheap. Also check every animation for a shadow that matches it and plan the missing ones.

Checked in the code (orchestrator, 2026-12-11): while carried and while falling the engine draws a separate ground shadow (`h:<id>`, the `shadow` row) at the carry's ground point; when the fall ends it clears the lift and plays `land` as an overlay, and the `land` rows are baked with `noShadow` (the held rows' `HELD` force), so the landing frames have no shadow at all. Fix: keep drawing the ground shadow at the slime's position for the whole `land` overlay (or bake `land` with the shadow). Other rows baked without a shadow, to check in the audit: `shake` and `lift-dizzy` (played in the hand, where the `h:` shadow covers them), the puddle `appear` (no shadow while the puddle is under 60 % formed), the cloud `appear` (its own growing shadow), the subagent rows in `art/sub-frames.ts` (first 3 frames) and `art/variants.ts` (the first fifth of an arc). Audit: a contact sheet of every main and subagent row, frame by frame, with the ground shadow marked; each row either has a shadow that follows the slime (smaller and lighter as it rises, gone only when the slime is gone or inside its parent) or is listed for a fix.

## FB-56 — Click on empty meadow ground deselects (2026-12-11)

From the user: a left click on a slime selects it and opens its chat (works); a click on empty meadow ground should clear the selection and close the chat. The record of 2026-12-09 (E05 story 2 plan questions, `docs/decisions.md`) says the opposite, "a click on empty ground does nothing", taken as recommended; the user now asks for the deselect, so AD-90 changes. Build: a click (the same ≤250 ms, ≤4 px rule) on ground with no slime under it navigates to `/` when a session or subagent is selected; a press that lifts, drags or hits the unseen dot does not; the phone meadow, if any, behaves the same.

**User report (2026-12-11), same OrionMarket session:** "two subagents work in the background, the hub does not show them". Checked: the session's four subagents (Agent tool) all finished by 10:51 and the hub has them as finished. What runs are two background shell tasks: a data generation (`batch-generate.sh`, a foreground `Bash` that outran its time limit and went to the background at 12:41) and a `run_in_background` `Bash` that waits for its result file (12:41). The hub shows the session as `idle` and lists no background tasks. Scope added to FB-54: the core tracks a session's background tasks (background `Bash`, `Monitor`, and foreground commands that went to the background), and the hub lists them with their description and running time in the conversation tools (beside subagents) and as a count in the sidebar row; such a session shows the hourglass.

## FB-57 — Rename a session (2026-12-11)

From the user: add a way to rename a session. Plan: a "Перейменувати" action on the session row and in the conversation header (desktop and `/m/`); the hub's own title is stored in the core per session (additive API v1 and a migration), takes the top place in the AD-25 title precedence, shows in the sidebar, the meadow hover, the history and push, and can be cleared to go back to Claude's title. Open question for the build: whether to also write the name to Claude Code itself (so `claude --resume` and PhpStorm show it), which needs a check of what Claude Code accepts.

## FB-58 — Asleep slimes gather together (2026-12-11)

From the user (for analysis and planning): when an agent falls asleep, its slime moves towards the largest cluster of asleep slimes on the meadow. When the user turns on a project that has asleep agents, those slimes appear right at the largest asleep cluster. A yawn animation can play at the moment of falling asleep when the slime is far from the cluster; then any ordinary walk animation while it moves to the cluster, then the existing sleep animation.

To analyse: what "largest cluster" means on a meadow split into project regions (one shared dormitory for all projects, or one per project region, given AD-88 regions and FB-31's shared field); how a cluster is found and kept stable (a seeded dormitory point per region vs a live density search) so slimes do not drift between two equal groups; packing so sleepers do not overlap; what the first asleep slime does (it founds the cluster where it is, or at a fixed spot); a waking slime leaving the cluster; the smoothing hold (AD-87) so a short asleep flap does not start a walk; the walk speed and a cap on the distance; and the new `yawn` art (variants for the user to pick, as in FB-14). Changes AD-89 (asleep slimes do not move today).

## FB-59 — Finished subagents missing from the sidebar for a while (2026-12-11)

From the user: in the OrionMarket session "plan-r2.md для runtime-upgrade" the sidebar row showed no "4 субагенти" line (the user's recording at 12:20 local confirms it); by 12:58 the line was there. Known facts (orchestrator, 2026-12-11): the four background subagents ran 10:19–10:51 local; the core restarted at 10:45 while they ran (boot loads them from the store); a live snapshot read at about 12:47 held all four as `finished`; between 12:20 and 12:47 the session went from `working` to `idle` (12:44) after a hub status ask. The cause is not found: either the snapshot or `subagent.updated` left them out for that time (roster window, boot `published` state), or the web roster store dropped them (a resync after the core restart, a failed `safeParse`). Plan: reproduce with a core restart while background subagents run and a client open across it, then a client reload; compare the snapshot, the events and the sidebar; fix and add an e2e for that path.

## FB-60 — No app name in the hub header (2026-12-11)

From the user: remove the "agent-hub" app name from the hub; whoever uses the app knows what it is, and it frees space. Drop the visible name from the header on desktop and `/m/`; keep the document `<title>`, the PWA manifest name and accessible labels (a screen reader still announces the app).

## FB-61 — Project name in the open chat (2026-12-11)

From the user: the chat shows the session's title, but titles can repeat, so with a chat open it is not always clear who the user is talking to. Show the project's name (with its colour mark) in the conversation header beside or above the session title, desktop and `/m/`; for a subagent trace, project › session › subagent.

## FB-62 — Upload files, screenshots and videos into a session (2026-12-11)

From the user: add a way to upload files, screenshots and videos into a session through the hub. The agent gets them and may move a file into a folder of its own when it wants or needs to. The hub deletes the file from its temporary folder after 12 h.

Design points: an attach button and drag-and-drop/paste in the composer and the launch form (desktop and `/m/`, the phone's camera roll included); the upload goes only to the core on this Mac over the existing private tunnel (no third-party storage, AGENTS.md); the core stores it under the state dir (for example `~/.agent-hub/uploads/<sessionId>/`, owner-only permissions), with size and type limits, and adds the absolute paths to the message it sends (images may also go as image content where the session's route supports it: the SDK host does, the Swttch plugin route is text only); the agent reads the path, which lies outside the project, so check what Claude Code asks for it (a read permission prompt, or `additionalDirectories` for hub-launched sessions); a sweep deletes each upload 12 h after it was made, and the chat shows the attachment as expired after that; the message text tells the agent to copy anything it needs to keep. Nothing of the file's content in logs.

As built (2026-12-14, S1–S5; details in `docs/decisions.md`, 2026-12-14 entries, and the plan with its amendments): uploads are stored in `~/.agent-hub/uploads/` (per-session folders and `staged/`), sent through `POST /api/v1/uploads` and attached to `sessions.launch`, `sessions.sendMessage` and `sessions.continue` by id; the core composes the message text with a `<hub-attachments>` block (absolute paths, expiry) and the SDK host also gets images as image content; the session's own uploads folder is an added directory, so a hub-hosted agent reads the files with no permission card; the chat shows chips and image thumbnails and flips them to expired; the composer, launch form and phone have the attach button, drag-and-drop and paste; a sweep deletes files 12 h after upload (`uploads.ttlHours` may lower it). Real-`claude` check: `e2e/src/uploads.e2e.test.ts`. Left for the user: phone camera roll photo and video over the tailnet, and a PhpStorm-held session (paths in the text, one read approval per session).

## FB-63 — Mid-turn progress updates missing from the chat (2026-12-11)

From the user: the hub seems to skip some agent messages: in the orchestrator's own session (agent-hub, `c36624de…`) PhpStorm showed messages that the hub's chat does not.

Checked (orchestrator, 2026-12-11): the transcript and the SDK reader agree (no chain break here). The missing messages are the short progress notes the agent wrote to the user between tool calls. Claude Code 2.1.341 stores them not as `text` blocks but as non-empty `thinking` blocks of an assistant entry marked `thinkingDisplay: "updates"` (7 of them in that session; the other 72 thinking blocks are empty). The core maps every `thinking` block to a marker (`{redacted, chars}`) and never sends its text, so the chat drops them, while Swttch shows them.

Fix: when an assistant entry carries `thinkingDisplay: "updates"` and a non-empty `thinking` block, map it as an agent update (shown like assistant text, in a muted style, in its place in the turn); every other thinking block stays a marker. This narrows the rule "the thinking text never leaves this module" (E02 renderer) to private reasoning: these are notes Claude Code itself displays to the user. Add a fixture with an `updates` entry; record the change in `docs/decisions.md` at build time; re-check the field name on each Claude Code upgrade (doctor drift baseline).

## FB-64 — Plugin update skill and automatic updates (2026-12-11)

From the user: plan a skill that updates a provider plugin (the plugins that connect LLM agents, FB-49). Developers who use the hub will run it; its goal is to keep a plugin working when its LLM agent (the CLI, its hooks, transcript format, SDK) changes, so the hub stays at least reasonably maintainable. Also analyse whether plugins and the core can update automatically through version control or packaging (for example GitHub releases or npm), since the project will later be published for other developers.

Scope for the plan: (1) the skill: detect the agent's installed version against the plugin's supported range, run the plugin's drift checks (the `doctor` baseline idea, per plugin), read the agent's changelog and the probe results, propose and apply the plugin changes, run the plugin's e2e with a test agent, bump the plugin's supported range; (2) research: distribution of the core and plugins (npm packages, GitHub releases, a plugin registry or plain git), update checks and channels, signed releases and integrity checks, rollback, compatibility between the core's provider API version and each plugin, and what may update without the user's consent (nothing that changes hooks or settings silently). Take up after FB-49 (provider API v2 and Claude as a plugin) is built.

## FB-65 — Say when remote access is down (2026-12-12)

From the user: the hub on the Windows PC could not reach the core. Cause (orchestrator, 2026-12-12): the Mac had rebooted and Tailscale came up stopped (`WantRunning: false`), so the tailnet address on port 47843 did not answer; `tailscale up` brought it back with the serve config intact (tailnet only, Funnel off). Wanted: the core checks the tunnel (Tailscale running, the serve entry for `remoteOrigin` present and answering) in `status` and `doctor`, and the desktop client shows a toast (FB-25) "Віддалений доступ вимкнено" with the command to fix it, so the user learns it on the Mac before a phone or PC fails to connect.

## FB-66 — Ignored folders by name or pattern (2026-12-12)

From the user: agent-hub has `sandbox` as an ignored folder, yet test agents still enter the hub. Cause (orchestrator, 2026-12-12): FB-50 matches an ignored folder as a path from the project root (`sandbox` hides only `<root>/sandbox/…`), but the e2e runs of a story run from its worktree, so their sessions sit in `.claude/worktrees/<branch>/sandbox/e2e/…` (18 such sessions on 2026-12-12). Workaround now: add `.claude/worktrees` (hides every session started inside a worktree). Fix: accept a simple pattern as well as a path, at least `*` for one folder level and `**` for any depth (so `**/sandbox` or `.claude/worktrees/*/sandbox`), with a hint and an example under the field in Settings → Проєкти and a live count of the sessions the list would hide.

## FB-67 — Background wait on the phone (2026-12-12)

From the user, after accepting FB-54 on the desktop (an OrionMarket agent showed the spyglass): check that the waiting-on-background state also shows in the phone layout (`/m/`). As built, FB-54 shows "чекає фонову задачу" (with the count) in the phone sessions list and the "Фонові задачі (N)" list in the phone conversation tools; check both on the real phone over the tailnet, and the meadow's wait animations wherever the phone shows the meadow. Fix whatever is missing or does not fit the phone width.

Cause and fix (orchestrator, 2026-12-12): the phone row (and the desktop row) kept the `простоює` chip and put "чекає фонову задачу" after it in the muted line, which a narrow phone row cuts off, so the agent read as idle. Now the chip itself shows "чекає фонову задачу" (or "чекає фонові задачі (N)") in the accent colour instead of `простоює`, on the desktop sidebar and the phone list; the activity text no longer repeats it.

## FB-68 — Model and effort pickers on the launch form (2026-12-14)

From the user: on the hub's launch page, choose the model and the effort level. Today the model is a free text field; the user wants to pick from the models available, with the project's default model (if it has one) selected by default. This must also work with the LLM provider plugins later (FB-49).

Design points: the core returns, per project and provider, the list of models and effort levels with the default marked, and the launch command accepts `model` and `effort`. For Claude, the list and the effective default come from Claude Code itself, not from the hub reading a client project's files (AGENTS.md): check the Agent SDK's `supportedModels()` and the `init` message's model through the FB-24 no-turn listing process at the project's root (cached per cwd), and how the CLI takes an effort level (a flag, a setting or an SDK option). The form shows a model select (the default first, labelled "за замовчуванням проєкту") and an effort select (only when the chosen model supports it; "за замовчуванням" keeps Claude Code's own default). In FB-49 the operations become a provider capability (`models`, `effortLevels`), and a plugin without them keeps the field hidden.

## FB-69 — Rename follow-up (2026-12-14)

From the user, after FB-57: the "Перейменувати" button beside the title in the sidebar row covers part of the session name. Rename only through the row's action menu (the DropButton). In the chat, a double click on the title opens the rename field; remove the visible "Перейменувати" label there entirely.

## FB-70 — Names that fit; a calmer sidebar and chat (2026-12-14)

From the user: session and project names must show in full on screen; the sidebar and the chat look cluttered. Use the UX designer skill to design a convenient sidebar and chat interface (desktop and `/m/`), within the FB-43 themes. Design and a mock-up first, shown to the user before the build.

## FB-71 — Advanced project colour (2026-12-14)

From the user: in the colour setting, besides the presets, allow an advanced choice with an RGB palette, using a ready-made picker component rather than our own. Check the CSP (a component that injects a `<style>` tag), the bundle size, and the meadow's per-colour atlases (any colour must bake, memory per colour, FB-32).

## FB-72 — Model and effort in the chat; designed pickers (2026-12-15)

From the user: add switching the model and the effort level in the chat as well (FB-68 built them on the launch form as plain selects). Design the pickers properly and use the same design on the launch form. Check first what a running session accepts (SDK `setModel`, effort through settings or a command; what the Swttch/PhpStorm route can do).

Clarified by the user (2026-12-15): the switch is on the chat page of an existing session, and every switch shows in the conversation as a user-side action ("Модель змінено: … → …", "Зусилля змінено: … → …") in its place in time. Spike `spikes/fb72-probe/README.md`: hub-hosted sessions switch at once (`setModel`, `applyFlagSettings({effortLevel})`); a model switch writes a `/model` local-command row group, an effort switch writes nothing (the hub records it per session and re-applies it on resume); PhpStorm sessions: `set_model` capability only (unverified), no effort.

## FB-73 — Launch and sessions pages redesign (2026-12-15)

From the user: the session launch page and the sessions page look raw; redesign them with the UX designer skill (desktop and `/m/`), within the FB-43 themes and the FB-70 layout rules.

## FB-74 — Metrics redesign with charts (2026-12-15)

From the user: redesign the metrics page; show some figures as charts. Design first (UX designer skill; the dataviz rules for charts); note any series the core API would need.

## FB-75 — Composer, change items and menu polish (2026-12-15)

From the user, with screenshots (not published): (1) the "Зусилля змінено" pills look ragged next to the design (uneven widths, the time wraps to a second line); (2) the model picker opened from the chat chip is clipped by the conversation area, so the model list cannot be seen; (3) a horizontal scrollbar appears under the composer; (4) "Надіслати", "Перервати" and "Зупинити" are large text buttons that do not fit one row with the paperclip and the chip — make them intuitive icon buttons with the name shown on hover (tooltip); (5) the "⋯" row-menu items ("Перейменувати", "Прибрати") are centred — align them left. The user suspects the implementer model was too weak for the visual detail; build this one with Opus.

## FB-76 — Chart tooltips above everything (2026-12-15)

From the user (screenshot `_bmad-output/initiative-agent-hub-mvp/feedback/fb-76-chart-tooltip-clipped.png`): on the metrics page a chart tooltip is cut by its card and hidden under the next card. Tooltips must sit above every element: render them in a top-level fixed layer positioned from the hovered mark (as FB-75 did for the model picker), clamped to the viewport.

## FB-77 — No horizontal scroll in the sidebar (2026-12-15)

From the user (screenshot not published): a long prompt (code lines) on the launch page grows the prompt box past the card, the "Дозволи" field overflows too, and the whole sidebar gets a horizontal scrollbar. Cause (orchestrator): the prompt textarea uses `field-sizing: content`, which sizes the width to the content as well as the height. The user proposed auto-widening the sidebar when a horizontal scroll appears (only on opening a session or a paste, never overriding a width the user set) and asked for other options. Orchestrator's recommendation, built first: fix the cause — nothing may make the sidebar scroll sideways (text wraps, fields and rows never exceed the card, wide content such as code blocks and tables scrolls inside its own block); auto-widening stays an option for the user to decide after seeing the fix.

## FB-79 — Composer drafts per session (2026-12-15)

From the user: a session remembers what the user typed in its chat; after leaving to work in another chat and coming back, the user continues the prompt where they stopped — the text and the uploaded files. Cases the user wants covered if it is cheap and not hacky: the hub (tab) closed; the project turned off in the hub; the session removed from the hub; a chat removed and brought back through History.

Design (orchestrator): the draft lives in the browser's `localStorage`, keyed by session id (the same id survives a closed tab, a project turned off, a removal and a return through History), holding the text and the staged upload ids; restored when the composer mounts, cleared on a successful send or when emptied. Unsent uploads are no longer deleted when the composer unmounts (FB-62 S4 `dispose()`); a restored upload that expired (12 h) or is gone shows "термін минув" and can be removed. Limit: a draft is per device (no sync between the Mac and the phone); a core-side draft store could add that later.

## FB-80 — Stale monitor after its timeout (2026-12-15)

From the user: OrionMarket "Оновлення залежностей - R4" shows the spyglass (waiting on a monitor) although the agent says it monitors nothing and has no subagents. Checked (orchestrator, structure of the transcript only): the agent started `Monitor` tasks with `timeout_ms` 20–40 min; the last `Stop` (≈13:23) listed the monitor started at 13:01 as running, which it was; the monitor ended by its timeout ≈13:31 with no final `<task-notification>` status and no new turn, so no later `Stop` corrected the core's memory-only set. Fix: a non-persistent monitor expires at its start + `timeoutMs` (from `tool_response`), and the core drops it then; for hub-hosted sessions also consider the SDK stream's `task_updated` / `background_tasks_changed`.

## FB-81 — Phone layout catches up (2026-12-15)

From the user: bring the mobile version up to date with the recent additions. Audit (2026-12-15): the phone conversation already reuses the desktop composer and chat (rename, attachments, updates, model chip as a sheet, icon buttons, drafts, background wait), but `/m/` has no route to launch a session, History, metrics or project settings, and no pair button. Plan: (A) FB-78 header at 320 px; (B) `/m/launch/:projectId` reusing `LaunchPage` with a "Запустити" action on each project group in the Сесії tab; (C) `/m/history/:projectId` reusing `HistoryPage` with phone session links; (D) a Проєкти card in phone settings reusing `ProjectsSettings` (colour picker, ignored folders, rename); (E) `/m/metrics` reusing `MetricsPage`, linked from settings; (F) `PairButtons` in phone settings; (G) phone tests and checks at 320/390 px.

## FB-82 — A cross-platform core: macOS, Windows, Linux (2026-12-16)

From the user: the second core will run on the Windows PC; to run the core on several systems, rebuild its platform-specific parts on shared utilities that install on every target system, and take Linux into account too, so the core targets all three systems at once. Research and estimate first. Known macOS-specific parts (orchestrator, 2026-12-16): launchd start and `launchctl` restarts, process probing and CPU through `ps` and `/usr/bin/time`, `footprint` in `npm run memory`, Unix sockets (`admin.sock`, the session host socket) and file modes, paths (`~/.claude`, `~/.claude-code-gui/cli-registry/`, `~/Library/Logs`), the hook shim, `agent-hub install`/`doctor`. The research must cover how Claude Code itself behaves on Windows and Linux (hooks, transcript paths, `claude agents --json`, the SDK), what replaces each macOS piece (cross-platform Node APIs or packages first, per-OS adapters only where needed), Tailscale on each system, and a story split with an estimate.

## FB-83 — One interface over several cores (2026-12-16)

From the user: one hub interface should work with cores on several devices; the user chose option 3 of the orchestrator's assessment: the Mac core connects to another core as a paired device and shows that core's sessions through a remote-core provider plugin on provider API v2 (FB-49), so the web client changes little (a machine label, "machine offline" states), push stays with the main core, and session content moves only between the user's own cores over the private tailnet (AGENTS.md: no third-party relays). Rough size: 3–5 stories (~2 500–3 500 changed lines): core-to-core pairing, the plugin's read side, its control side (launch, message, attention answers, uploads proxied between cores), web, two-core e2e. Depends on FB-49 being finished and on FB-82 for the Windows core.

**Status: first stage built 2026-12-22.** Plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-83-stage-1.md`, decisions of 2026-12-22, limits and the check list in `docs/pause-status.md`. **R5 to R8 are built since (0.4.0 and 0.5.0)**; only the check on the real PC is left. Dropped on purpose: section 2.4 of the design, merging the usage readings of two computers. Equal reset times do not prove the same account, so each chat shows the reading of its own computer with its age.

## FB-84 — One failed model listing hides the model pickers (2026-12-17)

From the user: in Maple Studio the launch form had no model field, and the chat showed the active model (Fable 5.1, the Claude Code default from the user's settings) without a way to change it; after the user stopped the session both pickers worked again, and the bug did not come back. Checked (orchestrator): the session was an ordinary hub-hosted one with its cwd at the project root and the `.claude`/`CLAUDE.md` markers present; the SDK listing at the Maple Studio root returns the full model list in ~0.2 s. The only failure in the core logs for the week is one `commands_listing_failed` `reason: timeout` at 2026-12-17 09:54:32Z (the 5 s listing timeout), most likely this project's run under load. Both pickers read the same per-cwd listing: after a failure the core answers `source: "none"` (and skips new runs for 30 s), the launch form then hides the model field for as long as it stays open (it loads once, with no retry), and the chat keeps the `"none"` answer for 60 s (only a rejected request is dropped) and shows the current model read-only until "Спробувати ще" or a reload.
Fix ideas: retry the listing once before answering `"none"`, or give the first run after the core starts a longer timeout; the launch form shows "Список моделей недоступний · Спробувати ще" instead of hiding the field; the web does not cache a `"none"` answer; `commands_listing_failed` logs the project id (not the path) so a failure can be traced to a project.

**Status: built 2026-12-18; awaiting the user's acceptance.** Retry inside the run (5 s, then 15 s; gateway limit for the two ops raised to 25 s, web read to 30 s), stale list over `none`, project id and attempt in the log, launch field with "Спробувати ще", no cached `none` in the web, chip auto retry (about 31 s, visible page, 3 tries) and a retry on opening the picker.

## FB-85 — Questions and the user's answers in the chat (2026-12-17)

From the user: add to the chat the agent's questions (`AskUserQuestion`) with what the user chose; today they are missing from conversations. Checked (orchestrator): neither the Claude transcript mapping (`packages/provider-claude/src/transcript/`) nor the web conversation components handle `AskUserQuestion`; the question reaches the hub only as an attention card (E03), which goes once it is answered. To build: map the `AskUserQuestion` tool call and its result into a conversation item (each question with its header, the options, the chosen option or options, the user's own text for "Other", and where it was answered: hub, PhpStorm, terminal), show it on desktop and `/m/`, and cover answers given in the hub and elsewhere. Check what the transcript records for a declined or timed-out question. For FB-49: the item belongs to the conversation contract, so other provider plugins can fill it too.

## FB-86 — Resumed session's slime appears with the arrival animation (2026-12-17)

From the user: when a session is continued from History its slime just shows up, without the `appear` animation. Causes: the roster's ended entry made the session "known" (a continue keeps the id), and the colour's extra atlas (holding `appear`) is baked only on demand, so a first arrival fell back to the fade. Built: `known` ignores ended sessions; a new slime waits undrawn up to `ARRIVAL_WAIT_MS` (1.5 s) for the extra atlas, then plays `appear`, else fades in. See `docs/decisions.md` 2026-12-17. No new art.

## FB-87 — Status ask for waiting agents, in any language, hidden in the chat (2026-12-17)

From the user: (1) allow the status ask when the agent is waiting; (2) make the ask universal: the text in English, with an instruction to answer in the language of the conversation's previous messages, so a user who talks to the agent in another language gets the answer in that language; (3) consider hiding the status asks from the hub's conversation output (not the answers). Not in the backlog before (FB-34 slime pick-up/slam is what sends the ask today).
Today (orchestrator, 2026-12-17): the only session status ask is the meadow's (slam or shake a slime → `decide()` in `packages/web/src/meadow/model/prompt.ts`): `working` bounces, `waiting` opens the newest attention request (or the conversation) instead of asking, `idle`/`asleep` send `STATUS_PROMPT` (Ukrainian, fixed, R8/C2, OQ-E05-4) by message or continue. The subagent watchdog's ask (`askText`, `packages/core/src/domain/watchdog/model.ts`, copied in provider-claude) is already English but has no language instruction. In the chat both asks show as ordinary hub messages.
Decisions (orchestrator; technical):
1. Waiting: a waiting agent with an open attention request (permission or question) still opens that request, because a message cannot reach the agent until the request is answered (its turn is held); a waiting agent with no open request (waiting on background work: monitors, background subagents, FB-54) gets the status ask. Check that `steer.message` is true in that state and what the core does with a message while background tasks run.
2. Text: one English `STATUS_PROMPT`, e.g. "Status check from agent-hub: what is your status and the status of your subagents? Are they all working? Is anything stuck? Answer briefly, in the language of this conversation's previous messages." The watchdog `askText` gets the same language clause. The texts live in one shared place (contract, or the Claude plugin's catalogue under FB-49) so the transcript mapping can recognise them. Still a fixed text with nothing from a session added (R8/C2); record the change of OQ-E05-4 in `docs/decisions.md`.
3. Hidden asks: the transcript mapping marks a hub-origin user message whose text is a known status ask (the new English texts, the old Ukrainian `STATUS_PROMPT`, the watchdog pattern) as a status ask; the conversation view (desktop and `/m/`) does not render it, and the agent's answer stays. Only the hub's view changes: the transcript and PhpStorm/terminal views keep the message. Covered by unit tests (mapping and view) and the e2e conversation file.

## FB-88 — A removed session comes back after a core restart (2026-12-17)

From the user: in agent-hub there were three sessions (this bug-report session, the old FB-49 session, a new FB-49 session); the user removed the old FB-49 session in the hub; later the bug-report session was gone from the hub and the old FB-49 session was back. They suspect the removal works on the wrong ids.
Checked (orchestrator, core log `~/.agent-hub/logs/core-2026-12-17.jsonl` and `hub.db`; times UTC):
- No removal touched a wrong id: every `sessions.remove` names the session the user picked (17:59:36 `0eb239bc`, 17:59:49 `4b654fdb` the old FB-49, 20:02:59 `4b654fdb` again, 20:09:01 `32c2a597`); none touched `f9ed277d` (the bug-report session).
- **Part 1, confirmed: removal does not survive a host relink.** `4b654fdb` had been continued in the hub at 17:55:24 (`continue_accepted`, a live session host) and was removed at 17:59:49 while idle; `sessions.remove` only sets `removedAt`, the host keeps running. At 18:35:36 the core restarted (the overnight run restarted it at 18:35, 18:48, 19:16, 19:32); the still-running host relinked (`host_relinked`, state idle) and the host-link path in `packages/provider-claude/src/sessions.ts` (~line 1255) sets `record.removedAt = null`, so the removed session was back in the sidebar until its host stopped idle at 18:56:10 (and stayed listed as asleep) — the user removed it again at 20:02:59. Fix options: removing an idle hub-hosted session also stops its host (the session can still be continued later), or a relink of a removed session's host keeps the removal (only a new turn or the user's continue clears it, the R1 rule); add a test for remove → core restart → relink.
- **Part 2, open: the bug-report session missing from the sidebar.** `f9ed277d`'s host stopped idle at 16:32:57 (`idle_stop`); it was never removed, and its row stays in `hub.db` with `removed_at` null; the user continued it again at 20:02:52. Within the 24 h asleep window it should have shown as asleep. To check: how the roster restores an asleep hub-hosted session with no host across the core restarts of this night (FB-49 P6 rest / gateway changes were deployed then), and whether the sidebar dropped it (order, a project group collapsed, a filter). Reproduce: idle-stop a hub session, restart the core, check the snapshot and the sidebar.

**Fix, 2026-12-18.** Part 1: HL1 and P3 in `packages/provider-claude/src/sessions.ts` keep `removedAt` for a relink or poll of the same idle process; the clear rules are in `docs/decisions.md` (tests `roster-remove-hold.test.ts`). Part 2: ruled out by `roster-asleep-restart.test.ts` (idle stop, load, window, ghost/prompted, ignored folders, sweep with the project's setting): the roster keeps the session as asleep across restarts. What can hide it: (1) the project's sleep sweep (`agent-hub` is set to 2 h; a session whose turn end is unseen is kept, one that was seen or never had a turn is removed within a minute, still in history and continuable; the log has one sweep at 19:53:32Z), (2) the web sidebar folds a seen, not-live asleep session into the collapsed "Сплячі (N)" group (`groupedAsleep`). Not proven which one applied at the time (the row was read after the 20:02:52Z continue, which clears the flag, so `removed_at` null says nothing about 16:32 to 20:02).

**Follow-up, fixed 2026-12-18.** On 2026-12-18 12:21 PhpStorm started a short `claude` for an old tab's session (removed the day before, transcript last written on 2026-12-16; no prompt, ended after 2 s) and the session came back as asleep: rule (c) "a new process clears the removal" cleared it, and the start moved `lastActivityAt` (the same would bring an unremoved session back after it left the 24 h window). Now only work clears a removal (R1, a hub launch or continue) and a start that ends with no work puts `lastActivityAt` and `stateSince` back (`ClaudeEntry.rest`); a core restart between start and end keeps the start time (safe side). Tests: `roster-no-work-start.test.ts`; changed: `roster-remove-hold.test.ts`, `roster-remove.test.ts`, `roster-hooks.test.ts`.

## FB-90 — A removed session that still runs has no way back (2026-12-18)

Since FB-88 a removed session keeps its removal while its process or host keeps running (a relink or a poll of the same idle process no longer clears it). Such a session is in neither the sidebar nor the history list (the history join skips live records). Wanted: list it in the history, with a "return to the list" action that clears `removedAt`. Listing it alone is a dead end: "Continue" answers 409 `session_live`, and the opened chat has no composer. Since the FB-88 follow-up (2026-12-18) a removed session that was opened but not yet used in a terminal or PhpStorm is in this gap too, because a start alone no longer clears the removal. Until this is built the user brings it back by sending it work from its own terminal or IDE, or waits for its host to stop.

## FB-91 — Usage limit: move to the header, show the session limit (2026-12-18)

User (screenshot at about 390 px): the battery in the composer's bottom row leaves no room and the model chip is cut to "Opu…"; wanted it at the top (the free space left of the status word) or a more compact row; and the limit must be the session (five-hour) one, not the weekly one.

**Built 2026-12-18; awaiting the user's look.** The battery moved to the first line of the chat header (right side, left of the status; desktop and `/m/`; not in a subagent trace); its popover opens downwards. The composer row is attach, model chip, context ring, interrupt, stop, send; on a narrow panel the chip's effort text gives way first (388 px composer width), then the ring's percent (339 px), never the model name, so "Opus 5.5" and "Sonnet 5.5" read fully from 320 px. The indicator is the `five_hour` window only; without one it falls back to the tightest window and labels it (`63% тиж.`). Decision: `docs/decisions.md`, 2026-12-18. Look: headless screenshots in `/tmp/fb91/` (temporary).

## FB-92 — Think bulb: loop while thinking, lit exit when it ends (2026-12-18)

The "thinking" animation with the light bulb (`think` variant 2 "Лампочка") ran eyes, then bulb on and joy, then eyes again in one 8-frame loop, which looks jerky when it repeats. Wanted: while the agent thinks the slime moves its eyes from side to side with the bulb unlit; right after thinking ends the animation switches, the bulb lights and the slime is happy. Built from the frames that already existed (no new art elements): `think.2` is now the unlit loop and the new once-only row `think-out` holds the lit part. Details and the exit rules are in `docs/decisions.md` (2026-12-18, FB-92).

## FB-93 — The conversation before a context compaction (2026-12-19)

Found by the orchestrator while checking the FB-3 follow-up on a hub session that had been compacted: the page read returns 234 items that start at the compaction summary, with no older cursor, and the outline has no message the user typed before it. Cause (checked 2026-12-19 on the transcript file, structure only): the `compact_boundary` row has `parentUuid: null` and names the row before it in `logicalParentUuid`, which is in the file; the Agent SDK's `getSessionMessages` follows only `parentUuid`, so it stops there, as it did at the gap of FB-52. In that session 5929 of 6878 rows, with every message the user typed, are hidden. Neither the chat nor the documents say that a part is missing.

Proposal: show the earlier part too, with a divider "Контекст стиснуто" between the parts, loaded only on "Завантажити раніші", and let "Мої повідомлення" and search cover the whole session. The FB-52 stitching already hands earlier rows back to the SDK and could be extended to a compaction. Cost: reading and parsing the whole 18 MB file took 0.08 s in Python; time and memory through the SDK are still to be measured. The smallest step, if the full one is too costly: one line at the top saying that the earlier part is not shown.

## FB-94 — Claude as an ordinary plugin (2026-12-19)

The user asked whether no reference to Claude Code is left in the hub's code. The work with Claude is in `packages/provider-claude`, and the core imports neither its code nor the Anthropic SDK, but the core still treats Claude as special. Counted 2026-12-19, code lines that name Claude, Swttch, PhpStorm or Anthropic, without tests and comments: core 106 in 13 files, web 53 in 8 (mostly `legacy-claude.ts`), `session-host` 38 in 4, contract, CLI and `mcp-share` 21.

Scope: (1) history, attention and the subagent watchdog of Claude go through the provider protocol instead of `claude-seam.ts`; (2) Claude's and Swttch's settings leave the core's config schema; (3) the default provider is a setting, not a constant; (4) the 26 internal core modules the plugin imports go to zero (`KNOWN_CLAUDE_IMPORTS`), so that it could live in its own repository; (5) `session-host` belongs to the plugin; (6) the web's legacy texts go when old cores are no longer supported. `KNOWN_NAMES` in `packages/core/src/boundary.test.ts` shrinks with each step. No visible change for the user; permissions and history carry the risk, so the full gate runs per step.

## FB-95 — Sign-in and folder trust (2026-12-19)

The user asked how the hub shows an agent's request to sign in, and Claude Code's question in a folder it has not worked in. Nothing handles either, and no test covered them. Probed with Claude Code 2.1.353 and empty temporary profiles (the user's login untouched, no model request):

- **Not signed in, launched from the hub:** the launch is accepted; within a second the session is idle with `alert: turn_error` ("Останній хід завершився помилкою"), and the chat holds the agent's text "Not logged in · Please run /login". No request card; a further message is accepted too. The SDK names the cause (`error: "authentication_failed"`), and the hub drops it.
- **New folder, launched the hub's way (stream-json):** no trust question at all; the agent starts at once. Per the 2026-12-01 research, project hooks and `.mcp.json` run there too.
- **New folder, a terminal:** Claude Code asks "Trust this folder?"; until it is answered `claude agents --json` is empty and no hook fires, so the hub shows nothing.
- Not probed: a login that expires in the middle of a session, PhpStorm, the other error kinds (`billing_error`, `account_on_hold`).

Accepted by the user 2026-12-19, all parts: (1) the plugin passes the kind of the error on; the session row and the chat say "Claude Code не ввійшов в акаунт" with what to do (run `claude` in a terminal, then `/login`), and a push goes out once; (2) the launch form warns before a launch when the account is known to be signed out; (3) the first launch in a folder Claude Code does not trust yet asks once in the hub. Signing in from the hub itself is left out: it needs a browser on the Mac. Tests: the empty-profile probe is cheap and can become an e2e.

Handover for the build (2026-12-21, places checked in the code of d2da64f2):

- **Where the cause is lost.** The SDK's assistant message carries `error` (`SDKAssistantMessageError`: `authentication_failed`, `oauth_org_not_allowed`, `account_on_hold`, `verification_required`, `billing_error`, `rate_limit`, `overloaded`, ...). The session host sends only `resultSubtype` and `isError` (`packages/session-host/src/host.ts` ~908-944, frame in `packages/contract/src/host/v1.ts` ~190 and ~247); `provider-claude/src/sessions.ts` ~1510 sets `turn_error` from them. `alert` in the v2 contract is an open string of at most 64 characters, so new codes are additive; the web compares with `turn_error` only (`SessionRow.tsx` ~374, `meadow/model/status-map.ts` ~55), so an unknown code must not make the mark disappear. Hosts that run already keep the old frame: absent field, today's behaviour.
- **Sessions the hub does not host** (terminal, PhpStorm): `StopFailure` is in `events.json` without a cause; whether its payload names one is to be probed first, else the transcript's assistant row.
- **Launch form.** `launch.describe` (`control-ops.ts` ~156) can say `available: false` with a `reasonCode`; the no-turn usage run already asks `accountInfo()` (`usage/source.ts`), which may tell a signed-out account without a model request. To be probed, with the e-mail and organisation dropped at once as today. A wrong "signed out" must never block a launch: warn, do not forbid.
- **Folder trust.** Claude Code owns `~/.claude.json`, and the hub never edits it. Recommended: the hub asks once per project root before the first launch, says what it means (project hooks and `.mcp.json` run), keeps the answer as its own record, and does not ask where Claude Code trusts the folder already, if that can be read without keeping anything else from that file. Existing projects with sessions are not asked. Generic through the provider contract, so that another plugin can use it or leave it out.
- **Probe for tests.** A wrapper `claude` that sets `CLAUDE_CONFIG_DIR` to an empty folder gives a signed-out agent with no model request and leaves the user's login alone; the core needs the same variable to find the transcript, and a short home path (`/tmp/...`) for the socket. Without a turn it takes under a second, so it fits an e2e.
- **Not to do:** sign-in from the hub; reading or writing credentials.

## FB-96 — A clear answer to a project path in the wrong form (2026-12-19)

On the hub inside WSL the user typed the project's folder the way Windows shows it (`\\wsl$\Ubuntu\home\...`, then without the prefix) and got "Ядро не може прийняти ці дані (bad_request)" each time, with no hint of what is expected. Wanted: the form says which form of path this core takes (by the core's OS), recognises a `\\wsl$\<distro>\...` or `\\wsl.localhost\<distro>\...` path on a WSL core and offers the Linux path, and names the reason in words. The placeholder `~/Projects/my-project` should fit the core's OS too. The folder browser is FB-97.

## FB-97 — Choose the project's folder in a folder browser (2026-12-19)

From the user: when a project is registered, the folder can be chosen in a file-manager-like view, not only typed. Typing the path stays.

Design notes: the browser's own folder dialog does not give a page the full path, and the page may run on another machine than the core (the phone, Windows in front of a WSL core). So the hub shows its own view and the core lists the folders: it works the same on macOS, Windows (drives first) and in WSL (Linux paths, which also answers FB-96). Start at the home folder; breadcrumbs, one level up, hidden folders behind a switch; folders that are already projects are marked, and those that cannot be one (the home or root folder, inside or above a project) say why. Only folder names are sent, never files or contents, only to a signed-in device and only on request; nothing is logged but a code; links that lead elsewhere are shown by their real path. Decided by the user 2026-12-21: a paired phone may browse the folders too.

## FB-98 — Simple installation everywhere (2026-12-19)

From the user, after installing the hub by hand on Windows and in WSL: simplify the installation on all systems and prepare installers, as scripts or as packages.

What stood in the way that day, to be removed by the installer: a checkout and a build on the target machine; the right Node (26 or newer), and nvm for Windows, whose folder a winget Node overwrites; `npm` blocked in PowerShell; `libatomic1` missing on a bare Ubuntu; the repository being private (Git sign-in); the ports of a second core on one PC, to be set before the install; several commands in a fixed order.

Direction to weigh in the plan: one ready bundle per system (compiled code, production dependencies and its own Node), so that nothing is built on the machine and no Node is needed; on top of it one command per system (`install.ps1`, `install.sh`) that checks, picks free ports (WSL beside Windows), installs, opens the hub and pairs the browser. The same bundle is what FB-64 updates and rolls back, so both are planned as one. Packages (`.pkg`, MSI or winget, `.deb`) come on top of the bundle; without a signature macOS and Windows warn about them, and a signature needs paid certificates, so they fit the public release. The user decides when others get the hub, and it is not urgent (2026-12-21): plan for the user's own computers and a private repository, and keep the public release possible. Also to decide: where bundles are kept while the repository is private, and checksums. Claude Code itself and its sign-in stay the user's step; the installer says when they are missing (FB-95).

## FB-99 — Quick pairing between cores (2026-12-19)

From the user: pairing between the cores must be easy and quick. Today's design (FB-83, section 3.2) has a link copied from the PC and a CLI command on the Mac, after a Tailscale command on the PC.

Wanted, to be worked out in R2 and R7: everything in the hub's pages. On the Mac `Налаштування → Машини → Додати комп'ютер` lists the hubs found in the user's own tailnet, or takes a code; the user confirms a short matching code on both sides. The hub on the PC turns on its `tailscale serve` address itself after asking (free HTTPS port, WSL beside Windows), and never Funnel. No restart of the main core by hand. The rules of AD-120 and AD-121 stay: only the main core dials, one key per machine, a `core` device has fewer rights, the code is for one use and 5 minutes. To check: whether finding hubs by asking the tailnet's machines is acceptable, or only a code is.

**Status: built 2026-12-22** as the user asked, all in the pages: "Налаштування → Комп'ютери" with "Додати комп'ютер" (hubs found in the user's own tailnet, or a link or an address), one press, the same six digits on both sides, and "Доступ з інших комп'ютерів" that turns the hub's own `tailscale serve` address on and off, never Funnel, without a restart. Not proven on Windows and WSL.

## FB-100 — Command autocomplete anywhere in the message (2026-12-21)

From the user: extends FB-24 and FB-45. When the user types a skill or another service command of the LLM anywhere in a message, in the chat or in the launch form, the autocomplete must pick it up; today it works only when the message is just the command.

Cause (orchestrator, by the code): `commandQuery(text)` looks at the whole text (it must start with `/` and hold no whitespace), knows nothing of the caret, and `insertedText` replaces the whole message, so extending the trigger alone would erase what the user has typed.

To build:
1. The query comes from the word at the caret: `/` at the start of the text or after whitespace (a new line included), then no whitespace and no second `/`. So "і/або", `https://…` and paths such as `/Users/x` open nothing (the menu closes at the second slash).
2. Choosing an entry replaces only that word, keeps the text on both sides, adds one space when there is none, and puts the caret after it. Undo (⌘Z) should bring back what was typed. The menu follows the caret (click, arrows), and Esc dismisses it for that word only.
3. What is offered: at the start of the message everything, as today. Inside the text, skills and custom commands (`kind` other than `builtin`): Claude Code runs a built-in command such as `/compact` only when the message starts with it. Check with a spike which entries the agent really acts on inside a text, and whether bundled skills carry `kind: "builtin"`; the offered set belongs to the provider's data (FB-49), not to a rule about Claude in the web.
4. Enter and Tab belong to the menu only while it is open with a match, as today.
Tests: the caret in the middle, two commands in one message, multi-line text, paths and URLs, IME, the phone, the launch form. A chat opened from Історія should offer the list as well (FB-24 noted that a session the roster lacks gets none; check whether that still holds).

Built 2026-12-21: `commandToken` (word at the caret) and `applyCommand` replace the whole-text rules; `CommandTextarea` tracks the caret and inserts through `execCommand("insertText")` so undo works; the offered set comes from the new optional `SessionCommand.startOnly`, set by the Claude plugin for the CLI's own builtin commands. Spike result: bundled skills run anywhere, `/compact` and the other CLI commands only at the start. A chat opened from Історія gets the project's list (FB-101).

## FB-101 — The header of a chat from Історія differs from a live chat (2026-12-21)

From the user, with a screenshot: in a chat opened from Історія the battery and "неактивна" stand at the left above the title, not at the right as in a live chat; they must look the same.

Cause (orchestrator, by the code): the page takes the project and the title only from the roster session (`rosterSession`). A session that is only in the history has none, so the header has no project name and the title falls back to the id (`f9ed277d` in the screenshot, although the history knows its name). FB-91 put the battery in the same line, which relies on `justify-content: space-between`: with a single child it falls to the left.

To build: (1) the tools box always stays at the right (`margin-left: auto`), with or without a project name; (2) the header shows the project (mark, colour, name) and the session's title for a history session too, from the history data by session id, desktop and `/m/`; check whether the conversation route can answer them when the page is opened by a link. Tests: header with and without a project; screenshots of a live and a history chat side by side at 390 px and on the phone.

Built 2026-12-21 (decisions.md, same date): the tools box has `margin-left: auto`; the conversation page carries `session: {projectId, title}` (stored record, else the history's merged list, the history list's title order), the web takes the roster's session first and the page's otherwise, desktop and `/m/`, a subagent trace too; the composer's commands come from the project's list for a session the roster lacks.

## FB-102 — Keyboard hints for the system the user is on (2026-12-21)

From the user: the launch form's hint under the prompt says "⌘↵ — запустити" in the hub opened on Windows too; asked how this can fit different systems.

By the code (orchestrator): only the texts are wrong. The launch form already takes ⌘↵ and Ctrl↵, and the model picker opens by the physical key (`altKey` + `KeyM`), so Alt+M works on Windows. Mac keys are written in three places: `launch.hint`, the launch button's tooltip and the model chip's (`chip.tooltip`, `SessionModelChip`).

To build: one small helper in the web client that says which keyboard the device has, taken from the browser (`navigator.userAgentData.platform`, else `navigator.platform`; `PairPage` already has such code, reuse it), and one function that writes a shortcut for it: `⌘↵` / `⌥M` on macOS and iPadOS, `Ctrl+Enter` / `Alt+M` elsewhere (also when unknown). It is the system of the device that shows the hub, never the core's: the Mac's hub opened on the Windows PC shows Windows keys. On a phone the key part of the hint is not shown (check for a coarse pointer, as `phone/device.ts` does). The handlers keep accepting both; AltGr (Ctrl+Alt on Windows) must not open the model picker. A test forbids ⌘ and ⌥ in texts outside the helper, so a new hint cannot bring the problem back.

## FB-103 — The model chip shows the machine id when a chat opens (2026-12-22)

From the user, with a screenshot of a resting session ("Сесія не працює"): the chip reads `claude-opus-5-5`; after any message is sent it reads the proper name.

Cause (orchestrator, by the code): the chip takes the name from the session first (`chipView`: `session.model.displayName`, then the list). The Claude plugin fills that name only from its in-memory models cache for the session's folder (`wiring.ts`, `projectModelsRef.displayName(cwd, id)`; `sessions.ts` uses the id itself when it read the model from the transcript), and falls back to the raw id. The cache is empty after a core restart or an update, and for a folder nobody listed yet, which is the usual case for a resting session. Sending a message continues the session, a listing runs for its folder, and the next roster update carries the name. The chip itself has already loaded the project's list, which knows the name (`matchModel` matches `claude-opus-5-5` to the `opus` alias, "Opus 5.5").

To build: (1) web: when the list is loaded, the chip and the setting items name the session's model from it (`matchModel(models, session.model.value)`), and use the session's `displayName` only when the list has no match; while the list loads or failed, a `displayName` equal to the id is shown as today, so nothing gets worse; (2) Claude plugin: a missing name for a session's folder may come from the project root's cached list; no listing run just for a name. Tests: resting session after a restart (cold cache), list ready vs loading vs failed, an id the list does not know.

## FB-104 — Add a project of another computer from here (2026-12-22)

From the user, checking the first stage of FB-83 with the PC paired: the project form has no choice of the computer, and a new session cannot be started for a project of the PC.

- **A new session on the other computer** is R5 of FB-83 (launch, messages, interrupt, stop, continue, model), not built yet.
- **Adding a project there** is in no story: design section 4 keeps the project list with its machine ("read-only here"). To build with R5: a computer picker in the project form (shown when another computer is paired, this computer first), the folder listing of FB-97 and `projects.register` passed through the link, both on the allowlist of the `core` role there. The path is checked only on the computer that owns it; an offline computer cannot be chosen and says why. Decide while planning: the right to register folders widens what a paired hub may do, so the pairing dialog has to name it, and hubs paired before need a new consent.

## FB-105 — Ready for the public (2026-12-22)

From the user: a README that describes the project and its advantages over similar projects; READMEs in every part where users will build their own things, first of all a detailed guide to writing a plugin for another LLM, written for a person who does it by hand; the project ready to be opened. The repository was public for a short time on 2026-12-22 and is private again.

The first scan found private data in the tracked files (screenshots of real sessions, names of other projects, user names in paths) and in the history, and no licence. No keys or tokens by known patterns. In the tracked files of the current revision it was removed or replaced with invented values on 2026-12-22; a screenshot mentioned in an older entry may no longer be in the repository.

Order: files first, then a cleaned copy of the history prepared beside the repository (nothing pushed), a second scan of that copy, then the user's word for the push, the old branches and the releases.

**Done 2026-12-22 (evening):** private data out of the current files (names, session texts, 53 screenshots, the IDE's folder); README with a comparison, CONTRIBUTING, SECURITY, `docs/plugins/` with a tested tutorial plugin, a README in each package and example; `THIRD-PARTY-NOTICES.md` for the BMad copies (MIT).

**Done 2026-12-23:** Apache License 2.0; a new repository with the cleaned history, the old one private (`docs/decisions.md`, 2026-12-23).

**Anthropic's terms, read 2026-12-22** ([Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview), [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), the SDK's [licence](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md)); a reading, not legal advice:

- *The SDK in our archive.* Its licence is "All rights reserved", subject to the Commercial Terms; no page allows or forbids putting the package into someone's archive. Our release bundles carry it. Since 0.5.0 it is left out: the installer and the update fetch the pinned version from npm and check its hash. The older releases that carry it are removed before opening, on the user's word.
- *The user's own subscription.* Third-party developers may not offer claude.ai login or its limits in their products without approval, nor hold its credentials. An end user may sign in to the unmodified Claude Code with their own subscription. The hub never asks for or stores a sign-in and starts the user's own installed Claude Code, but it does so through the Agent SDK, for which the pages name an API key as the documented way. No page speaks about a free tool that one runs for oneself. The README says this plainly. Asking Anthropic is not a condition for opening (user, 2026-12-22).
- *Names.* "Claude Code" stays out of the product's name and logo; the README says that this is not an Anthropic product.

## FB-106 — A whole interface of one's own (2026-12-22)

From the user, correcting the first reading of this item: it is not about choosing or tuning a meadow in the settings. A client must be able, in code, by hand or with AI, to build a completely different interface for their own needs from zero, through a described API from and to the core, with no hard tie to today's meadow and sidebar. A clear split of core and interface was one of the first points of this project (AD-11, AD-12, AD-21). Nothing special appears in the settings.

Checked in the code 2026-12-22. In place: the core and the web client are separate packages, the core imports nothing from the client; the client reaches the core only through API v1 (HTTP and one WebSocket) and the shared `@agent-hub/contract`; JSON Schema of the data is generated (`packages/contract/schema/v1.json`); inside v1 only additive changes; every interface pairs with its own key and has no privilege over others.

Missing: (1) the schema describes data but not the routes: no list of what to call, with which method, body, answer and errors; (2) the core serves only the bundled `packages/web/dist`: `webDist` exists in the server's code, no setting reaches it, so another interface has no supported place; (3) signing in, the token, the snapshot with live events and their replay, and safe repeats of commands live inside our web client, so each author would write them again; (4) no small example and no guide.

To build: a description of every route kept in the contract and checked against the core by a test, with a generated reference; a local setting (config file and CLI, never the API) that names the folder of one's own built interface, with a way back to the standard one, kept through updates; a small client library without React and without our visuals, which our own web client uses too; a small example interface made from zero; a guide for a person and a short brief to hand to an AI. Replacing only the meadow inside our client stays a change of its code and is described in the guide.

## FB-107 — Security audit (2026-12-22)

From the user: run the vulnerability skill of the local Claude (`security-audit`) over the project's code. Full audit mode, profile `standard`, on the joined code of FB-83 R5 and FB-106 S2/S3. The report goes outside the repository (`~/security-audit-skill/agent-hub/run-1`), because it describes holes before they are fixed. Then: every confirmed finding is fixed with a test, high ones before the next release; what needs the user's machines or a decision goes to the check list. The repository is not opened to the public with an open high or medium finding.

**Built 2026-12-22** (`docs/decisions.md`): all confirmed findings are fixed. Left, all low:

- ~~When an update returns by itself and today's database cannot be read, only the run's log asks to check the device list.~~ The settings page says it too (built 2026-12-23).
- ~~A hub that runs without hooks says so in the log and in `agent-hub doctor`, not on a page.~~ The pages say it (built 2026-12-23).
- While the hub is stopped its port on this computer is free (SECURITY.md); letting the service manager hold the port would close that.
- The checks on a real Windows computer: the release smoke on GitHub's runner, then one permission answered from the hub on the user's PC.

## Open technical notes

- **Gate step E03/4 failed once (2026-12-23, 03:42)**: two clients answered one permission at the same moment and both got 422 "The hub cannot answer this request", so the request had lost its held hook a moment after it opened. 31 repeats on the same code passed, the full gates of that night too, and nothing in the change before it touches held hooks. Cause not found; the step now prints both answers and `AGENT_HUB_E2E_LOG_DIR` keeps the core's log. For a user it would mean one card without buttons, answered where the agent runs.

## FB-108 — Updates that install themselves while nobody uses the hub (2026-12-23)

From the user: check for new versions of the cores and install them automatically when they are not in use. The daily check and the download exist (FB-64); the last step waits for a click.

Design:

- **A switch, off by default,** in the Оновлення card: `updates.autoInstall` in `config.json`, changed by the command `updates.configure` (person devices only) and applied without a restart. Off, because running new code without a click must be the person's own choice.
- **Every core for itself.** Each computer looks at its own work and updates itself; nothing goes over the link between hubs.
- **Not in use** means all of these for 10 minutes without a break: no open permission request or question, no launch, no session or subagent of this computer at work, no message on its way, no upload running, and nothing done by a person through the API (a command, opening a conversation). An open page alone does not count: it may stay open for days. A gap between two looks (the computer slept) starts the 10 minutes again, so that a laptop does not update in the moment it is opened.
- **Never by itself:** a version that changes something outside the hub (hooks, MCP entry, service), a version whose last run failed or was returned from, a rollback. These wait for the click as before.
- The switch, the 60 s watch and the return to the old version are those of a clicked update.
- The card says that the version will be installed by itself, and after an update from which version and when.

## FB-109 — Dates in the chat: on hover and as day dividers (2026-12-23)

From the user: add the date to the time of a message, shown only on mouse hover, and divide the chat by date, as Telegram does.

Today (orchestrator, by the code): every item shows `formatTime` ("14:05") in a `<time dateTime=…>`; the date is nowhere.

To build: (1) hover (and keyboard focus, and a long press on the phone) on a time shows the full date and time, e.g. "23 грудня 2026, 14:05:09", through the `title` of the `<time>` or the existing tooltip pattern; (2) a centred divider before the first item of each local calendar day: "Сьогодні", "Учора", else "21 грудня", with the year when it is not the current one; dividers also between pages loaded further back, never two for one day, and they stay outside "Дії" groups and the outline navigation; (3) the day follows the device's time zone and changes at its midnight, also on a page left open overnight. Tests: the day boundary across a page edge, midnight, the year, a long press on the phone.

**Status: Built 2026-12-23; awaiting the user's look.** See `docs/decisions.md` (2026-12-23, FB-109).

## FB-110 — Switch the permission mode from the chat (2026-12-23)

From the user: in the chat, make it possible to switch the agent's mode of work.

Today (orchestrator, by the code): the mode is chosen only in the launch form (`option.permissions`: ask, accept edits, plan, auto). The session host already has a `set_permission_mode` frame that calls the SDK's `setPermissionMode` and keeps the mode, but no core command sends it, and the session on the wire carries no mode. Swttch's `capabilities` list `set_permission_mode` too (seen 2026-12-03 and 2026-12-15, never tried). Claude Code's hook payloads carry `permission_mode`, so a mode changed in the terminal (Shift+Tab) can be seen; check that in the fixtures.

To build (a plan first, a short spike for Swttch and the terminal): (1) the session carries its current mode, from the host for hub sessions and from hooks for the others; (2) a `sessions.setPermissionMode` command through the gateway as a Claude plugin op (like `sessions.setModel`, FB-72), with the plugin's option list and texts (the launch form's `option.permissions` codes), refused with a reason where it cannot work (a terminal session; PhpStorm until the spike proves Swttch's route); (3) the chat shows the mode as a chip beside the model chip, opening the same choices as the launch form, desktop and `/m/`, read-only with the reason where it cannot be changed; a resting session takes the choice with its continue; (4) a setting-change item in the conversation, as for a model switch; (5) "bypass permissions" stays out unless the session was launched with it. Tests: hub session, resting session, PhpStorm, terminal, refusal texts.

**Status: built 2026-12-23, awaiting the user's look.** Plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-110-permission-mode.md`, decision of 2026-12-23. Not tried by hand: a PhpStorm session through Swttch's `set_permission_mode`, and a session of another computer.

## FB-111 — A hub `allow` was denied for a PhpStorm session (2026-12-23)

From the user: in one of their projects they granted a git command in the hub several times, and the agent said twice that the permission did not arrive; investigate and fix.

Found (orchestrator): the core answered every held `PermissionRequest` hook with `allow` within milliseconds, yet the tool results were denials ("This Bash command contains multiple operations. The following parts require approval: …", "you haven't granted it yet"); the one prompt answered in PhpStorm ran. The session runs in `--permission-mode auto`. Probe `spikes/fb111-probe`: an `allow` with `updatedInput` is checked again as a new call, and under an `ask` rule or auto mode's own ask it is denied; without `updatedInput` it runs (2.1.352 to 2.1.357). Fixed: the hook decision carries `updatedInput` only for a question's answers (`docs/decisions.md`, 2026-12-23).

## FB-112 — An update in WSL that could not start the hub again (2026-12-23)

From the user: the update to 0.7.0 in WSL left the hub not running; `agent-hub doctor` said the core is not reachable, the logon task "is not registered, or PowerShell could not ask", and Tailscale is not found; before that the hub said "Віддалений доступ вимкнено". It works again since the restart of WSL.

Found by the code: the WSL hub is started by a Windows logon task, so starting it needs Windows programs (`schtasks.exe`, `powershell.exe` under `/mnt/c`). When the distro cannot call them, the update still stops the core (it asks the core itself), then can start neither the new version nor the old one. Why WSL lost Windows is not known (the logs were not kept).

To build:
1. An update or rollback asks the service manager first whether it can start the core again (`ServiceManager.problem()` plus "is the task there"), before anything is stopped; otherwise it ends as `failed` with its own reason code, the old core keeps running, and both the CLI and the update card say what to do. The same for `agent-hub restart`. Where it cannot be told for certain that starting is impossible, nothing changes.
2. `doctor` in WSL says it in one line when Windows programs cannot be called (`wsl --shutdown` in PowerShell, then start again; `[interop]`, `[automount]` in `/etc/wsl.conf`) instead of `agent-hub install --yes`; the Tailscale rows of a hub with a remote address say WARN "not found", not SKIP "not set up", and in WSL that the Tailscale of Windows is used and none is needed in the distro.
3. The banner names the right system: "на цьому Mac" only on a Mac; in WSL a hint about Windows.

Seen on the Mac 2026-12-23 and fixed with it: under load a `tailscale` call that ran out of time showed as "Tailscale зупинено" and was taken back a minute later. A call with no answer now changes nothing until the third in a row, and then says only that the state cannot be read.

## FB-113 — What a reader of the API cannot tell about a conversation (2026-12-23)

From the user: a script of theirs reads the hub's API for a time log, and its figures were too high; the agent that reads them proposed five changes. Checked by the orchestrator in the code and on real sessions (structure and times only):

1. **The start of a conversation is lost after a compaction (a bug, also in the hub's own chat).** `stitchOrphans` (`packages/provider-claude/src/transcript/stitch.ts`) goes past a `compact_boundary` only when the row its `logicalParentUuid` names is in the file. In one session of today two of three boundaries name a row that Claude Code never wrote, so 1.5 hours are not shown, `olderCursor` is null and nothing says so. The rows are all in the file. To build: when that row is missing, take the rows before the boundary all the same (`markBoundaries`' `earlier` too), with a test on such a file.
2. **Who wrote a `user_text`.** Task notifications, the compaction summary and the guard's wake-ups come as `user_text` with `origin` `elsewhere` or `hub`; on that day 180 of about 370 such items. The hub knows the rule (`injectedTag`, `COMPACTION_SUMMARY_PREFIX`) but keeps it to the outline and the web client. To build: an additive `author: person | system | agent` on the item; the guard marks its own messages.
3. **`truncated` is misread.** It means "an item on this page was cut to the size limits", not "the history is incomplete". To build: say it in the reference; with 1 fixed, an explicit `historyStartsAt` only where a part really cannot be read.
4. **`startedAt` moves when a session is resumed:** it is the start of the present process. To build: an additive `createdAt` on `Session`, as the history item has.
5. **`transcript_unavailable` for a session with no transcript file.** Seen for a terminal session that lived 14 seconds. Why the file is missing is not known. To build: a reason of its own ("no transcript was written") instead of a general failure.

The user then gave the acceptance rules: `author` is null where it cannot be told; `origin`, `statusAsk`, `peer` and `startedAt` stay as they are; new fields are optional; for 5 the answer differs from a passing failure.

**Status: built 2026-12-23, in 0.9.0; awaiting the user's look.** See `docs/decisions.md` (2026-12-23, FB-113). Known limit: a prompt that a script or a schedule sent carries no mark, so it reads as `person`.

## FB-114 — Custom colour: at registration too, a rainbow swatch, RGB input (2026-12-24)

From the user: the detailed colour choice is there only when a project is edited, not when it is registered.

To build:
1. The same custom colour choice in the registration form as in the edit of a project.
2. Its control moves into the row of colour swatches, as a round swatch of the same size and shape, multicoloured, with no visible text (intuitive enough). It replaces the separate "advanced colour" button.
3. Next to the HEX field, a second way to enter the colour: R, G and B as numbers (0 to 255). HEX, the numbers and the picker stay in step.

Found in the code: `packages/web/src/pages/ProjectsSettings.tsx` — `PalettePicker` serves both forms, but `HexColorPicker` (`react-colorful`), the HEX field and the `advanced-colour-toggle` button are only in the project's row.

**Status: built 2026-12-28; awaiting the user's look.**

## FB-115 — The agent's proposed next message in the composer (2026-12-28)

From the user: Claude and its plugins now propose the reply in the message field, taken with Tab; check whether the hub can have it, and if so add it through the plugin, optional for the core.

Found: it is Claude Code's own feature, offered by the Agent SDK (`promptSuggestions`; probe `spikes/fb115-probe`). Built as the provider capability `suggestions` and `Session.suggestion` (memory only). Only sessions the hub hosts have it; Swttch hands its suggestions to nobody.

**Status: built 2026-12-28, in 0.10.0; accepted by the user the same day.** See `docs/decisions.md` (2026-12-28, FB-115).

## FB-116 — Cores as gateways, and an interface that can move between cores (2026-12-28)

From the user: make it possible for the interface to switch between cores. Today the page from the Mac shows Mac, Windows and WSL, the one from Windows shows Windows and WSL, the one from WSL only WSL. A link should work as a gateway: a core does not care what is connected how, so the Mac linked to Windows alone sees WSL, which is linked to Windows. The hardest part is that the interface is one address of one core.

**Status: built 2026-12-28, awaiting the user's look.** Plan and decisions AD-126 to AD-130: `_bmad-output/initiative-agent-hub-mvp/plan-fb-116-cores-as-gateways.md`; probe `spikes/fb116-probe/`.

## FB-117: what Claude Code 2.1.358 newly offers (2026-12-28, from the version check)

Not asked for by the user; ideas to choose from. In order of worth:

1. `askWhenAutoModeCannotCheck`: a request on the card instead of a refusal when auto mode's own safety check cannot be reached.
2. `origin: {kind: "human"}` on messages typed in the hub, so auto mode reads them as the person's consent. Only for what a person typed, never for a message an agent or a plugin composed.
3. `usage_limit` on a retry: the chat says that it waits for the limit to reset, and until when.
4. `context_window_size` and `model` in hook inputs: the context ring for sessions the hub does not host.
5. The `Interrupt` hook: who stopped a turn and why. `duration_ms` of background shell commands. `readUsageStats()` (alpha).

Dependencies held back, each a small task of its own: `@biomejs/biome` 2.6.12 (reformats about 22 files; after FB-94 B1 and FB-116 are merged), `web-push` 4 (ESM, named exports).

**Status: waits for the user's choice.**

## FB-118: many "node" rows in the Mac's privacy settings (2026-12-28)

Feedback: System Settings → Files and Folders lists "node" eight times; remove the extra ones and prevent new ones. Cause and solution: `docs/decisions.md` (2026-12-28, FB-118).

**Status: in 0.12.0, on the Mac since 2026-12-28. Checked there: the core and the sessions it starts run on `runtime/agent-hub`, and macOS holds that path responsible. Open: the user removes the old rows; the next update shows whether the permission stays.**

## FB-119: messages between sessions, allowed per project (2026-12-28)

Feedback: sessions of this project should agree on their work and on one shared e2e run; in all other projects messages between sessions stay refused. Solution: `docs/decisions.md` (2026-12-28, sessions working on this repo).

**Status: in 0.12.0; checked live 2026-12-28 with the user setting at `refuse`: a hosted session of a listed project got a message from outside, a session started outside the hub and the project refused one. Not tried: a hosted session of another project.**

## FB-120: a sent message is not in the chat until the agent reads it (2026-12-28)

From the user: a message sent while the agent works, for example a second one right after the first, does not show in the chat until the agent has read it. Show it at once with a "waiting" mark, if possible without a new layer in the API between hubs.

**Studied 2026-12-28; possible, small.**

- **Where the time goes:** not in the hub. One session of this Mac: a message to an idle agent was in the transcript 38 to 79 ms after it was sent; one sent during a turn after 8.4 s. Claude Code holds it in its own queue (`queue-operation` `enqueue`, later `remove` with `absorbed_mid_turn`) and takes it in between two steps, so the wait lasts as long as the running tool. `getSessionMessages` returns it only then (`isQueuedCommand`).
- **What already exists:** the answer to `sessions.sendMessage` comes at once, when the host has taken the message. The host makes the message's uuid itself, the core keeps it (`hub_messages.sdk_uuid`), and the item that appears later has the same uuid in its `itemId` (`<uuid>:<block>`). Checked for both cases above.
- **Proposal:** the page shows the text under the last item with a small clock and "чекає, поки агент прочитає", from the moment the command is accepted; the item with the same uuid replaces it. The one API change: an optional field in the answer of the command (`SendResult`) with that uuid. No new route, event or frame. A linked older hub does not send the field: there the chat stays as it is today.
- **Edges:** kept in the page's memory only, so other devices do not see it, and after a reload it shows once it is read. If the turn ends and the item has not come after a fresh read, the mark says so instead of waiting for ever. Agents without such a uuid (the Swttch route, other plugins) stay as today unless they give one.
- Size: about 200 lines with tests, web (desktop and phone) and one field. Touches the same web files as FB-116, so after it.

**Status: in 0.14.0 (2026-12-28), as proposed. No mark for slash commands. For an agent whose items carry another id, the text is looked for before the mark says the message is not shown.**

## FB-121: a context menu on the meadow (2026-12-28)

From the user: while tidying up agents they reach for the right mouse button, and the meadow has no menu. A prototype of its look is there already: the bubble that asks "Запитати статус?".

- **On a slime or a subagent's slime:** "Прибрати"; "Зупинити", "Продовжити" or "Розбудити", whichever fits the state; "Запитати статус".
- **On the empty meadow:** "Додати", which opens the form for a new session in the sidebar, where the project is chosen. The user also thought of choosing the project in the menu itself, but doubts it: there are many projects and the menu would grow long.

**Looked at in the code, not designed yet:**

- The meadow takes only the main button (`Meadow.tsx`, `onDown`); nothing in it handles `contextmenu`. On a Mac a click with Ctrl held must open the menu too.
- The commands exist: `sessions.remove`, `sessions.interrupt`, `sessions.stop`, `sessions.continue`, `subagents.askStatus`. Asking a main agent for its status goes the way of the meadow's gestures (`model/prompt.ts`), with the same rules (3 s to cancel, once per agent per minute). No change of the API is expected.
- Which items show follows the rules the session row and the chat use already (`rowMenuItems`: only idle, asleep and ended sessions can be removed). A subagent cannot be removed, stopped or continued by itself, so its menu has only "Запитати статус".
- Recommendation for "Додати": one item that opens the form with a project picker, no list of projects in the menu.
- To settle in the design: whether "Зупинити" interrupts the turn or ends the session (two different commands), and what a PhpStorm session offers.

**Status: in 0.15.0 (2026-12-28). "Перервати" (the turn) and "Зупинити" (the session) are two items, as in the chat; every item follows the rules of the session row and the chat, so a PhpStorm session gets only what its chat offers. "Додати" opens `/launch`, the launch form with a project picker.**

## FB-122: the way to sleep, played in full and more often (2026-12-28)

From the user: they never manage to catch the moment when an agent falls asleep and walks to the group of sleepers, so that set of animations should play on more occasions.

- **A sleeping agent that was activated** (clicked, or its chat opened): it shows awake for its idle time as now, then behaves as if its state had only just become asleep: the yawn, the walk to the group, sleep.
- **A sleeping agent that was moved, shaken or slammed:** first the existing animations of a disturbed sleeper, then the same way to sleep.

**What the code does today (FB-58):**

- After a click the slime is awake 10 to 30 s (`AWAKE_MIN_MS`, `AWAKE_SPAN_MS` in `model/scene.ts`), standing in its place in the group, then goes straight back to the sleep animation.
- The yawn plays only before a walk of at least 40 art px (`YAWN_MIN_PX`), so a slime that is already in its place never yawns. Here it has to yawn in place.
- A sleeper that was carried away stays where it was put down (the user's answer of 2026-12-14). This request replaces that: it yawns and walks back to the group. The founder of a group, or a single sleeper, has nowhere to walk and only yawns.
- A gesture also offers to ask for the status. If that is sent, the agent really wakes and its real state wins; the way to sleep plays when the question is cancelled or refused.
- Presentation only: web meadow (`model/scene.ts`, `model/motion.ts`, `engine.ts`), the yawn takes exist, no new art is expected. The sidebar keeps the exact state.

**Status: in 0.15.0 (2026-12-28). When the field has no free place a carried sleeper stays where it was put.**

## FB-123: a removed session of another computer is missing from the history while it runs (2026-12-28)

From the user: sessions removed from the list in a project of a linked computer are not in its history. **A bug, confirmed on the Mac's data:** of six sessions removed here, the three asleep ones were read into the history; two removed ones whose process still ran (`idle`, `live = 1`) were not, five seconds after the removal and later. The sixth had been running too and ended since.

- **Cause:** FB-90 lists a removed session that still runs, but only out of the list its provider returns. For another computer that list is the other hub's own history (`provider-remote-core/src/reads.ts`, `history`), and a removal is kept only by the hub where it was pressed (`sessions.remove` is a hub-only flag). The other hub sees a running session that nobody removed, so it leaves it out, and `ProjectHistory.join` here has nothing to join with its own record. The session is then in neither the sidebar nor the history here, until its process stops.
- **Fix:** for a project of another computer, `domain/history.ts` adds its own records that are removed and live and that the list lacks, with `live: true`; the page then offers "Повернути в список" as for a session of this computer. No change on the other computer and none of the API. Check `sessions.restore` and opening the chat for such a session.
- Size: small, with a test in `history-plugins.test.ts` and one with two real cores.

**Status: fixed in 0.14.0 (2026-12-28). A project of this computer can have the same hole with a plugin whose history lists finished sessions only; not seen with Claude, left as it is.**

## FB-124: the "Завантаження…" line while a chat opens looks bad (2026-12-28)

From the user, with a screenshot (chat in the sidebar, a session of another computer): while the conversation loads, a small grey "Завантаження…" stands in the top left corner, right against the panel's edge, and the rest of the panel is empty. It needs a better look.

- **Where:** `packages/web/src/pages/ConversationPage.tsx`, the `loading` phase inside `ConversationScroll`: a plain `<p className="muted">` that does not get the side padding of the messages. The line for an empty conversation next to it (`conversation.empty`) is built the same way, so check it too. The phone has its own rule for `.conversation-scroll` (`phone.css`): look at both.
- **Proposal:** grey placeholders in the shape of messages, at the bottom where the newest ones appear, as the history and the launch form have already (`history-skeleton`, `launch-skeleton`), with the word kept for screen readers. Show them only after a short delay (about 200 ms), so that a chat that opens at once does not flash; no movement with reduced motion.
- A session of another computer loads longer, so it is seen there most.
- The same plain line is used in other places (home page, settings, the computer's artifacts, the watchdog log); whether to change them too is to be decided with this one.

**Status: in 0.15.0 (2026-12-28), as proposed. The plain line in other places stays.**

## FB-125: icons in the header of the home page, and a computer shown by its system and name (2026-12-28)

From the user: on a phone in the desktop view the header's "Увага", "Комп'ютери", "Метрики" and "Налаштування" do not fit in one line. The desktop header should look finished, not raw.

- **"Метрики" and "Налаштування" become icons** on the desktop (`pages/HomePage.tsx`, `home-links`). Each keeps its name for screen readers and as a tooltip; the dot of a waiting update (`SettingsDot`) stays on the settings icon.
- **The "Комп'ютери" menu says little.** Its button shows the system's icon and the name of the computer whose hub is open: an apple for a Mac, a penguin for Linux, a window for Windows. The same button is in the phone's header (`ComputersMenu phone`). The rows of the menu get the icons too.
- **The icon stands next to the computer's name of a session** as well, in the sidebar and in the chat. As now, only for sessions of other computers. The icons are small, only to tell the systems apart at a glance, perhaps smaller than the name's letters.

**Looked at in the code, not designed yet:**

- The name is drawn by one component in most places (`components/MachineLabel.tsx`); check the chat's header, which has to get the same icon.
- `GET /api/meta` of every hub already tells its system (`os`: `macos`, `windows`, `linux`, `wsl`). What is missing is the system of a linked computer on its way to the page: an optional `os` beside `label` in `ProviderMachine` and in `Machine`, filled from the other hub's meta when the link opens and kept, so the icon stays while the computer is away. A hub that does not say its system gets a plain computer icon.
- **Confirmed by the user, 2026-12-28:** the icons are the systems' own logos (Apple's apple, the Windows window, Linux's Tux), not drawings of our own; WSL has the penguin and is told from Linux by its name. One colour, that of the text, as inline SVG in the client (nothing loaded from outside). The repository is public: take the shapes from a set whose licence allows it, name the source, and say in the README's credits that the logos belong to their owners.
- The name of the computer whose hub is open comes from FB-126, so build that first or together.
- `ComputersMenu` shows nothing until a computer is linked; that stays.
- Check at about 980 px (a phone's desktop view), at 1200 px and with a long name, which is cut with an ellipsis in the button only, with the full name in the menu.

**Status: in 0.16.0 (2026-12-28). The logos are from Bootstrap Icons (MIT).**

## FB-126: "Ім'я пристрою" in the settings (2026-12-28)

From the user: a field in the settings for this computer's name. When its hub is connected to another one, that name is used by itself as the computer's name, instead of the user name of the device that shows now.

- **Today:** the hub that adds a computer names it by the first part of the host in its address (`hostLabel` in `core/src/domain/machines.ts`), and the name can be changed there by hand. The other side shows the system's host name (`deviceName` in `core/src/main.ts`). Neither can be set on the computer itself.
- **Wanted:** the field "Ім'я пристрою" in the settings of each hub, 1 to 64 characters; empty means the system's host name. It is used as the first name of the computer when another hub adds it, in the request the other side confirms, and in the header's menu (FB-125).
- **Later changes (confirmed by the user, 2026-12-28):** a changed name reaches the linked hubs too, unless the user renamed the computer there by hand; a name given by hand always wins. Computers linked before this keep the names they have.
- **Privacy:** the name is told only to signed-in devices and linked or pairing hubs, not in the open `GET /api/meta`. A hub too old to tell its name is named from its address, as now.
- Touches: core (setting, pairing, link), contract (one optional field), web settings on the desktop and the phone.

**Status: in 0.16.0 (2026-12-28). A computer added through another one keeps the name it has there until its user sets one, since Windows and WSL of one PC have the same host name.**

## FB-127: controls that open past the edge of the window (2026-12-29)

From the user, with a screenshot: in the form of a new agent the list under "Дозволи" ran below the window's edge. Everything a control opens has to show wholly inside the hub's window; check all of them.

**Status: built 2026-12-29, in 0.16.1; awaits the user's look.** See `docs/decisions.md` (2026-12-29, FB-127).

## FB-128 to FB-131: a quieter chat (2026-12-29)

From the user, with a request to let the UX skill choose the best form. Design and mock-up: `_bmad-output/initiative-agent-hub-mvp/ux-fb-128-131-chat-status.md`.

- **FB-128, read marks:** a clock while a message waits for the agent, a bright tick once it is read; the words move into a tooltip.
- **FB-129, the session's state under the composer** ("Сесія не працює") takes a whole line: an icon in a place that needs no extra room, the words on hover.
- **FB-130, spelling:** mark misspelt words in the message field, if possible.
- **FB-131, notices above the composer:** the one about a second process comes and goes in WSL although nothing else has the session. A delay, a counter of repeats, a way to close it, a timed end when its cause is gone; the same for the other notices there.

**Cause of FB-131 found:** on Debian and Ubuntu (WSL) the hook reports the short-lived shell between it and Claude Code as the session's process. The notice is false there. See section 5 of the design.

**Status: built 2026-12-29, in 0.17.0; the user approved the mock-up the same day; awaits their look.** See `docs/decisions.md` (2026-12-29, FB-128 to FB-131).

## FB-132: the first message of a session is not in its chat (2026-12-29)

From the user: a session started in the hub often does not show the request it was started with, so one cannot see what it is for.

Cause: about half of the sessions are started with a slash command or a skill. Claude Code records such a request inside tags (`<command-name>`, `<command-args>`), and the chat took it for a technical record: folded into a group of actions, and left out of "Мої повідомлення" and the search. The same for a command typed later.

**Status: built 2026-12-29, in 0.17.2; awaits the user's look.** A typed command is the user's message: its name, then the whole text (`typedCommand` in `packages/contract`).

## FB-133: a slime is picked by its own shape (2026-12-29)

From the user, with a screenshot of a pile: a click on the cube picked the drop in front of it. The pointer should count on the slime's own body in its shape, without what its animation draws around it.

**Status: built 2026-12-29, in 0.17.3; awaits the user's look.**
