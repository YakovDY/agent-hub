---
title: 'technical research: a lighter client than Chrome for the agent-hub UI'
type: 'technical'
topic: 'Lighter client than Chrome for the agent-hub UI (Mac, Windows, Android)'
decision: 'Which client shape to build for FB-44 (trim the PWA, a lighter host, Tauri 2, native, other) and how much work'
source: 'native run (3 researchers + 1 follow-up) and a measurement spike on this Mac (spikes/fb44-probe)'
status: complete
preset: 'standard'
validation: 'normal'
created: '2026-12-10'
updated: '2026-12-10'
claims_verified: 6
claims_unverified: 10
claims_disputed: 1
---

# Technical research: a lighter client than Chrome for the agent-hub UI

**Decision this research serves:** FB-44. One Chrome window with the hub takes 400 MB to over 1 GB. Should the hub get its own lighter client on Mac, Windows and Android, which kind, and how much work is it?

## Executive summary

**Fix the meadow first, then change the Mac host if the user still wants less. Do not build a new client.**

1. **The meadow, not Chrome, is the largest cost.** Measured on this Mac, a meadow with 4 project colours adds about 200 to 270 MB in Chrome and about 350 MB in Safari or a bare WKWebView. With 12 colours it adds 480 MB in Chrome and 750 MB in WKWebView [1]. That is 3 to 10 times FB-32's estimate of 34 MB of atlases in the page plus 34 MB on the GPU. Every host carries this cost, and WebKit carries more of it than Chrome, so changing the host cannot fix it. Only a change to the meadow can.
2. **Without the meadow, the host matters, but less.** The hub's UI takes 247 MB in a Chrome tab, 163 MB in a Chrome `--app` window, 199 MB in Safari and 111 MB in a bare WKWebView window, which is what Tauri 2 uses on macOS [1]. Public benchmarks agree that Safari runs far lighter than Chrome on macOS [2].
3. **Wrappers lose push, and native clients cost a rewrite.** Web Push does not work in an app that embeds WKWebView [6]. Android System WebView is reported to lack the Push API [8]. Every Tauri and Capacitor push plugin found goes through FCM or APNs [9][10]. A native client per platform means re-implementing the conversation, approvals, launch, settings and the meadow; no toolkit offers a desktop key store equivalent to WebCrypto ready to use [17].

**Recommendation:**
- **Phase 1, about 4 stories:** put the meadow on a memory diet with a per-device switch and a measured budget. All three platforms benefit, and nothing new is installed.
- **Phase 2, optional, about 2 stories:** a hub-owned macOS shell around WKWebView, productised from this probe. On Windows, use Edge's installed app. On Android, keep the Chrome-installed PWA at `/m/`.
- Tauri 2, Electron and native clients are not recommended now.

**Biggest caveat:** the paired hub UI with a real roster and conversations was not measured. This agent was not allowed to create a pairing code, so the UI figures are lower bounds. Windows and Android were not measured at all.

## D1. Where the memory goes (measured on this Mac)

Method, scripts and raw data are in `spikes/fb44-probe/README.md` [1]:
- **Metric:** the sum of `phys_footprint` over every process the client started, which is Activity Monitor's Memory column.
- **Setup:** Chrome 158 with a fresh profile; Safari 27.2; a 1600x1000 window at DPR 2.
- **Hub UI rows:** the running hub in an unpaired browser. That is the real eager bundle with no roster.
- **Meadow rows:** the real `MeadowEngine` and PixiJS renderer over the bench's synthetic roster, with the core's CSP.

| Page (MB) | Chrome tab | Chrome `--app` | Safari | WKWebView shell |
|---|---:|---:|---:|---:|
| Hub UI, desktop `/` | 247 | 163 | 199 | 111 |
| Hub UI, phone `/m/` | 245 | — | — | 94 |
| Meadow, 4 colours | 515 | 365 (347 at DPR 1) | 544 | 474 |
| Meadow, 12 colours | 714 | 640 | — | 861 |

