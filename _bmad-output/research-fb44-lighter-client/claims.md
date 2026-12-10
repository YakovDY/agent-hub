---
topic: Lighter client than Chrome for the agent-hub UI (Mac, Windows, Android)
type: technical
decision: Which client shape to build for FB-44 (trim PWA, lighter host, Tauri 2, native, other) and how much work
preset: standard
created: 2026-12-10T18:26
---

- (decision) Plan (headless, select shape over technical pack): dims = D1 memory baseline (measured on this Mac, spike), D2 webview wrappers (Tauri 2 desktop+Android, Wails, Neutralino, Electron), D3 lighter browser hosts (Safari/WKWebView, Edge efficiency, Android Chrome PWA/TWA/WebView, WebGL memory), D4 native/cross-platform thin clients (SwiftUI, Compose, WinUI, Flutter, CMP). Breadth-first, 3 Sonnet researchers, 1 round + follow-up only on gaps, validation normal.
- (assumption) Run folder is _bmad-output/research-fb44-lighter-client/ (caller-named, loose, not under the initiative folder).
- (assumption) Headless run: the caller's brief stands in for plan-gate approval.
- (assumption) No Rust toolchain on this Mac and the brief forbids installing it: the PoC is a WKWebView shell built with the preinstalled swiftc (the same engine Tauri 2 uses on macOS).
- (claim) ref=[1] status=verified class=performance pub=2026-12 — The meadow adds 200-270 MB (Chrome) and ~350 MB (Safari/WKWebView) at 4 colours; 480 MB (Chrome) and 750 MB (WKWebView) at 12 colours, measured on this Mac
- (claim) ref=[1] status=verified class=performance pub=2026-12 — Hub UI (unpaired): Chrome tab 247, Chrome --app 163, Safari 199, WKWebView 111 MB phys_footprint
- (claim) ref=[2] status=verified class=performance pub=2026-11 — Safari and Edge use far less RAM than Chrome on macOS for the same tabs (1 tab: Chrome 1.97 GB, Safari 0.50, Edge 0.61)
- (claim) ref=[3] status=unverified class=performance pub=2026-01 — macOS ARM64 GPU process footprint fully accounts for graphics buffers
- (claim) ref=[5] status=verified class=capability pub=2025-06 — Safari supports Web Push on macOS 13+ with a service worker
- (claim) ref=[6] status=unverified class=capability pub=2024-06 — Web Push does not work in apps embedding WKWebView
- (claim) ref=[8] status=unverified class=capability pub=2017-01 — Android System WebView lacks the Push API
- (claim) ref=[9] status=verified class=ecosystem pub=2026-06 — All Tauri push plugins found use FCM/APNs; none UnifiedPush (Capacitor [10] same)
- (claim) ref=[13] status=verified class=capability pub=2026-01 — A WebAPK is a thin shell rendered by Chrome
- (claim) ref=[14] status=disputed class=capability pub=2020-01 — WebAPKs cannot be minted for non-internet origins (maintainer) vs a LAN origin worked (user)
- (claim) ref=[15] status=unverified class=version pub=2026-11 — Tauri core 2.13.0 released 2026-11-28
- (claim) ref=[16] status=unverified class=version pub=2026-10 — Tauri mobile usable but not at desktop parity; 2.12 Android baseline
- (claim) ref=[18] status=verified class=capability pub=2026-06 — WebView2 runs its own browser/GPU/renderer processes per user data folder
- (claim) ref=[19] status=unverified class=performance pub=2022-01 — Tauri on WebView2 uses memory close to Electron
- (claim) ref=[24] status=unverified class=version pub=2026-11 — Electron 45.3.3 is current stable
- (claim) ref=[27] status=unverified class=version pub=2026-11 — Flutter 3.50 stable released 2026-11-11
- (claim) ref=[28] status=unverified class=version pub=2026-10 — Compose Multiplatform 1.12.2; desktop additions experimental
- (claim) ref=[29] status=unverified class=performance pub=2022-01 — Compose Desktop hello-world ~108 MB on macOS
- (event) Pairing-code creation over admin.sock refused by the auto-mode classifier; the paired UI was not measured (open question 1).
- (event) doc_standards bmad-review pass skipped to save the user's usage budget (headless run; AGENTS.md model routing).
- (event) Hub share step dropped on the user's instruction relayed by the coordinator.
