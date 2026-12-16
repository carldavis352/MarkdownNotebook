# AGENTS.md

Instructions for any AI agent working in this repository. People: see `CONTRIBUTING.md`.

## What this is

Markdown Notebook is a note-taking app that runs on your own computer. Notes are plain `.md` files in a folder you choose (a *notebook*), so they open in any editor and can live in a folder that OneDrive, Dropbox or Google Drive for desktop already syncs. `server/` (Node, Express) owns the files, `client/` (Angular, CodeMirror) is the web app. Optional extras: version history with git, and two-way Google Drive sync.

It runs on a Windows or Mac computer (installer, tray icon; notes in a OneDrive or Google Drive for desktop folder) or, as designed, on an always-on Linux server such as an Oracle Cloud VM, reached from every device over Tailscale. A server has no Google Drive desktop app, so there the app syncs through the Google Drive API. Both must keep working: see [docs/choosing-a-setup.md](docs/choosing-a-setup.md).

The app is being built piece by piece; [docs/roadmap.md](docs/roadmap.md) lists the pieces and which are done. Build the pieces in order, one pull request each, and tick them off there.

## Commands

```sh
npm install            # also turns on the git hooks in .githooks
npm run build
npm run typecheck
npm test               # no network, no real Google account, no real notes
npm run docs:check
npm run check:private  # personal-data check (see below)
```

Root scripts in `scripts/` and `test/` run directly in Node 24 (type stripping): erasable TypeScript only, imports with the `.ts` extension.

## Never touch a live copy

Use port 8871 and the settings and notebook in `data/dev` (`npm run dev` does). The product's port is 8870, and the user may be running it. Never read, test with or write to the user's own notes, settings, Google tokens or history.

## Privacy (hard rule)

This repository is public. Nothing personal may appear in tracked files, file names, commit messages, branch names, pull requests, issues or release notes: no IP addresses, host or device names, people's names, company or private project names, email addresses, local paths, Google client IDs, secrets or tokens.

- Tests, sample notes and pictures use invented names (`Robin Vale`, `Kit Harlow`, notebook `Garden Journal`) and documentation addresses (`100.64.0.10`, `example.com`, `C:\Users\you\…`).
- Private context lives in gitignored files (`CLAUDE.local.md`, `AGENTS.local.md`). Read them if present; never copy from them.
- When porting behaviour from a private reference app, rewrite it: never copy its config, packaging, docs, tests or comments wholesale.
- Settings and credentials are never committed. Each has a committed `*.example.json` with placeholders only.
- Run `npm run check:private` before every commit, and `node scripts/check-private.ts --stdin < body.md` on a pull request body.

## Rules for the code

- **Notes are the user's files.** Plain Markdown with optional YAML frontmatter; never a database, never a private format. Keep the on-disk format compatible: people keep notes for years. Writes are atomic (temp file, then rename).
- Only the server reads or writes the notebook folder. Every path from a request goes through the path-safety helper and stays inside the notebook.
- Works fully offline with no Google account. Anything that leaves the computer is opt-in, and the app says so.
- Google credentials and tokens are read from files outside the notebook folder. They are never logged, sent to the browser or put in a URL.
- It listens on `127.0.0.1` unless the user changes that. There is no sign-in, so beyond loopback it may only listen on a private network address (Tailscale); never document or default to `0.0.0.0` or a public address without adding sign-in first.
- Anything that needs a browser on the same machine (opening a page, an OAuth loopback redirect) must also work headless on a server, for example by letting the user paste the redirect URL back.
- Programs are started with argument lists, never a shell string.
- Keep files under about 400 lines where you can, and dependencies few. A new runtime dependency needs a reason in the pull request.

## Commits

- Conventional commits; they decide version numbers and release notes, which are public. Write them for someone who hasn't seen the code.
- AI-written commits end with a `Co-Authored-By: … <noreply@…>` line, and nothing that links to a private conversation.
- One branch and pull request per piece of work. Inside it, make small, focused commits, each one change a reader can follow (the server, then the interface, then the docs), rather than one commit of many unrelated file changes. Pull requests are rebase-merged, so those commits land on `master` as they are; every `feat`/`fix` commit is in the next release's notes.
- Don't open a pull request per fix: fixes from a review, and small related fixes, go into the open pull request or one grouped pull request. Every merge to `master` can publish a release, so fewer, fuller pull requests keep the releases meaningful.
- `master` takes no direct pushes, and every CI check must pass.
- Before a pull request is merged, someone other than its author (a person, or a separate agent given the diff, not the author's conclusions) reviews it for security: paths, the host and origin guard, HTML from notes, credentials, the installer and the workflows. Fix what it finds, or say in the pull request why not. CodeQL runs on every pull request. Dependabot only opens pull requests for published security problems; routine upgrades are done by hand in a maintenance pull request.
- Pull requests from anyone but the maintainer need the maintainer's review. The maintainer's own pull requests, including ones an agent opens on the maintainer's account, may be merged without one (`gh pr merge --rebase --admin`), but an agent merges only when the maintainer asks it to.

## Documentation

- Every piece that adds or changes something a user can see updates [docs/user-guide.md](docs/user-guide.md): what the feature does, how to use it, and a screenshot.
- Screenshots come from the invented demo notebook only (`scripts/demo/notebook/`), taken in the dark theme with `npm run docs:screenshots` into `docs/images/` (`DEMO_PORT` runs the demo on a port other than 8871). Never screenshot real notes, real paths or a real Google account.
- Colours come only from the tokens in `client/src/styles/theme.css`, in both themes; `npm test` checks their contrast.
- Keep `npm run docs:check` passing: every link, anchor and picture must exist.
