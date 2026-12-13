import Cocoa

// Updates from GitHub Releases. The repository is VIQCADUpdateRepo in Info.plist ("owner/name"; empty turns updates off).
// A release is tagged with the version (v1.2.0) and carries the built app as an asset named VIQCAD-1.2.0.zip, which
// tools/release.sh makes. VIQCAD checks once a day at launch and from VIQCAD > Check for Updates…; nothing is
// downloaded or changed until you click Update. The new copy must be the same app (bundle ID), the version the release
// says, and pass a code-signature check before it replaces this one. Your robots and settings live outside the app,
// so they stay.
final class Updater: NSObject {
    static let shared = Updater()
    weak var window: NSWindow?
    private var busy = false
    private var sheet: NSWindow?

    let repo = ((Bundle.main.object(forInfoDictionaryKey: "VIQCADUpdateRepo") as? String) ?? "").trimmingCharacters(in: .whitespaces)
    var current: String { (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0" }
    var enabled: Bool { repo.range(of: #"^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$"#, options: .regularExpression) != nil }

    // Developer testing only: VIQCAD_UPDATE_TEST_BASE=http://127.0.0.1:PORT stands in for GitHub (local addresses only),
    // and VIQCAD_UPDATE_AUTOTEST=/path/result.txt runs one check-and-install with no window, writes what happened, quits.
    private let env = ProcessInfo.processInfo.environment
    private var testBase: String? {
        guard let b = env["VIQCAD_UPDATE_TEST_BASE"], b.hasPrefix("http://127.0.0.1:") else { return nil }
        return b
    }
    var autotestOut: String? { env["VIQCAD_UPDATE_AUTOTEST"] }

    struct Release { let version: String; let notes: String; let asset: URL }

    static func isNewer(_ a: String, than b: String) -> Bool {
        func parts(_ s: String) -> [Int] {
            s.trimmingCharacters(in: CharacterSet(charactersIn: "vV")).split(separator: ".").map { Int($0.prefix(while: { $0.isNumber })) ?? 0 }
        }
        let x = parts(a), y = parts(b)
        for i in 0..<max(x.count, y.count) {
            let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0
            if p != q { return p > q }
        }
        return false
    }

    // MARK: checking
    func checkAtLaunch() {
        guard enabled, autotestOut == nil else { return }
        if let last = UserDefaults.standard.object(forKey: "updateLastCheck") as? Date, Date().timeIntervalSince(last) < 20 * 3600 { return }
        check(userInitiated: false)
    }

    @objc func checkFromMenu(_ sender: Any?) { check(userInitiated: true) }

    func check(userInitiated: Bool) {
        guard enabled else {
            if userInitiated { tell("Updates aren't set up in this copy of VIQCAD.", "It wasn't built with a GitHub repository to update from.") }
            return
        }
        guard !busy else { return }
        busy = true
        let base = testBase ?? "https://api.github.com"
        var req = URLRequest(url: URL(string: "\(base)/repos/\(repo)/releases/latest")!)
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("VIQCAD-updater", forHTTPHeaderField: "User-Agent")
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.timeoutInterval = 20
        URLSession.shared.dataTask(with: req) { data, resp, err in
            DispatchQueue.main.async {
                self.busy = false
                self.handle(data, resp as? HTTPURLResponse, err, userInitiated)
            }
        }.resume()
    }

    private func handle(_ data: Data?, _ http: HTTPURLResponse?, _ err: Error?, _ user: Bool) {
        if autotestOut == nil { UserDefaults.standard.set(Date(), forKey: "updateLastCheck") }   // a test leaves settings alone
        guard err == nil, let http = http, let data = data else {
            return fail("Couldn't check for updates", err?.localizedDescription ?? "GitHub didn't answer.", user)
        }
        if http.statusCode == 404 { return fail("No releases yet", "There's no VIQCAD release on GitHub yet.", user) }
        guard http.statusCode == 200, let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let tag = j["tag_name"] as? String else {
            return fail("Couldn't check for updates", "GitHub answered with something unexpected (status \(http.statusCode)).", user)
        }
        let version = tag.trimmingCharacters(in: CharacterSet(charactersIn: "vV"))
        guard Updater.isNewer(version, than: current) else {
            if autotestOut != nil { return finishTest("UP TO DATE \(current)") }
            if user { tell("VIQCAD is up to date", "You have version \(current), the newest.") }
            return
        }
        if !user, autotestOut == nil, UserDefaults.standard.string(forKey: "updateSkipVersion") == version { return }
        let want = "VIQCAD-\(version).zip"
        let assets = (j["assets"] as? [[String: Any]]) ?? []
        guard let a = assets.first(where: { ($0["name"] as? String) == want }),
              let s = a["browser_download_url"] as? String, let url = URL(string: s), trusted(url) else {
            return fail("VIQCAD \(version) is out", "Its release has no \(want) to install from. Download it from the project's GitHub page instead.", user)
        }
        let notes = ((j["body"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let r = Release(version: version, notes: notes, asset: url)
        if autotestOut != nil { return install(r) }
        offer(r, user)
    }

    // only the configured repository's own release downloads (or the local test server)
    private func trusted(_ u: URL) -> Bool {
        if let b = testBase { return u.absoluteString.hasPrefix(b + "/") }
        return u.scheme == "https" && u.host == "github.com" && u.path.lowercased().hasPrefix("/\(repo.lowercased())/releases/download/")
    }

    private func offer(_ r: Release, _ user: Bool) {
        let a = NSAlert()
        a.messageText = "VIQCAD \(r.version) is available"
        var info = "You have \(current). Updating replaces the app and reopens it; your robots and settings stay."
        if !r.notes.isEmpty { info += "\n\nWhat's new:\n" + String(r.notes.prefix(700)) + (r.notes.count > 700 ? "…" : "") }
        a.informativeText = info
        a.addButton(withTitle: "Update Now")
        a.addButton(withTitle: "Later")
        if !user { a.addButton(withTitle: "Skip This Version") }
        let done: (NSApplication.ModalResponse) -> Void = { resp in
            if resp == .alertFirstButtonReturn { self.install(r) }
            else if resp == .alertThirdButtonReturn { UserDefaults.standard.set(r.version, forKey: "updateSkipVersion") }
        }
        if let w = window { a.beginSheetModal(for: w, completionHandler: done) } else { done(a.runModal()) }
    }

    // MARK: installing
    private func install(_ r: Release) {
        let fm = FileManager.default
        let app = Bundle.main.bundleURL
        let parent = app.deletingLastPathComponent()
        if app.path.contains("/AppTranslocation/") || !fm.isWritableFile(atPath: parent.path) {
            return fail("Move VIQCAD first", "VIQCAD can't update itself where it is now. Drag VIQCAD.app into your Applications folder, open it from there, and choose Check for Updates again.", true)
        }
        showProgress("Downloading VIQCAD \(r.version)…")
        let task = URLSession.shared.downloadTask(with: r.asset) { tmp, resp, err in
            // the temporary file is gone once this returns: move it next to the app (same disk, so the swap is atomic)
            var zip: URL?
            var work: URL?
            var problem: String?
            if let tmp = tmp, (resp as? HTTPURLResponse)?.statusCode == 200 {
                do {
                    let w = try fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: app, create: true)
                    let z = w.appendingPathComponent("update.zip")
                    try fm.moveItem(at: tmp, to: z)
                    zip = z; work = w
                } catch { problem = error.localizedDescription }
            } else {
                problem = err?.localizedDescription ?? "The download didn't complete (status \((resp as? HTTPURLResponse)?.statusCode ?? 0))."
            }
            DispatchQueue.main.async {
                guard let zip = zip, let work = work else {
                    self.hideProgress()
                    return self.fail("The update didn't download", problem ?? "", true)
                }
                self.unpack(zip, in: work, r)
            }
        }
        task.resume()
    }

    private func unpack(_ zip: URL, in work: URL, _ r: Release) {
        let fm = FileManager.default
        setProgress("Checking VIQCAD \(r.version)…")
        DispatchQueue.global(qos: .userInitiated).async {
            let out = work.appendingPathComponent("unzipped")
            var newApp: URL?
            var problem = ""
            if Updater.run("/usr/bin/ditto", ["-x", "-k", zip.path, out.path]) != 0 {
                problem = "The download isn't a readable zip."
            } else if let found = (try? fm.contentsOfDirectory(at: out, includingPropertiesForKeys: nil))?.first(where: { $0.lastPathComponent == "VIQCAD.app" }) {
                let b = Bundle(url: found)
                let v = b?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
                if b?.bundleIdentifier != Bundle.main.bundleIdentifier { problem = "The download isn't VIQCAD." }
                else if v != r.version { problem = "The download is version \(v ?? "?"), not \(r.version)." }
                else if Updater.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", found.path]) != 0 { problem = "The download's code signature doesn't check out." }
                else { newApp = found }
            } else { problem = "The download has no VIQCAD.app in it." }
            DispatchQueue.main.async {
                guard let newApp = newApp else {
                    try? fm.removeItem(at: work)
                    self.hideProgress()
                    return self.fail("The update wasn't installed", problem + " Nothing was changed.", true)
                }
                self.swap(to: newApp, work: work, r)
            }
        }
    }

    private func swap(to newApp: URL, work: URL, _ r: Release) {
        let fm = FileManager.default
        let app = Bundle.main.bundleURL
        do {
            _ = try fm.replaceItemAt(app, withItemAt: newApp, backupItemName: nil, options: [])
        } catch {
            try? fm.removeItem(at: work)
            hideProgress()
            return fail("The update wasn't installed", error.localizedDescription + " Nothing was changed.", true)
        }
        try? fm.removeItem(at: work)
        if autotestOut != nil { return finishTest("INSTALLED \(r.version)") }
        setProgress("Reopening VIQCAD…")
        // reopen the new copy once this one has quit
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", "while /bin/kill -0 \"$1\" 2>/dev/null; do /bin/sleep 0.2; done; /usr/bin/open \"$2\"", "sh",
                       String(ProcessInfo.processInfo.processIdentifier), app.path]
        try? p.run()
        NSApp.terminate(nil)
    }

    // MARK: helpers
    @discardableResult static func run(_ tool: String, _ args: [String]) -> Int32 {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: tool)
        p.arguments = args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return -1 }
        p.waitUntilExit()
        return p.terminationStatus
    }

    private func fail(_ title: String, _ text: String, _ user: Bool) {
        if autotestOut != nil { return finishTest("FAILED \(title): \(text)") }
        if user { tell(title, text) }
    }

    private func finishTest(_ line: String) {
        if let out = autotestOut { try? (line + "\n").write(toFile: out, atomically: true, encoding: .utf8) }
        NSApp.terminate(nil)
    }

    private func tell(_ title: String, _ text: String) {
        let a = NSAlert(); a.messageText = title; a.informativeText = text; a.addButton(withTitle: "OK")
        if let w = window { a.beginSheetModal(for: w, completionHandler: nil) } else { a.runModal() }
    }

    private var label: NSTextField?
    private func showProgress(_ text: String) {
        guard autotestOut == nil, let w = window else { return }
        let s = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 340, height: 92), styleMask: [.titled], backing: .buffered, defer: false)
        let v = NSView(frame: s.contentRect(forFrameRect: s.frame))
        let l = NSTextField(labelWithString: text)
        l.frame = NSRect(x: 20, y: 52, width: 300, height: 20)
        let bar = NSProgressIndicator(frame: NSRect(x: 20, y: 24, width: 300, height: 16))
        bar.isIndeterminate = true; bar.style = .bar; bar.startAnimation(nil)
        v.addSubview(l); v.addSubview(bar)
        s.contentView = v
        label = l; sheet = s
        w.beginSheet(s, completionHandler: nil)
    }
    private func setProgress(_ text: String) { label?.stringValue = text }
    private func hideProgress() {
        if let s = sheet { window?.endSheet(s) }
        sheet = nil; label = nil
    }
}
