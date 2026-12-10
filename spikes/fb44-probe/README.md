# FB-44 probe: where the hub's memory goes, and a WKWebView shell (2026-12-10)

Question: one Chrome window with the hub takes 400 MB to over 1 GB (FB-44). Is it Chrome, the hub's UI, or the meadow? Would a lighter host (Safari, a `--app` window, a system-WebView shell like Tauri's) fix it?

Research and decision: `_bmad-output/research-fb44-lighter-client/research-fb44-lighter-client.md`.

## What was measured

This Mac: macOS 27.2.1, Apple Silicon, 16 GB; Google Chrome 158.0.8127.108; Safari 27.2; window 1600x1000 at the display's device pixel ratio (2) unless noted.

- **Metric:** the sum of `phys_footprint` over every process the client started, read with `/usr/bin/footprint`. This is the figure Activity Monitor shows in its Memory column; it counts GPU buffers on Apple Silicon to the process that owns them. RSS is in `results.jsonl` too but double counts shared pages, so it is not used.
- **Attribution:** `measure.py` lists processes before the launch and counts only the new ones whose name matches the client (WebKit's XPC services are children of launchd, so parent pids cannot be used). Chrome ran with a fresh `--user-data-dir` (no extensions, no sign-in) and was not otherwise running; Safari was not running.
- **Settle:** 30 s after launch, one sample per variant.
- **Pages:**
  - *hub UI* = the running hub at `http://127.0.0.1:47800/` in an **unpaired** browser, so it shows the pairing screen. It loads the real eager bundle (React, stores, i18n, about 290 kB JS) but no roster, no conversation and no meadow.
  - *meadow* = `meadow-page/`, the real `MeadowEngine` and PixiJS renderer over the bench's synthetic roster (`?n=4`: 4 sessions in 4 project colours, like FB-32's "typical hub"; `?n=30`: 30 sessions over all 12 colours, with subagents and churn). Served by `serve-meadow.ts` with the core's exact CSP.
- **Not measured:** the paired hub with a real roster and conversations. Creating a pairing code from this agent was refused by the auto-mode classifier, so a test browser could not pair. The figures below are therefore lower bounds for the UI part; the meadow part is the real engine.

## Results (MB, phys_footprint, all processes of the client)

| Page | Chrome tab | Chrome `--app` window | Safari | WKWebView shell (this probe) |
|---|---:|---:|---:|---:|
| Blank page (engine floor) | 266 | — | — | 76 |
| Hub UI, desktop `/` | 247 | 163 | 199 | **111** |
| Hub UI, phone `/m/` | 245 | — | — | **94** (420x900) |
| Meadow, 4 colours | 515 | 365 (347 at DPR 1) | 544 | 474 |
| Meadow, 12 colours, 30 sessions | 714 | 640 | — | 861 |

Where it sits (MB):

- Chrome tab, hub UI: browser process 67, GPU 53, network 10, storage 7, renderers 107 (a fresh profile keeps several small renderers alive for built-in pages).
- Chrome tab, meadow 4 colours: GPU process **253**, renderers 165, browser 72. With 12 colours the GPU process alone is **476**.
- WKWebView, meadow 4 colours: WebContent **352**, GPU 84, app 29, networking 8. WebKit keeps the baked atlas canvases' backing stores in the WebContent process, so the meadow lands there rather than in GPU.
- Safari, meadow 4 colours: WebContent 375, GPU 74, Safari itself 65, plus about 30 of Safari's own agents (history, bookmarks sync, notifications).

## Findings

1. **The meadow is the largest single cost, in every engine.** Over each host's hub UI figure, a 4-colour meadow adds about 200 MB in a Chrome app window, 270 MB in a Chrome tab, 345 MB in Safari and 360 MB in WKWebView. With 12 colours it adds about 480 MB in Chrome and 750 MB in WKWebView. That is 3 to 10 times FB-32's estimate of 34 MB of atlases in the page plus 34 MB on the GPU. Switching the host does not remove it, and WebKit is worse than Chrome here.
2. **Without the meadow, the host matters.** For the same hub UI, a bare WKWebView window takes 111 MB, Safari 199 MB, a Chrome `--app` window 163 MB and a Chrome tab 247 MB. Chrome's fixed cost is its browser process (about 67 MB) plus the GPU, network and storage services.
3. **A Chrome tab with the hub and a 4-colour meadow is about 500 MB** (247 + 249 over the blank page). That matches the low end of the user's report. Extensions in a real profile, a long conversation and more projects push it toward 1 GB.
4. **Device pixel ratio is a small lever.** At DPR 1 the Chrome app meadow drops only from 365 to 347 MB. The canvas size is not the problem; the baked atlases and the renderer's copies of them are.

## The PoC: a WKWebView shell (the engine Tauri 2 uses on macOS)

There is no Rust toolchain on this Mac and the brief said not to install one. A Tauri 2 app on macOS is a window around the system WKWebView, so `webview-shell/` builds the same thing with the preinstalled `swiftc` (Command Line Tools; no Xcode, no Rust, nothing installed): `main.swift` (about 40 lines) and `build.sh`. It loads the hub URL with a persistent website data store, so the device key in IndexedDB survives a restart. The output `HubShell.app` is git-ignored.

```sh
sh /Users/yakivzar/Projects/agent-hub/spikes/fb44-probe/webview-shell/build.sh
/Users/yakivzar/Projects/agent-hub/spikes/fb44-probe/webview-shell/HubShell.app/Contents/MacOS/HubShell http://127.0.0.1:47800/ 1600 1000
```

The shell is a new device to the hub: pair it once (`agent-hub pair` in Terminal, then type the code in the shell's pairing page). It loads `http://127.0.0.1:47800`, which WebKit treats as a secure context, so WebCrypto works.

Not checked in the shell (open questions for the demo):
- whether the in-page desktop notification (`Notification` API, E03 story 5) works in a bare WKWebView. Research says Web Push does not work in apps that embed WKWebView; a native bridge (`WKScriptMessageHandler` → `UNUserNotificationCenter`) would replace it;
- the paired UI's memory with a real roster and conversation.

## Reproduce

From the repo root (needs `node_modules`, the hub core on 47800, Chrome and Safari not running):

```sh
cd /Users/yakivzar/Projects/agent-hub
sh spikes/fb44-probe/webview-shell/build.sh
node --conditions=development spikes/fb44-probe/serve-meadow.ts &
OUT=/tmp/fb44-results.jsonl sh spikes/fb44-probe/run-all.sh
```

`run-all.sh` opens and closes Chrome, the shell and Safari windows one after another (about 8 minutes); each JSON line holds the per-process breakdown. `results.jsonl` is the run reported above.
