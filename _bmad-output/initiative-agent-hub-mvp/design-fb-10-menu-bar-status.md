---
title: 'FB-10 design: menu-bar status icon'
status: not built, 2026-12-19 (docs/decisions.md)
created: '2026-12-16'
backlog: 'docs/backlog.md FB-10 (idea from pixel-office, after the MVP)'
binds: 'spine AD-1, AD-6, AD-11, AD-12, AD-13, AD-18, AD-23; E01 AD-29; FB-49 AD-100; FB-44 decision (2026-12-10)'
---

# FB-10 design: a macOS menu-bar status icon for the hub

## 1. Goal and scope

The user works mostly in PhpStorm and other windows, with the hub in a Chrome tab or the installed Chrome app. They need to see, without switching windows, whether an agent is waiting for them. Clicking should take them straight to it. The menu-bar icon is a glance-and-jump surface. It shows no conversation, accepts no approvals and sends no messages: approving stays in the hub's own UI, which already has the full card and the context to judge it (spine "Only a human approves").

Out of scope: one desk per agent, as pixel-office draws it (the meadow already does this and it does not scale to hundreds of sessions, FB-14), a window of its own, approvals from the menu, Windows or Linux trays.

## 2. What it shows

**Icon (template image, adapts to light and dark menu bars):**

| State | Icon | Title text beside it |
|---|---|---|
| Core unreachable | slime outline, crossed | none |
| Nothing needs the user | plain slime outline | none (uncluttered, user rule) |
| N open attention requests (permission or question) | filled slime | `N` |
| A subagent is flagged stuck (watchdog) and nothing is waiting | slime with the flag glyph used in the sidebar | none |

The icon reacts only to attention and stuck flags. Working and idle counts change all the time, and showing them in the menu bar would make the icon noise rather than a signal.

**Menu (on click), top to bottom, rows with zero items are hidden:**
1. `Чекають на вас · N`, then one row per open request, oldest first, at most 8: project colour dot, project name, session title in full, kind (`дозвіл` / `питання`) and wait time (`4 хв`). If there are more than 8, a last row reads `Ще N…` and opens `/attention`.
2. `Застрягли · N`: one row per flagged subagent (project, session title, subagent type).
3. A summary line: `Працюють N · Очікують N · Сплять N`. These are the roster's own states, so nothing is invented.
4. `Відкрити хаб`, then `Вийти з іконки`.

Every label comes from the snapshot the web client already uses. Nothing is provider-specific, so the FB-49 rule "nothing → hidden" holds by itself. The attention rows exist only for providers with `capabilities.attention`, the stuck rows only for providers with `subagents.watchdog`, and an empty group is hidden. The icon never checks a provider id.

## 3. What a click does

- **A request row** opens `/attention/<id>`. **A stuck or session row** opens `/sessions/<id>` (or `/sessions/<id>/subagents/<agentId>`). These routes exist in `packages/web/src/router.ts`, and the desktop notifications already deep-link with them.
- **Which window opens:** by default `http://127.0.0.1:47800<path>` in the default browser through `NSWorkspace.open`. That opens a tab, which may not be the window the user keeps the hub in. If the user runs the hub as an installed Chrome app, it would be better to open the path inside that app's window. Chrome can do this for installed apps that capture links, but whether that works for a loopback origin on this Chrome version has not been checked. Spike S0 checks it; if it fails, the browser fallback stays (question U2).
- **Icon click with nothing waiting** opens the menu as usual. There is no single-click shortcut, because the platform convention is that a click opens the menu.

## 4. How it gets data

**Candidate channels:**

| Channel | Auth | Live? | Content it can see | Verdict |
|---|---|---|---|---|
| A. API v1 on `127.0.0.1:47800` as a **paired device** (snapshot plus `/api/v1/events` WebSocket) | AD-12 device key; loopback gets no exemption | yes, push | the full snapshot (metadata only; content is fetched per session and never by the icon) | **recommended** |
| B. A new admin-socket route `GET /admin/v1/glance` on `~/.agent-hub/admin.sock` | file mode 0600 (any process of this user) | poll (5 s) | counts plus ids, and project or session names if added | fallback only |
| C. Reading `~/.claude` or installing its own hooks, as the open-source Claude menu-bar apps do | none | yes | transcripts on disk | **rejected**: a second hook block breaks AD-5's single owner; it bypasses the hub's attention model (the plugin route, the watchdog, hub-hosted sessions, other providers); it reads sensitive files outside the hub |

**Why A:**
- AD-11 says every interface is a client of the one API, and AD-12 makes no exception for loopback.
- The device appears in Settings → devices under the name `Іконка в меню` and can be revoked there like a phone.
- The event stream gives instant updates at no CPU cost while idle. Polling would wake the process every few seconds.

**Bootstrap:** the install command pairs the icon itself, with no code to type. It runs on the Mac in the user's TTY:
1. It calls `POST /admin/v1/pairing-codes` (AD-29).
2. It starts the app with the code once (passed on stdin, never on the command line).
3. The app creates its key and redeems the code on the pairing route with its public key.

**The key:** a P-256 signing key in the login Keychain, created with CryptoKit (`P256.Signing.PrivateKey`, or a Secure Enclave key when available) and access-limited to the app. The nonce signature goes out as raw `r‖s` (CryptoKit `rawRepresentation`), which is the same format WebCrypto produces; S0 confirms it against the core's verifier. The 12 h bearer token is refreshed by signing a new nonce, and stays in memory only.

**Data scope:** the app reads `GET /api/v1/snapshot` once and then applies the events it needs (sessions, subagents, attention, `resync`). It never subscribes to conversation items. It logs nothing but connection state.

