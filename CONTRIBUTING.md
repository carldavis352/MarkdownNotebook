# Contributing

Thanks for helping. [AGENTS.md](AGENTS.md) has the rules every change follows, and the [roadmap](docs/roadmap.md) says what is being built next.

## Setup

You need Node.js 24 or newer.

```sh
git clone https://github.com/carldavis352/MarkdownNotebook.git
cd MarkdownNotebook
npm install             # also turns on the git hooks in .githooks
npm run typecheck
npm test
```

To work on the app:

```sh
npm run dev             # the server on port 8871, restarting on changes
npm run dev:client      # the web app with live reload on http://localhost:4871 (in a second terminal)
npm run build           # the server and web app, served together by npm start
npm run demo            # the built app on port 8871 with the invented demo notebook, deleted afterwards
```

`npm run dev` uses its own settings and a copy of the demo notebook in `data/dev` (gitignored), so it never touches notes you use. Port 8870 belongs to the installed app.

The layout: `server/` (Express, TypeScript) owns the notes folder and serves the API and the built web app; `client/` is the Angular web app; `installer/` is the Windows installer and its tray program; `scripts/` holds development, packaging and checking scripts. [Releasing](docs/releasing.md) covers the packaging.

## Documentation and pictures

A change people can see updates the [user guide](docs/user-guide.md). Its pictures come from the invented notebook in `scripts/demo/notebook`, never from real notes: after `npm run build`, `npm run docs:screenshots` retakes them into `docs/images`, in the dark theme. It drives Edge (or Chrome, with `SCREENSHOT_BROWSER=chrome`) and downloads no browser. The app's icons for installing it (`client/public/icons/*.png`) are drawn the same way from the SVGs beside them, with `npm run icons`.

## Making a change

1. Branch from `master`.
2. Add tests. They use no network, no Google account and no real notes.
3. Commit with [conventional commits](https://www.conventionalcommits.org), such as `feat: …` or `fix: …`. The type decides the [next version](docs/releasing.md).
4. Open a pull request. Every CI check must pass, and the maintainer reviews it before it is merged. Pull requests are rebase-merged, so keep each commit small and focused.

`npm run docs:check` finds broken links and missing pictures in the documentation.

## Keep personal details out

This repository is public. Use invented names in tests, examples and pictures. The git hooks and CI refuse home folders (any letter case), private network addresses (`10.x`, `172.16` to `172.31`, `192.168.x`, and Tailscale's `100.64` to `100.127` and `fd7a:115c:a1e0::/48`), email addresses, and Google client IDs, secrets and tokens. The documentation address `100.64.0.10`, networks written with a mask such as `10.0.0.0/8`, `example.com` addresses, GitHub's `users.noreply.github.com` and `noreply@anthropic.com` are allowed; any other `noreply@` address is refused.

The check reads text the way a person would: full-width letters and `＠` count as plain ones, invisible characters (zero-width spaces, soft hyphens) are ignored, and UTF-16 files are decoded. Only real pictures and archives are skipped. When a file's name is the problem, the report shows a short hash such as `file #1a2b3c4d` (the first 8 hex digits of the SHA-256 of its path) and never the name, because CI logs are public. To find it locally: `git ls-files | while read -r f; do printf '%s %s\n' "$(printf %s "$f" | sha256sum | cut -c1-8)" "$f"; done | grep 1a2b3c4d`.

They can also refuse your own private words. List them, one per line, in `CLAUDE.local.md`, which git ignores:

```text
<!-- denylist:start -->
my-computer-name
!my-public-user-name
<!-- denylist:end -->
```

A line starting with `!` is allowed even where an entry would match it.

Commits carry your name and email address for good. GitHub can give you a [private address](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address) to use instead, and the hooks ask for one. To use your real address anyway, run `git config notebook.allowEmail true`.