- **Chrome's fixed cost:** about 67 MB for the browser process, plus the GPU, network and storage services and a renderer per site [7]. A blank page already costs about 266 MB in a fresh profile [1].
- **Chrome:** the meadow lands in the GPU process. It is 253 MB at 4 colours and 476 MB at 12, against 53 MB for the hub UI alone [1]. Chromium's docs say that on macOS ARM64 the GPU process footprint fully accounts for graphics buffers [3]. A texture shared between the renderer and the GPU process can be counted in both [4].
- **WebKit:** the meadow lands in the WebContent process, at 352 MB for 4 colours [1]. The baked atlas canvases keep CPU-side backing stores there.
- **Chrome tab with a 4-colour meadow:** about 500 MB, which matches the low end of the user's report. A real profile's extensions and a long conversation explain the rest (an inference, not measured).
- **DPR is not the lever:** DPR 1 saves about 18 MB [1].

**Public figures.** A test from 2026-11 on an M1 with 16 GB summed all processes in Activity Monitor for one heavy tab. Chrome used 1.97 GB, Safari 0.50, Edge 0.61 and Firefox 1.16 [2]. The test used heavy sites, so only the ordering transfers to the hub. No source measured a WebGL canvas with large atlases in Chrome against Safari. This probe is the only such figure.

## D2. Options and what each keeps

The hub's fixed constraints (from the spine and E06):
- the device key is a non-extractable WebCrypto ECDSA P-256 key in IndexedDB, per origin;
- the event socket;
- push is content-free Web Push straight from the core;
- remote access only through the tailnet to the core;
- strict CSP.

### (a) Keep the PWA, trim it

