// FB-44 PoC: a bare macOS window around WKWebView (the engine Tauri 2 uses on macOS) that loads
// the hub's local URL. No bundled assets, no IPC, no network of its own: the page talks only to
// the hub core it loads. Usage: HubShell.app/Contents/MacOS/HubShell [url] [width] [height]
import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate {
    var window: NSWindow!
    var webView: WKWebView!

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = CommandLine.arguments
        let url = URL(string: args.count > 1 ? args[1] : "http://127.0.0.1:47800/")!
        let width = args.count > 2 ? Double(args[2]) ?? 1600 : 1600
        let height = args.count > 3 ? Double(args[3]) ?? 1000 : 1000

        let config = WKWebViewConfiguration()
        // Persistent store: the device key (IndexedDB) survives a restart, like a real client.
        config.websiteDataStore = .default()
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: height), configuration: config)
        webView.isInspectable = true
        webView.uiDelegate = self

        window = NSWindow(
            contentRect: NSRect(x: 80, y: 80, width: width, height: height),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        window.title = "agent-hub (WKWebView probe)"
        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        webView.load(URLRequest(url: url))
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
