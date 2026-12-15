# Security

## Reporting a problem

Please report security problems privately through GitHub's [private vulnerability reporting](../../security/advisories/new), not in a public issue. Say what you found, how to reproduce it and what it would let someone do.

Only the latest release gets fixes.

## What to expect of the app

- It has no sign-in. It listens on `127.0.0.1` unless you change that, and anyone who can reach its port can read and change your notes. Don't put it on the internet.
- Requests from other websites, and by unknown host names, are refused.
- File names in requests are kept inside your notes folder.
- Your notes never leave your computer unless you turn on Google Drive sync, or put the folder in a folder another program syncs.
- Google Drive sync uses your own Google OAuth client and asks only for the `drive.file` scope: it can see the files it made, not the rest of your Drive. The client secret and the token are kept outside the notes folder, are never sent to the browser, and are never written to the log.
- Notes are shown as Markdown with HTML sanitised, never run as code.
- The Node.js the installer bundles is pinned and checked by SHA-256.
- The Windows installer isn't code-signed. [Check it](docs/install.md#checking-a-download) with its checksum or attestation.
