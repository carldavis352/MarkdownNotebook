# Peer sync: your own computers, no cloud

Peer sync keeps copies of a notebook on several of your own computers in step, over your private [Tailscale](https://tailscale.com) network. No cloud service sits in the middle: one copy of the app is the **hub** (normally your always-on server), and every other copy syncs with it.

This is setup 3 in [Choosing a setup](choosing-a-setup.md): the server holds every notebook and syncs with Google Drive if you want; laptops keep a full offline copy that they bring in step whenever they can reach the server.

> **Being built.** The hub's side is in place: any copy of the app answers sync requests for each of its notebooks. The sync client for laptops, merging, the conflicts screen and copies held by another app follow (see the [roadmap](roadmap.md)).

## The design

```text
          laptop (sync client)              laptop (sync client)
                    \                           /
                     \   Tailscale (private)   /
                      v                       v
                 Oracle Cloud server: the hub (this app)
                          |
                          v
                Google Drive (optional, Drive API)
```

- **The hub** is the app on your server, set up as in [Running on a Linux server](server-setup.md). It already listens on its Tailscale address, which is all peer sync needs.
- **Each laptop** runs a small sync client, or the app itself with a copy of the notebook. Both keep a folder on the laptop in step with a notebook on the hub, and keep working while the laptop is offline.

## How it behaves

- **Whole files, compared by content.** Each side works out a SHA-256 of every file. Clocks, and programs that touch a file without changing it, don't matter.
- **Nothing is overwritten unseen.** Every change a device sends names the version it replaces, and the hub refuses it if the file there is anything else (a change made in the app, or by another device, since). The device then fetches the newer version and tries again.
- **Edits on both sides.** Each side remembers the last version both agreed on. A note edited on a laptop and on the server while they were apart is merged line by line when the edits are in different places, as git does: an edit at the top in Obsidian and one at the bottom in the app become one note with both. Edits to the same lines, or to lines next to each other, are never guessed at: the server's version keeps the note's name, and the laptop's is saved beside it as `Note (conflict 2026-10-29 1530 Robin laptop).md`, which syncs everywhere like any note. Only text is merged; for a picture or a PDF changed on both sides there is always a copy.
- **What the hub keeps.** Notes, other readable text up to 1 MB (code, CSV, small JSON), and anything a browser can show (pictures, PDFs, audio, video) sync both ways. Other files (CAD drawings, 3D models, archives, large data files) stay on the device that has them: the hub is only sent a list of them (name, size, which device), and sync never moves or deletes them on either side.
- **Tool folders sync too, but not what they run.** `.obsidian` (themes, hotkeys, settings) syncs, so a second Obsidian gets the same setup. Files that another program *runs* when it opens the folder never sync unless you allow it: Obsidian's community plugins (`.obsidian/plugins`, `.obsidian/community-plugins.json`), CSS snippets (`.obsidian/snippets`) and VS Code's `.vscode` folder, at any depth in the notebook. Otherwise any device that can reach the server could make your other computers run its code. Install plugins on each computer yourself, or set `sync.allowPluginFiles` (see below) on every computer you trust. (Google Drive sync never syncs any dot folder.) Never synced: `.git`, Obsidian's `workspace.json` (which panes are open on one device), `desktop.ini`, `Thumbs.db`, `.DS_Store`, Office `~$` lock files and temporary files.
- **The canvas's layout folder** (`.layout`) syncs only its `.json` files, each at most 2 MB, with no dot names inside, as Google Drive sync and the history treat it.
- **Names every system accepts.** A file whose name Windows can't hold (`Q&A: why?.md`), or that the app refuses for notes (`con.md`, `Draft~1.md`), is not synced and is reported as skipped.

## Settings on the hub

Peer sync needs nothing turned on. Who can use it is whoever can reach the app's port: by default only the computer it runs on. On a server, `bind` adds its Tailscale address (see [server setup](server-setup.md#4-settings)), and Tailscale's access rules decide which of your devices reach it. If devices use the server's MagicDNS name (`notes.example.ts.net`) rather than its address, add that name to `allowedHosts`.

Optional, in `config.json`:

```json
"sync": {
  "exclude": ["Private"],
  "maxFileMB": 512
}
```

| Setting | What it does |
| --- | --- |
| `sync.exclude` | Folders or files (from the top of the notebook) that devices can never read or write through peer sync. |
| `syncExclude` | The patterns a notebook never syncs to other places (its settings, as for Google Drive sync) are left out of peer sync too. |
| `sync.maxFileMB` | The largest file a device may send. Default 512. |
| `sync.maxNotebookMB` | The most a notebook may hold after a device's file is written; past it the server answers *507*. Default 20480 (20 GB). |
| `sync.minFreeMB` | Space that must stay free on the server's disk after a device's file is written. Default 1024. |
| `sync.allowPluginFiles` | `true` also syncs Obsidian plugins and snippets and `.vscode`. Only if every device that can reach the server is yours and trusted. Default `false`. |

The hub also limits how fast any one address may call it, so a runaway device slows down rather than keeping the server busy, and a device's list of the files it keeps (see above) to 20,000 files (100,000 for all devices together; the lists updated longest ago make room, and one address can hold at most two).

## What the hub answers

For people writing their own client. Each notebook answers under `/api/notebooks/<id>/sync/`, and the notebook in `config.json` also under `/api/sync/`. A device sends `X-Sync-Device: <its name>` and `X-Sync-Protocol: 2` with every request.

| Request | Answer |
| --- | --- |
| `GET sync/state` | `{ epoch, generation }`: a number that goes up with every change. Cheap enough to ask every few seconds. |
| `GET sync/manifest` | `{ files, held, policy, epoch, generation }`: every file with its size, time and SHA-256. `files` sync; `held` are on the hub but are a kind it only lists. |
| `GET sync/file?path=…` | The file, with `X-Content-Hash` and `X-Mtime`. |
| `PUT sync/file?path=…` | The new bytes as `application/octet-stream`, with `X-Base-Hash` (the version replaced, or `none` for a new file), `X-Content-Hash` and `X-Mtime`. `409` with `{ current }` if the file on the hub is not the version named. |
| `DELETE sync/file?path=…` | With `X-Base-Hash`. `409` as above. |
| `PUT sync/listing` | `{ root, files }`: the files this device keeps that the hub only lists. |
| `GET sync/status` | The devices that have synced, and when each was last heard from. |

A client older than protocol 2 is refused (`426`) rather than served, because it would read "listed, not stored" as "deleted" and delete its own copies.
