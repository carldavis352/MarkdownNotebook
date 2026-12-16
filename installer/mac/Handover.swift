// How a second copy of the menu bar program hands its request to the copy that runs (see main.swift).
//
//   the lock      ~/Library/Application Support/Markdown Notebook/menu-bar.lock (mode 600): held
//                 with flock by the running copy, which writes its process id in it
//   --quit        SIGTERM to that process, only once its program is checked to be this one
//   open          "open" on a Unix socket beside the lock (mode 600); only this person's processes
//                 are listened to
//
// Both are in the settings folder, which only this person can open (mode 700), so no other
// account, and no app limited to its own sandbox, can reach them.
import Foundation
import Darwin

/// Takes the lock, and writes this process's id in it; nothing when another copy holds it.
func takeLock(_ path: String) -> Int32? {
    let fd = open(path, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0o600)
    if fd < 0 { return nil }
    if flock(fd, LOCK_EX | LOCK_NB) != 0 {
        close(fd)
        return nil
    }
    _ = fchmod(fd, 0o600)
    _ = ftruncate(fd, 0)
    let pid = Array("\(getpid())\n".utf8)
    _ = pid.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
    return fd
}

/// The running copy's process id, when the lock names a process that runs this same program.
func runningCopy(_ paths: Paths) -> pid_t? {
    guard let text = try? String(contentsOfFile: paths.lock, encoding: .utf8),
          let pid = pid_t(text.trimmingCharacters(in: .whitespacesAndNewlines)),
          pid > 1, pid != getpid() else { return nil }
    var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return nil }
    let theirs = URL(fileURLWithPath: String(cString: buffer)).resolvingSymlinksInPath().path
    let ours = URL(fileURLWithPath: paths.executable).resolvingSymlinksInPath().path
    return theirs == ours ? pid : nil
}

/// The socket's address; nothing when the path is too long for one.
private func socketAddress(_ path: String) -> sockaddr_un? {
    var address = sockaddr_un()
    let bytes = Array(path.utf8)
    guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
    address.sun_family = sa_family_t(AF_UNIX)
    address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
    return address
}

private func withAddress<T>(_ address: inout sockaddr_un, _ body: (UnsafePointer<sockaddr>, socklen_t) -> T) -> T {
    withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { body($0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
}

/// Asks the running copy to open the app in the browser; whether it could be asked.
func askToOpen(_ path: String) -> Bool {
    guard var address = socketAddress(path) else { return false }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    if fd < 0 { return false }
    defer { close(fd) }
    guard withAddress(&address, { connect(fd, $0, $1) }) == 0 else { return false }
    let message = Array("open\n".utf8)
    return message.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) } == message.count
}

/// The running copy's end of the socket: each "open" from this person's processes calls `onOpen`.
final class OpenRequests {
    private var source: DispatchSourceRead?

    func listen(_ path: String, onOpen: @escaping () -> Void) -> Bool {
        guard var address = socketAddress(path) else { return false }
        _ = unlink(path) // a copy that ended without cleaning up; this one holds the lock
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        if fd < 0 { return false }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        let old = umask(0o177)
        let bound = withAddress(&address) { bind(fd, $0, $1) }
        _ = umask(old)
        guard bound == 0, chmod(path, 0o600) == 0, Darwin.listen(fd, 4) == 0 else {
            close(fd)
            return false
        }
        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
        source.setEventHandler {
            let client = accept(fd, nil, nil)
            if client < 0 { return }
            defer { close(client) }
            var uid: uid_t = 0
            var gid: gid_t = 0
            guard getpeereid(client, &uid, &gid) == 0, uid == getuid() else { return }
            var wait = timeval(tv_sec: 1, tv_usec: 0)
            _ = setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
            var buffer = [UInt8](repeating: 0, count: 8)
            let count = read(client, &buffer, buffer.count)
            if count >= 4, buffer[0..<4].elementsEqual("open".utf8) { onOpen() }
        }
        source.setCancelHandler { close(fd) }
        source.resume()
        self.source = source
        return true
    }
}
