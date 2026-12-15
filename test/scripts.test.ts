import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { problems, slug } from '../scripts/check-docs.ts';
import { parseDenylist } from '../scripts/check-private.ts';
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

  it('pins every action to a commit', () => {
    for (const file of ['ci']) {
      for (const [, uses] of read(`.github/workflows/${file}.yml`).matchAll(/uses: (\S+)/g)) {
        assert.ok(uses!.startsWith('./') || /@[0-9a-f]{40}$/.test(uses!), `${file}.yml: ${uses}`);
      }
    }
  });

  it('ignores personal files but keeps the examples', () => {
    const ignored = (path: string) => spawnSync('git', ['check-ignore', '-q', path], { cwd: root }).status === 0;
    for (const path of ['CLAUDE.local.md', 'config.json', 'secrets.json', 'drive-token.json', 'data/dev/x.md', 'history.bundle']) {
      assert.ok(ignored(path), `${path} should be ignored`);
    }
    for (const path of ['config.example.json', 'secrets.example.json', 'CLAUDE.md']) assert.ok(!ignored(path), `${path} should be tracked`);
  });
});

describe('the documentation check', () => {
  it('finds broken links and headings', () => {
    const dir = temp();
    writeFileSync(join(dir, 'a.md'), '# One two\n[ok](#one-two) [no](#three) [gone](b.md) [web](https://example.com) `[code](x.md)`\n');
    assert.deepEqual(problems(dir, ['a.md']), ['a.md: #three has no such heading', 'a.md: b.md does not exist']);
    assert.equal(slug('"Why?" and `code`'), 'why-and-code');
  });
});
