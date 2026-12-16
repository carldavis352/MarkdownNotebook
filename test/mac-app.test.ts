import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { readPin } from '../scripts/build-installer.ts';
import { APP, ARCHES, BUNDLE_ID, bundleVersion, EXECUTABLE, ICON_SIZES, infoPlist, MAC_MCP, MIN_MACOS, readMacPin, SWIFT_SOURCES } from '../scripts/build-mac-app.ts';

const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const swift = SWIFT_SOURCES.map((s) => read(`installer/mac/${s}`)).join('\n');

describe('the Mac app', () => {
  it('bundles the pinned Node.js for Apple silicon and Intel, the same version as Windows', () => {
    const pin = readMacPin(read('installer/mac/node.json'));
    assert.equal(pin.version, readPin(read('installer/node.json')).version);
    assert.deepEqual(ARCHES.map((a) => a.arch), ['arm64', 'x86_64']);
    assert.equal(pin.x86_64.url, `https://nodejs.org/dist/v${pin.version}/node-v${pin.version}-darwin-x64.tar.gz`);
    assert.throws(() => readMacPin(JSON.stringify({ ...pin, arm64: { ...pin.arm64, url: 'https://example.com/node.tar.gz' } })), /arm64\.url/);
    assert.throws(() => readMacPin(JSON.stringify({ ...pin, x86_64: { ...pin.x86_64, sha256: 'abc' } })), /x86_64\.sha256/);
    assert.throws(() => readMacPin(JSON.stringify({ ...pin, x86_64: undefined })), /x86_64/);
    assert.throws(() => readMacPin(JSON.stringify({ ...pin, version: '26' })), /version/);
    // Checked against its pin by the same download step as the Windows installer's.
    assert.match(read('scripts/build-mac-app.ts'), /await pinned\(`Node\.js \(\$\{arch\}\)`, pin\[arch\]/);
  });

  it('describes a menu bar app, with a version macOS accepts', () => {
    assert.equal(bundleVersion('1.2.3-beta.1'), '1.2.3');
    assert.equal(bundleVersion('0.0.0-development'), '0.0.0');
    const plist = infoPlist('1.2.3-beta.1');
    assert.match(plist, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<!DOCTYPE plist /);
    const value = (key: string) => new RegExp(`<key>${key}</key>\\n\\t(.*)`).exec(plist)?.[1];
    assert.equal(value('CFBundleExecutable'), `<string>${EXECUTABLE}</string>`);
    assert.equal(value('CFBundleIdentifier'), `<string>${BUNDLE_ID}</string>`);
    assert.equal(value('CFBundleShortVersionString'), '<string>1.2.3</string>');
    assert.equal(value('LSMinimumSystemVersion'), `<string>${MIN_MACOS}</string>`);
    assert.equal(value('LSUIElement'), '<true/>');
    assert.equal(value('CFBundleIconFile'), '<string>AppIcon</string>');
    assert.equal(APP, 'Markdown Notebook.app');
    assert.ok(ICON_SIZES.every(([name, size]) => name.startsWith('icon_') && size <= 512));
  });

  it('starts the MCP server with the bundled Node.js and the Mac app’s settings, printing nothing on stdout', () => {
    assert.match(MAC_MCP, /^#!\/bin\/sh\n/);
    assert.match(MAC_MCP, /exec "\$here\/node\/\$arch\/node" "\$here\/app\/server\/dist\/mcp\/server\.js" "\$@"\n$/);
    assert.match(MAC_MCP, /Library\/Application Support\/Markdown Notebook/);
    assert.doesNotMatch(MAC_MCP, /\becho\b/);
  });

  it('has a menu bar program that matches the Windows one', () => {
    for (const word of ['"--background"', '"--quit"', '"--self-test"', 'Start the server', 'Stop the server', 'Open Markdown Notebook', 'Open notes folder', 'Show log', 'Start at login', 'MARKDOWN_NOTEBOOK_PARENT', '"stdin"', '8870', 'http://127.0.0.1:', 'NSStatusBar', 'LOCK_EX | LOCK_NB']) {
      assert.ok(swift.includes(word), word);
    }
    assert.ok(swift.includes(`"${BUNDLE_ID}"`), 'the same bundle id as Info.plist');
    // Its settings and logs, private to the person.
    assert.match(swift, /"\/Library\/Application Support\/" \+ appName/);
    assert.match(swift, /"\/Library\/Logs\/" \+ appName/);
    assert.match(swift, /posixPermissions: 0o700/);
    // Start at login: a LaunchAgent with an argument list, no shell.
    assert.match(swift, /"ProgramArguments": \[executable, "--background"\]/);
    assert.match(swift, /"\/Library\/LaunchAgents\/" \+ bundleId \+ "\.plist"/);
    assert.doesNotMatch(swift, /\/bin\/(ba|z)?sh|"-c"/);
    // A second copy reaches the running one only through the private settings folder: quit is
    // SIGTERM to the process the lock names, once it is checked to be this program; open is a
    // socket there that listens to this person only. Nothing any app could post to.
    assert.doesNotMatch(swift, /DistributedNotificationCenter|NSDistributedNotification/);
    for (const word of ['proc_pidpath', 'kill(pid, SIGTERM)', 'makeSignalSource(signal: SIGTERM', 'AF_UNIX', 'getpeereid', 'uid == getuid()', 'chmod(path, 0o600)', 'O_NOFOLLOW']) assert.ok(swift.includes(word), word);
    // The log is kept across starts, and the port is checked.
    assert.match(swift, /seekToEndOfFile\(\)/);
    assert.match(swift, /_ = chmod\(logs, 0o700\)/);
    assert.match(swift, /let usable = 1024\.\.\.65535/);
  });

  it('never turns off Gatekeeper or removes the quarantine flag', () => {
    for (const text of [swift, read('scripts/build-mac-app.ts'), read('.github/actions/build-mac-app/action.yml'), MAC_MCP]) {
      assert.doesNotMatch(text, /xattr|com\.apple\.quarantine|spctl|--master-disable|LSFileQuarantineEnabled/);
    }
  });

  it('is built, opened and checked on a Mac in CI, and released with the others', () => {
    const action = read('.github/actions/build-mac-app/action.yml');
    for (const step of ['hdiutil attach', 'codesign --verify --strict', 'Signature=adhoc', 'plutil -lint', '--self-test', '--launch-agent-plist', '/api/health', '--quit']) {
      assert.ok(action.includes(step), step);
    }
    const release = read('.github/workflows/release.yml');
    const late = read('.github/workflows/release-mac.yml');
    assert.match(late, /runs-on: macos-latest[\s\S]*uses: \.\/\.github\/actions\/build-mac-app/);
    assert.match(late, /gh release upload "\$TAG" --repo "\$REPO" "\$dmg#Mac app/);
    assert.match(release, /uses: \.\/\.github\/workflows\/release-mac\.yml/);
    const assets = JSON.parse(read('.releaserc.json')).plugins.find((p: unknown[]) => p[0] === '@semantic-release/github')[1].assets;
    assert.ok(assets.some((a: { path: string }) => a.path === 'release-assets/markdown-notebook-*-macos.dmg'));
  });
});
