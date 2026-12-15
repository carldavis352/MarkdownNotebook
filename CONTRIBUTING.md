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

To work on the app, `npm run dev` starts it on port 8871 with its own settings and a sample notebook in `data/dev` (gitignored), so it never touches notes you use.

## Making a change

1. Branch from `master`.
2. Add tests. They use no network, no Google account and no real notes.
3. Commit with [conventional commits](https://www.conventionalcommits.org), such as `feat: …` or `fix: …`. The type decides the [next version](docs/releasing.md).
4. Open a pull request. Every CI check must pass, and the maintainer reviews it before it is squash-merged.

`npm run docs:check` finds broken links in the documentation.

## Keep personal details out

This repository is public. Use invented names in tests, examples and pictures. The git hooks and CI refuse home folders, private network addresses, email addresses, and Google client IDs, secrets and tokens.

They can also refuse your own private words. List them, one per line, in `CLAUDE.local.md`, which git ignores:

```text
<!-- denylist:start -->
my-computer-name
!my-public-user-name
<!-- denylist:end -->
```

A line starting with `!` is allowed even where an entry would match it.

Commits carry your name and email address for good. GitHub can give you a [private address](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address) to use instead, and the hooks ask for one. To use your real address anyway, run `git config notebook.allowEmail true`.
