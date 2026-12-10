# d2d3 follow-up round 2, digest 1 (accessed 2026-12-10)

## Findings
- WebAPKs are thin shells; Chrome renders content and holds the logic; launching sends an intent that starts the web app inside Chrome (so the PWA is in Chrome's processes, not its own runtime) | https://chromium.googlesource.com/chromium/src/+/main/components/webapps/docs/android_architecture.md | Chromium docs | undated | accessed 2026-12-10 | high | primary
- Doc says Chrome asks a "WebAPK minting server" to generate the APK; it does NOT say what the server fetches (manifest/icons) and marks update-server communication unresearched | same URL | Chromium docs | undated | accessed 2026-12-10 | high | primary
- Chromium maintainer: "WebAPKs cannot be generated for URLs not accessible to the wider internet" | https://groups.google.com/a/chromium.org/g/chromium-discuss/c/ebh9p7M7P5o | chromium-discuss | undated | accessed 2026-12-10 | medium (maintainer statement, no mechanism given) | secondary-primary
- Same thread: one user got a WebAPK installed in standalone mode for a LAN-only (non-internet) origin after switching to default ports; contradicts the maintainer, unresolved | same URL | chromium-discuss | undated | accessed 2026-12-10 | low (single anecdote) | community
- Search snippet (Stack Overflow, 2021 via mirror): Chrome sends manifest details and icons to Google's server, which returns the WebAPK; a blocking firewall/VPN made install fall back to shortcut | https://kaweah.freedombox.rocks/kiwix/stackoverflow.com_en_all_2023-11/questions/66336077/webapk-creation-failures-on-android-over-vpn | SO mirror | 2021 | accessed 2026-12-10 | low (snippet only) | community
- TWA: Chrome checks Digital Asset Links for the app/URL pair; on failure the activity falls back to tab mode with browser UI. Doc does not say how/where assetlinks.json is fetched (device or Google server) | android_architecture.md URL above | Chromium docs | undated | accessed 2026-12-10 | high | primary
- WebAPK notifications are passed from Chrome to the WebAPK over the IWebApkApi AIDL bound service; the doc does not cover push delivery | android_architecture.md URL above | Chromium docs | undated | accessed 2026-12-10 | high | primary
- web.dev FAQ: on Android push can wake the app when closed; missed only if the browser is not running at all (snippet) | https://web.dev/articles/push-notifications-faq | web.dev | undated | accessed 2026-12-10 | low (snippet) | primary
- Android System WebView (what Tauri/Capacitor use) reported not to support the Push API; service workers supported separately (old/secondary sources, no current Chromium note found) | https://pushpad.xyz/blog/can-i-use-the-web-push-api-with-hybrid-mobile-apps ; https://groups.google.com/a/chromium.org/g/service-worker-discuss/c/2-G9PwduokQ | Pushpad / Chromium group | undated / ~2017 | accessed 2026-12-10 | low-medium | secondary
- Tauri 2.12 is latest found; min Gradle 8.13, Android init template moved to Gradle 9/Kotlin 2, Android plugin permission bug fixed; mobile multi-window needs Android 12L+ | https://v2.tauri.app/blog/tauri-2.12/ ; https://v2.tauri.app/release/tauri/v2.12.0/ | Tauri | 2026 | accessed 2026-12-10 | medium (snippet) | primary
- Tauri team at 2.0 RC: mobile production-usable but not feature-parity with desktop plugins | https://v2.tauri.app/blog/tauri-2-0-0-release-candidate/ | Tauri | 2024 | accessed 2026-12-10 | medium (snippet) | primary
- Tauri Android push options found are all FCM: tauri-plugin-notifications (Choochmeque, feature push-notifications), tauri-plugin-mobile-push, tauri-plugin-remote-push (google-services.json). No UnifiedPush Tauri plugin found | https://github.com/Choochmeque/tauri-plugin-notifications ; https://github.com/yanqianglu/tauri-plugin-mobile-push ; https://docs.rs/crate/tauri-plugin-remote-push/latest | GitHub/docs.rs | 2025-2026 | accessed 2026-12-10 | medium | primary
- Capacitor official @capacitor/push-notifications is FCM-based; data-only messages with app killed need a native FirebaseMessagingService subclass; no UnifiedPush Capacitor plugin found | https://capacitorjs.com/docs/v8/apis/push-notifications | Capacitor | 2026 | accessed 2026-12-10 | medium (snippet) | primary
- UnifiedPush model: app registers with a distributor (e.g. ntfy) that keeps the connection; Tauri/Capacitor would need custom Kotlin glue (my inference) | https://f-droid.org/sq/2022/12/18/unifiedpush.html | F-Droid | 2022 | accessed 2026-12-10 | medium | secondary
- WebView2 runtime uses the same process model as Edge, but a WebView2 process group = its own browser process + renderers + GPU, tied to one user data folder; default UDF is `<exe>.WebView2` next to the app; processes shared only among controls using the same UDF (even across apps). Docs never link it to the Edge browser's processes (separate UDF) -> consistent with "no sharing with Edge", but not stated explicitly | https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-model ; https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder | Microsoft Learn | 2026-06-12 / 2026-09-02 | accessed 2026-12-10 | high for UDF sharing, medium for Edge non-sharing (inferred) | primary
- Measured WebView2 (WPF, Bing home page, Process Explorer working sets, Windows version unstated): 582 MB Aug 2020 preview; ~270 MB re-test May 2021 (runtime 90.0.818.66). Electron v10 570 MB, CefSharp 516 MB | https://dev.to/noseratio/comparing-process-working-sets-of-webview-based-windows-desktop-apps-5dkk | DEV (Noseratio) | 2021-05-27 | accessed 2026-12-10 | medium (old, heavy page) | community-measured
- Tauri issue: Tauri/WebView2 memory similar to Electron | https://github.com/tauri-apps/tauri/issues/5889 | GitHub | ~2022 | accessed 2026-12-10 | low (snippet) | community
- Edge sleeping tabs: pauses timers, frees memory; ~83% memory saving per slept tab (secondary claim); efficiency-mode sleep after 5-30 min; no source on how installed PWAs are treated | https://support.microsoft.com/en-us/edge/learn-about-performance-features-in-microsoft-edge | Microsoft Support | undated | accessed 2026-12-10 | low-medium (snippet) | primary/secondary
- Chrome desktop multi-process: renderer per tab/site-isolated frame, separate GPU, network, storage service processes (design, not numbers) | https://developer.chrome.com/blog/inside-browser-part1 ; https://chromium.org/developers/design-documents/multi-process-architecture | Chrome / Chromium | undated | accessed 2026-12-10 | high | primary

## Leads
- Chromium source chrome/android/webapk/README.md and the minting request (what URLs the server fetches): https://chromium.googlesource.com/chromium/src/+/main/chrome/android/webapk/README.md
- web.dev/webapks install criteria; an empirical WebAPK install test on a real tailnet origin is the decisive check
- Chromium bug tracker: Android WebView Push API / service worker status
- tauri-apps/tauri issues labelled Android; unifiedpush.org Android connector library for custom Kotlin glue
- Edge Browser Task Manager (shift+esc) for installed-PWA process memory

## Looked for, not found
- Measured per-process Chrome desktop memory (browser/GPU/network/storage/renderer) 2025-2026 with OS and method
- Per-extension background/service-worker process memory numbers
- Measured WebView2 vs Edge vs Chrome on one simple page (only a 2021 heavy-page figure)
- Edge installed-PWA memory numbers; efficiency-mode treatment of PWAs
- Measured WebAPK memory vs Chrome tab
- Explicit Microsoft statement that WebView2 does not share processes with the Edge browser
- Tauri-specific Android WebView service worker/Push statement; Tauri or Capacitor UnifiedPush plugin
- Official statement whether TWA Digital Asset Links are fetched by device or Google server for private origins
