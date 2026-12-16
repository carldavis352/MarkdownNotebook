# Markdown Notebook

A note-taking app for plain Markdown files, on your own computer or your own server.

![Markdown Notebook editing a note in Live mode, beside the folder tree of an invented demo notebook](docs/images/editor-live.png)

## What it does

- **Your notes are plain files.** Each note is an ordinary `.md` file in a folder you choose, with optional properties (YAML frontmatter). Open them in any editor, Obsidian included, and keep them if you stop using this app.
- **Four ways to see a note:** Blocks (the note as cards, also on a freeform board you arrange), Preview, Live (edit it while it looks like the preview) and Source.
- **Find your way around:** folders, tabs and split panes, full-text search, Ctrl+O to find or create a note, tags, daily notes and templates, `[[wikilinks]]` and backlinks kept right when a note is renamed or moved.
- **Attachments:** any file; pictures, recordings, videos and PDFs show in the note.
- **Version history** with git, kept outside the notes folder: see and restore earlier versions, deleted notes included.
- **Several notebooks**, each in its own folder, with its own settings and history.
- **A recommended layout, if you want one:** `Atlas` for knowledge, `Calendar` for daily notes and what was done when, `Efforts` for things to do, `AIOS` for templates, your AI's instruction notes and skills, and `private` for what no AI sees. A new notebook can start with it; see [the user guide](docs/user-guide.md#the-recommended-layout).
- **Sync, three ways:** a folder OneDrive, Dropbox or Google Drive for desktop already syncs; the built-in Google Drive sync; or between your own computers over Tailscale, with no cloud in between.
- **For AI tools:** export your notes as one document (optionally to LM Studio on your computer), and an MCP server for AI apps. The private folder is never included.
- **Anywhere:** install it as an app, use it on a phone, in light or dark.
- **Works offline.** No account, no telemetry; nothing leaves your computer unless you turn on a feature that says it does.

The [user guide](docs/user-guide.md) shows each of these, and the [roadmap](docs/roadmap.md) what is done and what comes next.

## Choosing a setup

| | Where it runs | How notes reach the cloud and your other devices |
| --- | --- | --- |
| **1. One computer** | Your Windows PC or Mac | A folder OneDrive, Dropbox or Google Drive for desktop already syncs |
| **2. Your own server** | An always-on Linux server (an Oracle Cloud Always Free VM works well), opened from every device over Tailscale | The built-in Google Drive sync, through the Drive API |
| **3. Server plus laptops** | The server, and a laptop that keeps a full offline copy | The server syncs with Google Drive; laptops with the server, over Tailscale |

[Choosing a setup](docs/choosing-a-setup.md) explains the trade-offs.

## Install

- **Windows:** the installer from [Releases](../../releases), with a tray icon and, optionally, a Windows service. See [Installing](docs/install.md).
- **Mac:** the app (`.dmg`) from [Releases](../../releases), with a menu bar icon. It is built and tested automatically on GitHub's macOS machines, but hasn't been tried by hand on a real Mac yet. See [Installing](docs/install.md#mac).
- **Linux (and macOS without the app):** the `.tar.gz` from [Releases](../../releases), with Node.js 24 or newer. See [Installing](docs/install.md).
- **A Linux server:** [Running on a Linux server](docs/server-setup.md), with a systemd unit and an update script.
- **Syncing:** [with OneDrive, Dropbox and others](docs/cloud-folder-sync.md), [with Google Drive](docs/google-drive-setup.md), or [between your own computers](docs/peer-sync.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE)
