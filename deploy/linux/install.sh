#!/usr/bin/env bash
# Sets up Markdown Notebook as a service on a Linux server, for the user who runs it. See
# docs/server-setup.md. Run it again at any time: it changes only what is missing.
#
#   install.sh                         the latest release, notes in ~/Notes
#   install.sh --version 1.2.3 --notes ~/Notes --port 8870
#
# It makes the notes, settings and state folders; writes a starter
# ~/.config/markdown-notebook/config.json if there is none (an existing one is never changed),
# listening on 127.0.0.1 and on this server's Tailscale address when Tailscale is up; installs
# /etc/systemd/system/markdown-notebook.service for this user and home (with sudo) and enables it;
# then installs the release with update.sh, which starts the service and checks that it runs.
#
# Options:
#   --version X.Y.Z          the release to install (default: the latest)
#   --notes DIR              the notes folder (default ~/Notes), for a new config.json
#   --port N                 the port (default 8870), for a new config.json
#   --no-attestation         passed to update.sh: do not check build provenance
#   --replace-unit           replace an installed service file that differs from this one
set -euo pipefail
umask 077

here=$(cd "$(dirname "$0")" && pwd)
service=${MARKDOWN_NOTEBOOK_SERVICE:-markdown-notebook}
unit_file="/etc/systemd/system/$service.service"
config_dir="$HOME/.config/markdown-notebook"
state_dir="$HOME/.local/state/markdown-notebook"
config="$config_dir/config.json"
link="$HOME/markdown-notebook"
version=''
notes="$HOME/Notes"
port=8870
attestation=1
replace_unit=0

say() { printf '%s\n' "$*"; }
die() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,19s/^# \{0,1\}//p' "$0"; }

while [ $# -gt 0 ]; do
  case $1 in
    --version) [ $# -ge 2 ] || die '--version needs a version'; version=$2; shift 2 ;;
    --notes) [ $# -ge 2 ] || die '--notes needs a folder'; notes=$2; shift 2 ;;
    --port) [ $# -ge 2 ] || die '--port needs a number'; port=$2; shift 2 ;;
    --no-attestation) attestation=0; shift ;;
    --replace-unit) replace_unit=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

[[ $service =~ ^[A-Za-z0-9_.@-]+$ ]] || die "MARKDOWN_NOTEBOOK_SERVICE is not a service name: $service"
[ "$(id -u)" != 0 ] || die 'run this as the user the app should run as (it uses sudo where it must), not as root'
for tool in curl tar sha256sum node systemctl sudo; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is needed (Node.js: see docs/server-setup.md)"
done
node_major=$(node -p 'process.versions.node.split(".")[0]')
[ "$node_major" -ge 24 ] || die "Markdown Notebook needs Node.js 24 or newer; this is Node.js $node_major"
if ! [[ $port =~ ^[0-9]{1,5}$ ]] || [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then die '--port must be a number from 1 to 65535'; fi
case $notes in /*) ;; *) notes="$PWD/$notes" ;; esac

user=$(id -un)
node_bin=$(command -v node)
# These go into the service file as they are: no spaces or characters systemd or sed would read.
for value in "$HOME" "$notes" "$node_bin" "$user"; do
  [[ $value =~ ^[A-Za-z0-9_./@+-]+$ ]] || die "\"$value\" has spaces or other characters this script does not put in a service file: set it up by hand (docs/server-setup.md, appendix)"
done

# 1. Folders.
mkdir -p "$config_dir" "$state_dir"
chmod 700 "$config_dir" "$state_dir"
if [ -f "$config" ]; then
  # The notes folder the existing settings name, so that the service may write there.
  notes=$(node -p 'require(process.argv[1]).notesRoot ?? ""' "$config")
  [[ $notes =~ ^/[A-Za-z0-9_./@+-]*$ ]] || die "notesRoot in $config is not a plain absolute path: add the service file by hand"
fi
mkdir -p "$notes"

# 2. Settings, only if there are none.
if [ -f "$config" ]; then
  say "Keeping the settings in $config"
else
  tailscale_ip=''
  if command -v tailscale >/dev/null 2>&1; then
    tailscale_ip=$(tailscale ip -4 2>/dev/null | head -n 1 || true)
    # Only a Tailscale address (100.64.0.0/10), never anything that could be public or 0.0.0.0.
    if [[ $tailscale_ip =~ ^100\.([0-9]{1,3})\.[0-9]{1,3}\.[0-9]{1,3}$ ]] &&
      [ "${BASH_REMATCH[1]}" -ge 64 ] && [ "${BASH_REMATCH[1]}" -le 127 ]; then :; else
      [ -z "$tailscale_ip" ] || say "Not listening on $tailscale_ip: it is not a Tailscale address (100.64.0.0/10)."
      tailscale_ip=''
    fi
  fi
  node -e '
    const [file, notes, port, state, ts] = process.argv.slice(1);
    const bind = ["127.0.0.1", ...(ts ? [ts] : [])];
    const config = { notesRoot: notes, port: Number(port), bind, allowedHosts: [], historyGitDir: state + "/history.git" };
    require("fs").writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { flag: "wx" });
  ' "$config" "$notes" "$port" "$state_dir" "$tailscale_ip"
  chmod 600 "$config"
  say "Wrote $config"
  if [ -n "$tailscale_ip" ]; then
    say "  It listens on 127.0.0.1 and on this server's Tailscale address, $tailscale_ip."
  else
    say '  It listens on 127.0.0.1 only: Tailscale is not up. Add the Tailscale address to "bind" later.'
  fi
fi

# 3. The service, for this user and home.
unit=$(sed \
  -e "s|^User=.*|User=$user|" \
  -e "s|^WorkingDirectory=.*|WorkingDirectory=$link|" \
  -e "s|^ExecStart=[^ ]*node |ExecStart=$node_bin |" \
  -e "s|^ReadWritePaths=.*|ReadWritePaths=$notes $state_dir|" \
  "$here/markdown-notebook.service")
if [ -f "$unit_file" ] && [ "$(cat "$unit_file")" = "$unit" ]; then
  say "The service file is up to date."
elif [ -f "$unit_file" ] && [ "$replace_unit" = 0 ]; then
  say "Keeping $unit_file, which differs from the one this script would write:"
  diff -u "$unit_file" - <<<"$unit" || true
  say 'Run again with --replace-unit to replace it.'
else
  printf '%s\n' "$unit" | sudo tee "$unit_file" >/dev/null
  sudo chmod 644 "$unit_file"
  sudo systemctl daemon-reload
  say "Installed $unit_file"
fi
sudo systemctl enable --quiet "$service"

# 4. The app.
update_args=()
[ "$attestation" = 1 ] || update_args+=(--no-attestation)
[ -z "$version" ] || update_args+=(--version "$version")
if [ -L "$link" ] && [ -z "$version" ]; then
  say "Markdown Notebook is installed ($(readlink "$link")). To update it: $here/update.sh"
  sudo systemctl start "$service"
else
  "$here/update.sh" ${update_args[@]+"${update_args[@]}"}
fi
