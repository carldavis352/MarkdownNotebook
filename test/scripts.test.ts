import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { readPin, versionInfo } from '../scripts/build-installer.ts';
import { problems, slug } from '../scripts/check-docs.ts';
import { parseDenylist } from '../scripts/check-private.ts';
import { licenceText, packagesIn, START } from '../scripts/package.ts';
import { cleanVersion, stampVersion } from '../scripts/stamp-version.ts';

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
      'release-assets/markdown-notebook-v*.tar.gz',
      'release-assets/SHA256SUMS',
    ]);
    assert.ok(!JSON.stringify(config).includes('@semantic-release/git"'));
  });

  it('pins every action to a commit, and semantic-release to versions', () => {
    for (const file of ['.github/workflows/ci.yml', '.github/workflows/codeql.yml', '.github/workflows/installer.yml', '.github/workflows/release.yml', '.github/actions/build-installer/action.yml']) {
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
    assert.match(read('.github/dependabot.yml'), /directory: \/\.github\/release-tools/);
    assert.match(read('.github/actions/build-installer/action.yml'), /INNO_SHA256: [0-9a-f]{64}/);
  });

  it('builds and uploads the files the release names', () => {
    const release = read('.github/workflows/release.yml');
    assert.match(release, /installer\/output\/markdown-notebook-setup-\$\{\{ needs\.version\.outputs\.version \}\}\.exe/);
    assert.match(release, /release-assets\/\*\.tar\.gz/);
    assert.match(read('.github/workflows/ci.yml'), /markdown-notebook-v0\.0\.1\.tar\.gz/);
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
  it('bundles a pinned Node.js 24', () => {
    assert.equal(readPin(read('installer/node.json')).version.split('.')[0], '24');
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

  it('starts from start.sh with Node.js 24', () => {
    assert.match(START, /^#!\/bin\/sh\n/);
    assert.match(START, /-lt 24/);
    assert.match(START, /exec node server\/dist\/server\.js/);
  });
});

describe('the Windows installer', () => {
  const iss = read('installer/markdown-notebook.iss');
  const section = (name: string) => iss.slice(iss.indexOf(`[${name}]`), iss.indexOf('\n[', iss.indexOf(`[${name}]`) + 1));

  it('installs for this user only, and needs no administrator', () => {
    assert.match(iss, /^AppName=Markdown Notebook$/m);
    assert.match(iss, /^PrivilegesRequired=lowest$/m);
    assert.match(iss, /^DefaultDirName=\{autopf\}\\Markdown Notebook$/m);
  });

  it('asks for the notes folder once, suggests a synced one, and keeps it on update', () => {
    assert.match(iss, /CreateInputDirPage\(wpSelectDir/);
    assert.match(iss, /OneDrive or Dropbox/);
    assert.match(iss, /PageID = NotesPage\.ID\) and HasNotesFolder/);
    assert.match(iss, /\{localappdata\}\\Markdown Notebook'\)/);
    assert.match(iss, /setup\.js'\) \+ '" --notes-root "/);
  });

  it('can start with Windows, in the background', () => {
    assert.match(section('Tasks'), /Name: "startup"/);
    assert.match(section('Registry'), /CurrentVersion\\Run.*MarkdownNotebook\.exe"" --background"; Tasks: startup/);
  });

  it('never deletes notes, settings or history on uninstall', () => {
    const deleted = section('UninstallDelete');
    assert.deepEqual([...deleted.matchAll(/Name: "(.*?)"/g)].map(m => m[1]), ['{localappdata}\\Markdown Notebook\\server.log']);
    assert.match(deleted, /Type: files;/);
    assert.match(section('UninstallRun'), /--quit/);
  });

  it('has a tray program that starts in the background and quits on request', () => {
    const cs = read('installer/MarkdownNotebook.cs');
    for (const word of ['"--background"', '"--quit"', 'Start the server', 'Stop the server', 'Open Markdown Notebook', 'MARKDOWN_NOTEBOOK_PARENT', '8870']) assert.ok(cs.includes(word), word);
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
