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
- `markdown-notebook-vX.Y.Z.tar.gz`: the built app for Linux and macOS
- `markdown-notebook-sync-client-vX.Y.Z.zip`: the [sync client](peer-sync.md) for laptops (one JavaScript file, its Windows installer, an example settings file)
- `SHA256SUMS`, and a build provenance attestation for each file

The workflow's jobs are **test**, **version** (a dry run that finds the next version), **installer** and **archive** (the files), and **release**.

semantic-release and its plugins are not dependencies of the app. They are installed by the **version** and **release** jobs from `.github/release-tools/package-lock.json` with `npm ci --ignore-scripts`, so every package, including the ones they depend on, is the exact version and hash in the lockfile and no install script runs in a job that can write to the repository. Dependabot opens a pull request only if one of them has a published security problem. To change a version, change it in `.github/release-tools/package.json` and run `npm install --package-lock-only` there.

`npm audit` in that folder reports advisories in the copy of npm that `@semantic-release/npm` bundles (mostly `tar`). They are not reachable here: `.releaserc.json` publishes nothing to npm, and the tools only read the repository's commits and call the GitHub API. They clear when semantic-release updates that plugin.

## Trying it without releasing

```sh
npm run build
npm run package                      # release-assets/markdown-notebook-v0.0.0-development.tar.gz
npm run package:sync-client          # release-assets/markdown-notebook-sync-client-v0.0.0-development.zip
node scripts/build-installer.ts      # on Windows: installer/output/markdown-notebook-setup-….exe
```

The installer workflow, and every release, installs the new installer on a clean Windows machine with a temporary notes folder, starts it, and checks that `/api/health` reports that folder and the right version.

The installer needs [Inno Setup 6](https://jrsoftware.org/isinfo.php). Or run the **Windows installer** workflow by hand on GitHub and download its artifact.

## Updating what is bundled

- **Node.js:** `installer/node.json`, the latest release of the Active LTS line (now 26). The hash is in `SHASUMS256.txt` on nodejs.org; the test in `test/scripts.test.ts` names the major version.
- **Inno Setup:** `.github/actions/build-installer/action.yml`.

Change the version, address and hash together. A file that doesn't match its hash is never used.

## If a release fails

If nothing was tagged, choose **Re-run failed jobs**. If the tag was made but the files are missing, delete both with `gh release delete vX.Y.Z --cleanup-tag`, then run the workflow again.
