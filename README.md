# Markdown Notebook

A note-taking app for plain Markdown files, on your own computer.

- Your notes are ordinary `.md` files in a folder you choose. Open them in any editor, back them up however you like, and keep using them if you stop using this app.
- Folders, search, daily notes, wikilinks and attachments, with a live-preview Markdown editor.
- Optional version history, kept with git.
- Sync between computers by putting your notes in a folder OneDrive, Dropbox or Google Drive for desktop already syncs, or with the built-in Google Drive sync.
- Works offline. No account, no telemetry.

> **Status:** early. The app is being built piece by piece; see the [roadmap](docs/roadmap.md). So far: notes and folders, a live-preview editor, and a Windows installer with a tray icon.

![Markdown Notebook editing a note in Live mode, beside the folder tree of an invented demo notebook](docs/images/editor-live.png)

The [user guide](docs/user-guide.md) explains how it works and what it does.

## Install

Download the latest Windows installer from [Releases](../../releases). On Linux and macOS, use the `.tar.gz` there with Node.js 24. See [Installing](docs/install.md).

## Where to run it

On your Windows PC, or on your own always-on Linux server (an Oracle Cloud Always Free VM works well) that every device opens over Tailscale. See [Choosing a setup](docs/choosing-a-setup.md) and [Running on a Linux server](docs/server-setup.md).

## Syncing your notes

- **Any cloud folder (simplest):** [Syncing with OneDrive, Dropbox and others](docs/cloud-folder-sync.md)
- **Google Drive, built in (needed on a Linux server, which has no Drive desktop app):** [Setting up Google Drive sync](docs/google-drive-setup.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE)
