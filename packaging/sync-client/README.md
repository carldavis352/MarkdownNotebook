# Sync client

Keeps a folder on a laptop (the one you edit in Obsidian or another editor) in step with a notebook on your Markdown Notebook server, over Tailscale. It is the app's sync engine and nothing else: no web app, one JavaScript file and Node.js.

It talks only to your server's address on your tailnet; no cloud service. If the folder also happens to be in OneDrive or Dropbox, that program keeps doing its own thing: the two don't know about each other. See [Peer sync](https://github.com/carldavis352/MarkdownNotebook/blob/master/docs/peer-sync.md) for how it behaves.

## Install on Windows

1. Install Node.js 22 or newer: `winget install -e --id OpenJS.NodeJS.LTS`
2. Download `markdown-notebook-sync-client-v….zip` from the [releases](https://github.com/carldavis352/MarkdownNotebook/releases) and unzip it.
3. Copy `sync-client.example.json` to `sync-client.json`, and set the server's address, this computer's name, and each folder with the id of its notebook on the server.
4. In that folder, from a normal (not administrator) PowerShell:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-sync-client.ps1
   ```

   It copies the client and your settings to `%LOCALAPPDATA%\Markdown Notebook Sync`, runs one sync pass in front of you, then registers a task ("Markdown Notebook Sync") that runs the client hidden whenever you sign in, as you, and starts it again if it stops. No administrator rights are needed.

The log: `%LOCALAPPDATA%\Markdown Notebook Sync\sync-state\sync-client.log`. To remove the task: `.\install-sync-client.ps1 -Uninstall` (your files and notes stay).

**Update it when the server is updated.** A client too old for its server waits, as if offline, until it is updated: unzip the newer release and run the installer again.

## Run it by hand (any system)

```sh
node sync-client.mjs --config sync-client.json          # keep running
node sync-client.mjs --config sync-client.json --once   # one pass, then stop
```

From a copy of the repository, `npm run build:sync-client` builds `packaging/sync-client/dist/sync-client.mjs`.

## Settings

| Key | Meaning |
| --- | --- |
| `server` | The server's address, such as `http://100.64.0.10:8870` or `https://notes.example.ts.net`. |
| `device` | This computer's name, shown on the server and in conflict copies. Default: the computer's name. |
| `intervalSeconds` | How often to ask the server whether anything changed. Default 10. |
| `stateDir` | Where the client keeps what it last agreed with the server, its log and its trash. Default `sync-state` beside the settings. Must be outside every synced folder. |
| `folders[].notebook` | The notebook's id on the server (in its address: `/api/notebooks/<id>`), or `default` for the notebook in the server's `config.json`. |
| `folders[].path` | The folder on this computer. Made if it isn't there. |
| `folders[].exclude` | Folders or files in it never to sync, such as `["Private"]`. |
| `maxFileMB` | The largest file taken from the server. Default 512. |
| `maxDeletesPerPass` | More deletes than this in one pass (or more than a tenth of the files), either way, wait to be allowed. Default 20. |
| `allowPluginFiles` | `true` also syncs Obsidian plugins and snippets and `.vscode`, which programs run. Only if every computer that can reach the server is yours. Default `false`. |

## When many files would be deleted

If one pass would delete many files at once (more than 20, or more than a tenth of the folder), on either side, or the server suddenly lists no files at all (a disk not mounted, say), nothing is deleted: the log says how many wait, and everything else keeps syncing. To settle it, stop the client (on Windows: `Stop-ScheduledTask "Markdown Notebook Sync"`), then run one pass:

```sh
node sync-client.mjs --config sync-client.json --once --allow-deletes   # make the deletes
node sync-client.mjs --config sync-client.json --once --keep-files      # or put the files back where they went
```

and start the client again (`Start-ScheduledTask "Markdown Notebook Sync"`).

One client can sync several folders with several notebooks.
