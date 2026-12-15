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

```sh
# Node.js 24
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs git

# The app: the latest release's .tar.gz (Linux and macOS)
VERSION=0.2.0   # the latest version on the Releases page
cd ~
curl -fsSLO https://github.com/carldavis352/MarkdownNotebook/releases/download/v$VERSION/markdown-notebook-v$VERSION.tar.gz
tar -xzf markdown-notebook-v$VERSION.tar.gz
ln -sfn ~/markdown-notebook-v$VERSION ~/markdown-notebook
mkdir -p ~/Notes ~/.config/markdown-notebook ~/.local/state/markdown-notebook
```

`git` is for version history, which arrives with a later piece of the [roadmap](roadmap.md).

## 4. Settings

Create `~/.config/markdown-notebook/config.json`:

```json
{
  "notesRoot": "/home/ubuntu/Notes",
  "port": 8870,
  "bind": ["127.0.0.1", "100.64.0.10"],
  "allowedHosts": ["notes-server.example.ts.net"],
  "historyGitDir": "/home/ubuntu/.local/state/markdown-notebook/history.git"
}
```

- `bind`: `127.0.0.1` plus the server's own **Tailscale** address. Never `0.0.0.0`, which would listen on the public address too.
- `allowedHosts`: the MagicDNS name, if you want to open the app by name rather than by address. The app refuses host names it doesn't know.

## 5. Run it as a service

Copy [`deploy/linux/markdown-notebook.service`](../deploy/linux/markdown-notebook.service) to the server, and check the user name and paths in it. Then:

```sh
sudo cp markdown-notebook.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now markdown-notebook
systemctl status markdown-notebook
journalctl -u markdown-notebook -f     # its log
```

The service starts after Tailscale, restarts if it stops, and may write only to your notes folder and the app's own settings and state folders.

Now open `http://100.64.0.10:8870`, or `http://notes-server.example.ts.net:8870`, from any of your devices that is on Tailscale. On a phone, the browser's *Add to Home screen* makes it feel like an app.

## 6. Copy your notes to Google Drive (Drive API)

Google Drive for desktop doesn't exist for Linux, so on a server the app syncs with Google Drive itself.

> Built-in Google Drive sync arrives with piece 14 of the [roadmap](roadmap.md). Until then, notes live only on the server, so back them up (below).

1. Make your own OAuth client: [Setting up Google Drive sync](google-drive-setup.md), steps 1 to 4.
2. Copy the downloaded JSON to the server as `~/.config/markdown-notebook/secrets.json`, and protect it:

   ```sh
   scp client_secret_*.json ubuntu@100.64.0.10:.config/markdown-notebook/secrets.json
   ssh ubuntu@100.64.0.10 chmod 600 .config/markdown-notebook/secrets.json
   ```

3. Turn it on in `config.json` (`"drive": { "enabled": true, "secretsPath": "/home/ubuntu/.config/markdown-notebook/secrets.json", "tokenPath": "/home/ubuntu/.config/markdown-notebook/drive-token.json" }`), then `sudo systemctl restart markdown-notebook`.
4. Connect from a browser on one of your devices: **Google Drive → Connect**. On a server there's one extra step, because Google sends your browser back to `http://127.0.0.1:…`, which is *your* device, not the server:
   1. Sign in to Google and allow access.
   2. Your browser then shows *"This site can't be reached"*. That's expected.
   3. Copy the whole address from the address bar (it contains `?code=…`), paste it into the box the app shows, and choose **Finish connecting**.

The app keeps the token in `drive-token.json`, beside `secrets.json` and outside the notes folder, and syncs from then on, also while no browser is open.

## Updating

```sh
VERSION=0.3.0
cd ~
curl -fsSLO https://github.com/carldavis352/MarkdownNotebook/releases/download/v$VERSION/markdown-notebook-v$VERSION.tar.gz
tar -xzf markdown-notebook-v$VERSION.tar.gz
ln -sfn ~/markdown-notebook-v$VERSION ~/markdown-notebook
sudo systemctl restart markdown-notebook
```

Your settings and notes are outside the app's folder, so they're untouched. To go back, point the link at the previous version and restart. Delete old version folders when you're happy.

## Backups

Google Drive sync gives you a second copy. For a third, Oracle's block-volume backups, or a nightly copy of `~/Notes` to another machine, are cheap insurance:

```sh
# on another machine on your tailnet, nightly
rsync -a ubuntu@100.64.0.10:Notes/ ~/notes-backup/
```

## Troubleshooting

| Problem | Fix |
| --- | --- |
| The page doesn't load from another device | Is that device connected to Tailscale? Is the server's Tailscale address in `bind`? `systemctl status markdown-notebook`. |
| *Unknown host name* | Add the name you used to `allowedHosts`, then restart. |
| The service fails at boot, then works on restart | It started before Tailscale had its address. The unit waits for `tailscaled`; check that it is enabled. |
| *Read-only file system* in the log | The folder isn't in the unit's `ReadWritePaths`. Add it, then `sudo systemctl daemon-reload` and restart. |
