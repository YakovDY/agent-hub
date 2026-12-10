# d3 hosts r1-1: lighter browser hosts and where browser memory goes

Budget note: about 7 tool calls used; the brief's questions 1 (process model detail), 4 (Firefox/Edge PWA), 5 (Android memory) and 6 are largely unanswered.

## Findings
- Same-site test, M1 MBP 16 GB, macOS Tahoe 26.6.2, clean profiles, Activity Monitor with all processes summed, median of 3 runs, 5 min wait: 1 tab Chrome 1.97 GB / Safari 0.50 / Edge 0.61 / Firefox 1.16; 10 tabs Chrome 4.31 / Safari 1.62 / Edge 1.84 / Firefox 2.56; 25 tabs Chrome 7.96 / Safari 3.19 / Edge 2.72 / Firefox 3.92; 50 tabs Chrome 9.20 / Safari 4.71 / Edge 3.74 / Firefox 4.78 (tabs were heavy sites such as Gmail and YouTube, not a simple page) | https://cleanmymac.com/blog/firefox-vs-chrome-ram-usage | CleanMyMac (vendor blog, Mac utility seller) | 2026-11-24 | accessed 2026-12-10 | medium | performance
- Same test: Energy Impact at 10 tabs Chrome 11.6 vs Safari 0.0, Edge 0.1, Firefox 0.2 | https://cleanmymac.com/blog/firefox-vs-chrome-ram-usage | CleanMyMac | 2026-11-24 | accessed 2026-12-10 | medium | performance
- Chromium: on macOS ARM64 the GPU-process private memory footprint metric is believed to fully account for graphics buffers (the only platform the authors are "reasonably confident" about); on Intel Macs only partially; on Android/Linux/ChromeOS graphics buffers are not accounted for. So on Apple Silicon, WebGL texture memory should show up in Chrome's GPU process footprint (unified memory) | https://chromium.googlesource.com/chromium/src.git/+/HEAD/docs/memory/graphics_metrics.md | Chromium docs | page state as of early 2024 | accessed 2026-12-10 | medium | performance
- Chromium memory-infra: a texture shared between renderer and GPU process can be counted in both processes' logs; use chrome://tracing / memory-infra GPU "size" column to see total GPU allocations | https://chromium.googlesource.com/chromium/src/+/main/docs/memory-infra/probe-gpu.md | Chromium docs | undated | accessed 2026-12-10 | medium | performance
- Safari web push: supported for Safari 16 on macOS 13+ and Home Screen web apps on iOS 16.4+; classic push needs a service worker, no silent push (permission revoked if no notification shown); Declarative Web Push (WWDC 2025) works without a service worker | https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers | Apple | 2022-2025 | accessed 2026-12-10 | medium | capability
- Safari Dock web apps on macOS: created via "Add to Dock", cookies copied from Safari; a 2024 WebKit bug reports setAppBadge from a service worker did not update when the app was not running on Sonoma/Safari 17.5 (banners worked); not re-checked | https://bugs.webkit.org/show_bug.cgi?id=275797 | WebKit Bugzilla | 2024 | accessed 2026-12-10 | low | capability
- Safari Dock web app process/memory use and IndexedDB/WebCrypto-key behaviour: not measured in any source found.
- Android: WebAPK is a thin shell relying on Chrome for logic and rendering; TWA content is rendered by the user's browser; the host app has no access to web state; push is browser-UI-dependent and may not work in plain WebView setups (TWA can delegate notifications to Android code) | https://web.dev/articles/web-on-android | web.dev (Google) | undated | accessed 2026-12-10 | medium | capability
- Edge: efficiency mode and sleeping tabs are documented by Microsoft; independent evidence of Edge using less RAM than Chrome is thin: an older Tom's Guide test had 10 tabs Chrome 952 MB vs Edge 873 MB (date unchecked, likely >12 months old); a 2019 forum test showed the reverse | https://www.tomsguide.com/uk/news/chrome-firefox-edge-ram-comparison | Tom's Guide | older (flag) | accessed 2026-12-10 | low | performance
- Older reference: AppleInsider 2021 reported Chrome ~290 MB per tab vs ~12 MB for Safari (outdated, flag) | https://appleinsider.com/articles/21/02/20/chrome-is-still-a-memory-hog-on-macos-compared-to-safari | AppleInsider | 2021-02-20 | accessed 2026-12-10 | low | performance

## Leads
- Chromium docs for memory accounting (docs/memory/key_concepts.md, "Memory Saver"), web.dev/Chrome "memory saver" posts.
- WebKit blog posts on Safari web apps in macOS Sonoma; Declarative Web Push (https://webkit.org/?p=16535).
- Microsoft Learn: Edge PWA install, efficiency mode, sleeping tabs.
- Direct measurement on the user's Mac (chrome://tracing, Activity Monitor with the app, a --app window, Safari Dock app) is likely more decision-relevant than third-party benchmarks.

## Looked for, not found
- Measured cost of one simple Chrome tab broken out by browser/GPU/network/renderer processes (2025-2026).
- Measured GPU memory for a WebGL canvas with ~34 MB atlases, Chrome vs Safari.
- Whether Chrome --app windows or Memory Saver reduce memory for a foreground single-window app (Memory Saver only affects inactive tabs; not evidenced here).
- Memory characteristics of WebAPK vs TWA vs WebView, and whether Android per-app memory matters.
- Firefox PWA/Windows measurements; measured web-app-side savings (pause canvas when hidden, Canvas 2D vs WebGL).
