# Installing

## Windows

1. Download `markdown-notebook-setup-X.Y.Z.exe` from the latest [release](../../../releases).
2. Run it. It needs no administrator rights, and bundles its own Node.js 26, so you need not install Node.js.
3. It asks where your notes should live. To have them in the cloud, choose a folder inside OneDrive or Dropbox: see [Syncing with OneDrive, Dropbox and others](cloud-folder-sync.md). A folder that already holds Markdown notes is fine.
4. Markdown Notebook starts in the notification area (the tray). Click the icon to open it in your browser. Its menu can also open the notes folder, stop and start the server, show the log, and quit.

The settings are saved in `%LOCALAPPDATA%\Markdown Notebook\config.json`. To start it when you sign in, tick that box in the installer (it is on by default).

Uninstalling keeps your notes, and the settings and history in `%LOCALAPPDATA%\Markdown Notebook`.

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
