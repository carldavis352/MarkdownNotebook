# Roadmap

The app is built one piece at a time. Each piece is one pull request, or several smaller ones, and each leaves a working app behind it. Pieces are never bundled into one pull request. Tick a piece off in the same pull request that finishes it. That pull request also adds the piece to the [user guide](user-guide.md), with screenshots from the invented demo notebook.

| # | Piece | What it adds | Done |
| --- | --- | --- | --- |
| 0 | Repository | Rules, privacy checks, CI, release setup, docs | ✅ |
| 1 | Skeleton and installer | Server and web app in one process, `config.json`, health check, Windows installer with a tray icon, release workflow, demo notebook, screenshot tooling and the user guide | ✅ |
| 2 | Notes | List, open, create, edit, delete notes; atomic writes; Markdown preview | ✅ |
| 3 | Folders | Folder tree: create, rename, move, delete, sort; make a note or folder private (hidden from AI tools) | ✅ |
| 4 | Editor | CodeMirror live-preview and source modes, autosave, code highlighting, task lists, smart paste | ✅ |
| 5 | Search | Full-text search, and Ctrl+O to find or create a note | ✅ |
| 6 | Properties | YAML frontmatter: title, tags, date | ✅ |
| 7 | Daily notes | Today's note, a date picker, templates | ✅ |
| 8 | Attachments | Upload, embed images, audio and video, `![[file]]` | ✅ |
| 9 | Links | `[[Wikilinks]]`, backlinks, links kept right when a note is renamed | ✅ |
| 10 | Live refresh | Watch the folder and refresh open notes, so OneDrive or Dropbox folders are safe | ✅ |
| 11 | History | Version history with git, kept outside the notes folder; restore; backup bundle; turn it on or off on each computer; share one history between computers through the notebook | ✅ |
| 12 | Workspace | Tabs, split panes, a light/dark theme switch (the dark theme itself already follows the system setting), install as an app (PWA) | ✅ |
| 13 | Notebooks | More than one notebook, and switching between them | ✅ |
| 14 | Google Drive | Two-way sync through the Drive API with your own OAuth client (`drive.file`), conflict copies; connecting works headless on a server (paste the redirect URL back) and from a terminal (`npm run drive:connect`); every notebook with its own Drive folder; optional full access with a folder chooser | ✅ |
| 15 | Linux server | systemd unit, [server guide](server-setup.md) for Oracle Cloud and Tailscale, an update script, CI check that the tarball runs under the unit's hardening | ✅ |
| 16 | Later | An [MCP server](mcp-server.md) so AI apps can read and write notes (done: local and Google Drive modes) | ✅ |
| 17 | Blocks | A note as cards split at `<!-- block N -->` lines: edit, add and delete blocks, the note staying plain Markdown ([format](note-format.md#blocks)) | ✅ |
| 18 | Freeform board | Blocks as cards to drag and size on a 2D board, kept beside the note in `.layout/` and following it through renames, moves, history and Drive sync ([format](note-format.md#layouts)) | ✅ |
| 19 | Export for AI tools | All notes (never the private folder) as one document: `npm run export`, optionally sent to LM Studio on this computer, and `GET /api/export` | ✅ |
| 20 | Peer sync | Sync between your own computers over Tailscale, without a cloud ([peer sync](peer-sync.md)): the hub's sync routes ✅; three-way merge and conflict copies ✅; the sync client ✅; the conflicts screen ✅; copies of a notebook held by another app ✅ | ✅ |
| 21 | Mac app | A menu bar app in a disk image for Apple silicon and Intel, with its own Node.js, start at login, and the same menu as the Windows tray; built and tested on GitHub's macOS machines ([installing](install.md#mac)), not yet tried by hand on a real Mac | ✅ |
| 22 | Recommended layout | The [recommended notebook layout](user-guide.md#the-recommended-layout) (`Atlas`, `Calendar`, `Efforts`, `AIOS`, `private`), offered for a new or empty notebook and added on request, with starter templates; the demo notebook in that layout | ✅ |

## Storage format

Notes are `.md` files at real paths in the notebook folder, with optional YAML frontmatter. Attachments are in `attachments/`. App state lives in dot-folders (`.notebook/`, and `.layout/` for the cards of freeform boards) that other editors ignore. A notebook should open in other Markdown editors, such as Obsidian, without changes. [Note format](note-format.md) describes the format exactly.
