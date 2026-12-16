# Choosing a setup

Markdown Notebook is one small program that keeps your notes as plain files in a folder. Where you run it decides how your notes get to the cloud and to your other devices. There are three common setups.

| | Where the app runs | How you open it | How notes reach the cloud |
| --- | --- | --- | --- |
| **1. One computer** | Your Windows PC (the installer, with a tray icon) or Mac (the Mac app, with a menu bar icon) | A browser on that computer | A folder that a sync program (OneDrive, Dropbox, Google Drive for desktop) already syncs. No API, no setup. |
| **2. Your own always-on server** (the design this app was built around) | A small Linux server in the cloud, such as an Oracle Cloud *Always Free* VM | A browser on any of your devices, over a private network ([Tailscale](https://tailscale.com)) | The app's built-in Google Drive sync, through the Google Drive API |
| **3. Server plus laptops** | The server above, and the app or a sync client on a laptop | Either | The server syncs with Google Drive; laptops run a small sync client that keeps a full offline copy of each notebook in step with the server, over Tailscale, with no cloud in between ([peer sync](peer-sync.md)) |

## Why the server needs the Google Drive API

On Windows and macOS, Google and Microsoft give you a desktop program that keeps a folder in step with the cloud. Put your notes in that folder and you're done: see [Syncing with OneDrive, Dropbox and others](cloud-folder-sync.md). On a Mac, iCloud Drive works the same way. (The Mac app is built and tested automatically, but hasn't been tried by hand on a real Mac yet: see [Installing](install.md#mac).)

A Linux server in the cloud has no such program: Google Drive for desktop doesn't exist for Linux. So on a server, Markdown Notebook talks to Google Drive itself, through the Google Drive API, with an OAuth client that you create in your own Google account. See [Setting up Google Drive sync](google-drive-setup.md).

| Running on | Google Drive desktop app | Use |
| --- | --- | --- |
| Windows, macOS | available | a synced folder (setup 1), or the API |
| Linux server | not available | the API (setup 2) |

Don't use both on one folder: two programs syncing the same files fight over every change.

## Why a server

- **Always on.** Your notes are in one place that every device opens, so there is never a stale copy.
- **Any device.** A phone, a tablet or a work laptop only needs a browser and Tailscale; nothing to install there.
- **Free.** Oracle Cloud's Always Free tier includes a small Arm VM that runs this app comfortably.
- **Private.** The app listens only on your Tailscale network. Nothing is open to the internet.

To set one up, see [Running on a Linux server](server-setup.md).

## Server plus laptops

Setup 3 adds laptops that keep working without a connection. The server stays the one place every device opens (and, if you want, the copy that syncs with Google Drive); each laptop runs a small sync client that keeps a full copy of your notebooks in a folder there, in step with the server over Tailscale. No cloud service sits between them. Open the folder in Obsidian or any editor, or open the server's app in a browser: both see the same notes within a few seconds.

To set it up, see [Peer sync](peer-sync.md).
