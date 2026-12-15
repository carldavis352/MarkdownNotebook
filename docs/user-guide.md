# User guide

What Markdown Notebook does and how it works. The pictures are taken from an invented demo notebook (`npm run docs:screenshots`).

## How it works

- **Your notes are plain files.** A notebook is a folder you choose. Each note is a Markdown (`.md`) file in it, with optional properties (YAML frontmatter) at the top. Subfolders are folders. Nothing is kept in a database or a private format, so the notes open in any editor, and stay yours if you stop using the app.
- **A small server and your browser.** Markdown Notebook is one program that runs on your computer. It reads and writes the notes folder, and serves the app to your browser at <http://127.0.0.1:8870>. It listens only on this computer, works offline, and sends nothing anywhere unless you turn on a feature that says it does.
- **On Windows it lives in the notification area.** The installer adds a tray icon: click it to open the app. Its menu also opens the notes folder, stops or starts the server, shows the log, and quits.
- **Settings are in `config.json`.** The Windows installer writes it to `%LOCALAPPDATA%\Markdown Notebook\config.json`. On Linux and macOS it is `~/.config/markdown-notebook/config.json`, or `config.json` beside the app. [`config.example.json`](../config.example.json) lists every setting; `notesRoot` is the notes folder. Version history, when it arrives, is kept beside the settings, outside the notes folder.

### Syncing between computers

- **Any cloud folder (simplest):** choose a notes folder inside OneDrive, Dropbox or Google Drive for desktop, and that program syncs it. See [Syncing with OneDrive, Dropbox and others](cloud-folder-sync.md).
- **Google Drive, built in:** see [Setting up Google Drive sync](google-drive-setup.md). It arrives with a later piece of the [roadmap](roadmap.md).

## Features

The app is being built piece by piece; the [roadmap](roadmap.md) says what comes next.

### The start page

Opening the app shows its version and whether the notes folder is ready. When no folder is set, or the folder can't be found (a cloud or removable drive that isn't connected yet), the page says so and what to do. It shows only the folder's name, never its whole path.

![The start page, with the demo notebook ready](images/app-shell.png)

### Windows installer

The installer needs no administrator rights and bundles its own Node.js. It asks where your notes should live, and suggests choosing a folder inside OneDrive or Dropbox to have them in the cloud. It can start Markdown Notebook when you sign in. Updating keeps the folder you chose, and uninstalling never deletes your notes, settings or history. See [Installing](install.md).
