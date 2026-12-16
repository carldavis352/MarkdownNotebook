import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { MCP_CMD, readPin, readWinswPin, versionInfo } from '../scripts/build-installer.ts';
import { problems, slug } from '../scripts/check-docs.ts';
import { conflictLines } from '../scripts/check-conflicts.ts';
import { decode, fileId, findHits, isNoreply, parseDenylist, scanFiles } from '../scripts/check-private.ts';
import { licenceText, MCP, packagesIn, SERVER_SCRIPTS, START } from '../scripts/package.ts';
import { cleanVersion, stampVersion } from '../scripts/stamp-version.ts';
import { buildSyncClient, zip, ZIP_PARTS } from '../scripts/sync-client.ts';
import { crc32, inflateRawSync } from 'node:zlib';

const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const temp = () => mkdtempSync(join(tmpdir(), 'notebook-scripts-'));

/** The privacy check on a text, as the hooks and CI run it. Only the general patterns matter here. */
function privateCheck(text: string): number {
  return spawnSync(process.execPath, [join(root, 'scripts/check-private.ts'), '--stdin'], { input: text }).status!;
}

describe('the privacy check', () => {
  // Put together here, so this file passes the check itself.
  const at = '@';
  it('refuses home folders, private addresses, email addresses and Google credentials', () => {
    for (const text of [
      ['C:', 'Users', 'somebody', 'Notes'].join('\\'),
      ['', 'home', 'somebody', 'notes'].join('/'),
      ['100', '101', '102', '103'].join('.'),
      ['192', '168', '1', '20'].join('.'),
      `someone${at}mail-provider.net`,
      ['box', 'tail1234', 'ts', 'net'].join('.'),
      ['GOCSPX', 'abcdefghijklmnopqrstuvwx'].join('-'),
      ['ya29', 'a0AfB_byC1234567890abcdefghij'].join('.'),
      ['1', '', '0gAbCdEfGhIjKlMnOpQrStUvWxYz'].join('/'),
      `123456789012-${'abcdefghijklmnopqrstuvwxyz012345'}.apps.googleusercontent.com`,
    ]) {
      assert.notEqual(privateCheck(`see ${text} for more`), 0, text);
    }
  });

  it('allows the invented ones the documentation uses', () => {
    assert.equal(privateCheck(`C:\\Users\\you\\OneDrive\\Notes 100.64.0.10 127.0.0.1 me${at}example.com YOUR_CLIENT_ID.apps.googleusercontent.com`), 0);
  });

  it('is not fooled by spelling: case, full-width letters, invisible characters', () => {
    const zw = '\u200B';
    const word = 'my-laptop';
    const list = { deny: [word], allow: [] };
    for (const text of [
      `see ${word.slice(0, 3)}${zw}${word.slice(3)}`,
      `see ${word.slice(0, 3)}\u00AD${word.slice(3)}`,
      `see ${word.slice(0, 3)}\uFEFF${word.slice(3)}`,
      'see ' + [...word].map((c) => (/[a-z]/.test(c) ? String.fromCodePoint(c.charCodeAt(0) + 0xfee0) : c)).join(''),
      `see ${word.toUpperCase()}`,
      // Invisible characters that are not format characters: combining marks, variation selectors, fillers.
      ...['\u0301', '\uFE0F', '\u034F', '\u3164', '\u2800', '\u17B4', '\u180B'].map((c) => `see ${[...word].join(c)}`),
    ]) {
      assert.equal(findHits(text, list, 'x').length, 1, text);
    }
    for (const text of [
      ['C:', 'USERS', 'somebody'].join('\\'),
      ['c:', 'users', 'somebody'].join('\\'),
      ['', 'HOME', 'somebody'].join('/'),
      `someone\uFF20mail-provider.net`,
      `someone${at}mail\u200B-provider.net`,
      `someone${at}mail-provider.NET`,
      `noreply${at}some-company.com`,
      ['\uFF11\uFF10\uFF10', '101', '102', '103'].join('.'),
    ]) {
      assert.notEqual(privateCheck(`see ${text} for more`), 0, text);
    }
  });

  it('refuses every private address range, but not public ones or the documentation address', () => {
    for (const ip of [['10', '1', '2', '3'], ['10', '255', '0', '1'], ['172', '16', '0', '1'], ['172', '31', '9', '9'], ['192', '168', '0', '1'], ['100', '64', '0', '11'], ['10', '0', '0', '1/32']]) {
      assert.notEqual(privateCheck(`host ${ip.join('.')}`), 0, ip.join('.'));
    }
    for (const v6 of [['fd7a', '115c', 'a1e0', 'ab12::1'].join(':'), ['FD7A', '115C', 'A1E0::1'].join(':'), ['fc00', '1234::5'].join(':')]) {
      assert.notEqual(privateCheck(`host ${v6}`), 0, v6);
    }
    // A real network written with its mask is someone's own; only the ranges themselves are examples.
    for (const net of [['192', '168', '50', '0/24'].join('.'), ['10', '20', '0', '0/16'].join('.'), ['fd12', '3456', '789a::/48'].join(':')]) {
      assert.notEqual(privateCheck(`net ${net}`), 0, net);
    }
    for (const ip of ['172.15.0.1', '172.32.0.1', '11.1.2.3', '1.10.2.3', '8.8.8.8', '127.0.0.1', '100.64.0.10', '10.0.0.0/8', '100.64.0.0/10', ['fd7a', '115c', 'a1e0::/48'].join(':'), 'version 10.2.3']) {
      assert.equal(privateCheck(`host ${ip}`), 0, ip);
    }
  });

  it('takes linear time on a long line', () => {
    const started = Date.now();
    assert.equal(privateCheck('a'.repeat(200_000)), 0);
    assert.ok(Date.now() - started < 5000, 'a 200 KB line took too long');
  });

  it('allows only known noreply senders', () => {
    assert.ok(isNoreply(`12345+someone${at}users.noreply.github.com`));
    assert.ok(isNoreply(`noreply${at}anthropic.com`));
    assert.ok(!isNoreply(`noreply${at}some-company.com`));
    assert.equal(privateCheck(`Co-Authored-By: Claude <noreply${at}anthropic.com>`), 0);
  });

  it('reads UTF-16 files, and files with a stray zero byte, and skips only real binaries', () => {
    const line = ['C:', 'Users', 'somebody', 'Notes'].join('\\');
    const le = Buffer.from(line, 'utf16le');
    const be = Buffer.from(le).swap16();
    assert.equal(decode(Buffer.concat([Buffer.from([0xff, 0xfe]), le])), line);
    assert.equal(decode(Buffer.concat([Buffer.from([0xfe, 0xff]), be])), line);
    assert.equal(decode(le), line, 'little-endian without a mark');
    assert.equal(decode(be), line, 'big-endian without a mark');
    assert.match(decode(Buffer.from(`text\0 ${line}`))!, /Users/);
    assert.equal(decode(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2])), null);
    assert.equal(findHits(decode(le)!, { deny: [], allow: [] }, 'x').length, 1);
  });

  it('never prints a file name that is itself the hit, or what matched', () => {
    const secret = ['somebody', 'private-host'].join('-');
    const list = { deny: [secret], allow: [] };
    const name = `notes/${secret}.md`;
    const hits = scanFiles([name, 'ok.md', 'bad.md'], (p) => Buffer.from(p === 'bad.md' ? `ip ${['192', '168', '7', '7'].join('.')}` : `mentions ${secret}`), list);
    const shown = JSON.stringify(hits);
    assert.ok(!shown.includes(secret) && !shown.includes('192.168'), shown);
    assert.ok(hits.some((h) => h.where === `${fileId(name)} (file name)`));
    assert.ok(hits.some((h) => h.where === fileId(name)), 'its content hits are labelled by the hash too');
    assert.ok(hits.some((h) => h.where === 'bad.md'));
    assert.match(fileId(name), /^file #[0-9a-f]{8}$/);
  });

  it('reads a private list, with exceptions', () => {
    const list = parseDenylist('x\n<!-- denylist:start -->\n# note\nmy-laptop\n!my-laptop-notes\n\n<!-- denylist:end -->\nafter');
    assert.deepEqual(list, { deny: ['my-laptop'], allow: ['my-laptop-notes'] });
  });
});

