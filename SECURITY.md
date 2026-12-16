# Security

## Reporting a problem

Please report security problems privately through GitHub's [private vulnerability reporting](../../security/advisories/new), not in a public issue. Say what you found, how to reproduce it and what it would let someone do.

Only the latest release gets fixes.

## What to expect of the app

- It has no sign-in. It listens on `127.0.0.1` unless you change that, and anyone who can reach its port can read and change your notes. Don't put it on the internet.
- Requests from other websites, and by unknown host names, are refused.
- File names in requests are kept inside your notes folder.
- **⧉ Copy path** shows where a note is on the disk of the computer running the app (`GET /api/full-path`), so the folder names on that computer, which can include a user name, are visible to whoever can use the app. Only the app's own pages and programs on the computer can ask for it, never another website.
- Your notes never leave your computer unless you turn on Google Drive sync, or put the folder in a folder another program syncs.

## What leaves the computer when you play a YouTube video

A link to a YouTube video in a note is shown as a player, but nothing is fetched from YouTube when the note opens: the app draws the frame itself, without YouTube's thumbnail. Only clicking ▶ loads YouTube's privacy-enhanced player, `https://www.youtube-nocookie.com/embed/<video>`, in a sandboxed frame. From then on your browser talks to YouTube (and Google) as it would on their site: they learn the video, your internet address and the app's address (its origin, such as `http://127.0.0.1:8870`, sent as the referrer because the player refuses to play without one), never the note or its path. The video id is checked to be exactly 11 letters, digits, `-` or `_` before it goes in the address. The Content-Security-Policy allows frames from that one site and no others, and pictures from none.

## What leaves the computer with Google Drive sync

Google Drive sync is off until you set `drive.enabled` in `config.json`. When it is on:

- **To Google only.** The server talks to `oauth2.googleapis.com` (to sign in and renew its access) and `www.googleapis.com` (the Drive API), over HTTPS, with your own OAuth client. Nothing goes to anyone else, and there is no server of this project in between.
- **What is sent.** The files in your notebook (notes and attachments), their names and folders, except folders whose names start with a dot (such as `.git`), and anything matching `drive.exclude`. Your Google account's address is read once, to show which Drive is connected.
- **What the app can see.** Only the `drive.file` scope, which can't be widened: the files and folders the app made, not the rest of your Drive.
- **Signing in.** Your browser opens Google's consent page. Google sends it back to `http://127.0.0.1:<port>/` with a one-time code. On the same computer, a listener on that loopback port (open only during the sign-in, for at most ten minutes) receives it; on a server, you paste the address into the app. Either way the app checks that it is a loopback address from the sign-in it started (`state`), and the code is useless without the PKCE verifier the server kept to itself.
- **The token.** The refresh token is kept in one file in the app's state folder (`%LOCALAPPDATA%\Markdown Notebook` on Windows, `~/.local/state/markdown-notebook` on Linux), never in the notes folder. It is written whole, readable only by you (mode 600, or an access list for you alone on Windows). It is never logged, never sent to the browser and never put in a URL; the client secret in `secrets.json` is treated the same. **Disconnect** deletes it and asks Google to revoke it.
- **Who can use it.** Like the rest of the app, the Google Drive panel is open to whoever can reach the app's port, as it has no sign-in. Anything that changes the connection is a POST, which is refused from other websites.
- Notes are shown as Markdown with HTML sanitised, never run as code.
- The Node.js the installer bundles is pinned and checked by SHA-256.
- The Windows installer isn't code-signed. [Check it](docs/install.md#checking-a-download) with its checksum or attestation.
