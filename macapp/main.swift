import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var server: Process?
    var logHandle: FileHandle?
    var healthTimer: Timer?
    var port: UInt16 = 4780
    var dataDir: URL!
    var appDir: URL!
    var hasLoadedApp = false
    var isTerminating = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let fm = FileManager.default
        dataDir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Prolink Lights", isDirectory: true)
        try? fm.createDirectory(at: dataDir, withIntermediateDirectories: true)

        guard let resources = Bundle.main.resourceURL else { fatalError("No resource directory") }
        appDir = resources.appendingPathComponent("app", isDirectory: true)
        buildMenu()
        makeWindow()
        startServer()
        startHealthPoll()
    }

    func buildMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appItem.submenu = appMenu
        appMenu.addItem(NSMenuItem(title: "About Prolink Lights", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: ""))
        appMenu.addItem(.separator())
        appMenu.addItem(NSMenuItem(title: "Hide Prolink Lights", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h"))
        let hideOthers = NSMenuItem(title: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(hideOthers)
        appMenu.addItem(.separator())
        appMenu.addItem(NSMenuItem(title: "Quit Prolink Lights", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))

        let viewItem = NSMenuItem()
        mainMenu.addItem(viewItem)
        let viewMenu = NSMenu(title: "View")
        viewItem.submenu = viewMenu
        viewMenu.addItem(NSMenuItem(title: "Reload", action: #selector(reloadPage), keyEquivalent: "r"))
        let zoom = NSMenuItem(title: "Actual Size", action: #selector(resetZoom), keyEquivalent: "0")
        viewMenu.addItem(zoom)

        let windowItem = NSMenuItem()
        mainMenu.addItem(windowItem)
        let windowMenu = NSMenu(title: "Window")
        windowItem.submenu = windowMenu
        windowMenu.addItem(NSMenuItem(title: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m"))
        windowMenu.addItem(NSMenuItem(title: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: ""))
        windowMenu.addItem(.separator())
        windowMenu.addItem(NSMenuItem(title: "Bring Dashboard Forward", action: #selector(showWindow), keyEquivalent: "o"))
        NSApp.windowsMenu = windowMenu

        NSApp.mainMenu = mainMenu
    }

    func makeWindow() {
        let frame = NSRect(x: 0, y: 0, width: 1500, height: 980)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Prolink Lights"
        window.minSize = NSSize(width: 1060, height: 720)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(calibratedRed: 0.027, green: 0.031, blue: 0.063, alpha: 1)
        window.center()
        window.delegate = self

        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window.contentView!.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        webView.loadHTMLString("""
        <!doctype html><html><head><meta charset="utf-8"><style>
        html,body{margin:0;height:100%;background:#070810;color:#eef2ff;font:14px -apple-system,BlinkMacSystemFont,sans-serif;display:grid;place-items:center}
        .box{text-align:center}.mark{font-size:34px;letter-spacing:.2em;font-weight:700;color:#35f5d0}.sub{margin-top:12px;color:#7e88a6;font-size:12px;letter-spacing:.06em}
        </style></head><body><div class="box"><div class="mark">PROLINK LIGHTS</div><div class="sub" id="s">Starting the lighting engine…</div></div></body></html>
        """, baseURL: nil)
    }

    func freePort() -> UInt16 {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        if fd < 0 { return 4780 }
        defer { close(fd) }
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = 0
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        let bindResult = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        if bindResult != 0 { return 4780 }
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let nameResult = withUnsafeMutablePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.getsockname(fd, $0, &length) }
        }
        if nameResult != 0 { return 4780 }
        return UInt16(bigEndian: addr.sin_port)
    }

    func startServer() {
        let fm = FileManager.default
        guard let nodePath = Bundle.main.resourceURL?.appendingPathComponent("node").path,
              let serverPath = Bundle.main.resourceURL?.appendingPathComponent("app/server.js").path,
              fm.isExecutableFile(atPath: nodePath), fm.fileExists(atPath: serverPath) else {
            showError("The app bundle is incomplete (node or server.js is missing).")
            return
        }
        port = freePort()
        let logPath = dataDir.appendingPathComponent("server.log")
        if !fm.fileExists(atPath: logPath.path) { fm.createFile(atPath: logPath.path, contents: nil) }
        logHandle = try? FileHandle(forWritingTo: logPath)
        _ = try? logHandle?.seekToEnd()
        let stamp = "\n--- Prolink Lights launch \(Date()) port \(port) ---\n"
        if let data = stamp.data(using: .utf8) { try? logHandle?.write(contentsOf: data) }

        let p = Process()
        p.executableURL = URL(fileURLWithPath: nodePath)
        p.arguments = [serverPath]
        p.currentDirectoryURL = appDir
        var env = ProcessInfo.processInfo.environment
        env["PORT"] = String(port)
        env["HOST"] = "127.0.0.1"
        env["PROLINK_LIGHTS_DATA"] = dataDir.path
        env["OPEN_BROWSER"] = "0"
        p.environment = env
        if let handle = logHandle {
            p.standardOutput = handle
            p.standardError = handle
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                guard let self, !self.isTerminating else { return }
                // Keep the show alive if the Node child ever exits unexpectedly,
                // including before the first dashboard load (e.g. a TCC race).
                let hadLoaded = self.hasLoadedApp
                self.hasLoadedApp = false
                self.showError(hadLoaded
                    ? "The lighting server stopped unexpectedly. Restarting and rejoining PRO DJ LINK…"
                    : "The lighting server stopped before the dashboard could load. Restarting…")
                self.server = nil
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
                    guard !self.isTerminating else { return }
                    self.startServer()
                    self.startHealthPoll()
                }
            }
        }
        do {
            try p.run()
            server = p
        } catch {
            showError("Could not start the lighting server: \(error.localizedDescription)")
        }
    }

    func startHealthPoll() {
        healthTimer?.invalidate()
        healthTimer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] timer in
            guard let self else { timer.invalidate(); return }
            guard let url = URL(string: "http://127.0.0.1:\(self.port)/api/bootstrap") else { return }
            var request = URLRequest(url: url)
            request.timeoutInterval = 0.8
            URLSession.shared.dataTask(with: request) { _, response, _ in
                guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { return }
                DispatchQueue.main.async {
                    if self.hasLoadedApp { timer.invalidate(); return }
                    self.hasLoadedApp = true
                    timer.invalidate()
                    self.webView.load(URLRequest(url: URL(string: "http://127.0.0.1:\(self.port)/")!))
                }
            }.resume()
        }
    }

    func showError(_ message: String) {
        let escaped = message
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        let html = """
        <!doctype html><html><head><meta charset="utf-8"><style>
        html,body{margin:0;height:100%;background:#070810;color:#eef2ff;font:14px -apple-system,BlinkMacSystemFont,sans-serif;display:grid;place-items:center}
        .box{max-width:560px;text-align:center;padding:30px}.mark{font-size:24px;letter-spacing:.14em;font-weight:700;color:#ff8a9e}
        p{margin:18px 0 0;color:#a6afc9;line-height:1.6;font-size:13px}.log{font-family:ui-monospace,monospace;font-size:11px;color:#7d87a4;margin-top:18px;word-break:break-all}
        </style></head><body><div class="box"><div class="mark">PROLINK LIGHTS</div>
        <p>\(escaped)</p><p class="log">Tip: launch the source version with <code>npm start</code>, or check Console.app / server.log in Application Support.</p></div></body></html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    @objc func reloadPage() {
        if hasLoadedApp { webView.reload() } else { webView.load(URLRequest(url: URL(string: "http://127.0.0.1:\(port)/")!)) }
    }
    @objc func resetZoom() { webView.pageZoom = 1.0 }
    @objc func showWindow() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { showWindow() }
        return true
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        isTerminating = true
        guard let p = server, p.isRunning else { return .terminateNow }
        p.terminate()
        // Let Node receive SIGTERM and restore the Nanoleaf's previous effect.
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.9) {
            DispatchQueue.main.async { NSApp.reply(toApplicationShouldTerminate: true) }
        }
        return .terminateLater
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if !hasLoadedApp { showError("The dashboard failed to load: \(error.localizedDescription)") }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if !hasLoadedApp { showError("The dashboard failed to load: \(error.localizedDescription)") }
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url, let host = url.host, host != "127.0.0.1", host != "localhost" {
            if url.scheme == "http" || url.scheme == "https" { NSWorkspace.shared.open(url) }
            decisionHandler(.cancel)
        } else {
            decisionHandler(.allow)
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
