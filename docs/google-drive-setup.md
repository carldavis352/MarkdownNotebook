# Setting up Google Drive sync

Markdown Notebook can keep a copy of your notebook in Google Drive and sync changes both ways. On a Windows PC or Mac it's optional: [a synced cloud folder](cloud-folder-sync.md) is often simpler. On a [Linux server](server-setup.md) it's the way to get your notes into Google Drive, because Google Drive for desktop doesn't exist for Linux. [Choosing a setup](choosing-a-setup.md) compares the two.

The app ships with **no Google credentials**. You make your own OAuth client in your own Google Cloud project, once, in about ten minutes. It's free. Your notes then go straight from your computer to your Drive and pass through nobody else's servers.

## What the app can see

Unless you choose otherwise, the app asks for one permission, and only this one: `https://www.googleapis.com/auth/drive.file`. With it, the app can see and change **only the files and folders it created**: the notebook folders it makes in your Drive (`Markdown Notebook` for the notebook in `config.json`, unless you set `drive.folderName`, and `Markdown Notebook - <name>` for each other notebook), and what is in them. It cannot see or change anything else in your Drive, including folders you made yourself, even ones with notes in them.

Because `drive.file` is a non-sensitive scope, your OAuth app needs no review by Google.

If you want a notebook to sync with a folder you already have (one in My Drive, one shared with you, or a Computers backup made by Google Drive for desktop), you can turn on [full access](#full-access-optional) instead. It is off unless you turn it on.

## 1. Create a Google Cloud project

1. Go to <https://console.cloud.google.com/> and sign in with the Google account whose Drive you want to use.
2. Open the project picker at the top, and choose **New project**.
3. Name it something like `Markdown Notebook`, then choose **Create**. Make sure the new project is selected afterwards.

## 2. Turn on the Google Drive API

1. Go to **APIs & Services → Library**.
2. Search for **Google Drive API**, open it, and choose **Enable**.

## 3. Set up the consent screen

1. Go to **APIs & Services → OAuth consent screen** (in newer consoles it's called **Google Auth Platform → Branding**). Choose **Get started** if asked.
2. **App name:** `Markdown Notebook`. **User support email** and **developer contact:** your own address. Nobody but you sees these.
3. **Audience:** choose **External**. It's the only option for a personal Gmail account.
4. Under **Data access** (or **Scopes**), choose **Add or remove scopes**. Add `.../auth/drive.file`, then save.
5. Under **Audience**, add your own Google address as a **test user**.
6. **Publish the app.** Under **Audience → Publishing status**, choose **Publish app** to move it to **In production**.

   This step matters. While an External app is in *Testing*, Google expires its sign-ins after 7 days, and sync would stop every week. An app **In production** that asks only for `drive.file` needs no review by Google, and its sign-in lasts until you disconnect.

## 4. Create the OAuth client

1. Go to **APIs & Services → Credentials** (or **Google Auth Platform → Clients**).
2. Choose **Create credentials → OAuth client ID**.
3. **Application type:** **Desktop app**. **Name:** `Markdown Notebook`.
4. Choose **Create**, then **Download JSON**.

## 5. Give the file to the app

1. Rename the downloaded file to `secrets.json`. It looks like [secrets.example.json](../secrets.example.json).
2. Put it in the app's settings folder, beside `config.json`, **not** in your notes folder:

   | | `secrets.json` (you put it there) | `drive-token.json` (the app writes it) |
   | --- | --- | --- |
   | Windows | `%LOCALAPPDATA%\Markdown Notebook\secrets.json` | `%LOCALAPPDATA%\Markdown Notebook\drive-token.json` |
   | Linux server | `~/.config/markdown-notebook/secrets.json` | `~/.local/state/markdown-notebook/drive-token.json` |
   | macOS | `~/.config/markdown-notebook/secrets.json` | `~/.local/state/markdown-notebook/drive-token.json` |

   Keeping them out of your notes folder means they are never synced, never shared, and never in your history. The app refuses a `secrets.json` or token path inside the notes folder. On Linux and macOS, make the file readable only by you: `chmod 600 ~/.config/markdown-notebook/secrets.json`.
3. In `config.json`, turn it on:

   ```json
   "drive": { "enabled": true }
   ```

   Set `drive.secretsPath` or `drive.tokenPath` only if you keep the files somewhere else. The token goes in the app's *state* folder because on a Linux server the service may write there, and not to its settings folder. Restart the app.

## 6. Connect

1. Open the app. In the sidebar's tab row, choose **◈** (Google Drive), then **Connect…**.
2. Google's sign-in page opens in a new tab. Choose your account and allow access.
3. Google shows **"Google hasn't verified this app"**. That's expected: the app is your own, and you made it in step 4. Choose **Advanced → Go to Markdown Notebook (unsafe)**. This screen only appears because your personal app hasn't been through Google's review, which it doesn't need.
4. Google sends your browser back to `http://127.0.0.1:…` with a one-time code. What happens next depends on where the app runs:
   - **The app is on this computer:** the app is listening there, finishes connecting by itself, and the tab says *Connected to Google Drive*. Close it; the panel in the app says **connected**.
   - **The app runs on a server:** that address is your own device, not the server, so the browser shows *"This site can't be reached"*. That's expected. Copy the **whole address** from the address bar (it starts with `http://127.0.0.1:` and contains `state=…&code=…`), paste it into the box in the app's Google Drive panel, and choose **Finish connecting**.

     ![The Google Drive panel waiting for the address to be pasted back](images/drive-paste.png)

The app checks the pasted address before using it: it must be a `http://127.0.0.1` (or `localhost`) address on the port this sign-in used, from this sign-in (its `state` must match), and contain a code. The code can be used once, only together with a secret the app kept to itself (PKCE), and the sign-in expires after ten minutes.

The app then keeps a refresh token in `drive-token.json`, in its state folder (see the table above), readable only by you. The token never leaves the server: it is not shown in the app, sent to the browser or written to the log.

### Or connect from a terminal

On the computer or server the app runs on, in the app's folder, as the user the app runs as:

```sh
npm run drive:connect          # or: node server/dist/drive/connect-cli.js
```

It uses the same `config.json` and state folder as the app, and connects the same way: it prints the address of Google's sign-in page. With the browser on the same computer, Google sends it back to a one-shot listener on `127.0.0.1` and a random port, and it finishes by itself. With the browser on another device, it ends on a page that can't be reached: copy the whole address from the address bar, paste it into the terminal and press Enter. The address is checked as the panel checks it, and the token is saved where the app keeps it, readable only by you; it is never printed. It then makes one request to Google Drive, about the folder the notebook in `config.json` syncs with, to show that Google accepts the sign-in and whether the folder is there. Already connected, it only does that check. Restart the app afterwards, so it starts syncing with the new sign-in.

## Using it on a second computer

Install the app on the other computer and copy your `secrets.json` to it. It must be the **same OAuth client**: `drive.file` lets an app see the files made by *its own* client, so a second client can't see the first one's folder. (With [full access](#full-access-optional) any client can, but use the same one anyway.) Then connect with the same Google account. The app finds its notebook folder in your Drive and downloads it.

Don't copy `drive-token.json`. Each computer gets its own token when it connects.

## How sync behaves

- Changes go both ways every minute (`drive.intervalSeconds`), and a few seconds after you save, or after another program changes a file in the notebook (the app watches the folder; it also looks through the whole notebook every ten minutes, in case). What the sync brings in from Drive shows on the open pages at once, and goes into [version history](user-guide.md#history). The first sync uploads the whole notebook, or downloads it on a computer whose notebook is empty.
- Renaming or moving a note or folder, here or in Drive, is done on the other side too, as a move (Drive keeps the file's history).
- A note deleted on one side is deleted on the other only if it hasn't changed there since the last sync; otherwise it's brought back. Files deleted in Drive because of you go to Drive's trash, where Drive keeps them for 30 days. Files removed **here** because they went from Drive go to the app's own trash, outside the notebook (`notebook-state/<id>/drive/trash` in the state folder, one for each notebook), for 30 days (the oldest go sooner if it passes 1 GB or 10,000 files): **Google Drive → Recently removed by Drive sync** lists them, each with **Restore**.
- **Many deletes at once wait for you.** If one sync would remove more than 20 files here, or trash more than 20 in Drive (`drive.maxDeletesPerPass`), or more than a tenth of the notebook (when that is 5 files or more), it stops before deleting anything and the Google Drive panel asks: *Keep them* (they're copied back to the side they went from) or *Allow*. *Allow* covers exactly the files listed, as they were then, for the next sync within ten minutes; any others, or any of them changed since, are counted afresh. That catches a Drive folder trashed by mistake, or a notebook folder emptied by mistake, before either spreads.
- If a note changed on both sides since the last sync, neither version is lost. As in the original app, Drive's stays at its name, and this computer's is saved beside it as `Note (conflict 2026-01-31 14-05).md` (and goes to Drive too), for you to merge. (A file you may only view in Drive is the other way round: yours stays, and Drive's is saved beside it, on this computer only, as `Note (conflict from Drive 2026-01-31 14-05).md`.)
- `.git` and other folders whose names start with a dot, and anything matching `drive.exclude` (for example `"Private/**"`), are never uploaded. The exception is Obsidian's settings: the `.json` files directly in `.obsidian` (up to 1 MB each) sync both ways. Its `plugins`, `snippets` and `themes` folders, `community-plugins.json` and `workspace.json` never do, either way.
- Google Docs, Sheets and other Google-native files in the folder are left alone: they aren't files the app can keep as plain text. So are files larger than `drive.maxFileMB` (100 MB unless you change it), and names a notebook can't hold (such as `a:b.md`).
- A file and a folder with the same name (one on each side, or both in one Drive folder) can't both be on a disk; the sync leaves that name alone, says so in the panel, and goes on with the rest.
- If Google asks the app to slow down, or doesn't answer, it waits and tries again, waiting longer each time.
- The app keeps what it last agreed with Drive in `notebook-state/<id>/drive/sync.json` in its state folder, one for each notebook (`default` is the notebook in `config.json`; an older version kept it in `drive-sync.json` beside the token, and moves it there by itself). Deleting that file is safe: the next sync compares both sides afresh, and keeps both versions of anything that differs.

## Full access (optional)

With full access the app asks Google for `https://www.googleapis.com/auth/drive` instead, and each notebook can sync with **any folder already in your Drive**, which you choose in the app. Turn it on in one of two ways:

- In the app: **◈ → Full access to my Google Drive**. The panel says what it means before it changes anything.
- In `config.json`, before you first connect: `"drive": { "enabled": true, "scope": "full" }` (`"file"`, the default, is access to only what the app makes). A choice made in the panel wins over `config.json`, and is kept beside the token.

Changing it while connected disconnects at once (the old sign-in is revoked at Google), and you connect again so that Google asks you to allow the new access.

**Choosing the folder.** With full access, the panel shows **Change folder…** for the notebook that is open. **Browse all** lists the folders at the top of My Drive and those shared with you; **›** opens a folder to show the ones inside it; **Search** finds folders by name anywhere, which is the only way to reach a **Computers** backup (Google lists those nowhere else). Each folder says where it is, such as `My Laptop / Documents`, so two folders with the same name can be told apart. Choose one, confirm, and the notebook syncs with it from then on. The first sync compares both sides afresh and deletes nothing: notes on either side are copied to the other, and a note in both with different text keeps both versions.

The server checks the folder against Drive before using it: it must be a folder this account can open (a shortcut counts as the folder it points at; a Google Doc or any other file is refused), not in the trash, one you may add files to (a folder shared with you to view only is refused), not the whole of My Drive, and not another notebook's folder, or one inside or around it. If the chosen folder later goes (trashed, unshared), sync stops and says so, and never makes another folder in its place.

Turning full access off again sends every notebook back to the folder the app makes for it; the folders you chose are remembered for if you turn it on again.

![Choosing a folder: search finds folders anywhere, including a Computers backup](images/drive-folder-picker.png)

![A notebook syncing with a folder you chose](images/drive-full-access.png)

### What changes in Google Cloud

1. In step 3, under **Data access**, add `.../auth/drive` as well (Google lists it as a *restricted* scope).
2. When you connect, Google's consent page says the app wants to **see, edit, create and delete all of your Google Drive files**, and, because your personal app isn't verified by Google, shows **"Google hasn't verified this app"** with a stronger warning than for `drive.file`. Choose **Advanced → Go to Markdown Notebook (unsafe)** as before: the app is your own.
3. **Publishing "In production" still works for personal use.** Google requires its verification (and, for restricted scopes, a security assessment) only for apps offered to other people. An unverified app In production can still be used: by you, past the warning above, and by at most 100 users in all, which a personal app never reaches. Its sign-in doesn't expire after 7 days as it does in *Testing*. Google may change these rules; if it starts refusing, use access to only what the app makes, which needs no review.

### The trade-off

Full access is convenient, and riskier:

- The refresh token in `drive-token.json` can then read, change and delete **every file in your Drive**, not only the notebook folders. Anyone who gets that file, or control of the computer or server the app runs on, gets that too.
- The app has no sign-in of its own. Anyone who can open the app (on this computer, or over your private network if it listens there) can browse the names of your Drive's folders in the chooser, and point a notebook at any folder you may edit. Keep the app on `127.0.0.1` or a private network such as Tailscale, as [the server guide](server-setup.md) describes.
- A folder other people can edit (one shared with you, or that you share) syncs their changes too: anyone who can edit it can add any file to your notebook, and remove notes from it. Removals still go to the app's own trash outside the notebook, where you can restore them for 30 days, and more than `drive.maxDeletesPerPass` (20) in one sync wait for you to allow them.
- A mistake has more reach. The sync still never deletes in bulk without asking, and still sends Drive deletes to Drive's trash, but the folder it syncs with is now one you also use for other things.

With access to only what the app makes, none of this reaches beyond the notebook folders. Choose full access only if you need a notebook in a folder you already have.

## Watching it

**◈** in the app's sidebar opens the state of the sync: when it last ran and what it did, notes that changed on both sides (with links to both versions), and files it left out. **Sync now** syncs at once. See [the Google Drive panel](user-guide.md#the-google-drive-panel).

## Disconnecting

**Google Drive → Disconnect…** in the app deletes the token and asks Google to revoke it. If Google can't be reached, the token is deleted anyway; then also remove the app at <https://myaccount.google.com/permissions>. Your notes stay both on your computer and in Drive.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `access_denied` or "app is being tested" | Add yourself as a test user, or publish the app (step 3). |
| Sync stops after about a week | The app is still in *Testing*. Publish it, then choose **Sign in again** in the Google Drive panel. |
| `redirect_uri_mismatch` | The OAuth client isn't a **Desktop app**. Make a new one of that type. |
| `invalid_client` | `secrets.json` is not the file you downloaded, or the client was deleted. Download it again. |
| The app can't see an older Drive folder | Expected with `drive.file`: it only sees folders it made. Let it make its own, and put your notes in the notebook folder on your computer; the app uploads them. |
| *That address is from another attempt to connect* | You pasted the address from an earlier sign-in. Choose **Connect…** again and paste the new one. |
| *Access to the files the app makes was not allowed* | On Google's consent page, the box for Drive access was unticked. Connect again and leave it ticked. |