| Lever | Expected effect | Evidence |
|---|---|---|
| Per-device "show meadow" switch, default on, plus unloading the renderer and atlases while the window is hidden | Up to −200 to −750 MB while off or hidden | [1]: the meadow rows minus the UI rows |
| Atlas diet: drop the canvas copy after GPU upload, bake extra variants on demand, pack rows tighter (FB-32's options), and bake only colours in view | Most of the meadow's 200 to 480 MB in Chrome. The WebKit case (CPU backing stores) gains most from dropping the canvas copies | [1]; FB-32; not yet measured |
| Canvas 2D instead of WebGL | Unknown. It removes the GPU-side copy but keeps the CPU-side atlases. No source measured it | none found |
| Smaller bundles, fewer re-renders | Small. The UI with no meadow is already 111 to 247 MB, most of it the engine's fixed cost | [1] (blank page 76 to 266 MB) |

- **Auth, push and tunnel:** unchanged.
- **Platforms:** all three at once.
- **Risk:** the meadow's look must stay identical, so visual goldens are needed. They already exist (`meadow:golden`).

### (b) A lighter host per platform, with no code

- **Mac, Safari or Safari "Add to Dock":** 199 MB against 247 MB for a Chrome tab on the hub UI [1]. With the meadow Safari is no better (544 MB) [1]. Safari supports Web Push on macOS 13 and later [5]. A 2024 WebKit bug reports that the badge does not update when a Dock web app is closed [11] (not re-checked). A Dock app is a new origin store, so it pairs as a new device.
- **Mac, Chrome `--app` window:** 163 MB against 247 MB for a tab [1]. It is the same Chrome, so push and auth are unchanged.
- **Windows, Edge installed app or efficiency mode:**
  - Microsoft documents sleeping tabs and efficiency mode [12].
  - Independent evidence that Edge uses less RAM than Chrome is thin. A 2026 macOS test favours Edge (0.61 against 1.97 GB for one heavy tab) [2].
  - It keeps Web Push and WebCrypto. Not measured on the user's PC.
- **Android, Chrome-installed PWA (WebAPK):**
  - A WebAPK is a thin shell; Chrome renders it and holds its logic [13], so it costs no more than a Chrome tab.
  - `/m/` has no meadow, which is the right layout here.
  - Push already works through FCM, content-free, per E06.
  - A Chromium maintainer says WebAPKs cannot be generated for origins not reachable from the internet [14]. One user reports the opposite for a LAN origin [14], so the result is disputed. Fallback: a home-screen shortcut, which works the same.

### (c) Tauri 2, wrapping the same client

- **Versions:** current core 2.13.0 (2026-11-28) [15]. Android is supported and active (2.12 raised the Gradle and Kotlin baseline [16]). The team's own statement is that mobile is usable but not at feature parity with desktop [16].
- **Memory:** on macOS Tauri is WKWebView, so it costs about the 111 MB of this probe's shell [1]. On Windows it is WebView2, which runs Edge's process model with its own browser, GPU and renderer processes per user-data folder [18]. Reports put it close to Electron [19] (low confidence, old). On Android it is System WebView in the app's own process.
- **Remote URL:** loading the hub's URL works. Tauri IPC is off for remote origins unless a capability lists them under `remote.urls` [20]. The hub needs no IPC except for notifications.
- **Auth:** each webview has its own origin store, so each app pairs as a new device. WebCrypto and IndexedDB are standard in WKWebView, WebView2 and Android WebView (not separately verified here).
- **Push breaks:**
  - WKWebView: Web Push does not work in apps that embed it [6].
  - WebView2: no documentation; one unresolved thread [21].
  - Android WebView: no Push API [8].
  - The Tauri push plugins found all use FCM or APNs [9]. A UnifiedPush route with a self-hosted ntfy distributor exists on Android [22] but needs custom Kotlin glue. Whether it reaches a tailnet-only ntfy server is unverified.
- **Effort and risk:** a Rust toolchain, per-OS signing (Apple Developer ID at 99 USD a year for notarized distribution [23]), an updater, and an Android build pipeline. All of this buys only the Mac saving that a 40-line Swift shell already gives.

### (d) Electron or NW.js, for comparison

Electron 45.3.3 is current (2026-11-14) [24]. It bundles its own Chromium, so it carries Chrome's fixed cost or more. Blog comparisons put it above Tauri on macOS (about 409 against 172 MB for 6 windows [25]; 128 against 109 MB idle [26]; low confidence). Rejected.

### (e) A native or cross-platform thin client

- **Toolkits:**
  - Flutter 3.50 (2026-11) [27].
  - Compose Multiplatform 1.12.2. Its desktop target runs on the JVM, and its new desktop APIs are experimental [28].
  - A Compose Desktop hello-world is about 108 MB on macOS [29] (old, low confidence).
  - No reliable public figure exists for Flutter desktop's idle RAM [30].
- **What would need re-implementing:**
  - conversation Markdown. `flutter_markdown` is discontinued; `flutter_markdown_plus` replaces it [31];
  - the Actions groups, attention and approvals, launch, history, settings, pairing, phone and desktop layouts, Ukrainian strings, and the meadow (about 480 rows of hand-ported art);
  - the device key in each platform's key store. Flutter plugins cover Android and iOS only [17]. Desktop needs custom code for Keychain or Secure Enclave and CNG.
- **Push without a third party:**
  - Android can use UnifiedPush with self-hosted ntfy [22], or FCM as today.
  - Windows WNS needs package identity for background delivery [32].
  - macOS APNs needs the Apple Developer Program [23].
  - A tray or menubar app holding the socket avoids all three, but Android Doze restricts background sockets [33].
- **Effort:** a parallel client of the whole UI, roughly 25 to 40 stories (see Estimate). Rejected for now.

### (f) Other options

- **Wails v3:** beta since 2026-08-02. Android support is experimental [34], and on Mac and Windows it uses the same system webviews as Tauri.
- **Capacitor (Android):** its push plugin is FCM-based [10].
- **Trusted Web Activity:** it needs Digital Asset Links verification [13][35], which is doubtful for a tailnet-only origin.

None of these beats (b) plus (a).

## Cross-dimension insights

- **The host and the meadow pull in opposite directions.** WebKit is lighter than Chrome for DOM UI, but heavier for the meadow's canvas atlases (474 against 365 MB at 4 colours) [1]. A WKWebView or Tauri client without a meadow fix would surprise the user. With the fix, it saves a further 50 to 135 MB on the Mac.
- **Every wrapper trades away Web Push, and only the Mac can afford that.** The Mac runs the core itself, so a native notification bridge in a shell is enough there. The phone needs push with the app closed, and only the browser-installed PWA keeps it without a new relay.
- **Android is already on the lightest viable path.** `/m/` loads no meadow, and a WebAPK runs inside Chrome [13].

## Contrary evidence

The red-team pass was off. The strongest counter-point found is that public benchmarks put Edge, not Safari, lowest at 25 to 50 tabs [2]. Edge is therefore a credible Windows answer that this run could not measure.

## Recommendations

| # | Recommendation | Feeds | Confidence |
|---|---|---|---|
| R1 | **Phase 1: meadow memory diet with a budget.** (1) A per-device meadow switch plus unloading the renderer and atlases while the document is hidden. (2) Release the atlas canvas copy after GPU upload and bake extra variants on demand (FB-32). (3) Bake only colours present, and pack rows. (4) A memory gate: this probe as `npm run memory`, failing above a budget (e.g. meadow ≤ 100 MB over the UI at 4 colours in Chrome) | FB-32, FB-44 backlog; E05 AD-85 and AD-95 amendments | High on the problem ([1], measured); the size of the saving is unmeasured |
| R2 | **Use the lightest host already available, with no build:** Mac, Safari Dock app or a Chrome `--app` window; Windows, Edge installed app; Android, Chrome-installed PWA at `/m/` | User guidance in the FB-44 decision | Medium. Mac measured [1]; Windows and Android not |
| R3 | **Phase 2, optional: a hub-owned macOS shell** (`webview-shell/` productised: window state, single instance, external links to the default browser, Dock badge and notifications through a `WKScriptMessageHandler` → `UNUserNotificationCenter` bridge, and an `agent-hub app` command). Decide after R1 is measured | New story under FB-44 | Medium. The 111 MB is measured; the notification bridge is unverified |
| R4 | **Do not adopt Tauri 2, Electron or a native client now.** Revisit Tauri only if one codebase must also produce a Windows tray app with native notifications | Decisions log | Medium ([6][8][9][18][19]) |

### Estimate (story-sized units)

The project's measured story durations are 30 to 60 minutes from first commit to merge (`feedback-estimates`). These are the smallest scopes that meet FB-44:

| Scope | Stories | Time |
|---|---:|---|
| R1 Phase 1 (switch and unload on hide; atlas diet in 2 stories; memory gate) | 4 | about 2.5 to 4 h |
| R2 guidance (no code; the user tries Safari, Edge and the `/m/` PWA) | 0 | — |
| R3 Phase 2 macOS shell | 2 | about 1 to 2 h, plus 1 short spike on the notification bridge |
| *Not recommended, for comparison:* Tauri 2 shell for Mac and Windows (toolchain, capabilities, notification plugin, signing, updater) | 4 to 6 | 3 to 6 h, plus Rust install and the Apple and Windows signing setup |
| *Not recommended:* Tauri 2 Android with UnifiedPush glue | 4 to 6 more | 3 to 6 h, plus the Android SDK and NDK |
| *Not recommended:* native or Flutter client re-implementing the UI | 25 to 40 | 15 to 40 h, plus every later UI feature built twice |

### What to demonstrate to the user

1. Open Activity Monitor next to three windows on the hub: a Chrome tab, a Chrome `--app` window, and the probe's `HubShell.app` (pair it once with `agent-hub pair`). Compare the Memory column, using the table in D1.
2. Show the meadow's share: the same host with the meadow page on and off (`node --conditions=development spikes/fb44-probe/serve-meadow.ts`, then `?n=4` and `?n=30`).
3. Ask the user to choose: R1 now (recommended), R3 after R1, or stop at R2 guidance.

## Open questions

1. **The paired hub with a real roster and a long conversation: how much does the UI add?** Run `spikes/fb44-probe/measure.py` against a paired test browser. The user runs `agent-hub pair`, or approves the agent doing it.
2. **Windows: Edge installed app against Chrome for the hub.** Measure in Task Manager on the user's PC. Not reachable from this Mac.
3. **Android: does a WebAPK install from the tailnet origin, or only a shortcut [14]?** Check on the user's phone. Either way push and the app behave the same.
4. **WKWebView shell: do `Notification` and `PushManager` exist?** A 15-minute check inside the shell. If they are missing, the native bridge in R3 is needed.
5. **How much does each R1 lever save?** Measure every lever with the probe before and after (that is the gate R1 adds).

## Source appendix

| # | Claim / finding it supports | Publisher | Pub date | Accessed | Confidence |
|---|---|---|---|---|---|
| [1] | Per-host memory of the hub UI and the meadow on this Mac; GPU vs WebContent split | [agent-hub spike fb44-probe](../../spikes/fb44-probe/README.md) | 2026-12-10 | 2026-12-10 | high (measured; UI unpaired) |
| [2] | Browser RAM on M1/macOS 26.6.2: Chrome 1.97 GB, Safari 0.50, Edge 0.61, Firefox 1.16 for one heavy tab, and the 10 to 50 tab totals | [CleanMyMac blog](https://cleanmymac.com/blog/firefox-vs-chrome-ram-usage) | 2026-11-24 | 2026-12-10 | medium (vendor blog; ordering matches [1]) |
| [3] | macOS ARM64 GPU process footprint fully accounts for graphics buffers | [Chromium docs, graphics_metrics.md](https://chromium.googlesource.com/chromium/src.git/+/HEAD/docs/memory/graphics_metrics.md) | undated | 2026-12-10 | medium |
| [4] | Shared textures can be counted in both renderer and GPU process | [Chromium docs, probe-gpu.md](https://chromium.googlesource.com/chromium/src/+/main/docs/memory-infra/probe-gpu.md) | undated | 2026-12-10 | medium |
| [5] | Safari Web Push on macOS 13+, service worker required, Declarative Web Push | [Apple Developer docs](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers) | 2022–2025 | 2026-12-10 | high |
| [6] | Web Push does not work in apps that embed WKWebView | [Apple Developer Forums (DTS)](https://developer.apple.com/forums/thread/760767) | 2024 | 2026-12-10 | medium |
| [7] | Chrome multi-process model: browser, GPU, network, storage, renderer per site | [Chrome for Developers](https://developer.chrome.com/blog/inside-browser-part1) | undated | 2026-12-10 | high |
| [8] | Android System WebView lacks the Push API; service workers separate | [Pushpad](https://pushpad.xyz/blog/can-i-use-the-web-push-api-with-hybrid-mobile-apps) | ~2017 | 2026-12-10 | low (old) |
| [9] | Tauri push plugins use FCM/APNs; no UnifiedPush plugin found | [tauri-plugin-notifications (GitHub)](https://github.com/Choochmeque/tauri-plugin-notifications) | 2026 | 2026-12-10 | medium |
| [10] | Capacitor push plugin is FCM-based | [Capacitor docs](https://capacitorjs.com/docs/v8/apis/push-notifications) | 2026 | 2026-12-10 | medium |
| [11] | Dock web app badge not updated when closed (Safari 17.5) | [WebKit Bugzilla 275797](https://bugs.webkit.org/show_bug.cgi?id=275797) | 2024 | 2026-12-10 | low (not re-checked) |
| [12] | Edge sleeping tabs and efficiency mode | [Microsoft Support](https://support.microsoft.com/en-us/edge/learn-about-performance-features-in-microsoft-edge) | undated | 2026-12-10 | medium |
| [13] | WebAPK is a thin shell rendered by Chrome; TWA checks Digital Asset Links, falls back to tab | [Chromium docs, android_architecture.md](https://chromium.googlesource.com/chromium/src/+/main/components/webapps/docs/android_architecture.md) | undated | 2026-12-10 | high |
| [14] | WebAPK for non-internet origins: maintainer says no, one user says a LAN origin worked | [chromium-discuss](https://groups.google.com/a/chromium.org/g/chromium-discuss/c/ebh9p7M7P5o) | undated | 2026-12-10 | low (disputed) |
| [15] | Tauri 2.13.0 released 2026-11-28 with Android changes | [tauri-apps releases (GitHub)](https://github.com/tauri-apps/tauri/releases) | 2026-11-28 | 2026-12-10 | medium |
| [16] | Tauri 2.12 Android baseline; mobile usable but not at desktop parity | [Tauri blog 2.12](https://v2.tauri.app/blog/tauri-2.12/) | 2026 | 2026-12-10 | medium |
| [17] | Flutter non-extractable P-256 plugins cover Android/iOS only | [pub.dev attested_secure_keys](https://pub.dev/packages/attested_secure_keys) | 2026 | 2026-12-10 | medium |
| [18] | WebView2 process model: own browser/GPU/renderer per user data folder | [Microsoft Learn](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-model) | 2026-06-12 | 2026-12-10 | high |
| [19] | Tauri on WebView2 uses memory close to Electron | [tauri issue 5889](https://github.com/tauri-apps/tauri/issues/5889) | ~2022 | 2026-12-10 | low |
| [20] | Remote URLs get Tauri IPC only via capability `remote.urls` | [Tauri docs, capabilities](https://v2.tauri.app/security/capabilities/) | undated | 2026-12-10 | high |
| [21] | Web Push works in Edge but not in WebView2 (unresolved thread) | [Microsoft Tech Community](https://techcommunity.microsoft.com/t5/discussions/web-push-working-in-edge-but-not-in-webview2/m-p/1672634) | ~2020 | 2026-12-10 | low |
| [22] | ntfy as a UnifiedPush distributor with a self-hosted server, no Firebase | [UnifiedPush docs](https://unifiedpush.org/users/distributors/ntfy/) | undated | 2026-12-10 | medium |
| [23] | Apple Developer Program 99 USD/yr covers Developer ID and notarization | [Apple Developer ID](https://developer.apple.com/support/developer-id) | undated | 2026-12-10 | medium |
| [24] | Electron 45.3.3 stable | [Electron releases](https://releases.electronjs.org/) | 2026-11-14 | 2026-12-10 | medium |
| [25] | 6 windows: Tauri ~172 MB vs Electron ~409 MB | [DEV (Hopp)](https://dev.to/gethopp/tauri-vs-electron-performance-bundle-size-and-the-real-trade-offs-1el4) | undated | 2026-12-10 | low |
| [26] | Idle: Tauri 109 MB vs Electron 128 MB | [Better Stack](https://betterstack.com/community/guides/scaling-nodejs/tauri-vs-electron-vs-deno-vs-electrobun/) | 2026-07 | 2026-12-10 | low |
| [27] | Flutter 3.50 stable 2026-11-11 | [Flutter docs, what's new](https://docs.flutter.dev/whats-new) | 2026-11 | 2026-12-10 | medium |
| [28] | Compose Multiplatform 1.12.2; desktop additions experimental | [JetBrains Kotlin docs](https://kotlinlang.org/docs/multiplatform/whats-new-compose-112.html) | ~2026-10 | 2026-12-10 | medium |
| [29] | Compose Desktop hello-world ~108 MB on macOS | [compose-multiplatform issue 1632](https://github.com/JetBrains/compose-multiplatform/issues/1632) | older | 2026-12-10 | low |
| [30] | No reliable Flutter desktop idle RAM figure (35–42 MB claimed, no method) | [blog](https://blogdeveloperspot.blogspot.com/2025/12/flutter-desktop-vs-electron-real-world.html) | 2025-12 | 2026-12-10 | low |
| [31] | flutter_markdown discontinued; flutter_markdown_plus replaces it | [pub.dev flutter_markdown_plus](https://pub.dev/documentation/flutter_markdown_plus/latest/) | 2025-11 | 2026-12-10 | medium |
| [32] | WNS for unpackaged apps is limited; background delivery needs package identity | [Microsoft Learn, push quickstart](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/push-quickstart) | undated | 2026-12-10 | medium |
| [33] | Doze restricts background network; FCM recommended for persistent connections | [Android Developers](https://developer.android.com/training/monitoring-device-state/doze-standby) | undated | 2026-12-10 | medium |
| [34] | Wails v3 beta 2026-08-02; Android experimental | [Wails v3 docs](https://v3.wails.io/guides/build/android) | 2026 | 2026-12-10 | medium |
| [35] | TWA needs assetlinks.json; private origins likely fail | [Chrome for Developers, TWA](https://developer.chrome.com/docs/android/trusted-web-activity/android-for-web-devs) | undated | 2026-12-10 | low |

## Staleness map

`recon_kit staleness` computed these re-check dates with windows of version 1 month, capability and ecosystem 6, and performance 12:

| Claim | Class | Re-check |
|---|---|---|
| Tauri 2.13, Electron 45.3.3, Flutter 3.50, Compose Multiplatform 1.12.2 [15][24][27][28] | version | 2026-12 to 2027-01, i.e. **before acting on R4 or option (e)** |
| WKWebView has no Web Push [6]; Android WebView has no Push API [8]; WebAPK on private origins [14] | capability | **already stale** (sources from 2017 to 2024). Re-check in the shell (open question 4) and on the phone (open question 3) before R3 |
| Tauri and Capacitor push plugins are FCM-only [9][10] | ecosystem | 2026-12 (stale on arrival) |
| Measured memory figures in this document [1] | performance | 2027-12, or after any meadow change (the R1 gate re-measures) |

Earliest re-check: now, for the capability claims behind R3, and before any Tauri or native decision. Use Refresh or Deepen on this folder.

This selection report should be refreshed if it is older than two quarters when someone acts on it.
