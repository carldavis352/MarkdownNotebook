# Installing

## Windows

1. Download `markdown-notebook-setup-X.Y.Z.exe` from the latest [release](../../../releases).
2. Run it. It needs no administrator rights, and bundles its own Node.js 26, so you need not install Node.js.
3. It asks where your notes should live. To have them in the cloud, choose a folder inside OneDrive or Dropbox: see [Syncing with OneDrive, Dropbox and others](cloud-folder-sync.md). A folder that already holds Markdown notes is fine.
4. Markdown Notebook starts in the notification area (the tray). Click the icon to open it in your browser. Its menu can also open the notes folder, stop and start the server, show the log, and quit.

The settings are saved in `%LOCALAPPDATA%\Markdown Notebook\config.json`. To start it when you sign in, tick that box in the installer (it is on by default).

Uninstalling keeps your notes, and the settings and history in `%LOCALAPPDATA%\Markdown Notebook`.

### As a Windows service

Normally Markdown Notebook runs from its tray icon while you are signed in. To have it running from the moment Windows starts, signed in or not (to reach it from your phone over Tailscale, say), tick **Run it as a Windows service** in the installer. It is off by default, and it is the only part of the installer that needs an administrator:

1. Windows asks for an administrator (User Account Control) once the files are installed.
2. A window asks which Windows account runs the service. Type your own, such as `.\yourname` (or `MicrosoftAccount\you@example.com` if you sign in with a Microsoft account), and its password, then `Y` to let it run as a service. Windows keeps the password for the service; it is not written to any file.
3. The service starts. The tray icon no longer starts a server of its own: its menu says whether the service is running, and **Open Services** is where to stop or start it. **Show log** opens the service's logs (`%LOCALAPPDATA%\Markdown Notebook\service-logs`).

Why your own account: the service then reads and writes exactly what you can (notes in OneDrive or Documents, your settings in `%LOCALAPPDATA%`), and the files it makes are yours. It is never run as LocalSystem: the app has no sign-in and trusts whatever reaches its port, so as LocalSystem anyone using this computer could reach any file through it. LocalService, a built-in account with few rights, can't read folders in your profile; for notes and settings kept elsewhere, the definition can be written for it by hand, with `MARKDOWN_NOTEBOOK_CONFIG` and `MARKDOWN_NOTEBOOK_STATE_DIR` set to a settings file and a folder it may use (`node\node.exe app\server\dist\service.js --write-xml service\MarkdownNotebookService.xml --app-dir <the app's folder> --account LocalService`, then, as administrator, `service\MarkdownNotebookService.exe install` and `service\MarkdownNotebookService.exe start`: the account is in the definition, so nothing is asked).

The service runs with Windows' own settings, not yours: version history needs Git for Windows installed for all users (its installer's default), so that `git` is on the system's `PATH`.

An update stops the service while it replaces the files, and starts it again (each asks for an administrator). Unticking the option in an update, or uninstalling, removes the service. A silent install (`/SILENT`) leaves the option off: it asks for an account, so it needs someone there.

The service is run by [WinSW](https://github.com/winsw/winsw) 2.12.0, pinned by its SHA-256 in `installer/winsw.json` and checked when the installer is built. By hand, as administrator, in the app's `service` folder: `service.cmd stop`, `service.cmd start`, `service.cmd uninstall`.

For an install without questions, for example on a new computer:

```powershell
.\markdown-notebook-setup-X.Y.Z.exe /SILENT /NOTESDIR="C:\Users\you\OneDrive\Notes"
```

## Linux and macOS

You need Node.js 24 or newer.

```sh
tar -xzf markdown-notebook-vX.Y.Z.tar.gz
cd markdown-notebook-vX.Y.Z
cp config.example.json config.json   # set notesRoot to your notes folder
./start.sh
```

Then open <http://127.0.0.1:8870>. For an always-on server, which the archive has setup and update scripts for, see [Running on a Linux server](server-setup.md). The settings can also live in `~/.config/markdown-notebook/config.json`, which is used first when it exists. To use another port, set `"port"` in the settings, or `MARKDOWN_NOTEBOOK_PORT`.

## Checking a download

The installer isn't code-signed, so Windows SmartScreen may warn about it. Each release has a `SHA256SUMS` file and a build provenance attestation, which show the file was built from this repository by its release workflow.

```powershell
Get-FileHash .\markdown-notebook-setup-X.Y.Z.exe -Algorithm SHA256   # compare with SHA256SUMS
gh attestation verify .\markdown-notebook-setup-X.Y.Z.exe --repo carldavis352/MarkdownNotebook
```
