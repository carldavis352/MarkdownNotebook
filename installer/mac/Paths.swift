// Where the Mac app keeps its files, its settings, and the start-at-login file (see main.swift).
import Foundation

let appName = "Markdown Notebook"
let bundleId = "io.github.markdown-notebook"

/// Where everything is. `HOME` is honoured, so a test can run with a home of its own.
struct Paths {
    let home: String
    let resources: String
    let executable: String

    init() {
        let env = ProcessInfo.processInfo.environment
        if let h = env["HOME"], h.hasPrefix("/") { home = h } else { home = NSHomeDirectory() }
        resources = Bundle.main.resourcePath ?? ""
        executable = Bundle.main.executablePath ?? CommandLine.arguments[0]
    }

    var support: String { home + "/Library/Application Support/" + appName }
    var logs: String { home + "/Library/Logs/" + appName }
    var log: String { logs + "/server.log" }
    var lock: String { support + "/menu-bar.lock" }
    var socket: String { support + "/menu-bar.sock" }
    var launchAgent: String { home + "/Library/LaunchAgents/" + bundleId + ".plist" }

    var config: String {
        let given = ProcessInfo.processInfo.environment["MARKDOWN_NOTEBOOK_CONFIG"] ?? ""
        return given.isEmpty ? support + "/config.json" : given
    }

    var state: String {
        let given = ProcessInfo.processInfo.environment["MARKDOWN_NOTEBOOK_STATE_DIR"] ?? ""
        return given.isEmpty ? support : given
    }

    static var arch: String {
        #if arch(arm64)
        return "arm64"
        #else
        return "x86_64"
        #endif
    }

    var app: String { resources + "/app" }
    var node: String { resources + "/node/" + Paths.arch + "/node" }
    var server: String { app + "/server/dist/server.js" }
    var setup: String { app + "/server/dist/setup.js" }

    /// The settings file, or nothing when it isn't there or can't be read.
    func settings() -> [String: Any] {
        guard let data = FileManager.default.contents(atPath: config),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return json
    }

    /// The port: MARKDOWN_NOTEBOOK_PORT, or "port" in the settings, from 1024 to 65535; else 8870.
    var port: Int {
        let usable = 1024...65535
        if let given = Int(ProcessInfo.processInfo.environment["MARKDOWN_NOTEBOOK_PORT"] ?? ""), usable.contains(given) { return given }
        guard let set = settings()["port"] else { return 8870 }
        if let port = set as? Int, usable.contains(port) { return port }
        FileHandle.standardError.write(Data("\"port\" in \(config) is not a number from 1024 to 65535: using 8870.\n".utf8))
        return 8870
    }

    /// Where the server answers on this computer: an address it listens on ("bind" in the settings),
    /// this computer's own first (as Address in installer/MarkdownNotebook.cs).
    var address: String { "http://\(Paths.host(settings()["bind"])):\(port)" }

    /// The first loopback address in "bind" (127.x, ::1 or localhost); else 127.0.0.1 for one that
    /// means every address (0.0.0.0, ::); else the first one, such as a Tailscale address. Only IP
    /// addresses and localhost are taken from it; with none of those, 127.0.0.1.
    static func host(_ bind: Any?) -> String {
        let list: [String]
        if let one = bind as? String {
            list = [one]
        } else if let many = bind as? [Any] {
            list = many.compactMap { $0 as? String }
        } else {
            list = ["127.0.0.1"]
        }
        var first: String?
        var every = false
        for given in list {
            let a = given.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
            if a == "localhost" { return a }
            guard let found = urlHost(a) else { continue }
            if found.loopback { return found.host }
            if found.every { every = true }
            if first == nil { first = found.host }
        }
        return every ? "127.0.0.1" : (first ?? "127.0.0.1")
    }

    /// An IP address as the host of a URL (IPv6 in brackets, a zone id's % encoded), with whether it
    /// is loopback or means every address; nil for anything else.
    static func urlHost(_ text: String) -> (host: String, loopback: Bool, every: Bool)? {
        let parts = text.split(separator: "%", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
        let address = parts[0]
        let zone: String? = parts.count > 1 ? parts[1] : nil
        if address.contains(":") {
            if let zone = zone {
                let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789._-")
                guard !zone.isEmpty, zone.count <= 64, zone.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { return nil }
            }
            var v6 = in6_addr()
            guard inet_pton(AF_INET6, address, &v6) == 1 else { return nil }
            var buffer = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
            guard inet_ntop(AF_INET6, &v6, &buffer, socklen_t(buffer.count)) != nil else { return nil }
            let canonical = String(cString: buffer)
            return ("[" + address + (zone.map { "%25" + $0 } ?? "") + "]", canonical == "::1", canonical == "::")
        }
        guard zone == nil, address.split(separator: ".", omittingEmptySubsequences: false).count == 4 else { return nil }
        var v4 = in_addr()
        guard inet_pton(AF_INET, address, &v4) == 1 else { return nil }
        let value = UInt32(bigEndian: v4.s_addr)
        return (address, value >> 24 == 127, value == 0)
    }

    var notesRoot: String? { settings()["notesRoot"] as? String }

    /// The settings and state folders, made private to this person (mode 700).
    func makeFolders() throws {
        let fm = FileManager.default
        for dir in [support, logs] {
            try fm.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        }
        // Made before, perhaps by something else: private all the same.
        _ = chmod(support, 0o700)
        _ = chmod(logs, 0o700)
    }

    /// The environment the server and its setup run with: this person's settings and state folders.
    func serverEnvironment() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["MARKDOWN_NOTEBOOK_CONFIG"] = config
        env["MARKDOWN_NOTEBOOK_STATE_DIR"] = state
        // The port this program checked and waits on, so the server listens on that one.
        env["MARKDOWN_NOTEBOOK_PORT"] = String(port)
        return env
    }
}

// MARK: - Start at login

/// The start-at-login file: launchd runs this program with --background when this person logs in.
func launchAgentPlist(_ executable: String) -> Data? {
    let agent: [String: Any] = [
        "Label": bundleId,
        "ProgramArguments": [executable, "--background"],
        "RunAtLoad": true,
        "LimitLoadToSessionType": "Aqua",
        "ProcessType": "Interactive",
    ]
    return try? PropertyListSerialization.data(fromPropertyList: agent, format: .xml, options: 0)
}

/// The program a start-at-login file runs, when there is one.
func launchAgentProgram(_ file: String) -> String? {
    guard let data = FileManager.default.contents(atPath: file),
          let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          let args = plist["ProgramArguments"] as? [String] else { return nil }
    return args.first
}

func writeLaunchAgent(_ paths: Paths) -> Bool {
    guard let data = launchAgentPlist(paths.executable) else { return false }
    let dir = (paths.launchAgent as NSString).deletingLastPathComponent
    do {
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        try data.write(to: URL(fileURLWithPath: paths.launchAgent), options: .atomic)
        return true
    } catch {
        return false
    }
}

func removeLaunchAgent(_ paths: Paths) {
    try? FileManager.default.removeItem(atPath: paths.launchAgent)
}

