// The menu bar icon and its menu, and the server it runs (see main.swift).
import AppKit

// MARK: - The menu bar program

final class MenuBar: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let paths = Paths()
    var openWhenReady: Bool
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    let startStop = NSMenuItem(title: "Stop the server", action: #selector(MenuBar.toggleServer), keyEquivalent: "")
    let addressItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    let atLogin = NSMenuItem(title: "Start at login", action: #selector(MenuBar.toggleAtLogin), keyEquivalent: "")
    var server: Process?
    var serverInput: Pipe?
    let log = LogFile()
    let openRequests = OpenRequests()
    var termSource: DispatchSourceSignal?
    var ready = false
    var stopping = false
    var quitting = false

    init(openWhenReady: Bool) {
        self.openWhenReady = openWhenReady
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let fm = FileManager.default
        guard fm.isExecutableFile(atPath: paths.node), fm.fileExists(atPath: paths.server) else {
            say("Markdown Notebook's files are missing. Download it again.")
            NSApp.terminate(nil)
            return
        }
        do { try paths.makeFolders() } catch {
            say("The folder for Markdown Notebook's settings could not be made: \(error.localizedDescription)")
            NSApp.terminate(nil)
            return
        }
        if paths.notesRoot == nil && !chooseNotesFolder() {
            NSApp.terminate(nil)
            return
        }
        // The app was moved since start at login was turned on: the file follows it.
        if let program = launchAgentProgram(paths.launchAgent), program != paths.executable, !isTemporaryCopy() {
            _ = writeLaunchAgent(paths)
        }
        log.open(paths.log)

        let menu = NSMenu()
        menu.delegate = self
        menu.addItem(NSMenuItem(title: "Open Markdown Notebook", action: #selector(openApp), keyEquivalent: "o"))
        menu.addItem(NSMenuItem(title: "Open notes folder", action: #selector(openFolder), keyEquivalent: ""))
        menu.addItem(.separator())
        addressItem.isEnabled = false
        menu.addItem(addressItem)
        menu.addItem(startStop)
        menu.addItem(NSMenuItem(title: "Show log", action: #selector(showLog), keyEquivalent: ""))
        menu.addItem(atLogin)
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "Quit Markdown Notebook", action: #selector(quit), keyEquivalent: "q"))
        for entry in menu.items where entry.action != nil { entry.target = self }
        item.menu = menu
        if let button = item.button {
            if let image = NSImage(systemSymbolName: "note.text", accessibilityDescription: appName) {
                image.isTemplate = true
                button.image = image
            } else {
                button.title = "MN"
            }
            button.toolTip = appName
        }

        // A second copy's requests (Handover.swift): open on the socket, quit with SIGTERM.
        if !openRequests.listen(paths.socket, onOpen: { [weak self] in self?.openApp() }) {
            log.note("A second start cannot ask this one to open the app: \(paths.socket) could not be made.")
        }
        signal(SIGTERM, SIG_IGN)
        let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        term.setEventHandler { [weak self] in self?.quit() }
        term.resume()
        termSource = term
        startServer()
    }

    /// Opening the app again (Finder, Launchpad, Spotlight) while it runs opens the browser.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openApp()
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        quitting = true
        stopServer(wait: true)
    }

    func menuWillOpen(_ menu: NSMenu) {
        addressItem.title = "Address: " + paths.address
        atLogin.state = FileManager.default.fileExists(atPath: paths.launchAgent) ? .on : .off
    }

    /// The first start: where the notes are kept, written to the settings by the app's setup script.
    func chooseNotesFolder() -> Bool {
        NSApp.activate(ignoringOtherApps: true)
        let suggested = paths.home + "/Documents/Notes"
        while true {
            let alert = NSAlert()
            alert.messageText = "Where should your notes be kept?"
            alert.informativeText = "Each note is a plain Markdown (.md) file in a folder you choose. To have your notes in the cloud and on your other computers, choose a folder that iCloud Drive, Dropbox, OneDrive or Google Drive for desktop syncs.\n\nA folder that already has Markdown notes is fine; nothing in it is changed or deleted. It is kept when Markdown Notebook is updated or removed.\n\nSuggested: " + suggested
            alert.addButton(withTitle: "Use Documents/Notes")
            alert.addButton(withTitle: "Choose a Folder…")
            alert.addButton(withTitle: "Quit")
            var folder: String
            switch alert.runModal() {
            case .alertFirstButtonReturn:
                folder = suggested
            case .alertSecondButtonReturn:
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = false
                panel.canCreateDirectories = true
                panel.allowsMultipleSelection = false
                panel.prompt = "Use This Folder"
                panel.message = "Choose the folder for your notes."
                panel.directoryURL = URL(fileURLWithPath: paths.home + "/Documents")
                guard panel.runModal() == .OK, let url = panel.url else { continue }
                folder = url.path
            default:
                return false
            }
            folder = (folder as NSString).standardizingPath
            if let problem = notesFolderProblem(folder) {
                say(problem)
                continue
            }
            let (status, output) = run(paths.node, [paths.setup, "--notes-root", folder], env: paths.serverEnvironment(), cwd: paths.app)
            if status == 0 { return true }
            say("The folder \(folder) could not be used. \(output)")
        }
    }

    /// Why a folder can't hold the notes, or nothing.
    func notesFolderProblem(_ folder: String) -> String? {
        let bundle = Bundle.main.bundlePath
        if !folder.hasPrefix("/") || folder == "/" || folder == paths.home || folder.contains("\"") {
            return "Choose a folder with a full path, like Documents/Notes, and not a whole disk or your home folder."
        }
        if folder == bundle || folder.hasPrefix(bundle + "/") {
            return "Choose a folder outside the app: the app is replaced with each update."
        }
        return nil
    }

    /// Running from the disk image, or from a copy macOS made because it was opened from Downloads.
    func isTemporaryCopy() -> Bool {
        let bundle = Bundle.main.bundlePath
        return bundle.hasPrefix("/Volumes/") || bundle.contains("/AppTranslocation/")
    }

    // MARK: The server

    func startServer() {
        if server != nil || quitting { return }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: paths.node)
        p.arguments = [paths.server]
        p.currentDirectoryURL = URL(fileURLWithPath: paths.app)
        var env = paths.serverEnvironment()
        env["MARKDOWN_NOTEBOOK_PARENT"] = "stdin" // the server stops when this pipe closes
        p.environment = env
        let input = Pipe()
        let output = Pipe()
        p.standardInput = input
        p.standardOutput = output
        p.standardError = output
        let log = self.log
        output.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil } else { log.write(data) }
        }
        p.terminationHandler = { [weak self] stopped in
            DispatchQueue.main.async { self?.serverStopped(stopped) }
        }
        do { try p.run() } catch {
            say("The server could not be started: \(error.localizedDescription)")
            return
        }
        server = p
        serverInput = input
        ready = false
        stopping = false
        startStop.title = "Stop the server"
        item.button?.toolTip = appName
        guard let health = URL(string: paths.address + "/api/health") else { return }
        DispatchQueue.global().async {
            for _ in 0..<150 where p.isRunning {
                if answers(health) {
                    DispatchQueue.main.async { [weak self] in self?.serverReady(p) }
                    return
                }
                usleep(200_000)
            }
        }
    }

    func stopServer(wait: Bool = false) {
        guard let p = server else { return }
        stopping = true
        ready = false
        try? serverInput?.fileHandleForWriting.close()
        let ended = { () -> Bool in
            for _ in 0..<50 where p.isRunning { usleep(100_000) }
            return !p.isRunning
        }
        if wait {
            if !ended() { p.terminate() }
        } else {
            DispatchQueue.global().async { if !ended() { p.terminate() } }
        }
    }

    func serverReady(_ started: Process) {
        guard server === started else { return }
        ready = true
        if openWhenReady { openApp() }
    }

    func serverStopped(_ stopped: Process) {
        if server !== stopped { return }
        server = nil
        serverInput = nil
        ready = false
        if quitting { return }
        startStop.title = "Start the server"
        item.button?.toolTip = appName + " (stopped)"
        if !stopping {
            say("The server stopped. If another program uses its port, set \"port\" in config.json (in ~/Library/Application Support/Markdown Notebook). \"Show log\" has the details.")
        }
        stopping = false
    }

    // MARK: Menu actions

    @objc func openApp() {
        // Asked for before the server answers: opened as soon as it does.
        if ready, let url = URL(string: paths.address) {
            NSWorkspace.shared.open(url)
        } else {
            openWhenReady = true
            startServer()
        }
    }

    @objc func openFolder() {
        var isDir: ObjCBool = false
        if let dir = paths.notesRoot, FileManager.default.fileExists(atPath: dir, isDirectory: &isDir), isDir.boolValue {
            NSWorkspace.shared.open(URL(fileURLWithPath: dir))
        } else {
            openApp()
        }
    }

    @objc func toggleServer() {
        if server != nil { stopServer() } else { startServer() }
    }

    @objc func showLog() {
        NSWorkspace.shared.open(URL(fileURLWithPath: paths.log))
    }

    @objc func toggleAtLogin() {
        if FileManager.default.fileExists(atPath: paths.launchAgent) {
            removeLaunchAgent(paths)
        } else if isTemporaryCopy() {
            say("Move Markdown Notebook to your Applications folder first, then open it from there and turn this on.")
        } else if !writeLaunchAgent(paths) {
            say("Start at login could not be turned on: \(paths.launchAgent) could not be written.")
        }
    }

    @objc func quit() {
        if quitting { return }
        quitting = true
        stopServer(wait: true)
        NSApp.terminate(nil)
    }

    func say(_ text: String) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = appName
        alert.informativeText = text
        alert.runModal()
    }
}


/// The server's log: each line with the time. Written from the thread that reads the server's output.
final class LogFile {
    private var handle: FileHandle?
    private let lock = NSLock()

    /// Kept across starts; when it passes 5 MB it becomes server.log.1 (replacing the one before).
    func open(_ path: String) {
        let fm = FileManager.default
        if let size = (try? fm.attributesOfItem(atPath: path)[.size] as? NSNumber)?.intValue, size > 5_000_000 {
            _ = try? fm.removeItem(atPath: path + ".1")
            _ = try? fm.moveItem(atPath: path, toPath: path + ".1")
        }
        if !fm.fileExists(atPath: path) {
            _ = fm.createFile(atPath: path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        _ = chmod(path, 0o600)
        handle = FileHandle(forWritingAtPath: path)
        handle?.seekToEndOfFile()
        note("Markdown Notebook started")
    }

    func note(_ line: String) {
        write(Data(line.utf8))
    }

    func write(_ data: Data) {
        let stamp = DateFormatter.localizedString(from: Date(), dateStyle: .short, timeStyle: .medium)
        let text = String(decoding: data, as: UTF8.self)
            .split(separator: "\n", omittingEmptySubsequences: true)
            .map { "\(stamp) \($0)\n" }
            .joined()
        lock.lock()
        handle?.write(Data(text.utf8))
        lock.unlock()
    }
}

/// Whether the app answers at its health address (no proxy, a short wait).
func answers(_ url: URL) -> Bool {
    final class Answer { var yes = false }
    let config = URLSessionConfiguration.ephemeral
    config.connectionProxyDictionary = [:]
    config.timeoutIntervalForRequest = 2
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }
    let answer = Answer()
    let done = DispatchSemaphore(value: 0)
    session.dataTask(with: url) { data, _, _ in
        if let data = data, String(decoding: data, as: UTF8.self).contains("\"markdown-notebook\"") { answer.yes = true }
        done.signal()
    }.resume()
    done.wait()
    return answer.yes
}
