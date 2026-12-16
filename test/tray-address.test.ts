import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

/**
 * The address the Windows tray and Mac menu bar programs wait on, and open in the browser, for a
 * "bind" setting: one the server listens on, so they find it whatever addresses it was given.
 */
const root = resolve(import.meta.dirname, '..');
const CASES: [bind: unknown, address: string][] = [
  [undefined, 'http://127.0.0.1:8899'],
  ['127.0.0.1', 'http://127.0.0.1:8899'],
  [['100.64.0.10', '127.0.0.1'], 'http://127.0.0.1:8899'],
  ['::1', 'http://[::1]:8899'],
  [['localhost'], 'http://localhost:8899'],
  [['127.0.0.2'], 'http://127.0.0.2:8899'],
  [['100.64.0.10'], 'http://100.64.0.10:8899'],
  [['2001:db8::10'], 'http://[2001:db8::10]:8899'],
  ['0.0.0.0', 'http://127.0.0.1:8899'],
  // Only IP addresses and localhost are taken from it.
  [['example.com'], 'http://127.0.0.1:8899'],
  [['127.1'], 'http://127.0.0.1:8899'],
  [['x/@evil.example/', '100.64.0.10'], 'http://100.64.0.10:8899'],
  [['2001:db8::10%eth0'], 'http://[2001:db8::10%25eth0]:8899'],
  [['2001:db8::10%eth0/x'], 'http://127.0.0.1:8899'],
];

/** Runs `program` with a settings file for each case, and returns what it printed for each. */
function addresses(program: string[], dir: string): string[] {
  return CASES.map(([bind], i) => {
    const config = join(dir, `config-${i}.json`);
    writeFileSync(config, JSON.stringify({ port: 8899, ...(bind === undefined ? {} : { bind }) }));
    const run = spawnSync(program[0]!, program.slice(1), { env: { ...process.env, MARKDOWN_NOTEBOOK_CONFIG: config, MARKDOWN_NOTEBOOK_PORT: '' }, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  });
}

const csc = join(process.env['WINDIR'] ?? 'C:/Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');

describe('the address the desktop programs open', () => {
  it('is one the server listens on (Windows tray)', { skip: process.platform !== 'win32' || !existsSync(csc) }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'notebook-tray-'));
    try {
      const main = join(dir, 'Check.cs');
      writeFileSync(main, 'static class Check { static void Main() { System.Console.WriteLine(Tray.Address()); } }\n');
      const exe = join(dir, 'check.exe');
      const build = spawnSync(csc, ['/nologo', '/target:exe', '/main:Check', '/reference:System.Web.Extensions.dll', '/reference:System.ServiceProcess.dll', `/out:${exe}`, join(root, 'installer/MarkdownNotebook.cs'), main], { encoding: 'utf8' });
      assert.equal(build.status, 0, build.stdout);
      assert.deepEqual(addresses([exe], dir), CASES.map(([, address]) => address));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const swiftc = spawnSync('xcrun', ['--find', 'swiftc'], { encoding: 'utf8' });
  it('is one the server listens on (Mac menu bar)', { skip: process.platform !== 'darwin' || swiftc.status !== 0 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'notebook-menu-bar-'));
    try {
      const main = join(dir, 'main.swift');
      writeFileSync(main, 'print(Paths().address)\n');
      const exe = join(dir, 'check');
      // Through xcrun, as scripts/build-mac-app.ts builds it, so the compiler finds the SDK.
      const build = spawnSync('xcrun', ['swiftc', '-swift-version', '5', '-o', exe, join(root, 'installer/mac/Paths.swift'), main], { encoding: 'utf8' });
      assert.equal(build.status, 0, build.stderr);
      assert.deepEqual(addresses([exe], dir), CASES.map(([, address]) => address));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
