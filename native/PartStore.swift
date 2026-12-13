import Cocoa
import WebKit

// The VEX IQ parts a person made from their own VEX download (src/feat-parts.js). VEX's models aren't ours to share,
// so the app ships without them; converted parts are kept here, outside the app, so updates don't touch them:
//   ~/Library/Application Support/VIQCAD/parts/<id>.js   (CAD_PART(id,"<base64>"), the same format as tools/build-parts)
//   ~/Library/Application Support/VIQCAD/parts/catalog.json  (only parts VEX added after this copy of VIQCAD)
// The page talks to it through the "parts" message handler (list, save, catalog, clear; each answers) and reads part
// files back through viqcad-parts://local/<id>.js.
final class PartStore: NSObject, WKScriptMessageHandlerWithReply, WKURLSchemeHandler {
    static let scheme = "viqcad-parts"

    let dir: URL = {
        // developer self-test only: keep test parts out of the real folder
        let env = ProcessInfo.processInfo.environment
        if env["VIQCAD_SELFTEST"] != nil, let d = env["VIQCAD_PARTS_DIR"], !d.isEmpty { return URL(fileURLWithPath: d, isDirectory: true) }
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("VIQCAD", isDirectory: true).appendingPathComponent("parts", isDirectory: true)
    }()

    private func safe(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 64 && id.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) != nil && !id.hasPrefix(".")
    }

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let cmd = body["cmd"] as? String else { replyHandler(nil, "bad message"); return }
        let fm = FileManager.default
        do {
            switch cmd {
            case "list":
                var ids: [String] = []
                if let names = try? fm.contentsOfDirectory(atPath: dir.path) {
                    for n in names where n.hasSuffix(".js") { let id = String(n.dropLast(3)); if safe(id) { ids.append(id) } }
                }
                var catalog: Any = []
                if let d = try? Data(contentsOf: dir.appendingPathComponent("catalog.json")),
                   let j = try? JSONSerialization.jsonObject(with: d), j is [Any] { catalog = j }
                replyHandler(["ids": ids.sorted(), "catalog": catalog], nil)
            case "save":
                guard let id = body["id"] as? String, safe(id), let b64 = body["b64"] as? String,
                      b64.range(of: "^[A-Za-z0-9+/=]+$", options: .regularExpression) != nil else { replyHandler(nil, "bad part"); return }
                try fm.createDirectory(at: dir, withIntermediateDirectories: true)
                let js = "CAD_PART(\"\(id)\",\"\(b64)\");\n"
                try Data(js.utf8).write(to: dir.appendingPathComponent(id + ".js"), options: .atomic)
                replyHandler(true, nil)
            case "catalog":
                guard let s = body["json"] as? String, let d = s.data(using: .utf8),
                      (try? JSONSerialization.jsonObject(with: d)) is [Any] else { replyHandler(nil, "bad catalogue"); return }
                try fm.createDirectory(at: dir, withIntermediateDirectories: true)
                try d.write(to: dir.appendingPathComponent("catalog.json"), options: .atomic)
                replyHandler(true, nil)
            case "clear":
                if let names = try? fm.contentsOfDirectory(atPath: dir.path) {
                    for n in names where n.hasSuffix(".js") || n == "catalog.json" { try? fm.removeItem(at: dir.appendingPathComponent(n)) }
                }
                replyHandler(true, nil)
            default:
                replyHandler(nil, "unknown command")
            }
        } catch {
            replyHandler(nil, error.localizedDescription)
        }
    }

    // viqcad-parts://local/<id>.js
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { task.didFailWithError(URLError(.badURL)); return }
        let name = url.lastPathComponent
        let id = name.hasSuffix(".js") ? String(name.dropLast(3)) : ""
        guard url.host == "local", safe(id), let data = try? Data(contentsOf: dir.appendingPathComponent(id + ".js")) else {
            task.didFailWithError(URLError(.fileDoesNotExist)); return
        }
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                   headerFields: ["Content-Type": "text/javascript; charset=utf-8", "Content-Length": String(data.count)])!
        task.didReceive(resp)
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
