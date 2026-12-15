#!/usr/bin/env bash
# Updates Markdown Notebook on a Linux server to a release from GitHub. See docs/server-setup.md.
#
#   update.sh                    the latest release
#   update.sh --version 1.2.3    that release (also to go back to an older one)
#
# It downloads markdown-notebook-vX.Y.Z.tar.gz and SHA256SUMS from the release, checks the file
# against SHA256SUMS (and its build provenance with `gh attestation verify` when the GitHub CLI is
# installed and signed in), unpacks it to ~/markdown-notebook-vX.Y.Z, points the
# ~/markdown-notebook link at it, restarts the service and checks that /api/health reports the new
# version. If it does not, the link goes back to the version before and the service restarts.
#
# Options:
#   --version X.Y.Z          the release to install (default: the latest)
#   --attestation MODE       auto (default: check when gh is signed in), require, or skip
#   --force                  install again even if that version is the one running
#
# Environment (all optional):
#   MARKDOWN_NOTEBOOK_REPO          owner/name on GitHub (default carldavis352/MarkdownNotebook)
#   MARKDOWN_NOTEBOOK_SERVICE       the systemd service (default markdown-notebook)
#   MARKDOWN_NOTEBOOK_RELEASE_BASE  another place to download releases from, for tests only;
#                                   the files there are still checked against its SHA256SUMS
set -euo pipefail

repo=${MARKDOWN_NOTEBOOK_REPO:-carldavis352/MarkdownNotebook}
service=${MARKDOWN_NOTEBOOK_SERVICE:-markdown-notebook}
base_url=${MARKDOWN_NOTEBOOK_RELEASE_BASE:-}
link="$HOME/markdown-notebook"
config="$HOME/.config/markdown-notebook/config.json"
version=''
attestation=auto
force=0

say() { printf '%s\n' "$*"; }
die() { printf 'update.sh: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,22s/^# \{0,1\}//p' "$0"; }

while [ $# -gt 0 ]; do
  case $1 in
    --version) [ $# -ge 2 ] || die '--version needs a version'; version=$2; shift 2 ;;
    --attestation) [ $# -ge 2 ] || die '--attestation needs auto, require or skip'; attestation=$2; shift 2 ;;
    --force) force=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

