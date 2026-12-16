# Syncing with OneDrive, Dropbox and others

The simplest way to have your notes on more than one computer, and backed up in the cloud, needs nothing from Google or from this app. You put your notebook in a folder that a sync program already keeps up to date.

Your notes are plain files, so any program that syncs a folder works:

| Service | Typical folder on Windows | Typical folder on a Mac |
| --- | --- | --- |
| OneDrive | `C:\Users\you\OneDrive\Notes` | `~/Library/CloudStorage/OneDrive-Personal/Notes` |
| Dropbox | `C:\Users\you\Dropbox\Notes` | `~/Library/CloudStorage/Dropbox/Notes` |
| Google Drive for desktop | `G:\My Drive\Notes` | `~/Library/CloudStorage/GoogleDrive-you@example.com/My Drive/Notes` |
| iCloud Drive | `C:\Users\you\iCloudDrive\Notes` | `~/Library/Mobile Documents/com~apple~CloudDocs/Notes` (iCloud Drive in Finder) |
| Syncthing, Nextcloud, a network share | wherever its folder is | wherever its folder is |

On a Mac, Finder shows these folders in its sidebar; the Mac app's **Choose a Folder…** opens there too.

## Setting it up (OneDrive as the example)

1. Make sure OneDrive is signed in and running. The cloud icon is in the taskbar.
2. Make a folder for your notes inside your OneDrive folder, for example `C:\Users\you\OneDrive\Notes`.
3. Point the app at it. The installer asks for your notes folder, or you can set `notesRoot` in `config.json`:

   ```json
   {
     "notesRoot": "C:\\Users\\you\\OneDrive\\Notes",
     "historyGitDir": "C:\\Users\\you\\AppData\\Local\\Markdown Notebook\\history.git"
   }
   ```

4. In File Explorer, right-click the `Notes` folder and choose **Always keep on this device**. With OneDrive's *Files On-Demand*, a note could otherwise be a placeholder that isn't on your disk yet.
5. On your second computer, install the app and point it at the same folder once OneDrive has synced it.

The app watches the folder. When OneDrive brings in a change from your other computer, the folder tree and the open note refresh by themselves. If you were in the middle of editing that note, the app doesn't overwrite either version: it asks which to keep. See [Changes from other programs](user-guide.md#changes-from-other-programs).

## Keep history outside the synced folder

[Version history](user-guide.md#history) is kept in a git folder **outside** the synced folder: by default `history.git` in the app's own folder (`%LOCALAPPDATA%\Markdown Notebook`), or wherever `historyGitDir` says. The app refuses a `historyGitDir` inside the notes folder.

Sync programs lock and copy files while git is writing them, which can corrupt a git repository. The notes themselves are safe in the synced folder because the app writes each one in a single step.

To have your history in the cloud too, set `historyBackupPath` to a file inside the synced folder, such as `C:\Users\you\OneDrive\Notes-history.bundle`. The app writes a single backup bundle there, at most once an hour after a change, and that is safe to sync: it is one file, written beside its place and checked before it is swapped in.

Each computer keeps its own history of the notes it sees change, including changes the sync program brings in. Two computers each writing a backup bundle need two different `historyBackupPath` names. Better: keep history on one computer only, and turn it off on the others with **Keep version history on this computer** in the History panel (see [History](user-guide.md#history)). Turning it off keeps what was saved. With `historyShare` set to a file in the synced folder (such as `".history/notebook.bundle"`), the computers without history still see every version, read from the copy the other one shares.

## When both computers change the same note

If you edit the same note on two computers before the sync program catches up, the program keeps both copies. OneDrive names the second one with your computer's name, Dropbox calls it a *conflicted copy*, and Google Drive adds `(1)`. Both appear in the app's folder tree. Open them side by side, merge what you want, and delete the extra one.

To make conflicts rare, let the sync program finish (its icon shows *up to date*) before you start writing on the other computer.

## Built-in Google Drive sync instead?

The built-in sync ([setup](google-drive-setup.md)) is for when you can't install a sync program, above all on a [Linux server](server-setup.md), where Google Drive for desktop doesn't exist. It's also for when you want the app to handle conflicts itself. Don't use both on the same folder: two programs syncing one folder fight over every change.
