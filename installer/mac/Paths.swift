// Where the Mac app keeps its files, its settings, and the start-at-login file (see main.swift).
import Foundation

let appName = "Markdown Notebook"
let bundleId = "io.github.markdown-notebook"
let openNotice = Notification.Name(bundleId + ".open")
let quitNotice = Notification.Name(bundleId + ".quit")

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

    var address: String {
        var port = Int(ProcessInfo.processInfo.environment["MARKDOWN_NOTEBOOK_PORT"] ?? "") ?? 0
        if port < 1 || port > 65535 { port = (settings()["port"] as? Int) ?? 8870 }
        return "http://127.0.0.1:\(port)"
    }

    var notesRoot: String? { settings()["notesRoot"] as? String }

    /// The settings and state folders, made private to this person (mode 700).
    func makeFolders() throws {
        let fm = FileManager.default
        for dir in [support, logs] {
            try fm.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        }
        _ = chmod(support, 0o700)
    }

    /// The environment the server and its setup run with: this person's settings and state folders.
    func serverEnvironment() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["MARKDOWN_NOTEBOOK_CONFIG"] = config
        env["MARKDOWN_NOTEBOOK_STATE_DIR"] = state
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