case $attestation in auto | require | skip) ;; *) die '--attestation must be auto, require or skip' ;; esac
[[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "MARKDOWN_NOTEBOOK_REPO is not owner/name: $repo"
[ "$(id -u)" != 0 ] || die 'run this as the user the service runs as, not as root'
for tool in curl tar sha256sum node systemctl; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is needed"
done

as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }

# Downloads: HTTPS only from GitHub. A test source given in the environment is used as it is.
fetch() {
  if [ -n "$base_url" ]; then
    curl -fsSL --retry 3 -o "$2" "$1"
  else
    curl -fsSL --retry 3 --proto '=https' --tlsv1.2 -o "$2" "$1"
  fi
}

# The version: given, or the latest release's tag.
if [ -z "$version" ]; then
  [ -z "$base_url" ] || die 'give --version when MARKDOWN_NOTEBOOK_RELEASE_BASE is set'
  latest=$(curl -fsSL --retry 3 --proto '=https' --tlsv1.2 -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$repo/releases/latest") ||
    die "could not ask GitHub for the latest release of $repo"
  version=$(printf '%s' "$latest" | node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => console.log(JSON.parse(s).tag_name ?? ""))')
fi
version=${version#v}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || die "not a version: $version"

name="markdown-notebook-v$version"
target="$HOME/$name"
file="$name.tar.gz"
url=${base_url:-https://github.com/$repo/releases/download/v$version}

previous=''
if [ -L "$link" ]; then
  previous=$(readlink "$link")
elif [ -e "$link" ]; then
  die "$link is not a link: move it away first"
fi
if [ "$previous" = "$target" ] && [ "$force" = 0 ]; then
  say "Version $version is already installed. --force installs it again."
  exit 0
fi

work=$(mktemp -d "$HOME/.markdown-notebook-update.XXXXXX")
trap 'rm -rf "$work"' EXIT

say "Downloading $file from ${base_url:-$repo}"
fetch "$url/$file" "$work/$file" || die "could not download $url/$file"
fetch "$url/SHA256SUMS" "$work/SHA256SUMS" || die "could not download $url/SHA256SUMS"

# The checksum: exactly one line for this file, and it must match.
expected=$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' "$work/SHA256SUMS")
[ "$(printf '%s\n' "$expected" | grep -c .)" = 1 ] || die "SHA256SUMS has no single line for $file"
actual=$(sha256sum "$work/$file" | cut -d ' ' -f 1)
[ "$actual" = "$expected" ] || die "$file does not match SHA256SUMS: not installed"
say "Checksum: OK"

# Build provenance: that this file was built from the repository by its release workflow.
if [ "$attestation" != skip ]; then
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    gh attestation verify "$work/$file" --repo "$repo" >/dev/null || die "$file has no valid build provenance from $repo: not installed"
    say "Build provenance: OK"
  elif [ "$attestation" = require ]; then
    die 'the GitHub CLI (gh), signed in, is needed to check build provenance'
  else
    say 'Build provenance: not checked (install the GitHub CLI and run gh auth login to check it)'
  fi
fi

# Unpack: every entry must be inside the one folder the release names.
while IFS= read -r entry; do
  case $entry in
    "$name" | "$name/" | "$name"/*) ;;
    *) die "$file holds $entry, outside $name/: not installed" ;;
  esac
  case "/$entry/" in */../*) die "$file holds a path with ..: not installed" ;; esac
done < <(tar -tzf "$work/$file")
tar -xzf "$work/$file" -C "$work" --no-same-owner
[ -f "$work/$name/server/dist/server.js" ] || die "$file has no server/dist/server.js"

# The Node.js it needs (package.json engines, like ">=24").
need=$(node -p 'const e = require(process.argv[1]).engines?.node ?? ""; (/^>=\s*(\d+)/.exec(e) ?? [, 0])[1]' "$work/$name/package.json")
have=$(node -p 'process.versions.node.split(".")[0]')
[ "$have" -ge "$need" ] || die "version $version needs Node.js $need or newer; this is Node.js $have"

if [ -e "$target" ]; then
  [ "$target" != "$previous" ] || [ "$force" = 1 ] || die "$target is in use"
  rm -rf "$target"
fi
mv "$work/$name" "$target"

# The link is replaced in one step, so the service never sees it missing.
switch() {
  ln -sfn "$1" "$link.new"
  mv -T "$link.new" "$link"
}

# Waits for /api/health to report a version. Prints what it reported last.
health() {
  local want=$1 hostport reply=''
  hostport=$(node -e '
    const fs = require("fs");
    let c = {};
    try { c = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch {}
    const bind = [].concat(c.bind ?? "127.0.0.1");
    const host = bind.includes("127.0.0.1") ? "127.0.0.1" : String(bind[0]);
    console.log((host.includes(":") ? "[" + host + "]" : host) + ":" + (c.port ?? 8870));
  ' "$config")
  for _ in $(seq 1 30); do
    reply=$(curl -fsS --max-time 2 "http://$hostport/api/health" 2>/dev/null) || reply=''
    if [ -n "$reply" ] && printf '%s' "$reply" | node -e '
      let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
        const h = JSON.parse(s); process.exit(h.ok && h.version === process.argv[1] ? 0 : 1);
      })' "$want"; then
      printf '%s\n' "$reply"
      return 0
    fi
    sleep 1
  done
  printf '%s\n' "${reply:-no answer from http://$hostport/api/health}"
  return 1
}

restart() { as_root systemctl restart "$service"; }

switch "$target"
say "Starting version $version"
if restart && health "$version"; then
  say "Markdown Notebook $version is running."
  say "Older versions stay in $HOME/markdown-notebook-v*; delete the ones you no longer need."
  exit 0
fi

say "Version $version did not start. Its log: journalctl -u $service -n 50" >&2
if [ -n "$previous" ] && [ -d "$previous" ]; then
  switch "$previous"
  old=$(node -p 'require(process.argv[1]).version' "$previous/package.json" 2>/dev/null || echo '')
  say "Going back to ${old:-$previous}" >&2
  if restart && health "$old" >/dev/null; then
    say "Markdown Notebook ${old:-} is running again." >&2
  else
    say "The version before did not start either. Check: systemctl status $service" >&2
  fi
else
  rm -f "$link"
  as_root systemctl stop "$service" || true
fi
exit 1
