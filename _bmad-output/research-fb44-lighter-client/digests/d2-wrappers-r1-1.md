# d2 wrappers r1-1 (web research, 2026-12-10)

## Findings
- Tauri core/CLI latest seen: v2.13.0 released 28 Nov (2026 inferred); adds Android items (activity requests, back-handler, androidTauriProtocolHostname, set_badge_count no-op on Android) | https://github.com/tauri-apps/tauri/releases | tauri-apps (GitHub) | 2026-11-28 | accessed 2026-12-10 | confidence medium (year not shown) | version
- Tauri remote URLs get IPC only via capability `remote.urls` block (wildcards ok); by default only bundled code may call Tauri API. On Linux and Android Tauri cannot tell an iframe from the window, so iframes may get same access | https://v2.tauri.app/security/capabilities/ | Tauri docs | n/a | accessed 2026-12-10 | high | capability
- WebView2 uses Edge's process model: per user-data-folder one browser process + renderer(s) + GPU + audio helper processes; apps can share a user data folder; renderer count rises with distinct origins. Not stated to share processes with the Edge browser itself (separate process group per UDF) | https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-model | Microsoft Learn | 2026-06-12 | accessed 2026-12-10 | high | performance
- Tauri issue #5889: on Linux Electron ~500 MB vs Tauri ~half; Tauri on WebView2 uses memory close to Electron since both Chromium | https://github.com/tauri-apps/tauri/issues/5889 | GitHub tauri | undated (old) | accessed 2026-12-10 | low (search snippet only) | performance
- Hopp comparison: 6 windows ~172 MB Tauri vs ~409 MB Electron; Electron renderers ~2x Tauri's WKWebView on macOS (blog, not rigorous) | https://dev.to/gethopp/tauri-vs-electron-performance-bundle-size-and-the-real-trade-offs-1el4 | DEV Community (Hopp) | undated | accessed 2026-12-10 | low | performance
- Better Stack comparison: idle 109 MB Tauri vs 128 MB Electron (small gap) | https://betterstack.com/community/guides/scaling-nodejs/tauri-vs-electron-vs-deno-vs-electrobun/ | Better Stack | 2026-07 | accessed 2026-12-10 | low (snippet, method unknown) | performance
- Apple DTS: Web Push does not work in apps with a WKWebView (native push does); service worker support in WKWebView contradicted across forum answers (needs web-browser entitlement / App-Bound Domains) | https://developer.apple.com/forums/thread/760767 | Apple Developer Forums | 2024 | accessed 2026-12-10 | medium | capability
- Android WebView: Push API reported unsupported (service workers supported); workaround = native notification from host app. Sources 2017-era, may be stale | https://pushpad.xyz/blog/can-i-use-the-web-push-api-with-hybrid-mobile-apps | Pushpad | old | accessed 2026-12-10 | low | capability
- WebView2 push: only a forum thread (web push works in Edge, not in WebView2 sample, unresolved); no official doc found | https://techcommunity.microsoft.com/t5/discussions/web-push-working-in-edge-but-not-in-webview2/m-p/1672634 | Microsoft Tech Community | old | accessed 2026-12-10 | low | capability
- Tauri push alternatives are plugins: tauri-plugin-notifications (Choochmeque, push via feature flag), tauri-plugin-remote-push, tauri-plugin-mobile-push -- all FCM/APNs based (Google relay; Firebase project + google-services.json) | https://github.com/Choochmeque/tauri-plugin-notifications | GitHub / docs.rs | 2026 | accessed 2026-12-10 | medium | ecosystem
- Wails v3: promoted alpha->beta 2026-08-02; Android support officially EXPERIMENTAL (WebViewAssetLoader, needs CGO+NDK) | https://v3.wails.io/guides/build/android | Wails | 2026 | accessed 2026-12-10 | medium | version
- TWA requires assetlinks.json over public HTTPS at the domain; a 2018 Chromium thread says private/intranet origins failed validation (old, unverified now) -> likely poor fit for tailnet-only origin | https://developer.chrome.com/docs/android/trusted-web-activity/android-for-web-devs | Chrome for Developers | n/a | accessed 2026-12-10 | low | capability
- Electron: v45.3.3 stable listed (14 Nov 2026); Chromium version for 45 not verified; Electron 40.4.1 = Chromium 144 | https://releases.electronjs.org/ | Electron | 2026-11-14 | accessed 2026-12-10 | medium | version

## Leads
- Tauri Android push without FCM: UnifiedPush/ntfy plugin for Tauri; unchecked.
- Measured WebView2 app RAM (Task Manager, Windows 11); tech-insider "Dawloom" Windows benchmark 2026-10-23 (summary only).
- Capacitor Android; Android PWA installed from Chrome keeps Web Push without any wrapper (likely lightest on phone).
- Tauri Android known issues / signing / CI effort reports (not read).
- WebGL/IndexedDB/WebCrypto per webview: assumed Chromium/WebKit support, not evidenced here.
- Neutralino, NW.js: not searched.

## Looked for, not found
- Current official Android WebView Push API status; WebView2 push official doc; measured idle RAM for WebView2/WKWebView Tauri apps with method; effort-hours reports for wrapping in Tauri 2; Neutralino memory/mobile; measured Electron idle RAM.
