import Cocoa
import WebKit
import Security
import UniformTypeIdentifiers

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    var window: NSWindow!
    var web: WKWebView!
    var webDir: URL!
    var downloadDests: [ObjectIdentifier: URL] = [:]
    var bridge: Process?

    // MARK: Codex bridge — bridge/codex-bridge.mjs (bundled in Resources) runs on Node and talks to the Codex CLI.
    // Returns the JS that tells the page where the bridge is (or why there is none).
    func startBridge() -> String {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser
        let script = Bundle.main.resourceURL!.appendingPathComponent("bridge/codex-bridge.mjs")
        guard fm.fileExists(atPath: script.path) else { return "window.CODEX_BRIDGE_PROBLEM='missing';" }
        // Node: PATH, then the usual install places (newest first)
        var cands: [String] = []
        let envPath = ProcessInfo.processInfo.environment["PATH"] ?? ""
        for d in envPath.split(separator: ":") { cands.append(String(d) + "/node") }
        cands += ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/Applications/ChatGPT.app/Contents/Resources/node"]
        for base in [home.appendingPathComponent(".local"), home.appendingPathComponent(".nvm/versions/node"), home.appendingPathComponent(".volta/tools/image/node")] {
            if let items = try? fm.contentsOfDirectory(atPath: base.path) {
                for it in items.sorted(by: { $0.compare($1, options: .numeric) == .orderedDescending }) where it.hasPrefix("node") || it.hasPrefix("v") || it.first?.isNumber == true {
                    cands.append(base.appendingPathComponent(it).appendingPathComponent("bin/node").path)
                }
            }
        }
        guard let node = cands.first(where: { fm.isExecutableFile(atPath: $0) }) else { return "window.CODEX_BRIDGE_PROBLEM='node';" }
        // the shared token (the bridge reads the same file; created here first so the page can be told it now)
        let dir = home.appendingPathComponent(".viqcad")
        // the app used to be called ClaudeCAD: copy its key and Whisper models over once (APFS clones the files, so no
        // extra disk); the old folder stays, so an old copy of the app still open keeps working
        let oldDir = home.appendingPathComponent(".claudecad")
        if !fm.fileExists(atPath: dir.path) && fm.fileExists(atPath: oldDir.path) {
            let tmp = home.appendingPathComponent(".viqcad.partial-\(ProcessInfo.processInfo.processIdentifier)")
            if (try? fm.copyItem(at: oldDir, to: tmp)) != nil {
                try? fm.removeItem(at: tmp.appendingPathComponent("bridge.log"))
                try? fm.moveItem(at: tmp, to: dir)
            } else { try? fm.removeItem(at: tmp) }
        }
        let conf = dir.appendingPathComponent("bridge.json")
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var token = ""
        if let data = try? Data(contentsOf: conf), let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let t = j["token"] as? String,
           t.count >= 32, t.allSatisfy({ "0123456789abcdef".contains($0) }) { token = t }
        if token.isEmpty {
            var bytes = [UInt8](repeating: 0, count: 24)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return "window.CODEX_BRIDGE_PROBLEM='token';" }
            token = bytes.map { String(format: "%02x", $0) }.joined()
            let body = "{\n  \"token\": \"\(token)\"\n}\n"
            fm.createFile(atPath: conf.path, contents: body.data(using: .utf8), attributes: [.posixPermissions: 0o600])
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [script.path]
        var env = ProcessInfo.processInfo.environment
        let nodeDir = (node as NSString).deletingLastPathComponent
        env["PATH"] = ([nodeDir, home.appendingPathComponent(".local/bin").path, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"] + envPath.split(separator: ":").map(String.init)).joined(separator: ":")
        env["VIQCAD_PARENT_PID"] = String(ProcessInfo.processInfo.processIdentifier)
        p.environment = env
        p.currentDirectoryURL = dir
        let log = dir.appendingPathComponent("bridge.log")
        fm.createFile(atPath: log.path, contents: nil)
        if let h = try? FileHandle(forWritingTo: log) { p.standardOutput = h; p.standardError = h }
        do { try p.run(); bridge = p } catch { return "window.CODEX_BRIDGE_PROBLEM='start';" }
        return "window.CODEX_BRIDGE={url:'http://127.0.0.1:5290',token:'\(token)'};"
    }
    func applicationWillTerminate(_ notification: Notification) { bridge?.terminate() }

    let partStore = PartStore()

    func applicationDidFinishLaunching(_ notification: Notification) {
        // developer test of the updater: no window and no Codex bridge, just one check-and-install (see Updater.swift)
        if Updater.shared.autotestOut != nil { Updater.shared.check(userInitiated: true); return }
        buildMenu()
        let bg = NSColor(srgbRed: 0x0e/255.0, green: 0x0f/255.0, blue: 0x11/255.0, alpha: 1)

        let config = WKWebViewConfiguration()
        // a self-test never sees or changes the person's own saved robot and settings, also while their VIQCAD is open
        if selftestOut != nil { config.websiteDataStore = .nonPersistent() }
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")
        config.setValue(true, forKey: "allowUniversalAccessFromFileURLs")
        let ucc = config.userContentController
        ucc.add(self, name: "native")
        // the VEX parts each person converts from their own VEX download (PartStore.swift)
        ucc.addScriptMessageHandler(partStore, contentWorld: .page, name: "parts")
        config.setURLSchemeHandler(partStore, forURLScheme: PartStore.scheme)
        let js = """
        window.__isNativeApp = true;
        window.print = function(){ window.webkit.messageHandlers.native.postMessage({cmd:'print'}); };
        """
        ucc.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        // another copy of the app open means its bridge (maybe an older one, without passive links) owns the port: then a
        // self-test window starts no bridge of its own (that would also wipe the live one's log) and doesn't connect to
        // Codex at all, so it can't take tool calls from a live session
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "").filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
        let selftestAlone = selftestOut != nil && !others.isEmpty
        ucc.addUserScript(WKUserScript(source: selftestAlone ? "" : startBridge(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if selftestOut != nil {
            let mode = others.isEmpty ? "passive" : "nobridge"
            ucc.addUserScript(WKUserScript(source: "window.VIQCAD_SELFTEST='\(mode)';", injectionTime: .atDocumentStart, forMainFrameOnly: true))
            // optional: a zip of VEX STEP files to import first (an http://127.0.0.1 or localhost address)
            if let imp = ProcessInfo.processInfo.environment["VIQCAD_SELFTEST_IMPORT"], imp.hasPrefix("http://127.0.0.1:") || imp.hasPrefix("http://localhost:"),
               let d = try? JSONSerialization.data(withJSONObject: [imp]), let arr = String(data: d, encoding: .utf8) {
                ucc.addUserScript(WKUserScript(source: "window.VIQCAD_SELFTEST_IMPORT=\(arr)[0];", injectionTime: .atDocumentStart, forMainFrameOnly: true))
            }
            let errs = "window.__errs=[];addEventListener('error',e=>__errs.push(String(e.message)));addEventListener('unhandledrejection',e=>__errs.push('rejection: '+String(e.reason&&e.reason.message||e.reason)));"
            ucc.addUserScript(WKUserScript(source: errs, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }

        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.wantsLayer = true
        web.layer?.backgroundColor = bg.cgColor

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "VIQCAD"
        window.minSize = NSSize(width: 1000, height: 640)
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = bg
        window.delegate = self
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("ClaudeCADMainWindow")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        webDir = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true)
        web.loadFileURL(webDir.appendingPathComponent("index.html"), allowingReadAccessTo: webDir)
        Updater.shared.window = window
        if selftestOut == nil { Updater.shared.checkAtLaunch() }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // MARK: menu
    func buildMenu() {
        let main = NSMenu()
        func add(_ title: String, _ items: (NSMenu) -> Void) {
            let item = NSMenuItem(); main.addItem(item)
            let m = NSMenu(title: title); item.submenu = m; items(m)
        }
        add("VIQCAD") { m in
            m.addItem(withTitle: "About VIQCAD", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
            m.addItem(withTitle: "Check for Updates…", action: #selector(Updater.checkFromMenu(_:)), keyEquivalent: "").target = Updater.shared
            m.addItem(.separator())
            m.addItem(withTitle: "Hide VIQCAD", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
            let o = m.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
            o.keyEquivalentModifierMask = [.command, .option]
            m.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
            m.addItem(.separator())
            m.addItem(withTitle: "Quit VIQCAD", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        }
        add("Edit") { m in
            m.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
            m.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
            m.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
            m.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        }
        add("View") { m in
            m.addItem(withTitle: "Reload", action: #selector(reload(_:)), keyEquivalent: "r").target = self
            let fs = m.addItem(withTitle: "Toggle Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
            fs.keyEquivalentModifierMask = [.command, .control]
        }
        add("Window") { m in
            m.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
            m.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
            NSApp.windowsMenu = m
        }
        NSApp.mainMenu = main
    }

    @objc func reload(_ sender: Any?) { web.reload() }

    // MARK: bridge
    func reply(_ obj: [String: Any]) {
        guard let d = try? JSONSerialization.data(withJSONObject: obj),
              let s = String(data: d, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.__nativeReply && window.__nativeReply(\(s))", completionHandler: nil)
    }

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let cmd = body["cmd"] as? String else { return }
        switch cmd {
        case "save":
            let name = (body["name"] as? String) ?? "download"
            guard let b64 = body["base64"] as? String, let data = Data(base64Encoded: b64) else {
                reply(["cmd": "save", "ok": false, "error": "bad data"]); return
            }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = name
            if let ext = Optional((name as NSString).pathExtension), !ext.isEmpty, let t = UTType(filenameExtension: ext) {
                panel.allowedContentTypes = [t]
            }
            panel.begin { [weak self] r in
                guard r == .OK, let url = panel.url else { self?.reply(["cmd": "save", "ok": false, "cancelled": true]); return }
                do { try data.write(to: url); self?.reply(["cmd": "save", "ok": true, "path": url.path]) }
                catch { self?.reply(["cmd": "save", "ok": false, "error": error.localizedDescription]) }
            }
        case "open":
            let panel = NSOpenPanel()
            panel.canChooseFiles = true; panel.canChooseDirectories = false; panel.allowsMultipleSelection = false
            if let acc = body["accept"] as? [String], !acc.isEmpty {
                let types = acc.compactMap { UTType(filenameExtension: $0.trimmingCharacters(in: CharacterSet(charactersIn: ". "))) }
                if !types.isEmpty { panel.allowedContentTypes = types }
            }
            panel.begin { [weak self] r in
                guard r == .OK, let url = panel.url, let data = try? Data(contentsOf: url) else {
                    self?.reply(["cmd": "open", "ok": false]); return
                }
                self?.reply(["cmd": "open", "ok": true, "name": url.lastPathComponent, "base64": data.base64EncodedString()])
            }
        case "print":
            printPage()
        default: break
        }
    }

    func printPage() {
        let info = NSPrintInfo.shared
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        let op = web.printOperation(with: info)
        op.view?.frame = web.bounds
        op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
    }

    // MARK: WKUIDelegate
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let p = NSOpenPanel()
        p.canChooseFiles = true
        p.canChooseDirectories = parameters.allowsDirectories
        p.allowsMultipleSelection = parameters.allowsMultipleSelection
        p.beginSheetModal(for: window) { completionHandler($0 == .OK ? p.urls : nil) }
    }
    // dictation: the page may use the microphone (macOS still asks you once, using NSMicrophoneUsageDescription); never the camera
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(type == .microphone ? .grant : .deny)
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK")
        a.beginSheetModal(for: window) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = message
        a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = prompt
        a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        f.stringValue = defaultText ?? ""
        a.accessoryView = f
        a.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn ? f.stringValue : nil) }
    }

    // MARK: navigation / downloads
    // links that ask for a new window (target=_blank, like "Open VEX's CAD page") open in the default browser
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = navigationAction.request.url, let s = u.scheme, s == "http" || s == "https" { NSWorkspace.shared.open(u) }
        return nil
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.shouldPerformDownload { decisionHandler(.download); return }
        if let u = navigationAction.request.url, let s = u.scheme, s == "http" || s == "https", navigationAction.navigationType == .linkActivated {
            NSWorkspace.shared.open(u); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.begin { r in
            if r == .OK, let url = panel.url {
                try? FileManager.default.removeItem(at: url)
                completionHandler(url)
            } else { completionHandler(nil); download.cancel(nil) }
        }
    }
    func webView(_ webView: WKWebView, webContentProcessDidTerminate: Void) {}
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    // MARK: self-test (developer use): VIQCAD_SELFTEST=/path/out.json open the app; it checks itself once loaded,
    // writes the result to that file and a snapshot of the window next to it (out.json.png), then quits.
    let selftestOut = ProcessInfo.processInfo.environment["VIQCAD_SELFTEST"]
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let out = selftestOut else { return }
        let js = """
        await new Promise(r => setTimeout(r, 3000));
        const r = { ready: document.body.classList.contains('ready'), catalog: cad.catalog.length,
          thumbs: Object.keys(window.CAD_THUMBS || {}).length, parts: cad.doc.parts.size };
        // VEX's part models aren't in the app: they come from the person's own VEX download (PartStore.swift)
        r.storedParts = (await window.webkit.messageHandlers.parts.postMessage({ cmd: 'list' })).ids.length;
        if (window.VIQCAD_SELFTEST_IMPORT) {
          window.cadParts.open(); await new Promise(res => setTimeout(res, 300));
          const b = await (await fetch(window.VIQCAD_SELFTEST_IMPORT)).blob();
          const dt = new DataTransfer(); dt.items.add(new File([b], 'test.zip'));
          document.querySelector('.gp-drop').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
          await new Promise(res => setTimeout(res, 500));
          for (let i = 0; i < 900 && document.querySelector('.gp-drop.busy'); i++) await new Promise(res => setTimeout(res, 1000));
          r.import = document.querySelector('.gp-status').textContent;
          r.storedPartsAfter = (await window.webkit.messageHandlers.parts.postMessage({ cmd: 'list' })).ids.length;
        }
        const first = cad.searchParts('')[0];
        r.partsListed = cad.searchParts('').length;
        if (first) { try { const d = await cad.loadDef(first.id); r.partDecoded = first.id + ' ' + !!(d && d.geom) + ' conn ' + d.conn.length; } catch (e) { r.partDecoded = 'ERR ' + e.message; } }
        try { await cadMech.setField(true, { frame: true }); await new Promise(res => setTimeout(res, 1500));
              r.fieldCadWalls = !!(cad.vp.fieldGroup && cad.vp.fieldGroup.getObjectByName('field:perimeter-cad')); } catch (e) { r.field = 'ERR ' + e.message; }
        const gl = cad.vp.renderer.getContext(); r.webgl = gl ? gl.getParameter(gl.VERSION) : null;
        r.features = Object.keys(window.cadFeatures || {}).length;
        await new Promise(res => setTimeout(res, 1500));
        r.codex = window.VIQCAD_SELFTEST === 'nobridge' ? 'not tested (another copy of the app is open)' : (window.cadCodex ? window.cadCodex.state().state : 'no feature');
        r.bridgeProblem = window.CODEX_BRIDGE_PROBLEM || null;
        r.micApi = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && isSecureContext;
        r.dictation = window.cadCodex ? window.cadCodex.state().dictation : null;
        r.errors = window.__errs;
        return JSON.stringify(r);
        """
        webView.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { [weak self] result in
            var text: String
            switch result { case .success(let v): text = (v as? String) ?? "\(String(describing: v))"; case .failure(let e): text = "{\"jsError\": \"\(e.localizedDescription)\"}" }
            try? text.write(toFile: out, atomically: true, encoding: .utf8)
            webView.takeSnapshot(with: nil) { img, _ in
                if let img = img, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
                    try? png.write(to: URL(fileURLWithPath: out + ".png"))
                }
                webView.evaluateJavaScript("cadMech.setField(false)") { _, _ in
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { NSApp.terminate(self) }
                }
            }
        }
    }
}

@main
enum Main {
    static let delegate = AppDelegate()
    static func main() {
        let app = NSApplication.shared
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        app.run()
    }
}
