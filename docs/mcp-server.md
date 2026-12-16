# Using your notes from AI apps (MCP server)

Markdown Notebook comes with an [MCP](https://modelcontextprotocol.io) server: a small program that lets an AI app, such as Claude Desktop or Claude Code, list, read, search and write your notes when you ask it to. The AI app starts the program itself and talks to it over standard input and output. It opens no port and needs no network, apart from Google in Drive mode.

It never shows an AI app your [private notes](user-guide.md#private-notes): the `private` folder at the top of the notebook (in any letter case) is never listed, read, searched or written, whatever path is asked for. Nor is anything whose name starts with a dot (`.layout`, `.notebook`, `.git`): those hold the app's and other tools' own state, which can name private notes.

## What it may read and change in a notebook

Each notebook's settings in the app have [AI access](user-guide.md#ai-access): the folders AI apps may read, and the folders they may read and change. A notebook started with the [recommended layout](user-guide.md#the-recommended-layout) has these:

| Folder | The MCP server |
| --- | --- |
| `Atlas`, `Calendar`, `Efforts` | lists, reads and searches them |
| `AIOS` | lists, reads, searches and writes there |
| Notes at the top of the notebook | reads them, never writes them |
| Any other folder | as if it weren't there: not listed, read or searched |
| `private` | never, whatever the settings say |

With rules set, `list_notes` shows only what can be read, `search_notes` finds nothing elsewhere, `read_note` refuses with `is outside the folders AI apps may read`, and a write elsewhere is refused with `is outside where this server may write`. `vault_status` says what the limits are. Folders match by whole names (`AIOS/` is not `AIOS-old/`; `AIOS/../Atlas` is refused before anything is looked up), in any letter case on Windows and macOS and in Google Drive, never by look-alike letters.

The rules are read from the app's list of notebooks (`notebooks.json` in its state folder), never from the notebook, so nothing an AI app writes can change them; a change in the app applies within a second. In local mode they are the rules of the app's notebook in the folder served. In Drive mode they are the rules of the notebook the app on this computer syncs with the Drive folder served. A notebook with no rules, or a server with no app beside it, keeps the server's own settings below; on such a computer `MCP_READ_PATHS` and `MCP_WRITE_PATHS` set the same limits, such as `MCP_READ_PATHS=Atlas,Calendar,Efforts` with `MCP_WRITE_PATHS=AIOS`. Both kinds of limits apply together. Rules that can't be read let it reach nothing until they are fixed.

## Two ways to reach the notes

| Mode | What it reads | Use it when |
| --- | --- | --- |
| `local` (the default when a notebook is known) | The notebook folder on this computer | The AI app runs on the computer that has your notes, including a OneDrive or Dropbox folder |
| `drive` | One folder in Google Drive, through the Drive API | The notes are in Drive (the app's [Google Drive sync](google-drive-setup.md)) and the AI app is on another computer, or you want Google's sharing permissions to be the limit |

Set the mode with `MCP_MODE`. Without it, the server uses `local` when `MCP_NOTEBOOK` is set or the app's settings have a notes folder, and `drive` otherwise.

### Local mode

The server reads the notebook in `MCP_NOTEBOOK` (a full path), or else the notes folder (`notesRoot`) in the app's `config.json`, found the way the app finds it (see [Installing](install.md)). It follows the app's own rules for paths: nothing outside the notebook, no folders whose names start with a dot (`.git`, `.obsidian`, the app's `.notebook`), no names Windows would read as something else. Only notes (`.md` files) are written; other text files (`.txt`, `.json`, `.csv` and the like) can be read.

**When the app is running.** If the notebook is the app's own (from `config.json`, not another folder in `MCP_NOTEBOOK`) and the app answers on this computer (`http://127.0.0.1:<port>`) and proves it is the app, changes are made through the app. The proof: each time the app starts it writes a random key to `local-key` in its state folder, readable only by you; the server sends a random challenge, and only something holding that key can answer it, for the very address and port the server dialled (so a program relaying from another address can't pass the app's answer on). The server dials only an address the app listens on: `127.0.0.1` or `::1` from `bind`, never a name such as `localhost`. The key itself is never sent, so another program that took the port while the app was not running gets no notes and learns nothing; the server then writes the files itself. Whatever the app answers is never passed to the AI app as it is, only a fixed message for each kind of refusal. It then saves a version in the [history](user-guide.md#history) at once, shows the change in open pages straight away, and refuses to overwrite a note that changed since the server read it (the server reads it again and retries once). When the app is not running, the server writes the files itself, the same way the app does (a temporary file, then a rename, so a note is never half written); the app picks those changes up like any made in another editor. `MCP_APP_API=off` always writes the files directly.

### Drive mode

The server works on one Google Drive folder through the Drive API, signed in to Google on its own: its sign-in is kept apart from the app's (in `mcp-drive-token.json` in the app's state folder, readable only by you, never shown to the AI app or written to a log), and so is its choice of folder (`mcp-drive-folder.json`). It uses the same OAuth client as the app: the `secrets.json` at `drive.secretsPath` in `config.json`. Make that first: [Setting up Google Drive sync](google-drive-setup.md), steps 1 to 5.

What it can see depends on the permission in the app's settings, `drive.scope`:

- `"file"` (the default): only the folders and files Markdown Notebook made with that OAuth client, such as the `Markdown Notebook` folder its sync makes, and anything this server makes. Nothing else in your Drive.
- `"full"`: your whole Drive, including folders shared with you and computers backed up to Drive. Choose this only if you want the server to reach notes the app did not make. `MCP_DRIVE_SCOPE` overrides it for this server alone. If the setting changes after signing in, the server asks to sign in again.

Within that, Google's own sharing permissions apply to every call: a note shared with the account as read-only stays read-only, whatever this program does.

**Signing in** is split between you and the AI app, on purpose: Google's consent page needs a person.

1. Ask the AI app to sign in to Google Drive. It calls `drive_login_start` and gives you a link.
2. Open it, choose the Google account and allow access.
3. Your browser ends on `http://127.0.0.1:<port>/?state=…&code=…` and says the page can't be reached. That is expected: nothing listens there.
4. Copy the whole address from the address bar and give it to the AI app. It calls `drive_login_finish` with it.
5. It lists the folders it can see (`drive_list_folders`) and you say which holds the notebook (`drive_set_folder`).

The address holds a one-time code, tied by PKCE to the sign-in that asked for it, so an old one can't be used. A folder named `private`, or one inside it, can't be chosen.

Once a folder is chosen, `drive_set_folder` refuses to change it, so an AI app misled by something it read can't point the server somewhere else for good. To choose another folder, delete `mcp-drive-folder.json` in the app's state folder (`%LOCALAPPDATA%\Markdown Notebook`, or `~/.local/state/markdown-notebook`), or set `MCP_ALLOW_FOLDER_CHANGE=1` in the AI app's MCP settings while you change it.

Only notes (`.md` files) are written in Drive mode too; other text files can be read.

## Setting it up in an AI app

The program is `markdown-notebook-mcp`:

- Windows (installed): `markdown-notebook-mcp.cmd` in the app's folder, normally `C:\Users\you\AppData\Local\Programs\Markdown Notebook`. It runs with the Node.js the installer brought.
- Linux and macOS (the archive): `markdown-notebook-mcp` in the unpacked folder. It needs Node.js 24 or newer.
- From a checkout, after `npm run build`: `node server/dist/mcp/server.js`.

**Claude Desktop** (`claude_desktop_config.json`; Settings, Developer, Edit Config):

```json
{
  "mcpServers": {
    "markdown-notebook": {
      "command": "C:\\Users\\you\\AppData\\Local\\Programs\\Markdown Notebook\\markdown-notebook-mcp.cmd",
      "env": { "MCP_WRITE_PATHS": "Inbox" }
    }
  }
}
```

On a Mac or Linux, `"command": "/home/you/markdown-notebook/markdown-notebook-mcp"`. To serve another notebook, add `"MCP_NOTEBOOK": "C:\\Users\\you\\Documents\\Garden Journal"` to `env`; for Drive, `"MCP_MODE": "drive"`.

**Claude Code:**

```sh
claude mcp add markdown-notebook -e MCP_WRITE_PATHS=Inbox -- "C:\Users\you\AppData\Local\Programs\Markdown Notebook\markdown-notebook-mcp.cmd"
claude mcp add markdown-notebook -- /home/you/markdown-notebook/markdown-notebook-mcp
```

The server starts even when nothing is set up (no notebook, not signed in): every tool then says what is missing and who can fix it, so the AI app can tell you rather than report a broken server.

## Settings

All are environment variables, set in the AI app's MCP settings.

| Variable | What it does |
| --- | --- |
| `MCP_MODE` | `local` or `drive`. See above. |
| `MCP_NOTEBOOK` | Local mode: the notebook folder, a full path. Default: `notesRoot` from `config.json`. |
| `MCP_HIDDEN` | More folder names to keep from the AI app, anywhere in the notebook, separated by commas: `drafts,Journal`. `private` is always hidden. Any letter case. |
| `MCP_WRITE_PATHS` | Folders writing is limited to, separated by commas: `Inbox,AI notes`. Everything else can still be read. Unset: writing is allowed anywhere (that the notebook, or Google, allows). |
| `MCP_READ_PATHS` | Folders reading is limited to, separated by commas: `Atlas,Calendar,Efforts`. The folders in `MCP_WRITE_PATHS` can be read too, and notes at the top of the notebook; nothing else is listed, read or searched. Unset: no limit of its own. For a notebook whose [AI access](user-guide.md#ai-access) can't be read on this computer. |
| `MCP_APP_API` | `off`: in local mode, never write through the running app. |
| `MCP_DRIVE_SCOPE` | Drive mode: `file` or `full`, instead of `drive.scope` in `config.json`. |
| `DRIVE_FOLDER_ID` | Drive mode: serve this folder, without choosing one. |
| `MCP_ALLOW_FOLDER_CHANGE` | Drive mode: `1` lets `drive_set_folder` change a folder already chosen. |
| `MARKDOWN_NOTEBOOK_CONFIG` | The app's `config.json`, when it is not in the usual place. |
| `MARKDOWN_NOTEBOOK_STATE_DIR` | Where Drive mode keeps its sign-in and folder choice (default: the app's state folder). |
| `MARKDOWN_NOTEBOOK_PORT` | The app's port, when it is not the one in `config.json`. |
| `MCP_DATA_DIR` | From an older install: the folder of Drive mode's sign-in (`mcp-drive-token.json`) and folder choice (`mcp-drive-folder.json`), instead of the state folder, and of the OAuth client file when `drive.secretsPath` names none that exists. A full path. With it, Drive mode asks for the whole Drive, as that install did, unless `MCP_DRIVE_SCOPE` says otherwise. |
| `MCP_TOKEN_PATH` | From an older install: Drive mode's sign-in file itself. A full path. This and `MCP_DATA_DIR` are not used inside a notebook folder. |
| `MCP_SECRETS_DIR` | From an older install: the folder of the OAuth client file (`secrets.json`), when `drive.secretsPath` names none that exists. A full path. |

## Tools

Paths are relative to the notebook, with forward slashes: `Garden Journal/Spring planting.md`. `""` is the top of the notebook. A full path such as `C:\Users\you\Notes\a.md` is refused rather than guessed at.

| Tool | What it does |
| --- | --- |
| `vault_status` | Whether the notebook can be reached, and if not, what is missing. |
| `drive_login_start` | Drive mode: the sign-in link for a person to open. |
| `drive_login_finish` | Drive mode: finish signing in with the address the browser ended on. |
| `drive_list_folders` | Drive mode: folders the account can reach; `query` searches by name. |
| `drive_set_folder` | Drive mode: choose the folder that holds the notebook, by id (only when none is chosen yet). |
| `list_notes` | What is directly in a folder, and whether each file may be written. |
| `read_note` | The text of one note (up to 5 MB). |
| `search_notes` | Notes whose name or text match (up to 50). |
| `append_note` | Add text to the end of a note, sending only the new text. Makes the note if it is not there. |
| `create_note` | Make a new note. Refused if something is already at that path. |
| `write_note` | Replace a note's whole text. Anything left out is gone. |

Three ways to write, so the common one can't lose anything: `append_note` sends only what is new, and the server joins it to what is there, so nothing an AI app didn't reproduce is lost; `create_note` can't replace a note by mistake; `write_note` is for when replacing is what you mean. A write holds at most 2 MB of text. Folders are never made on the way: a typo in a path fails instead of filing a note where nobody looks.

## What it refuses

Every refusal says what to do. Repeating the same call gets the same answer.

| Message has | Why |
| --- | --- |
| `is not available to this server` | The private folder, or a folder in `MCP_HIDDEN`. |
| `is outside the folders AI apps may read` | The notebook's AI access, or `MCP_READ_PATHS`, leaves that folder out. |
| `tries to leave the notebook` | `..` in the path. |
| `looks like a Windows path` / `is a full path` | Use a path relative to the notebook, with `/`. |
| `outside where this server may write` | The notebook's AI access, or `MCP_WRITE_PATHS`, limits writing. Reading still works. |
| `is read-only for this account` | Drive mode: the note is shared read-only with the account. |
| `folders are not made automatically` | The folder in the path is not there. |
| `already exists` | `create_note` on a note that is there: use `append_note` or `write_note`. |
| `is not a text file` / `is not a note` | Only text is read, and only notes are written. |
| `already chosen` | Drive mode: a person changes the folder (above). |
| `Not signed in to Google Drive yet` | Drive mode: sign in (above). |
| `No Google OAuth client` | Drive mode: a person must add `secrets.json` first. |

## Why a separate program, and its dependency

The MCP server is its own program, started by the AI app, so it runs only while the AI app wants it and the app itself never opens a way in for AI tools. It is built on the official MCP SDK for TypeScript (`@modelcontextprotocol/sdk`, with `zod` for checking what each tool is given), pinned to exact versions: the protocol has enough detail (its handshake, capability negotiation, schemas) that writing it again would be a larger risk than the dependency.
