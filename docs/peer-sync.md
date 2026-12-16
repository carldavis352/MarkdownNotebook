# Peer sync: your own computers, no cloud

Peer sync keeps copies of a notebook on several of your own computers in step, over your private [Tailscale](https://tailscale.com) network. No cloud service sits in the middle: one copy of the app is the **hub** (normally your always-on server), and every other copy syncs with it.

This is setup 3 in [Choosing a setup](choosing-a-setup.md): the server holds every notebook and syncs with Google Drive if you want; laptops keep a full offline copy that they bring in step whenever they can reach the server.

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
- **Each laptop** runs a small sync client, or the app itself with a copy of the notebook (see [A copy in the app on a laptop](#a-copy-in-the-app-on-a-laptop)). Both keep a folder on the laptop in step with a notebook on the hub, and keep working while the laptop is offline.

## Setting it up

1. **The server (the hub).** Set up the app on your server as in [Running on a Linux server](server-setup.md), with its Tailscale address in `bind`. Nothing else needs turning on. Note each notebook's id: it is in the notebook's address in the app (`/api/notebooks/<id>`), and the notebook in the server's `config.json` is `default`.
2. **Each laptop.** Join it to the same tailnet, and check that the server's address (such as `http://100.64.0.10:8870`) opens the app in a browser there. Then install the sync client:
   - Download `markdown-notebook-sync-client-v….zip` from the [releases](https://github.com/carldavis352/MarkdownNotebook/releases) and unzip it. It needs [Node.js](https://nodejs.org) 22 or newer (`winget install -e --id OpenJS.NodeJS.LTS`).
   - Copy `sync-client.example.json` to `sync-client.json` and fill it in: the server's address, a name for this laptop, and for each folder the notebook it syncs with.

     ```json
     {
       "server": "http://100.64.0.10:8870",
       "device": "Robin laptop",
       "folders": [
         { "notebook": "default", "path": "C:\\Users\\you\\Notes" },
         { "notebook": "garden-journal", "path": "C:\\Users\\you\\Garden Journal", "exclude": ["Private"] }
       ]
     }
     ```

   - On Windows, run `powershell -ExecutionPolicy Bypass -File .\install-sync-client.ps1` from a normal PowerShell in that folder. It runs one sync pass in front of you, then a task that keeps the client running in the background whenever you sign in, as you (no administrator rights).
   - On macOS or Linux, run `node sync-client.mjs --config sync-client.json` (as a login item, or a user service).

   An empty or missing folder is filled from the server. A folder that already has notes is merged with the server's notebook: files on only one side are copied to the other, and a file that differs on both sides is kept twice (see below).
3. **Edit as usual**, in Obsidian or any editor. Changes reach the server within a few seconds, and changes made on the server (in the app, or from another laptop) arrive the same way. While the laptop is offline it keeps working on its own copy, and catches up when the server answers again.

The client's settings, every key, and running it by hand are in [packaging/sync-client](../packaging/sync-client/README.md). Its log is `sync-state\sync-client.log` beside the installed client (`%LOCALAPPDATA%\Markdown Notebook Sync` on Windows). A file the client deletes because it was deleted on the server is kept in `sync-state\…\trash\<date>\` for 30 days first.

## A copy in the app on a laptop

Instead of the sync client, a laptop that runs Markdown Notebook itself can hold a copy of a notebook on the server, and open it in its own app, offline too. It is a notebook like any other on the laptop, in a new folder of its own, which the app keeps in step with the server's notebook in the background (opened or not), exactly as the sync client does: saves here go across within a few seconds, changes on the server arrive within about ten.

Add it from the notebook menu: **New notebook…**, give it a name, open **Copy of a notebook on another server**, and enter the server's address (such as `http://100.64.0.10:8870`) and the notebook's id there (in its address, `/api/notebooks/<id>`, or `default` for the one in its `config.json`). The app shows the address it will connect to before anything is added:

![Confirming a copy of a notebook on another server](images/notebook-copy.png)

(Or through the API: `POST /api/notebooks` with `{ "name": "Garden Journal", "remote": { "url": "http://100.64.0.10:8870", "notebook": "garden-journal" } }`.)

**Where it may connect.** Adding a copy makes the laptop's app open connections to the address given, so it is careful: by default only Tailscale addresses (`100.64.0.0/10`) and names (`*.ts.net`). Anything else must be named in `sync.allowedRemotes` in its `config.json`, such as `"allowedRemotes": ["notes.example.com:8870"]`. Never, even then: link-local addresses (`169.254.x.x`, where cloud metadata services live), Tailscale's own service address on the computer, `0.0.0.0` and multicast. The address a name resolves to is checked on every connection, and redirects are never followed. The laptop names itself to the server with `sync.device`, or the computer's name.

Its sync shows on the dot beside the notebook's name: green when in sync, blue while syncing, orange while the server can't be reached (changes wait and go across later) or a file could not sync. The notebook menu says which server it syncs with and when it last synced. As with the sync client, many deletes at once wait: the menu says how many, with **Keep them** and **Allow the deletes**.

## How it behaves

- **Whole files, compared by content.** Each side works out a SHA-256 of every file. Clocks, and programs that touch a file without changing it, don't matter.
- **Nothing is overwritten unseen.** Every change a device sends names the version it replaces, and the hub refuses it if the file there is anything else (a change made in the app, or by another device, since). The device then fetches the newer version and tries again.
- **Edits on both sides.** Each side remembers the last version both agreed on. A note edited on a laptop and on the server while they were apart is merged line by line when the edits are in different places, as git does: an edit at the top in Obsidian and one at the bottom in the app become one note with both. Edits to the same lines, or to lines next to each other, are never guessed at: the server's version keeps the note's name, and the laptop's is saved beside it as `Note (conflict 2026-10-29 1530 Robin laptop).md`, which syncs everywhere like any note, and the app's [conflicts screen](user-guide.md#peer-sync) compares the two side by side to keep one. Only text is merged; for a picture or a PDF changed on both sides there is always a copy.
- **What the hub keeps.** Notes, other readable text up to 1 MB (code, CSV, small JSON), and anything a browser can show (pictures, PDFs, audio, video) sync both ways. Other files (CAD drawings, 3D models, archives, large data files) stay on the device that has them: the hub is only sent a list of them (name, size, which device), and sync never moves or deletes them on either side.
- **Tool folders sync too, but not what they run.** `.obsidian` (themes, hotkeys, settings) syncs, so a second Obsidian gets the same setup. Files that another program *runs* when it opens the folder never sync unless you allow it: Obsidian's community plugins (`.obsidian/plugins`, `.obsidian/community-plugins.json`), CSS snippets (`.obsidian/snippets`) and VS Code's `.vscode` folder, at any depth in the notebook. Otherwise any device that can reach the server could make your other computers run its code. Install plugins on each computer yourself, or set `sync.allowPluginFiles` (see below) on every computer you trust. (Google Drive sync never syncs any dot folder.) Never synced: `.git`, Obsidian's `workspace.json` (which panes are open on one device), `desktop.ini`, `Thumbs.db`, `.DS_Store`, Office `~$` lock files and temporary files.
- **Many deletes wait.** If one pass would delete many files at once (more than 20, or more than a tenth of the notebook), either way, or the server suddenly lists nothing, nothing is deleted until you allow it (see [the sync client](../packaging/sync-client/README.md#when-many-files-would-be-deleted)). Edits keep syncing meanwhile.
- **Limits on what arrives.** A laptop takes no file larger than the server said it was, nor larger than its own `maxFileMB`, and applies its own rules for what syncs whatever the server lists.
- **Empty folders** do not sync until something is in them.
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
| `sync.allowedRemotes` | On a laptop whose app holds a copy of a notebook on the server: hosts besides Tailscale's it may connect to, such as `notes.example.com:8870`. |
| `sync.maxDeletesPerPass` | For such a copy: more deletes than this in one pass (or more than a tenth of the files) wait to be allowed. Default 20. |
| `sync.device` | On a laptop whose app holds a copy of a notebook on the server: the name it gives itself there, such as `Robin laptop`. Default: the computer's name. |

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