describe('commit messages', () => {
  const check = (text: string) => {
    const file = join(temp(), 'msg');
    writeFileSync(file, text);
    return spawnSync(process.execPath, [join(root, 'scripts/check-commit-msg.ts'), file]).status;
  };
  it('must be conventional, and link to no private conversation', () => {
    assert.equal(check('feat: add a thing\n\nWhy.\n'), 0);
    assert.notEqual(check('Added a thing\n'), 0);
    assert.notEqual(check('feat: add a thing\n\nClaude-Session: https://claude.ai/code/session_x\n'), 0);
  });
});

describe('versions', () => {
  it('come from the tag', () => {
    assert.equal(cleanVersion('v1.2.3'), '1.2.3');
    assert.throws(() => cleanVersion('latest'));
    const dir = temp();
    writeFileSync(join(dir, 'package.json'), '{\n  "version": "0.0.0"\n}\n');
    stampVersion(dir, 'v2.0.1');
    assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version, '2.0.1');
  });
});

describe('the repository setup', () => {
  it('releases the files the workflows build, and commits nothing to master', () => {
    const config = JSON.parse(read('.releaserc.json'));
    const github = config.plugins.find((p: unknown[]) => p[0] === '@semantic-release/github')[1];
    assert.deepEqual(github.assets.map((a: { path: string }) => a.path), [
      'release-assets/markdown-notebook-setup-*.exe',
      'release-assets/markdown-notebook-*-macos.dmg',
      'release-assets/markdown-notebook-v*.tar.gz',
      'release-assets/markdown-notebook-sync-client-v*.zip',
      'release-assets/SHA256SUMS',
    ]);
    assert.ok(!JSON.stringify(config).includes('@semantic-release/git"'));
  });

  it('pins every action to a commit, and semantic-release to versions', () => {
    for (const file of ['.github/workflows/ci.yml', '.github/workflows/codeql.yml', '.github/workflows/installer.yml', '.github/workflows/release.yml', '.github/actions/build-installer/action.yml', '.github/workflows/mac-app.yml', '.github/workflows/release-mac.yml', '.github/actions/build-mac-app/action.yml']) {
      for (const [, uses] of read(file).matchAll(/uses: (\S+)/g)) {
        assert.ok(uses!.startsWith('./') || /@[0-9a-f]{40}$/.test(uses!), `${file}: ${uses}`);
      }
    }
    const release = read('.github/workflows/release.yml');
    assert.ok(!/npx\b/.test(release), 'release.yml must not fetch tools with npx');
    assert.match(release, /npm ci --ignore-scripts .*--prefix \.github\/release-tools/);
    const tools = JSON.parse(read('.github/release-tools/package.json'));
    assert.equal(tools.private, true);
    for (const [name, version] of Object.entries(tools.dependencies)) assert.match(version as string, /^\d+\.\d+\.\d+$/, name);
    assert.ok(tools.dependencies['semantic-release']);
    assert.ok(existsSync(join(root, '.github/release-tools/package-lock.json')), 'the release tools need a lockfile');
    assert.match(read('.github/actions/build-installer/action.yml'), /INNO_SHA256: [0-9a-f]{64}/);
  });

  it('releases without waiting for a Mac, and adds the disk image after', () => {
    const release = read('.github/workflows/release.yml');
    assert.match(release, /\n {2}release:\n {4}needs: \[version, installer, archive\]\n/);
    assert.match(release, /run: gh workflow run release-mac\.yml --ref master -f tag="v\$VERSION"/);
    assert.match(release, /actions: write # starts release-mac\.yml/);
    assert.match(release, /gh release edit "v\$VERSION" --notes-file notes-with-mac\.md/);
    const late = read('.github/workflows/release-mac.yml');
    assert.doesNotMatch(late, /workflow_call:/, 'a run of its own, so a release never waits for a Mac');
    assert.match(late, /group: release-mac-/);
    assert.match(late, /ref: refs\/tags\/\$\{\{ needs\.check\.outputs\.tag \}\}/);
    assert.ok(late.indexOf('--clobber "SHA256SUMS#SHA256SUMS"') < late.indexOf('--clobber "$dmg#'), 'SHA256SUMS first, both replaceable');
    assert.match(late, /workflow_dispatch:/);
    assert.match(late, /\[\[ "\$TAG" =~ \^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$ \]\]/, 'the tag is checked before it is used');
    assert.doesNotMatch(late, /run: [^\n]*\$\{\{/, 'inputs reach scripts only through env');
    assert.match(late, /runs-on: macos-latest[\s\S]*uses: \.\/\.github\/actions\/build-mac-app/);
    assert.match(late, /actions\/attest-build-provenance@/);
    assert.match(late, /sha256sum -- \*-macos\.dmg \| tee -a SHA256SUMS/);
    for (const text of [release, late]) assert.ok(text.includes("MAC_PENDING: The Mac disk image will be added when GitHub's Mac build finishes."));
  });
  it('builds and uploads the files the release names', () => {
    const release = read('.github/workflows/release.yml');
    assert.match(release, /installer\/output\/markdown-notebook-setup-\$\{\{ needs\.version\.outputs\.version \}\}\.exe/);
    assert.match(release, /release-assets\/\*\.tar\.gz/);
    assert.match(read('.github/workflows/ci.yml'), /markdown-notebook-v0\.0\.1\.tar\.gz/);
    // The sync client: built for the release, its zip uploaded and summed; built and run in CI.
    assert.match(release, /npm run package:sync-client -- "v\$VERSION"/);
    assert.match(release, /release-assets\/\*\.zip/);
    assert.match(release, /sha256sum -- \*\.exe \*\.tar\.gz \*\.zip/);
    const ci = read('.github/workflows/ci.yml');
    assert.match(ci, /npm run package:sync-client -- v0\.0\.1/);
    assert.match(ci, /markdown-notebook-sync-client-v0\.0\.1\.zip/);
    assert.match(ci, /sync-client\.mjs" --config .* --once/);
  });

  it('builds the sync client from this repository’s own code only, and packs a zip others can open', async () => {
    const dir = temp();
    const inputs = await buildSyncClient('1.2.3', join(dir, 'sync-client.mjs'));
    assert.ok(inputs.every((i) => i.startsWith('server/src/')), inputs.join(', '));
    assert.match(readFileSync(join(dir, 'sync-client.mjs'), 'utf8'), /^\/\/ Markdown Notebook sync client 1\.2\.3\./);
    for (const part of ZIP_PARTS) assert.ok(existsSync(join(root, part)), part);
    // Read the zip back: each entry's name, and its bytes inflated.
    const files = [{ name: 'a/one.txt', data: Buffer.from('one') }, { name: 'a/two.json', data: Buffer.from('{"two":2}'.repeat(100)) }];
    const z = zip(files);
    let at = 0;
    for (const file of files) {
      assert.equal(z.readUInt32LE(at), 0x04034b50);
      const size = z.readUInt32LE(at + 18);
      const nameLength = z.readUInt16LE(at + 26);
      assert.equal(z.subarray(at + 30, at + 30 + nameLength).toString(), file.name);
      const data = inflateRawSync(z.subarray(at + 30 + nameLength, at + 30 + nameLength + size));
      assert.deepEqual(data, file.data);
      assert.equal(z.readUInt32LE(at + 14), crc32(file.data));
      at += 30 + nameLength + size;
    }
    assert.equal(z.readUInt32LE(z.length - 22), 0x06054b50);
    assert.equal(z.readUInt16LE(z.length - 12), 2);
  });

  it('ignores personal files but keeps the examples', () => {
    const ignored = (path: string) => spawnSync('git', ['check-ignore', '-q', path], { cwd: root }).status === 0;
    for (const path of ['CLAUDE.local.md', 'config.json', 'secrets.json', 'drive-token.json', 'data/dev/x.md', 'history.bundle']) {
      assert.ok(ignored(path), `${path} should be ignored`);
    }
    for (const path of ['config.example.json', 'secrets.example.json', 'CLAUDE.md']) assert.ok(!ignored(path), `${path} should be tracked`);
  });
});

describe('what a release is made of', () => {
  it('bundles a pinned Node.js 26', () => {
    assert.equal(readPin(read('installer/node.json')).version.split('.')[0], '26');
    assert.throws(() => readPin('{"version":"24.1.0","url":"https://example.com/node.zip","sha256":""}'));
    assert.equal(versionInfo('1.2.3-beta.1'), '1.2.3.0');
  });

  it("carries every package's licence", () => {
    const dir = temp();
    for (const [name, files] of [
      ['one', { LICENSE: 'One licence' }],
      ['@scope/two', {}],
    ] as const) {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, 'package.json'), JSON.stringify({ name, version: '1.0.0', license: 'MIT' }));
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, name, f), text as string);
    }
    assert.equal(packagesIn(dir).length, 2);
    assert.match(licenceText(dir), /@scope\/two 1\.0\.0 \(MIT\)[\s\S]*One licence/);
  });

  it('carries the Linux server scripts, which stop on any error and run nothing they download', () => {
    const modes = spawnSync('git', ['ls-files', '-s', 'deploy/linux'], { cwd: root, encoding: 'utf8' }).stdout;
    for (const script of SERVER_SCRIPTS) {
      const text = read(`deploy/linux/${script}`);
      assert.match(text, /^#!\/usr\/bin\/env bash\n/, script);
      assert.match(text, /^set -euo pipefail$/m, script);
      assert.doesNotMatch(text, /\|\s*(sudo\s+)?(ba)?sh\b/, `${script} must not pipe anything into a shell`);
      assert.match(modes, new RegExp(`^100755 \\S+ 0\\tdeploy/linux/${script.replace('.', '\\.')}$`, 'm'), `${script} must be executable`);
    }
    assert.match(read('deploy/linux/update.sh'), /SHA256SUMS/);
  });

  it('has git hooks that run on Linux and macOS too (git skips a hook that is not executable)', () => {
    const modes = spawnSync('git', ['ls-files', '-s', '.githooks'], { cwd: root, encoding: 'utf8' }).stdout;
    for (const hook of ['commit-msg', 'pre-commit']) assert.match(modes, new RegExp(`^100755 \\S+ 0\\t\\.githooks/${hook}$`, 'm'), `${hook} must be executable`);
  });

  it('starts from start.sh with Node.js 24', () => {
    assert.match(START, /^#!\/bin\/sh\n/);
    assert.match(START, /-lt 24/);
    assert.match(START, /exec node server\/dist\/server\.js/);
  });

  it('starts the MCP server from markdown-notebook-mcp, printing nothing on stdout', () => {
    assert.match(MCP, /^#!\/bin\/sh\n/);
    assert.match(MCP, /exec node "\$\(dirname "\$0"\)\/server\/dist\/mcp\/server\.js" "\$@"/);
    for (const line of MCP.split('\n').filter((l) => /\becho\b/.test(l))) assert.match(line, />&2$/);
    assert.ok(existsSync(join(root, 'server/src/mcp/server.ts')));
  });
});

describe('the Windows installer', () => {
  const iss = read('installer/markdown-notebook.iss');
  const section = (name: string) => iss.slice(iss.indexOf(`[${name}]`), iss.indexOf('\n[', iss.indexOf(`[${name}]`) + 1));

  it('carries the MCP server, run with the bundled Node.js', () => {
    assert.equal(MCP_CMD, '@"%~dp0node\\node.exe" "%~dp0app\\server\\dist\\mcp\\server.js" %*\r\n');
    assert.match(section('Files'), /^Source: "\{#StageDir\}\\markdown-notebook-mcp\.cmd"; DestDir: "\{app\}"/m);
  });

  it('installs for this user only, and needs no administrator', () => {
    assert.match(iss, /^AppName=Markdown Notebook$/m);
    assert.match(iss, /^PrivilegesRequired=lowest$/m);
    assert.match(iss, /^DefaultDirName=\{autopf\}\\Markdown Notebook$/m);
  });

  it('asks for the notes folder once, suggests a synced one, and keeps it on update', () => {
    assert.match(iss, /CreateInputDirPage\(wpSelectDir/);
    assert.match(iss, /OneDrive or Dropbox/);
    assert.match(iss, /PageID = NotesPage\.ID\) and HasNotesFolder/);
    // A settings file edited by hand ("notesRoot":"D:\\Notes", no space) still has its folder.
    assert.doesNotMatch(iss, /'"notesRoot": "'/);
    assert.match(iss, /Pos\('"notesRoot"', Text\)/);
    assert.match(iss, /\{localappdata\}\\Markdown Notebook'\)/);
    assert.match(iss, /setup\.js'\) \+ '" --notes-root "/);
  });

  it('can start with Windows, in the background', () => {
    assert.match(section('Tasks'), /Name: "startup"/);
    assert.match(section('Registry'), /CurrentVersion\\Run.*MarkdownNotebook\.exe"" --background"; Tasks: startup/);
  });

  it('never deletes notes, settings or history on uninstall', () => {
    const deleted = section('UninstallDelete');
    assert.deepEqual([...deleted.matchAll(/Name: "(.*?)"/g)].map(m => m[1]), [
      '{localappdata}\\Markdown Notebook\\server.log',
      '{localappdata}\\Markdown Notebook\\service-logs',
    ]);
    assert.match(deleted, /Type: files;/);
    assert.match(section('UninstallRun'), /--quit/);
  });

  it('can also run as a Windows service: off by default, as administrator only for that step, removed on uninstall', () => {
    assert.match(section('Tasks'), /^Name: "service"; .*needs an administrator.*; Flags: unchecked\r?$/m);
    // WinSW is never installed in the person's folder: only extracted for the elevated step.
    assert.match(section('Files'), /^Source: "\{#StageDir\}\\service\\MarkdownNotebookService\.exe"; Flags: dontcopy\r?$/m);
    assert.doesNotMatch(iss, /DestDir: "\{app\}\\service"/);
    assert.doesNotMatch(iss, /PrivilegesRequiredOverridesAllowed/);
    // The elevated step is Windows' own PowerShell with the built-in script: nothing from {app} or {tmp} runs.
    const runas = [...iss.matchAll(/ShellExec\('runas', ([^,]+),/g)].map((m) => m[1]);
    assert.deepEqual(runas, ["ExpandConstant('{sys}\\WindowsPowerShell\\v1.0\\powershell.exe')"]);
    assert.match(iss, /ServiceCommandHead \+ HexOf\(/);
    assert.match(iss, /#include AddBackslash\(StageDir\) \+ "service-command\.iss"/);
    assert.match(iss, /WizardIsTaskSelected\('service'\)/);
    assert.match(iss, /\(CurUninstallStep = usUninstall\) and ServiceIsOurs/);
    // The settings are written before the service is set up, which starts it.
    assert.ok(iss.indexOf('setup.js') < iss.lastIndexOf('SetUpService;'));
    assert.doesNotMatch(iss, /LocalSystem/i);
  });

  it('pins WinSW by its SHA-256, and carries its licence', () => {
    const pin = readWinswPin(read('installer/winsw.json'));
    assert.equal(pin.url, `https://github.com/winsw/winsw/releases/download/v${pin.version}/WinSW-x64.exe`);
    assert.throws(() => readWinswPin(JSON.stringify({ ...pin, url: 'https://example.com/WinSW-x64.exe' })));
    assert.throws(() => readWinswPin(JSON.stringify({ ...pin, sha256: 'abc' })));
    assert.match(read('installer/winsw-LICENSE.txt'), /^MIT License/);
    assert.match(read('scripts/build-installer.ts'), /pinned\('WinSW', winsw/);
  });

  it('has a tray program that starts in the background and quits on request', () => {
    const cs = read('installer/MarkdownNotebook.cs');
    for (const word of ['"--background"', '"--quit"', 'Start the server', 'Stop the server', 'Open Markdown Notebook', 'MARKDOWN_NOTEBOOK_PARENT', '8870', 'Windows service: ', 'ServiceId = "MarkdownNotebook"']) assert.ok(cs.includes(word), word);
    // The compiler in Windows is C# 5: no string interpolation or null-conditional operators.
    assert.doesNotMatch(cs, /\$"|\?\./);
  });
});

describe('the documentation check', () => {
  it('finds broken links and headings', () => {
    const dir = temp();
    writeFileSync(join(dir, 'a.md'), '# One two\n[ok](#one-two) [no](#three) [gone](b.md) [web](https://example.com) `[code](x.md)`\n');
    assert.deepEqual(problems(dir, ['a.md']), ['a.md: #three has no such heading', 'a.md: b.md does not exist']);
    writeFileSync(join(dir, 'c.md'), '![Shot](images/missing.png)\n');
    assert.deepEqual(problems(dir, ['c.md']), ['c.md: images/missing.png does not exist']);
    assert.equal(slug('"Why?" and `code`'), 'why-and-code');
  });
});

describe('the conflict-marker check', () => {
  it('finds leftover markers and nothing else', () => {
    const m = (c: string) => c.repeat(7);
    assert.deepEqual(conflictLines(['a', `${m('<')} HEAD`, 'b', m('='), 'c', `${m('>')} origin/master`, 'd'].join('\n')), [2, 4, 6]);
    assert.deepEqual(conflictLines(['# Title', '=====', '========', '| a | b |', '<<< not one'].join('\n')), []);
  });
});
