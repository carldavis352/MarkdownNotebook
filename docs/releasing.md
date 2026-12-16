# Releasing

Releases are automatic. A push to `master` runs the **Release** workflow. If the commits since the last release call for a new version, [semantic-release](https://semantic-release.org) tags it and publishes a GitHub release.

| Commit | Release |
| --- | --- |
| `feat:` | minor (1.2.0 to 1.3.0) |
| `fix:`, `perf:`, `revert:` | patch (1.2.0 to 1.2.1) |
| any type with `!`, or a `BREAKING CHANGE:` footer | major (1.2.0 to 2.0.0) |
| `docs`, `test`, `chore`, `ci`, `build`, `style`, `refactor` | none by themselves |

Releases start at 0.1.0 (a `v0.0.0` tag marks the start); a breaking change or a deliberate `feat!:` makes 1.0.0. Release notes are made from the commit titles, which are public, so write them for someone who hasn't seen the code.

The version of a release is its tag. `package.json` stays at `0.0.0-development` in the repository, and the packaging scripts write the real version into the copy they ship. That way no workflow has to push to `master`.

## What a release has

- `markdown-notebook-setup-X.Y.Z.exe`: the Windows installer, with Node.js 26
- `markdown-notebook-X.Y.Z-macos.dmg`: the Mac app, for Apple silicon and Intel, with Node.js 26 for each (signed ad hoc, not notarized)
- `markdown-notebook-vX.Y.Z.tar.gz`: the built app for Linux and macOS
- `markdown-notebook-sync-client-vX.Y.Z.zip`: the [sync client](peer-sync.md) for laptops (one JavaScript file, its Windows installer, an example settings file)
- `SHA256SUMS`, and a build provenance attestation for each file

The workflow's jobs are **test** (on Linux and Windows), **version** (a dry run that finds the next version), **installer** and **archive** (the files), and **release**, which then starts the **Release Mac app** workflow for the Mac disk image. The tests don't run on macOS in a release: GitHub has few Mac machines, and waiting for one held releases up. They run on macOS for every pull request instead (`ci.yml`), and the Mac disk image is still built and the app started on a Mac.

The release doesn't wait for a Mac either. GitHub's Mac machines can be hours in coming, so the release goes out with the other files, and its notes start with "The Mac disk image will be added when GitHub's Mac build finishes." Then the release starts **Release Mac app** (`release-mac.yml`) as a run of its own, so the next release never waits for it either. It builds the disk image from the tag and checks it on a Mac as before (stopped after 30 minutes if it hangs), uploads it with its line added to `SHA256SUMS`, attests both, and takes that line out of the notes. If GitHub never gives it a Mac, re-run that run (**Re-run failed jobs**), or run it by hand for the tag; a run that stopped half way is finished by the next:

```sh
gh workflow run release-mac.yml -f tag=vX.Y.Z
```

If GitHub cancels any other job or never starts it, re-run it with **Re-run failed jobs** on the run's page, or `gh run rerun <run id> --failed`: the jobs that wait for it run after it.

semantic-release and its plugins are not dependencies of the app. They are installed by the **version** and **release** jobs from `.github/release-tools/package-lock.json` with `npm ci --ignore-scripts`, so every package, including the ones they depend on, is the exact version and hash in the lockfile and no install script runs in a job that can write to the repository. Dependabot opens a pull request only if one of them has a published security problem. To change a version, change it in `.github/release-tools/package.json` and run `npm install --package-lock-only` there.

`npm audit` in that folder reports advisories in the copy of npm that `@semantic-release/npm` bundles (mostly `tar`). They are not reachable here: `.releaserc.json` publishes nothing to npm, and the tools only read the repository's commits and call the GitHub API. They clear when semantic-release updates that plugin.

## Trying it without releasing

```sh
npm run build
npm run package                      # release-assets/markdown-notebook-v0.0.0-development.tar.gz
npm run package:sync-client          # release-assets/markdown-notebook-sync-client-v0.0.0-development.zip
node scripts/build-installer.ts      # on Windows: installer/output/markdown-notebook-setup-….exe
node scripts/build-mac-app.ts        # on a Mac: installer/output/markdown-notebook-…-macos.dmg
```

The installer workflow, and every release, installs the new installer on a clean Windows machine with a temporary notes folder, starts it, and checks that `/api/health` reports that folder and the right version.

The installer needs [Inno Setup 6](https://jrsoftware.org/isinfo.php). Or run the **Windows installer** workflow by hand on GitHub and download its artifact.

The Mac app needs a Mac with the Xcode command line tools (`swiftc`, `codesign`, `hdiutil`). Or run the **Mac app** workflow by hand on GitHub and download its artifact. That workflow, and every release, builds the disk image on GitHub's macOS machine, opens it, copies the app to a temporary Applications folder, and checks its ad hoc signature, its `Info.plist` and start-at-login file (`plutil -lint`), the menu bar program's `--self-test` (the bundled Node.js against its SHA-256, the settings, the start-at-login file written and removed), the server it carries with a temporary notes folder and the right version, and the menu bar program starting in the background and quitting. Nobody has tried it by hand on a real Mac yet.

## Updating what is bundled

- **Node.js:** `installer/node.json`, and `installer/mac/node.json` for the Mac app (the same version, for `darwin-arm64` and `darwin-x64`), the latest release of the Active LTS line (now 26). The hash is in `SHASUMS256.txt` on nodejs.org; the test in `test/scripts.test.ts` names the major version.
- **Inno Setup:** `.github/actions/build-installer/action.yml`.

Change the version, address and hash together. A file that doesn't match its hash is never used.

## If a release fails

If nothing was tagged, choose **Re-run failed jobs**. If the tag was made but the files are missing, delete both with `gh release delete vX.Y.Z --cleanup-tag`, then run the workflow again.
