# FB-110: switch the permission mode from the chat (plan, 2026-12-23)

The request and today's state: `docs/backlog.md`, FB-110. The pattern to follow everywhere is FB-72 (`sessions.setModel`): `git log --grep FB-72`, `spikes/fb72-probe/README.md`.

## Facts checked

- SDK 0.3.333: `Query.setPermissionMode(mode)` resolves with `{mode}`, the mode really in effect (it may differ from the one asked for; `undefined` = not told), and rejects when refused. The status and `init` stream messages carry `permissionMode`, so a change made by the agent itself (leaving plan mode) is seen.
- Session host: the frame `set_permission_mode` exists (`host.ts`), its ack carries no mode; the `welcome` state frame already carries `permissionMode`.
- Swttch 0.39.5 (`backend.mjs`, `session-control-route.ts`, read 2026-12-23): `POST /internal/session-control {sessionId, action: "set_permission_mode", mode}`, `mode` = the CLI's name (`default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`); 400 unknown mode, 404 no process, 409 stdin closed, else `{ok: true}`. It writes the same control request the SDK does. `capabilities` lists the action, `activity` answers `inputMode`. Read in the source, not tried on a live session (only the user's own were live).
- Hook payloads carry `permission_mode`; `hook-ingress/meta.ts` already lets it through. A Shift+Tab in the terminal shows with the next hook.

## Design

1. **Contract (additive only).** `Session.permissionMode: string | null` optional (open string: Claude also knows `dontAsk`); null or absent = not known. `SteerCapabilities.permissionMode?: boolean` and `permissionModeReason?: string | null` (codes as `settingsReason`, plus `plugin_no_set_permission_mode`). Command `sessions.setPermissionMode {sessionId, mode: PermissionMode}`; accepted result `{permissionMode, session}`; refusals as `sessions.setModel`. Provider API v2: op `session.setPermissionMode {sessionId, mode: string, commandId}` → `{mode, delivery?}`, a capability of its own beside `models.switchRunning`, and the mode in the session batch the way `model` is carried.
2. **Where the mode comes from.** Hub session: the host (launch spec, ack, stream messages; an unset launch mode is reported from `init`). Others: the last main-agent hook that carries `permission_mode` (a subagent's hook never sets it). The newer of the two wins; a session that ended keeps its last mode for display.
3. **Host.** The ack's detail carries the applied mode; every change seen in the stream is reported in the `settings` frame (additive field). Host version raised; a host older than this version takes the frame but tells no mode: it can be switched, the mode asked for is shown.
4. **Refusals.** Terminal and background sessions: `terminal_session`, `background_session`. PhpStorm: only when the last `capabilities` lists the action, else `plugin_no_set_permission_mode`. `bypassPermissions` is refused with `bad_request` unless the hub launched this session in that mode; through Swttch always. A watch-only plugin: `watch_only`.
5. **Another computer.** `provider-remote-core` forwards the command like `sessions.setModel`; an older hub there sends no `steer.permissionMode`, so the chip is read-only. Same device rights as `sessions.setModel`.
6. **Chat.** A chip beside the model chip, desktop and `/m/` (a bottom sheet on the phone). Choices, labels and help come from the launch form's option descriptor `permissions` of the session's plugin; no second list. A live session switches at once and shows the applied mode; a resting one hands its choice to the next continue (`options.permissions`) and says so; where it cannot be changed the chip is read-only with the reason. Unknown mode: the chip says "Режим невідомий", never a guess. Without the capability no chip. `bypassPermissions` appears as the current value only, with its own label. The row must not wrap or push the send button at 360 px and at the narrowest side panel.
7. **Setting-change item.** A switch made in the hub is a pill like a model switch ("Режим дозволів: Питати → Лише план"), kept over a core restart. No item for a change the hub only observed.
8. A request already waiting stays open when the mode changes; the user answers it.

## Tests

Contract; host (ack mode, a mode other than the asked one, stream change, refused, bypass); route by holder and refusal reasons; Swttch body and 400/404/409; hook-observed mode, subagent's hook ignored; remote forward and an older hub; chip in all states on desktop and phone; pill; e2e with one real hub session: launch in `default`, switch to `plan`, the session says `plan`, the host keeps it over a core restart (no model turn for the switch).

`docs/interface/reference.md` is regenerated (`npm run contract:check`), `contract:routes` covers the new command, `docs/providers.md` names the op.
