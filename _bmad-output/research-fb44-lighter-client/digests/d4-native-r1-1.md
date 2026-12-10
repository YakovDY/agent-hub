# d4 native/cross-platform thin clients, round 1 (2026-12-10)
Method: search-result snippets plus one page fetch (Compose 1.12.2 notes); ~11 tool calls. Pub dates often unknown (search summaries); marked "n/d".

## Findings
- Flutter stable 3.50 released 2026-11-11 (3.50.1 on 2026-11-20); 2026 cadence 3.41 Feb, 3.44 May, 3.47 Aug | https://docs.flutter.dev/whats-new | Flutter | 2026-11 | accessed 2026-12-10 | medium (search summary, page not opened) | version
- flutter_markdown (Google) is discontinued on pub.dev; community fork flutter_markdown_plus (maintained by Foresight Mobile) is the drop-in replacement, GFM default, no inline HTML, links need onTapLink; Google's genui repo migrated to it Nov 2025 | https://pub.dev/documentation/flutter_markdown_plus/latest/ | pub.dev / Foresight Mobile | 2025-11 (n/d exact) | accessed 2026-12-10 | medium | ecosystem
- Compose Multiplatform 1.12.2 is current in docs (Skia M150; Material3 1.12.0-alpha03); desktop additions are experimental (Window/dialog API v2, Hot Reload MCP server); 1.11.0 announced May 2026 | https://kotlinlang.org/docs/multiplatform/whats-new-compose-112.html | JetBrains | ~2026-10 (page date unclear) | accessed 2026-12-10 | medium | version
- Compose Multiplatform for iOS stable since 1.8.0 (May 2025); no explicit "desktop stable" statement found this run; macOS runs as JVM desktop (no native macOS target) | https://blog.jetbrains.com/kotlin/2025/05/compose-multiplatform-1-8-0-released-compose-multiplatform-for-ios-is-stable-and-production-ready/ | JetBrains | 2025-05 | accessed 2026-12-10 | medium | version
- Compose Desktop JVM idle hello-world about 108 MB (macOS) / 146 MB (Linux) per a GitHub issue reporter; ~103 MB breakdown with 52 MB thread stacks over 21 threads; GraalVM native tray-only app ~180 MB on Windows; anecdotal, older (2021-2022 era), tool-dependent | https://github.com/JetBrains/compose-multiplatform/issues/1632 | GitHub issue (user report) | n/d (older than 12 months, flagged) | accessed 2026-12-10 | low | performance
- Flutter desktop idle RAM: no reliable measurement found; blogs claim 35-42 MB (Flutter 3.19 / Dec 2025 blog, no method) vs 180 MB (dubious "Flutter 4.0" post). Must be measured locally | https://blogdeveloperspot.blogspot.com/2025/12/flutter-desktop-vs-electron-real-world.html | blog | 2025-12 | accessed 2026-12-10 | low | performance
- Flutter plugins exist for non-extractable P-256 in Android Keystore/StrongBox and iOS Secure Enclave: attested_secure_keys 0.1.0 (very new, ES256, attestation), biometric_signature 13.0.0, keystore_plugin 1.2.0 (unverified publisher), secp256r1/chainkey; key_enclave discontinued. Android/iOS only shown; desktop (macOS Keychain/Secure Enclave, Windows CNG/TPM) support NOT shown | https://pub.dev/packages/attested_secure_keys | pub.dev | n/d | accessed 2026-12-10 | low-medium | ecosystem
- ntfy Android app works as a UnifiedPush distributor against a self-hosted ntfy server; Play build uses Firebase only for the ntfy.sh host, never for self-hosted servers, and not in the F-Droid flavor; UnifiedPush not on iOS; UP topics use up* prefix needing an ACL | https://unifiedpush.org/users/distributors/ntfy/ | UnifiedPush / ntfy docs | n/d | accessed 2026-12-10 | medium | capability
- Android docs: Doze restricts background network; Google recommends FCM for persistent-connection needs, FCM shared connection saves battery; no official benchmark of foreground-service WebSocket vs FCM; community reports a foreground-service socket can still be Dozed without battery-optimization exemption | https://developer.android.com/training/monitoring-device-state/doze-standby | Google | n/d | accessed 2026-12-10 | medium | performance
- Apple Developer Program 99 USD/yr; notarization and Developer ID for Mac included, no extra fee; required for Developer ID distribution (macOS 10.15+); waiver only for nonprofits/schools/government; one forum report of "Team not configured for notarization" Error 7000 delay for a new enrollee | https://developer.apple.com/support/developer-id | Apple | n/d | accessed 2026-12-10 | medium | effort
- Windows App SDK push (WNS) supports unpackaged apps with limited functionality; package identity needed for background delivery/COM activation | https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/push-quickstart | Microsoft | n/d | accessed 2026-12-10 | medium | capability

## Leads
- Build hello-world in Compose Desktop and Flutter desktop and measure RSS/working set on this Mac and a Windows PC (decisive; public numbers are weak).
- Check flutter_markdown_plus and Compose Markdown libs (multiplatform-markdown-renderer, compose-richtext) last-release dates and table/code support.
- Desktop key storage for Flutter/CMP likely needs own FFI/platform channel; native alternatives: SwiftUI Keychain/SecKey Secure Enclave, Windows NCrypt/TPM.
- Tauri/WebView2/WKWebView wrappers (other dimensions) would keep WebCrypto/Web Push.
- Confirm Android ntfy distributor can reach a tailnet-only ntfy server (needs Tailscale VPN active; HTTPS via tailscale serve).
- Windows tray app holding WebSocket (no WNS) and macOS menubar app holding socket: no sources read.

## Looked for, not found
- Measured idle RAM for Flutter desktop, SwiftUI, WinUI 3, MAUI, Avalonia with method; binary sizes.
- Compose Multiplatform Markdown renderer status; SwiftUI MarkdownUI status; Flame/SpriteKit specifics.
- Experience reports on building thin clients (auth, store signing, APK sideloading effort).
- Foreground-service WebSocket vs FCM battery numbers.
- Official desktop stability statement for Compose Multiplatform.
