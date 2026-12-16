# Installing

## Windows

1. Download `markdown-notebook-setup-X.Y.Z.exe` from the latest [release](../../../releases).
2. Run it. It needs no administrator rights, and bundles its own Node.js 26, so you need not install Node.js.
3. It asks where your notes should live. To have them in the cloud, choose a folder inside OneDrive or Dropbox: see [Syncing with OneDrive, Dropbox and others](cloud-folder-sync.md). A folder that already holds Markdown notes is fine.
4. Markdown Notebook starts in the notification area (the tray). Click the icon to open it in your browser. Its menu can also open the notes folder, stop and start the server, show the log, and quit.

The settings are saved in `%LOCALAPPDATA%\Markdown Notebook\config.json`. To start it when you sign in, tick that box in the installer (it is on by default).

Uninstalling keeps your notes, and the settings and history in `%LOCALAPPDATA%\Markdown Notebook`.

### As a Windows service

Normally Markdown Notebook runs from its tray icon while you are signed in. To have it running from the moment Windows starts, signed in or not (to reach it from your phone over Tailscale, say), tick **Run it as a Windows service** in the installer. It is off by default, and it is the only part of the installer that needs an administrator.

**Think about who else uses this computer first.** The app has no sign-in: whoever can reach its port can read and change your notes. While it runs only from your tray icon, it runs only while you are signed in. As a service it runs from start-up, so other people with an account on this computer can open it too, while you are signed out or signed in alongside them. On a computer only you use, that changes nothing. Otherwise, keep the default.

1. Windows asks for an administrator (User Account Control, for "Windows PowerShell") once the files are installed.
2. A window asks which Windows account runs the service. Type the account it names (your own, such as `.\yourname`, or `MicrosoftAccount\you@example.com` if you sign in with a Microsoft account) and its password, then `Y` to let it run as a service. Windows keeps the password for the service; it is not written to any file.
3. The service starts. The tray icon no longer starts a server of its own: its menu says whether the service is running, and **Open Services** is where to stop or start it. **Show log** opens the service's logs (`%LOCALAPPDATA%\Markdown Notebook\service-logs`).

**How it is kept safe.** The step that runs as administrator is Windows' own PowerShell, given a script that is built into the installer, never a file from your folders: anything running as you could change those while Windows waits for an administrator. It copies [WinSW](https://github.com/winsw/winsw) 2.12.0 (the program that runs the app as a service) into `C:\Program Files\Markdown Notebook Service`, which only administrators can change, and checks it there against the SHA-256 the installer was built with (`installer/winsw.json`); it writes the service's definition there too, and starts, stops and removes the service with Windows' `sc.exe`. The service's path is quoted.

WinSW and `sc.exe` are started without the .NET settings in your environment (`DOTNET_…`, `COMPlus_…`, `CORECLR_…`, `COR_…`), and WinSW unpacks its runtime in that administrators-only folder, not your temporary folder. One thing remains that no installer can close: Windows hands the elevated PowerShell your environment, and .NET settings in it (such as a `COR_PROFILER`) could act on PowerShell itself before the script starts. That needs a program already running as you, on an account that can approve administrator prompts; such a program has other ways past those prompts too (Windows does not treat User Account Control as a security boundary).

**Why it runs as you, and only as you.** The service runs the app from your own folder (`%LOCALAPPDATA%\Programs\Markdown Notebook`), which you can change. Running as you, that gives nothing anyone could not already do as you, and the service reads and writes exactly what you can: notes in OneDrive or Documents, your settings, files that stay yours. As any other account (LocalSystem, LocalService, someone else's), changing those files would let whoever can change them act as that account, so the installer refuses: the account typed must be the one installing.

**One per computer.** The service has one name on the computer. If someone else on it already runs Markdown Notebook as a service, the option leaves theirs alone and says so; your tray icon and uninstall leave theirs alone too.

The service runs with Windows' own settings, not yours: version history needs Git for Windows installed for all users (its installer's default), so that `git` is on the system's `PATH`.

An update stops the service while it replaces the files, and sets it up and starts it again (each asks for an administrator). Unticking the option in an update, or uninstalling, removes the service and its folder in Program Files. A silent install (`/SILENT`) leaves the option off: it asks for an account, so it needs someone there. To stop or start it by hand, use Services, or `sc.exe stop MarkdownNotebook` as administrator.