**Note on B:** the admin socket already lets any process of this user mint a pairing code. A glance route therefore adds no new power, but it would be a second protocol to maintain, and it would expose names to every local process without a revocable identity. It stays in reserve only if the Swift path fails in S0.

## 5. Candidate implementations

Memory figures are `phys_footprint` on this Mac where measured (FB-44 probe); the others are estimates to be confirmed in S0.

| Option | Memory | CPU at idle | Build effort | Maintenance | Notes |
|---|---|---|---|---|---|
| **1. Native Swift `NSStatusItem` app**, AppKit only, built with the preinstalled `swiftc` like `spikes/fb44-probe/webview-shell` (no Xcode, no Rust) | ~15–25 MB est. (the FB-44 shell's own app process was 29 MB **with** a WKWebView host) | ~0 (event-driven `URLSessionWebSocketTask`) | ~400–600 lines Swift; 2 stories | new language in the repo (AD-23 is TS-only, so it needs an amendment); macOS API churn is low for `NSStatusItem` | recommended |
| 2. SwiftBar (MIT, maintained, 2.1.x) plus a shell plugin calling route B | SwiftBar's own process, not measured (est. 30–60 MB) plus a `curl` every poll | a small spike every 5 s | 1 small story (route + script) | a third-party app to install (Homebrew cask); runs locally, no relay | fastest; but no revocable identity, a poll, names exposed on the socket, and a dependency the user must install |
| 3. The FB-44 WKWebView shell with a status item fed by the page | 94–111 MB (measured) while running | the page's | 2 stories plus a notification bridge | the user decided on 2026-12-10 to stay on Chrome with no own shells | rejected while that decision stands |
| 4. Tauri 2 tray | ~111 MB+ (WKWebView) | the page's | Rust toolchain, signing, updater | heavy | rejected (FB-44 R4) |
| 5. Node tray (`systray`-style npm packages spawning a prebuilt helper binary) | Node ~40 MB plus the helper | low | 1–2 stories | prebuilt third-party binaries, mostly unmaintained | rejected |
| 6. Existing open-source Claude menu-bar apps (Claude Status Bar, Waiting, ClaudeDot, Pulse and others) | small | low | 0 | — | rejected as channel C; ideas only (yellow dot for waiting, jump on click) |

## 6. Install, autostart and removal

- **Build:** `packages/menubar/` holds `*.swift` and `build.sh`. `swiftc` produces `AgentHubMenu.app` under `~/.agent-hub/menubar/`, ad-hoc signed (`codesign -s -`). It is built locally, so no Developer ID or notarisation is needed. If `swiftc` is missing, the command says how to install the Command Line Tools and stops.
- **Autostart:** a per-user LaunchAgent `com.agent-hub.menubar.plist` (`RunAtLoad`, `KeepAlive` on crash only, `ProcessType Interactive`), next to the core's (AD-1). The app sets `LSUIElement` (no Dock icon). The core does not depend on it, and it does not depend on the core: it shows "unreachable" and reconnects with backoff (1 s up to 30 s; it also reconnects at once on wake).
- **CLI:** `agent-hub menubar install | uninstall | status`. `uninstall` unloads the agent, revokes the device over the admin socket and deletes the Keychain item. `agent-hub doctor` gains one check: the device is paired and the agent loaded, shown only when it is installed.
- **Single instance:** a lock file in `~/.agent-hub/menubar/`; a second copy exits.

## 7. Recommendation

Build option 1: a native Swift status item that is a normal paired device on API v1, autostarted by its own LaunchAgent. It is the lightest live option (an estimated 15–25 MB, about zero CPU at idle), it adds no new protocol or trust path, and it can be revoked. It reuses a toolchain this Mac already proved in FB-44, and it gets data from generic snapshot fields only, so other providers appear in it without changes. Amend AD-23 with one exception: "a native macOS client may be written in Swift if it only uses API v1."

## 8. Story split

| # | Story | Size | Gate |
|---|---|---|---|
| S0 | Spike (≈30 min). CryptoKit nonce signature accepted by the core's verifier. Self-pair through the admin socket. Snapshot plus events over `URLSessionWebSocketTask`. `footprint` of a bare status-item app. Can a path be opened inside the installed Chrome app's window? | `spikes/fb10-probe/` | README with numbers |
| S1 | `packages/menubar` Swift app: Keychain key, pairing redeem, token refresh, snapshot plus events with `epoch`/`seq` resync, icon states, menu groups with hidden empties, deep links, Ukrainian strings | ~500 lines Swift | unit tests on the pure state reducer (Swift `XCTest` is unavailable without Xcode, so the reducer is a plain function checked by a small `swiftc` test runner); manual check |
| S2 | CLI `agent-hub menubar install/uninstall/status`, LaunchAgent plist, revoke on uninstall, doctor check, `docs/environment.md` section, AD-23 amendment in `docs/decisions.md` | ~250 lines TS | CLI unit tests; manual install/uninstall on this Mac |

Two build stories after a short spike: about 1.5 to 2.5 h at the measured story pace.

## Questions only the user can answer

1. **U1: Is it worth one new language (Swift) in the repo for a ~20 MB icon, or would you rather install SwiftBar and accept a 5 s poll and a weaker identity?** Recommendation: Swift (option 1). It is lighter, live and revocable, and SwiftBar would add an app you would have to install and keep updated.
2. **U2: Where should a click land: a tab in your default browser, or the installed Chrome app's window (if S0 shows it can be targeted)?** Recommendation: the Chrome app's window when the hub is installed as one, else the default browser.
3. **U3: Should the icon also show a number for "working" sessions, or only for what needs you (requests waiting and stuck subagents)?** Recommendation: only what needs you; the working count goes in the menu's summary line.
