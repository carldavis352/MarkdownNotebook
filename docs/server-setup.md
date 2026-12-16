# Running on a Linux server

This guide puts Markdown Notebook on an always-on Linux server, reachable from all your devices over [Tailscale](https://tailscale.com), with your notes copied to Google Drive through the Drive API. The example uses an **Oracle Cloud Always Free** VM with Ubuntu, but any Linux server or VPS works the same way. [Choosing a setup](choosing-a-setup.md) explains why you might want this.

> The app has **no sign-in**. Anyone who can reach its port can read and change your notes. This guide keeps it reachable only from your own Tailscale network. Never open its port to the internet.

## 1. Create the server

1. Sign up at <https://cloud.oracle.com>. Always Free resources don't cost anything, but Oracle asks for a card to verify you.
2. **Compute → Instances → Create instance.**
   - **Image:** Ubuntu 24.04.
   - **Shape:** *Ampere* `VM.Standard.A1.Flex` with 1 OCPU and 6 GB of memory is plenty, and is in the Always Free allowance.
   - **SSH keys:** upload your public key, or let Oracle make a pair and download the private key.
3. Create it, and note its public IP address. You only need it for the first SSH login.

Don't add any ingress rule to the VM's security list for the app's port. Tailscale doesn't need one.

## 2. Join it to your Tailscale network

On the server:

```sh
ssh ubuntu@<public-ip>
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

Open the link it prints and sign in. Install Tailscale on your PC, phone and laptop too, with the same account. Then find the server's Tailscale address and name:

```sh
tailscale ip -4          # for example 100.64.0.10
tailscale status --self  # its name, for example notes-server
```

With MagicDNS on (the default), your devices can also reach it as `notes-server.example.ts.net`, with your own tailnet's name in place of `example`.

From now on you can SSH to the Tailscale address instead of the public one, and you may remove port 22 from the security list if you like.

## 3. Install Node.js and the app

Node.js 24 or newer, from NodeSource (read the setup script before you run it if you like):

```sh
curl -fsSLo nodesource_setup.sh https://deb.nodesource.com/setup_26.x
sudo bash nodesource_setup.sh
sudo apt-get install -y nodejs git
```

`git` is for [version history](user-guide.md#history). Without it the app runs, with history off. The history is kept in `~/.local/state/markdown-notebook/history.git`, which the service may write to; git runs with the app's own settings only (none of yours, and no hooks).

Then the app. Download the latest release's `.tar.gz` and its `SHA256SUMS`, check one against the other, and run the setup script inside it:

```sh
VERSION=0.3.0   # the latest version on the Releases page
cd "$(mktemp -d)"
curl -fsSLO https://github.com/carldavis352/MarkdownNotebook/releases/download/v$VERSION/markdown-notebook-v$VERSION.tar.gz
curl -fsSLO https://github.com/carldavis352/MarkdownNotebook/releases/download/v$VERSION/SHA256SUMS
sha256sum --ignore-missing -c SHA256SUMS      # must say OK
tar -xzf markdown-notebook-v$VERSION.tar.gz
./markdown-notebook-v$VERSION/deploy/linux/install.sh --version $VERSION
```

`SHA256SUMS` comes from the same release as the file, so it catches a broken download but not a release someone else put there. The proof that a file was built by this repository's release workflow is its **build provenance attestation**. Install the [GitHub CLI](https://cli.github.com) on the server and sign in (`gh auth login`), and check it:

```sh
gh attestation verify markdown-notebook-v$VERSION.tar.gz --repo carldavis352/MarkdownNotebook \
  --signer-workflow carldavis352/MarkdownNotebook/.github/workflows/release.yml
```

When `gh` is installed, the scripts require that check for every install and update, and stop if it fails. Without `gh` they go on with `SHA256SUMS` alone, and say so. `--no-attestation` turns the check off on purpose.

[`install.sh`](../deploy/linux/install.sh) runs as you (not root) and uses `sudo` only for the service. It:

- makes `~/Notes`, `~/.config/markdown-notebook` and `~/.local/state/markdown-notebook`;
- writes a starter `~/.config/markdown-notebook/config.json`, readable only by you, that listens on `127.0.0.1` and on the server's Tailscale address (from `tailscale ip -4`, used only if it is in Tailscale's `100.64.0.0/10` range), if there is no `config.json` yet. It never changes one that exists;
- installs the [service](../deploy/linux/markdown-notebook.service) for your user, home folder and Node.js, and turns it on;
- downloads that release again with `update.sh`, checks it against `SHA256SUMS`, unpacks it to `~/markdown-notebook-vX.Y.Z`, points `~/markdown-notebook` at it, starts the service, and checks that it answers.

Options: `--notes DIR` for another notes folder, `--port N` for another port (both only for a new `config.json`), `--no-attestation`, and `--help`. Running it again is safe: it only adds what is missing. If a service file is already installed and differs, it shows the difference and keeps yours unless you add `--replace-unit`.

## 4. Settings

`install.sh` wrote `~/.config/markdown-notebook/config.json`, for example:

```json
{
  "notesRoot": "/home/ubuntu/Notes",
  "port": 8870,
  "bind": ["127.0.0.1", "100.64.0.10"],
  "allowedHosts": [],
  "historyGitDir": "/home/ubuntu/.local/state/markdown-notebook/history.git"
}
```

- `bind`: `127.0.0.1` plus the server's own **Tailscale** address. Never `0.0.0.0`, which would listen on the public address too. If Tailscale wasn't up when you ran `install.sh`, add its address here.
- `allowedHosts`: add the MagicDNS name, for example `"notes-server.example.ts.net"`, to open the app by name rather than by address. The app refuses host names it doesn't know.

After a change: `sudo systemctl restart markdown-notebook`.

## 5. The service

```sh
systemctl status markdown-notebook
journalctl -u markdown-notebook -f     # its log
```

The service starts after Tailscale and restarts if it stops. It is locked down: it may write only to your notes folder and the app's state folder (`~/.local/state/markdown-notebook`: version history and the Google Drive token); its settings and the rest of your home folder are read-only to it; it has no privileges, devices or other users' processes, and only the system calls and network families a web server needs. `systemd-analyze security markdown-notebook` shows the details.

Now open `http://100.64.0.10:8870`, or `http://notes-server.example.ts.net:8870`, from any of your devices that is on Tailscale. To install it as an app on a phone or another computer, give it an HTTPS address on your tailnet: see [HTTPS on your tailnet](#https-on-your-tailnet-to-install-the-app).

## HTTPS on your tailnet, to install the app

Browsers let a page be [installed as an app](user-guide.md#install-as-an-app) only from a *secure context*: an `https://` address, or `http://` on the same computer (`127.0.0.1`, `localhost`). `http://100.64.0.10:8870` is neither, so over plain http the app works fully but the browser offers no **Install** (at most a plain shortcut to the page). Tailscale can give the server an HTTPS address on your tailnet, with a real certificate, without opening anything to the internet:

1. In the Tailscale admin console, under **DNS**, turn on **MagicDNS** and **HTTPS Certificates**. Your server's name is then something like `notes-server.example.ts.net`.
2. On the server, let Tailscale serve the app over HTTPS to your tailnet, passing requests to it on the server itself:

   ```sh
   sudo tailscale serve --bg http://127.0.0.1:8870
   tailscale serve status        # shows https://notes-server.example.ts.net
   ```

   It stays on across restarts. To stop it: `sudo tailscale serve reset`.
3. Add that name to `allowedHosts` in `config.json`, so the app accepts it, and restart:

   ```json
   "allowedHosts": ["notes-server.example.ts.net"]
   ```

4. On the phone (on Tailscale), open `https://notes-server.example.ts.net`, then **Install app** (Chrome on Android) or **Share → Add to Home Screen** (Safari on iPhone).

Use `tailscale serve`, never `tailscale funnel`: Funnel puts the address on the public internet, and the app has no sign-in. With HTTPS in front you can also remove the Tailscale address from `bind`, so the app listens only on `127.0.0.1` and every other device reaches it through `tailscale serve`.

### More than one notebook

`notesRoot` is your first notebook. More can be added from the app (the notebook menu at the top left, then **New notebook…**); the list is kept in `~/.local/state/markdown-notebook/notebooks.json`, never in `config.json`, which the service may not change.

- **A new, empty notebook** gets a folder in `~/.local/state/markdown-notebook/notebooks/`, which the service may already write to: nothing else to do.
- **An existing folder** takes three steps, because on a server the app is reached from your other devices and adding a folder hands it to all of them:
  1. List the folder, or a folder it is in, in `notebookRoots` in `config.json`, for example `"notebookRoots": ["/home/ubuntu/Work-notes"]`. While the app listens on anything but `127.0.0.1` (as it does here, on the Tailscale address too), it adds no existing folder at all until `notebookRoots` is set in `config.json` itself: the home-folder default doesn't count.
  2. Let the service write there: it may only write to the folders in its `ReadWritePaths`. For example with `sudo systemctl edit markdown-notebook`:

     ```ini
     [Service]
     ReadWritePaths=/home/ubuntu/Work-notes
     ```

  3. `sudo systemctl restart markdown-notebook`, and add it in the app as `/home/ubuntu/Work-notes`.

  The folder must not be a link, a dot-folder, a system folder, or inside or holding another notebook or the app's own folders.

Each notebook's version history is in `~/.local/state/markdown-notebook/notebook-state/<id>/history.git`, and its Google Drive records (with Drive sync on) in `notebook-state/<id>/drive` beside it. Removing a notebook from the list never deletes its folder or its history. Back up `~/.local/state/markdown-notebook/notebooks` too if you keep notebooks there.

## 6. Copy your notes to Google Drive (Drive API)

Google Drive for desktop doesn't exist for Linux, so on a server the app syncs with Google Drive itself.

1. Make your own OAuth client: [Setting up Google Drive sync](google-drive-setup.md), steps 1 to 4.
2. Copy the downloaded JSON to the server as `~/.config/markdown-notebook/secrets.json`, and protect it:

   ```sh
   scp client_secret_*.json ubuntu@100.64.0.10:.config/markdown-notebook/secrets.json
   ssh ubuntu@100.64.0.10 chmod 600 .config/markdown-notebook/secrets.json
   ```

3. Turn it on in `config.json` with `"drive": { "enabled": true }`, then `sudo systemctl restart markdown-notebook`. The app reads `secrets.json` beside `config.json`, and keeps its token and sync state in `~/.local/state/markdown-notebook`, because the service may write there and not to its settings folder.
4. Connect from a browser on one of your devices: **◈** (Google Drive) in the sidebar's tab row, then **Connect…**. On a server there's one extra step, because Google sends your browser back to `http://127.0.0.1:…`, which is *your* device, not the server:
   1. Sign in to Google and allow access.
   2. Your browser then shows *"This site can't be reached"*. That's expected.
   3. Copy the whole address from the address bar (it contains `?code=…`), paste it into the box the app shows, and choose **Finish connecting**.

   Or connect over SSH: in `~/markdown-notebook`, run `npm run drive:connect` (or `node server/dist/drive/connect-cli.js`), open the address it prints on your own device, and paste the address your browser ends on back into the terminal. It checks the connection with one request to Google Drive, then `sudo systemctl restart markdown-notebook` starts the syncing. See [Or connect from a terminal](google-drive-setup.md#or-connect-from-a-terminal).

The app keeps the token in `drive-token.json`, in its state folder and outside the notes folder, readable only by you, and syncs from then on, every minute and soon after each save, also while no browser is open. The first sync makes a `Markdown Notebook` folder in your Drive and uploads the notebook. `journalctl -u markdown-notebook` shows what each sync did.

## Updating

```sh
~/markdown-notebook/deploy/linux/update.sh                    # the latest release
~/markdown-notebook/deploy/linux/update.sh --version 0.3.0    # a given one
```

[`update.sh`](../deploy/linux/update.sh) downloads the release and its `SHA256SUMS` from GitHub, over HTTPS only, and installs it only if they match and, when the GitHub CLI is installed, only if its build provenance attestation shows this repository's release workflow built it (see [above](#3-install-nodejs-and-the-app)). It refuses an archive that holds links or anything outside its own folder. It unpacks it beside the others as `~/markdown-notebook-vX.Y.Z`, points `~/markdown-notebook` at it, restarts the service and waits for `/api/health` to report the new version. If the new version doesn't start, it points the link back at the version before and restarts that.

Your settings and notes are outside the app's folders, so they're untouched. To go back to an older version, run `update.sh --version` with it. Delete old version folders when you're happy.

## Backups

Google Drive sync gives you a second copy. For a third, Oracle's block-volume backups, or a nightly copy of `~/Notes` (and `~/.local/state/markdown-notebook/notebooks`, if you added notebooks there) to another machine, are cheap insurance:

```sh
# on another machine on your tailnet, nightly
rsync -a ubuntu@100.64.0.10:Notes/ ~/notes-backup/
```

## Troubleshooting

| Problem | Fix |
| --- | --- |
| The page doesn't load from another device | Is that device connected to Tailscale? Is the server's Tailscale address in `bind`? `systemctl status markdown-notebook`. |
| *Unknown host name* | Add the name you used to `allowedHosts`, then restart. |
| No **Install** option for the app | The address must be `https://` (see [HTTPS on your tailnet](#https-on-your-tailnet-to-install-the-app)) or `127.0.0.1`. |
| The service fails at boot, then works on restart | It started before Tailscale had its address. The unit waits for `tailscaled`; check that it is enabled. |
| `update.sh` stops: *no valid build provenance* | Is `gh` signed in (`gh auth status`)? If it is, don't install that file: it wasn't built by this repository's release workflow. |
| `update.sh` says the new version did not start, and went back | `journalctl -u markdown-notebook -n 50` shows why. The version before keeps running; its folder and the new one are both still there. |
| *Read-only file system* in the log | The folder isn't in the unit's `ReadWritePaths`: only the notes folder and `~/.local/state/markdown-notebook` are. Put files the app writes (such as the Drive token) in the state folder, or add the folder to `ReadWritePaths`, then `sudo systemctl daemon-reload` and restart. |

## Appendix: setting it up by hand

What the scripts do, step by step, for a server where you'd rather not run them.

```sh
VERSION=0.3.0
cd ~
curl -fsSLO https://github.com/carldavis352/MarkdownNotebook/releases/download/v$VERSION/markdown-notebook-v$VERSION.tar.gz
curl -fsSLO https://github.com/carldavis352/MarkdownNotebook/releases/download/v$VERSION/SHA256SUMS
sha256sum --ignore-missing -c SHA256SUMS
tar -xzf markdown-notebook-v$VERSION.tar.gz
ln -sfn ~/markdown-notebook-v$VERSION ~/markdown-notebook
mkdir -p ~/Notes ~/.config/markdown-notebook ~/.local/state/markdown-notebook
chmod 700 ~/.config/markdown-notebook ~/.local/state/markdown-notebook
```

Create `~/.config/markdown-notebook/config.json` as in [Settings](#4-settings), with your own Tailscale address in `bind`.

Copy [`deploy/linux/markdown-notebook.service`](../deploy/linux/markdown-notebook.service) and check the user name, the paths and where `node` is (`command -v node`) in it. Then:

```sh
sudo cp markdown-notebook.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now markdown-notebook
```

To update by hand, download, check and unpack the new version the same way, point the link at it with `ln -sfn`, and `sudo systemctl restart markdown-notebook`. To go back, point the link at the previous version and restart.
