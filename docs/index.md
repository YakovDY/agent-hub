# agent-hub — project context index

Read the file that matches your task before acting on it. Keep this index current when a context file is added, renamed or retired.

| File | Read when |
|---|---|
| [product-context.md](product-context.md) | You need the goal, the problem being solved, or the desired end state |
| [requirements.md](requirements.md) | You design, evaluate or build any hub capability (discovery, monitoring, control, launch, remote access) |
| [decisions.md](decisions.md) | You are about to choose a tool, transport, integration mechanism or touch a client project |
| [environment.md](environment.md) | You run, install or integrate anything on this Mac (Claude Code version, IDE plugin, toolchain) |
| [providers.md](providers.md) | You write or configure a provider plugin for another kind of agent (API v2 guide, v1 watch-only; reference plugin in `examples/provider-reference/`) |
| [interface/reference.md](interface/reference.md) | You build an interface of your own or change the API: every route, command, event and socket frame (generated from `packages/contract` by `npm run contract:check`, never edited by hand; `npm run contract:routes` checks that the core's tests reach every route and command) |
| [interface/README.md](interface/README.md), [interface/AI-BRIEF.md](interface/AI-BRIEF.md) | You change the start kit of `agent-hub interface create`: these two are copied into it as `README.md` and `AGENTS.md` (its builder: `packages/client/scripts/build-kit.ts`; its starter page: `examples/interface-minimal/`) |
| [plugins/](plugins/README.md) | You write a provider plugin by hand, or change the step-by-step guide (its code: `examples/provider-tutorial/`; keep both the same) |
| [../examples/README.md](../examples/README.md) | You look for an example plugin |
| [../README.md](../README.md), [../SECURITY.md](../SECURITY.md), [../CONTRIBUTING.md](../CONTRIBUTING.md) | You change what the public reads: the project page with the dated comparison, the security model, how to contribute. Pictures in `images/` show invented data only |
| [backlog.md](backlog.md) | You plan the next stories or touch the web client: user feedback waiting to be scheduled (FB-n) |
| [pause-status.md](pause-status.md) | Temporary: work is paused; read first to see where it stopped and how to resume (delete once resumed) |

Every package, `e2e/` and `scripts/` has a `README.md`: what it is, how to test it, what must not be broken. Read it before changing that folder.

Research and planning artifacts (BMad output) live in `_bmad-output/`:

- MVP initiative PRD (final, 2026-12-01): `_bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md` — read before planning or building any epic.
- MVP architecture spine (2026-12-01): `_bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md` — read before designing or building any epic; its AD-n rules bind every epic.
- Agent providers brief (2026-12-04): `_bmad-output/initiative-agent-hub-mvp/brief-agent-providers.md` — read before connecting another kind of agent or moving the Claude adapters (FB-15).
- FB-43 interface themes UX (2026-12-10): `_bmad-output/initiative-agent-hub-mvp/ux-fb-43-themes.md` and its mock-up `ux-fb-43-themes-mockup.html` — read before changing web client styles, tokens or themes.
- E2E scaling analysis (2026-12-17): `_bmad-output/analysis-e2e-scaling/analysis-e2e-scaling.md` (with `chart.html` and `data.csv`; Ukrainian copies `analysis-e2e-scaling.uk.md` and `chart.uk.html`; self-contained Ukrainian report for a tech lead on AI-generated Drupal e2e `report-e2e-for-techlead.uk.html`) — read before sizing an e2e suite against project size, estimating its build or run cost, or planning post-update e2e for other projects.
- Hub tools research (2026-12-01): `_bmad-output/research-claude-code-agent-hub-tools/research-claude-code-agent-hub-tools.md`
- Architecture facts research (2026-12-01): `_bmad-output/research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md` — read before fixing the architecture (session control surfaces, hooks, SDK session reading, PWA/Web Push, Tailscale/WireGuard, Node runtime).
- Meadow rendering research (2026-12-07): `_bmad-output/research-meadow-rendering/research-meadow-rendering.md` — read before designing or building E05 (PixiJS 8 vs Canvas 2D, CSP findings, baked per-colour atlases).
- Lighter client research, FB-44 (2026-12-10): `_bmad-output/research-fb44-lighter-client/research-fb44-lighter-client.md` — read before choosing or building another client for the hub UI (Tauri, native, a macOS shell) or changing the meadow's memory use.
- Cross-platform core research, FB-82 (2026-12-16): `_bmad-output/research-fb82-cross-platform-core/research-fb82-cross-platform-core.md` (with the code inventory `inventory-macos-dependencies.md` and the user's Ukrainian install and check guide for Windows and WSL `install-windows-wsl.uk.md`) — read before changing anything OS-specific (service start, process probing, signals, sockets/pipes, file permissions, paths, the hook shim) or building FB-82/FB-83.

Verified behaviour on this Mac (spikes) lives in `spikes/`:

- Hooks, approvals and status for plugin sessions (2026-12-01): `spikes/hook-probe/README.md` — read before designing discovery, approvals or the subagent watchdog.
- Hook behaviour when the hub is down, `--bg` launch and messaging (2026-12-01): `spikes/launch-probe/README.md`.
- Agent SDK session host, SDK session reading, MCP share attribution, plugin route `send_message` and the second writer (2026-12-01): `spikes/e02-probe/README.md` — read before building or changing the session host, conversation reading, artifacts or message routing.
- Held `PermissionRequest` hook racing the session's own host, hold length and expiry, `AskUserQuestion` through the hook, hub death mid-hold (2026-12-01): `spikes/e03-probe/README.md` — read before building or changing approvals, questions or the hook hold.
- Subagent hook events, trace growth, tool CPU and where a status ask can reach (2026-12-02): `spikes/e04-probe/README.md` — read before building or changing the subagent watchdog.
- Remote origin, PWA and Web Push without a tunnel, and what still needs the user's Tailscale install (2026-12-02): `spikes/e06-probe/README.md` — read before building or changing remote access, the phone app or push.
- One session in the hub and PhpStorm: second writer on 2.1.335, Swttch's holder protocol (registry + control route, Take over), handoff at a turn boundary (2026-12-03): `spikes/fb7-probe/README.md` — read before changing the session host, second-writer handling or anything that shares a session with PhpStorm.
- How a failing shell command reaches the hooks: failing Bash is `PostToolUseFailure`, `PostToolUse` has no failure key (2026-12-10): `spikes/fb36-probe/README.md` — read before changing the tool-error flinch (`toolErrorAt`) or mapping `PostToolUse` payloads.
- Command and skill list for the composer: SDK `supportedCommands()`, `init`, `commands_changed`; Swttch exposes none; a no-turn listing process as fallback (2026-12-09): `spikes/fb24-probe/README.md` — read before building FB-24 composer autocomplete.
- Hub memory per host and the meadow's share (Chrome tab, `--app`, Safari, a WKWebView shell), measured with `footprint`; the WKWebView shell PoC (2026-12-10): `spikes/fb44-probe/README.md` — read before changing the meadow's atlases or wrapping the client in a native window.
- Model and effort lists for the launch form: `supportedModels()`, `getSettings().applied` for the default, SDK `effort` option / `--effort` (2026-12-14): `spikes/fb68-probe/README.md` — read before changing the launch form's pickers or passing model/effort to a session.
- Uploads (FB-62): `Read` outside the cwd prompts in `default`/`acceptEdits`, `additionalDirectories` and live `applyFlagSettings` remove it, image blocks and the hub-origin hash, a 100 MB streamed upload (2026-12-14): `spikes/fb62-probe/README.md` — read before building FB-62 (uploads, host `additionalDirectories`, inline images).
- Switching model and effort on a running session: SDK `setModel` and `applyFlagSettings({effortLevel})` work mid-turn, model persists on resume but effort does not, Swttch lists `set_model` (untested) and no effort action, what the transcript records (2026-12-15): `spikes/fb72-probe/README.md` — read before building FB-72 (model and effort pickers in the chat).
- Usage limits without a model turn (FB-49 P8.0): SDK `usage_EXPERIMENTAL…({skipBehaviors: true})` + `accountInfo()` in a no-turn run (no tokens, ~0.3 s), answer shape and units, `rate_limit_event` units (fractions, epoch seconds) (2026-12-17): `spikes/p8-probe/README.md` — read before changing the usage indicator, its Claude source or the host `rate_limit` frame.
- Context-window fill from the SDK's `getContextUsage()`: no turn, 3–11 ms with `detail: "summary"` idle and mid-turn, `maxTokens` is the auto-compact window and settles only with the first turn, transcript `usage` matches it without output tokens (2026-12-18): `spikes/p11-probe/README.md` — read before changing the context ring or the host's `context` frame.
- Two hubs through a real `tailscale serve`: pairing, link, offline and return, the address turned on and off, discovery (2026-12-22): `spikes/fb83-probe/README.md` — read before changing the link between hubs, pairing or `remote.enable`.

E02 Steer & launch technical design (AD-37…AD-49): `_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md` — read before building any E02 story.
E03 Attention & approvals technical design (AD-50…AD-60): `_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md` — read before building any E03 story.
E04 Subagent watchdog technical design (AD-61…AD-70): `_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md` — read before building any E04 story.
E06 Remote interfaces & mobile app technical design (AD-71…AD-81): `_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md` — read before building any E06 story or touching remote access.
E05 Meadow view technical design (AD-82…AD-98): `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md` — read before building any E05 story or touching the meadow.
FB-49 Provider plugins technical design (AD-99…AD-118), user questions answered 2026-12-15: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md` — read before building any FB-49 story, writing a provider plugin or moving Claude code out of the core.
FB-49 P4b design (2026-12-16): `_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/design-fb-49-p4b-sessions-upsert.md` — read before moving Claude's sessions onto `session.upsert` or `hosts`/census into `provider_state` (stories P4b-1…P4b-3, after P5 and P6).
FB-10 menu-bar status design (2026-12-16, not built): `_bmad-output/initiative-agent-hub-mvp/design-fb-10-menu-bar-status.md` — read before building a menu-bar icon or any native macOS surface.
FB-83 several cores design (2026-12-19, accepted, questions answered; AD-119…AD-125): `_bmad-output/initiative-agent-hub-mvp/design-fb-83-several-cores.md` — read before connecting another machine's core, changing project ownership or path handling, or wiring attention and subagent events of non-Claude plugins.
FB-83 first stage plan (2026-12-22): `_bmad-output/initiative-agent-hub-mvp/plan-fb-83-stage-1.md` — read before changing the link to another hub, pairing between hubs, the `core` role or projects of another machine.
FB-83 R5 with FB-104 plan (2026-12-22, approved): `_bmad-output/initiative-agent-hub-mvp/plan-fb-83-r5-fb-104.md` — read before changing commands to another hub, `commandId` handling, device rights or adding a project of another computer.
FB-83 R6 to R8 plan (2026-12-22, not built): `_bmad-output/initiative-agent-hub-mvp/plan-fb-83-r6-r8.md` — read before carrying files, uploads or artifacts of another computer, changing what the `core` role may read, or adding the doctor's rows per computer.
FB-106 plan (2026-12-22, not built): `_bmad-output/initiative-agent-hub-mvp/plan-fb-106-own-interface.md` — read before changing the description of API routes, how the core serves an interface (`/`, `/own/`, the service worker), the client library or the interface example and guide.
FB-94 plan (2026-12-22, not built): `_bmad-output/initiative-agent-hub-mvp/plan-fb-94-claude-as-plugin.md` — read before moving Claude's history, requests, watchdog, options or session host out of the core, touching `claude-seam.ts` or adding to provider protocol v2.
FB-95 plan (2026-12-21, built): `_bmad-output/initiative-agent-hub-mvp/plan-fb-95-sign-in-and-trust.md` and its probes `spikes/fb95-probe/README.md` — read before changing session alerts, the account check, folder trust or what runs in a project's folder before a launch.
FB-96/97 plan (2026-12-21, built): `_bmad-output/initiative-agent-hub-mvp/plan-fb-96-97-project-path-and-folder-browser.md` — read before changing project registration or the folder listing.
FB-64/98 plan (2026-12-21, built; the Mac runs from a release): `_bmad-output/initiative-agent-hub-mvp/plan-fb-64-98-install-and-update.md` and its research `_bmad-output/research-fb64-fb98-install-update/research-fb64-fb98-install-update.md` — read before changing installers, bundles, releases, updates or how the hub follows Claude Code's versions; probes `spikes/fb98-probe/README.md`.
FB-105 releases without the Agent SDK (2026-12-22, plan, not built): `_bmad-output/initiative-agent-hub-mvp/plan-fb-105-sdk-from-npm.md` — read before changing what a release archive carries, the Agent SDK's version, or how installers and updates fetch it.
FB-11 author → reviewer design (2026-12-16, closed by the user, not built): `_bmad-output/initiative-agent-hub-mvp/design-fb-11-author-reviewer.md` — read before building diff-only reviews between sessions.
- Hook failure behaviour, background launch and messaging (2026-12-01): `spikes/launch-probe/README.md` — read before touching hooks, launching or messaging agents.
