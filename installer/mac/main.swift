// MarkdownNotebook: Markdown Notebook in the Mac menu bar.
//
// Starts the server (the bundled Node.js running Resources/app/server/dist/server.js) in the
// background, opens the app in the browser once it answers, and stops the server when you quit.
// The server watches a pipe held by this program, so it stops too if this program is ended some
// other way. It does what the Windows tray program (installer/MarkdownNotebook.cs) does.
//
//   MarkdownNotebook                       start, or if already running just open the browser
//   MarkdownNotebook --background          start without opening the browser (start at login)
//   MarkdownNotebook --quit                ask a running one to quit, and wait for it
//   MarkdownNotebook --self-test           check this copy's files and exit (used by CI)
//   MarkdownNotebook --launch-agent-plist  print the start-at-login file it would write
//
// Settings and state: ~/Library/Application Support/Markdown Notebook (only this person can open
// it). The server's log: ~/Library/Logs/Markdown Notebook/server.log.
//
// Compiled with Paths.swift, Handover.swift and MenuBar.swift by scripts/build-mac-app.ts with swiftc, for Apple
// silicon and Intel; no other packages.
import AppKit
import CryptoKit
import Darwin

// MARK: - Checks

func sha256(_ file: String) -> String? {
    guard let data = FileManager.default.contents(atPath: file) else { return nil }
    return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

/// The bundled Node.js for this Mac matches the SHA-256 recorded when the app was built.
func nodeProblem(_ paths: Paths) -> String? {
    guard let data = FileManager.default.contents(atPath: paths.resources + "/node/node.json"),
          let pins = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return "node/node.json is missing" }
    for arch in ["arm64", "x86_64"] {
        guard let want = pins[arch] as? String else { return "node/node.json has no \(arch) hash" }
        let have = sha256(paths.resources + "/node/" + arch + "/node")
        if have != want { return "the bundled Node.js for \(arch) does not match its hash" }
    }
    return nil
}

/// Runs a program (an argument list, no shell) and returns its exit status and output.
func run(_ program: String, _ args: [String], env: [String: String]? = nil, cwd: String? = nil) -> (Int32, String) {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: program)
    p.arguments = args
    if let env = env { p.environment = env }
    if let cwd = cwd { p.currentDirectoryURL = URL(fileURLWithPath: cwd) }
    let out = Pipe()
    p.standardOutput = out
    p.standardError = out
    p.standardInput = FileHandle.nullDevice
    do { try p.run() } catch { return (-1, error.localizedDescription) }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return (p.terminationStatus, String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
}

/// `--self-test`: the files are there and unchanged, the settings load, and the start-at-login
/// file can be written, read back and removed (in this HOME). Starts no server, shows nothing.
func selfTest() -> Int32 {
    let paths = Paths()
    var failed = false
    func check(_ ok: Bool, _ what: String) {
        print((ok ? "ok    " : "FAIL  ") + what)
        if !ok { failed = true }
    }
    let fm = FileManager.default
    check(fm.isExecutableFile(atPath: paths.node), "the bundled Node.js for \(Paths.arch) is there")
    check(fm.fileExists(atPath: paths.server) && fm.fileExists(atPath: paths.setup), "the server is there")
    let problem = nodeProblem(paths)
    check(problem == nil, problem ?? "the bundled Node.js matches its hash")
    let (status, version) = run(paths.node, ["--version"])
    check(status == 0 && version.hasPrefix("v"), "the bundled Node.js runs (\(version))")
    _ = paths.settings()
    check(paths.address.hasPrefix("http://") && paths.address.hasSuffix(":\(paths.port)"), "the settings load: \(paths.address), \(paths.config)")
    do {
        try paths.makeFolders()
        let mode = (try fm.attributesOfItem(atPath: paths.support)[.posixPermissions] as? NSNumber)?.intValue
        check(mode == 0o700, "the settings folder is private to this person")
    } catch {
        check(false, "the settings folder can be made: \(error.localizedDescription)")
    }
    let existed = fm.fileExists(atPath: paths.launchAgent)
    if existed {
        check(launchAgentProgram(paths.launchAgent) != nil, "the start-at-login file there can be read (left as it is)")
    } else {
        check(writeLaunchAgent(paths), "the start-at-login file can be written")
        check(launchAgentProgram(paths.launchAgent) == paths.executable, "it starts this program")
        removeLaunchAgent(paths)
        check(!fm.fileExists(atPath: paths.launchAgent), "and can be removed")
    }
    print(failed ? "self-test failed" : "self-test passed")
    return failed ? 1 : 0
}

// MARK: - Start

func start() -> Int32 {
    let args = CommandLine.arguments.dropFirst()
    if args.contains("--self-test") { return selfTest() }
    let paths = Paths()
    if args.contains("--launch-agent-plist") {
        guard let data = launchAgentPlist(paths.executable) else { return 1 }
        FileHandle.standardOutput.write(data)
        return 0
    }
    let quit = args.contains("--quit")
    let background = args.contains("--background")
    do { try paths.makeFolders() } catch {
        FileHandle.standardError.write(Data("Cannot make \(paths.support): \(error.localizedDescription)\n".utf8))
        return 1
    }
    // One copy runs for each person: the one holding the lock. Others hand their request to it (Handover.swift).
    guard let lock = takeLock(paths.lock) else {
        if !quit {
            if !background && !askToOpen(paths.socket) {
                FileHandle.standardError.write(Data("Markdown Notebook is already running, but could not be asked to open.\n".utf8))
            }
            return 0
        }
        guard let pid = runningCopy(paths), kill(pid, SIGTERM) == 0 else {
            FileHandle.standardError.write(Data("The running Markdown Notebook could not be found, or is another copy of the app.\n".utf8))
            return 1
        }
        for _ in 0..<150 {
            usleep(100_000)
            if let fd = takeLock(paths.lock) { close(fd); return 0 }
        }
        return 1
    }
    defer { close(lock) }
    if quit { return 0 }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let delegate = MenuBar(openWhenReady: !background)
    app.delegate = delegate
    app.run()
    return 0
}

exit(start())
