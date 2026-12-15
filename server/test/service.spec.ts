import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serviceXml } from '../src/service.js';

const windows = process.platform === 'win32';
const app = windows ? 'C:\\Users\\you\\AppData\\Local\\Programs\\Markdown Notebook' : '/opt/markdown notebook';
const state = windows ? 'C:\\Users\\you\\AppData\\Local\\Markdown Notebook' : '/home/you/.local/state/markdown-notebook';
const config = join(state, 'config.json');

/** The text of one element, unescaped. */
const element = (xml: string, name: string): string[] =>
  [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1]!.replace(/&(amp|apos|quot|lt|gt);/g, (_, e: string) => ENTITIES[e]!));

const ENTITIES: Record<string, string> = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>' };

describe('the Windows service definition', () => {
  it('runs the bundled Node.js on the installed server, with the settings and state folder given', () => {
    const xml = serviceXml({ appDir: app, configFile: config, stateFolder: state, account: 'user' });
    expect(element(xml, 'id')).toEqual(['MarkdownNotebook']);
    expect(element(xml, 'executable')).toEqual([join(app, 'node', 'node.exe')]);
    expect(element(xml, 'arguments')).toEqual([`"${join(app, 'app', 'server', 'dist', 'server.js')}"`]);
    expect(element(xml, 'workingdirectory')).toEqual([join(app, 'app')]);
    expect(xml).toContain(`<env name="MARKDOWN_NOTEBOOK_CONFIG" value="${config}"/>`);
    expect(xml).toContain(`<env name="MARKDOWN_NOTEBOOK_STATE_DIR" value="${state}"/>`);
    expect(element(xml, 'logpath')).toEqual([join(state, 'service-logs')]);
    expect(xml).toContain('<onfailure action="restart"');
    // Not the tray's pipe: nothing holds the service's standard input.
    expect(xml).not.toContain('MARKDOWN_NOTEBOOK_PARENT');
  });

  it('runs as the installing person (asked for at install), never LocalSystem, and holds no password', () => {
    const xml = serviceXml({ appDir: app, configFile: config, stateFolder: state, account: 'user' });
    expect(xml).not.toContain('<serviceaccount>');
    expect(xml).not.toMatch(/password|LocalSystem/i);
    const local = serviceXml({ appDir: app, configFile: config, stateFolder: state, account: 'LocalService' });
    expect(element(local, 'domain')).toEqual(['NT AUTHORITY']);
    expect(element(local, 'user')).toEqual(['LocalService']);
    expect(() => serviceXml({ appDir: app, configFile: config, stateFolder: state, account: 'LocalSystem' as never })).toThrow();
  });

  it('escapes what XML must, and refuses paths it could not keep as they are', () => {
    const odd = join(app, `R&D <notes> 'x'`);
    const xml = serviceXml({ appDir: odd, configFile: config, stateFolder: state, account: 'user' });
    expect(element(xml, 'workingdirectory')).toEqual([join(odd, 'app')]);
    expect(xml).not.toContain('R&D <');
    for (const bad of ['relative\\app', join(app, '%PATH%'), join(app, 'a"b'), join(app, 'a\nb')]) {
      expect(() => serviceXml({ appDir: bad, configFile: config, stateFolder: state, account: 'user' }), bad).toThrow();
    }
  });
});

describe('node service.js --write-xml', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'notebook-service-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes the definition with this person\'s settings and state folder', () => {
    const out = join(dir, 'service', 'MarkdownNotebookService.xml');
    const script = resolve(import.meta.dirname, '../src/service.ts');
    const res = spawnSync(process.execPath, ['--import', 'tsx', script, '--write-xml', out, '--app-dir', app], {
      cwd: resolve(import.meta.dirname, '..'),
      env: { ...process.env, MARKDOWN_NOTEBOOK_CONFIG: join(dir, 'config.json'), MARKDOWN_NOTEBOOK_STATE_DIR: join(dir, 'state') },
      encoding: 'utf8',
    });
    expect(res.status, res.stderr).toBe(0);
    const xml = readFileSync(out, 'utf8');
    expect(xml).toContain(`value="${join(dir, 'config.json')}"`);
    expect(xml).toContain(`value="${join(dir, 'state')}"`);
    const usage = spawnSync(process.execPath, ['--import', 'tsx', script], { cwd: resolve(import.meta.dirname, '..'), encoding: 'utf8' });
    expect(usage.status).toBe(2);
  });
});