For an install without questions, for example on a new computer:

```powershell
.\markdown-notebook-setup-X.Y.Z.exe /SILENT /NOTESDIR="C:\Users\you\OneDrive\Notes"
```

## Mac

The Mac app is built and checked automatically on GitHub's macOS machines for every release (it is installed from the disk image, started, and its server and menu bar program are tested), but it has not yet been tried by hand on a real Mac. If something doesn't work, please [open an issue](../../../issues); the [archive](#linux-and-macos) works on a Mac too.

1. Download `markdown-notebook-X.Y.Z-macos.dmg` from the latest [release](../../../releases). It runs on Macs with Apple silicon or Intel, on macOS 13.5 (Ventura) or newer, and bundles its own Node.js 26, so you need not install Node.js.
2. Open it, and drag **Markdown Notebook** to **Applications**.
3. Open it from Applications. The first time, macOS stops it, because it isn't notarized by Apple: see [Opening it the first time](#opening-it-the-first-time).
4. It asks where your notes should live: **Use Documents/Notes**, or **Choose a Folder…**. To have them in the cloud, choose a folder inside iCloud Drive, Dropbox, OneDrive or Google Drive for desktop: see [Syncing with OneDrive, Dropbox and others](cloud-folder-sync.md). A folder that already holds Markdown notes is fine. macOS may ask whether Markdown Notebook may open files in your Documents folder (or the cloud folder): allow it, or it can't read your notes.
5. Markdown Notebook starts in the menu bar (a note icon, at the top right of the screen) and opens in your browser. Its menu opens the app and the notes folder, shows the address, stops and starts the server, shows the log, turns **Start at login** on and off, and quits.

The settings are saved in `~/Library/Application Support/Markdown Notebook/config.json`, with the version history beside them; only you can open that folder. The server's log is `~/Library/Logs/Markdown Notebook/server.log`. The app listens only on this Mac (`127.0.0.1`), as on Windows.

**Start at login** writes `~/Library/LaunchAgents/io.github.markdown-notebook.plist`, which starts Markdown Notebook in the background (no browser) when you log in; macOS says a background item was added. Untick it to remove the file. It needs the app in Applications, not on the disk image.

**Updating:** quit Markdown Notebook from its menu, download the new disk image, and drag the app to Applications again, replacing the old one. Your notes, settings and history are kept. As with the first version, macOS may ask you to allow it again (it is signed ad hoc, so macOS sees each version as a new app).

**Removing:** untick **Start at login**, quit, and drag the app from Applications to the Trash. Your notes are never touched; the settings and history stay in `~/Library/Application Support/Markdown Notebook` until you delete that folder.

The MCP server for AI apps is in the app too: see [Using your notes from AI apps](mcp-server.md#setting-it-up-in-an-ai-app).

### Opening it the first time

The app is not signed with an Apple Developer ID or notarized by Apple (the project has no Apple developer account), so the first time you open it, macOS's Gatekeeper stops it and says it can't check the app for malicious software. To open it anyway, once for each version:

- **macOS 15 (Sequoia) and newer:** open it once and click **Done** when macOS refuses. Then open **System Settings**, **Privacy & Security**, scroll to **Security**, where it says "Markdown Notebook" was blocked, and click **Open Anyway**. Confirm with your password, and click **Open Anyway** again.
- **macOS 13 and 14:** in Applications, Control-click (or right-click) **Markdown Notebook**, choose **Open**, then **Open** in the message. The **Open Anyway** button in Privacy & Security works there too.

Before you do, [check the download](#checking-a-download): the release's `SHA256SUMS` and its build provenance attestation show the disk image was built from this repository by its release workflow. Don't turn Gatekeeper off, or remove the download's quarantine flag with Terminal commands: the steps above allow this one app only.

## Linux and macOS

On a Mac, the [Mac app](#mac) is simpler; the archive works there too. You need Node.js 24 or newer.

```sh
tar -xzf markdown-notebook-vX.Y.Z.tar.gz
cd markdown-notebook-vX.Y.Z
cp config.example.json config.json   # set notesRoot to your notes folder
./start.sh
```

Then open <http://127.0.0.1:8870>. For an always-on server, which the archive has setup and update scripts for, see [Running on a Linux server](server-setup.md). The settings can also live in `~/.config/markdown-notebook/config.json`, which is used first when it exists. To use another port, set `"port"` in the settings, or `MARKDOWN_NOTEBOOK_PORT`.

## Moving from an older install

Markdown Notebook replaces an earlier app that kept notes the same way. Its notebooks open as they are, and its settings and records keep working:

- **Its `config.json` works here.** Point Markdown Notebook at it (`MARKDOWN_NOTEBOOK_CONFIG`, or copy it to where the settings live). `notesRoot`, `port`, `bind`, `attachmentsDir`, `history`, `historyGitDir`, `historyBackupPath`, `historyBackupMinutes`, `historyShare` and `notebooksDir` mean what they meant. Its Google Drive keys are read as today's: `driveFolder` turns on Google Drive sync with that folder, asking Google for the whole Drive as that app did (`drive.enabled`, `drive.folderName`, `drive.scope: "full"`); `driveTokenPath`, `driveIntervalSeconds` and `driveExclude` are `drive.tokenPath`, `drive.intervalSeconds` and `drive.exclude`. Daily notes stay in `Calendar`, that app's folder for them, unless `dailyFolder` says otherwise. Templates stay where that app read them from, a `templates` folder inside a top-level folder, as older installs used: when the notebook has exactly one such folder and no `Templates` folder, it is used unless `templatesFolder` says otherwise (a notebook in its list of notebooks keeps it too). With several, none is chosen, and the start-up log asks you to set `templatesFolder`. A key under its new name wins over the old one.
- **The OAuth client file** may be in that app's shapes: a "Web application" client (it keeps the saved sign-in working; to sign in again you need a "Desktop app" client, see [Setting up Google Drive sync](google-drive-setup.md)), the client ID and secret as separate keys, or the `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` environment variables.
- **What it remembered is brought in once**, the first time the app starts, from beside that `config.json` (or from the state folder): the Google Drive sign-in, the folder it synced with and what the last sync agreed on (so the first sync carries on from there), the list of notebooks, each computer's version history switch, and peer sync's records, including a notebook that is a copy of one on another server. The last sync's record is only taken from beside that `config.json` (or `driveStatePath`), and only for files that are in the notebook now; a record for another folder is refused, and everything it leaves out is compared afresh, so nothing is deleted on its say-so. Only what the app doesn't have yet is brought in, each file is checked first, nothing is ever read from inside a notebook folder, and the old files are left where they were.
- **The start-up log says so in one line**, naming the old keys it read and what it brought in, never their values. A value that can't be used is a `WARNING` line instead: a `driveFolder` naming My Drive itself, for example, leaves Google Drive sync off, as Markdown Notebook syncs with one folder.
- **The MCP server** reads that app's `MCP_DATA_DIR`, `MCP_TOKEN_PATH` and `MCP_SECRETS_DIR` too (see [its settings](mcp-server.md#settings)). `DRIVE_FOLDER` and `DRIVE_TOKEN_PATH` for the old connect command are not used: `drive.folderName` and `drive.tokenPath` in `config.json` say the same for `npm run drive:connect`.

If `historyGitDir` is kept from that app's settings, Markdown Notebook carries on that version history: don't run both apps on the same notebook at once.

## Checking a download

The Windows installer isn't code-signed, so Windows SmartScreen may warn about it, and the Mac app isn't notarized (see [Opening it the first time](#opening-it-the-first-time)). Each release has a `SHA256SUMS` file and a build provenance attestation, which show the file was built from this repository by its release workflow.

```powershell
Get-FileHash .\markdown-notebook-setup-X.Y.Z.exe -Algorithm SHA256   # compare with SHA256SUMS
gh attestation verify .\markdown-notebook-setup-X.Y.Z.exe --repo carldavis352/MarkdownNotebook
```

On a Mac:

```sh
shasum -a 256 markdown-notebook-X.Y.Z-macos.dmg   # compare with SHA256SUMS
gh attestation verify markdown-notebook-X.Y.Z-macos.dmg --repo carldavis352/MarkdownNotebook
```
