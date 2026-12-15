# Installing

## Windows

1. Download `markdown-notebook-setup-X.Y.Z.exe` from the latest [release](../../../releases).
2. Run it. It needs no administrator rights, and bundles its own Node.js.
3. It asks where your notes should live. To have them in the cloud, choose a folder inside OneDrive or Dropbox: see [Syncing with OneDrive, Dropbox and others](cloud-folder-sync.md).
4. Markdown Notebook starts in the tray. Click the icon to open it in your browser.

Uninstalling keeps your notes.

## Linux and macOS

You need Node.js 24 or newer.

```sh
tar -xzf markdown-notebook-vX.Y.Z.tar.gz
cd markdown-notebook-vX.Y.Z
cp config.example.json config.json   # set notesRoot to your notes folder
./start.sh
```

Then open <http://127.0.0.1:8870>.

## Checking a download

The installer isn't code-signed, so Windows SmartScreen may warn about it. Each release has a `SHA256SUMS` file and a build provenance attestation, which show the file was built from this repository by its release workflow.

```powershell
Get-FileHash .\markdown-notebook-setup-X.Y.Z.exe -Algorithm SHA256   # compare with SHA256SUMS
gh attestation verify .\markdown-notebook-setup-X.Y.Z.exe --repo carldavis352/MarkdownNotebook
```
