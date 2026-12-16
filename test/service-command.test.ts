import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { commandParts, elevatedParams, elevatedScript, hexOf, pascalInclude, serviceXml, serviceXmlTemplate, type ServiceDetails } from '../scripts/service-command.ts';

const root = resolve(import.meta.dirname, '..');
const pin = JSON.parse(readFileSync(join(root, 'installer/winsw.json'), 'utf8')) as { sha256: string };
const script = elevatedScript(root, pin.sha256);
const parts = commandParts(script);
const windows = process.platform === 'win32';
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** Runs the elevated step's command line as the installer would, but not elevated. */
function run(d: ServiceDetails) {
  return spawnSync(powershell, [elevatedParams(parts, d)], { windowsVerbatimArguments: true, encoding: 'utf8', input: '\n', timeout: 60_000 });
}

const awkward = ['D:\\Notes\\Robin Vale\\R&D ^caret %PATH% !bang', "it's \"quoted\"", 'C:\\a;b|c<d>e`f$g(h){i}', 'Ünïcode 名前 \u00a0nbsp'];

describe('the Windows service step', () => {
  it('is Windows PowerShell with the script built in, and only hex and base64 in between', () => {
    const d: ServiceDetails = { action: 'install', account: 'PC\\Robin Vale', appDir: awkward[0]!, configFile: awkward[1]!, stateDir: awkward[2]!, winswFrom: awkward[3]! };
    const params = elevatedParams(parts, d);
    assert.ok(params.startsWith('-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "'));
    assert.ok(params.endsWith('"'));
    // One quoted argument: no double quote inside it, so nothing can end it early.
    assert.equal(params.slice(params.indexOf('"') + 1, -1).includes('"'), false);
    const hex = params.slice(parts.head.length, params.length - parts.tail.length);
    assert.match(hex, /^[0-9A-F]+$/);
    assert.equal(hex, hexOf(['install', 'PC\\Robin Vale', ...awkward].join('\n')));
    assert.ok(params.length < 30_000, 'Windows takes command lines up to 32767 characters');
    assert.equal(hexOf('A\u00e9\u540d'), '004100E9540D');
  });

  it('carries the pinned WinSW hash and the definition, and uses no script file or cmdlet modules', () => {
    assert.ok(script.includes(`'${pin.sha256}'`));
    assert.ok(script.includes('<executable>__APP__\\node\\node.exe</executable>'));
    assert.doesNotMatch(script, /^\s*#/m);
    // Only .NET and the core language: modules found through PSModulePath are never loaded.
    for (const cmdlet of ['Get-Content', 'Set-Content', 'Get-FileHash', 'Join-Path', 'Copy-Item', 'Remove-Item', 'New-Object', 'Set-Acl', 'Start-Process', 'Write-Host', 'Read-Host', 'Get-ItemProperty', 'ConvertTo-Json']) {
      assert.ok(!script.includes(cmdlet), cmdlet);
    }
    // Stopped, started and deleted with Windows' sc.exe; WinSW only from the administrators-only folder.
    assert.match(script, /GetFolderPath\('System'\), 'sc\.exe'/);
    assert.match(script, /GetFolderPath\('ProgramFiles'\), 'Markdown Notebook Service'/);
    assert.match(script, /Run \$exe 'install \/p'/);
    // Checked after the copy, where only administrators can change it.
    assert.ok(script.indexOf('[IO.File]::Copy($winswFrom, $exe') < script.indexOf('ComputeHash([IO.File]::ReadAllBytes($exe))'));
    // Children run without the person's .NET settings, and WinSW unpacks into the admin-only folder.
    assert.match(script, /'\^\(DOTNET_\|COMPLUS_\|CORECLR_\|COR_\)'/);
    assert.match(script, /EnvironmentVariables\['DOTNET_BUNDLE_EXTRACT_BASE_DIR'\] = \$dir/);
    // Only a person's own account; the path to the service quoted.
    assert.match(script, /\^S-1-5-21-/);
    assert.match(script, /\$image = '"' \+ \$exe \+ '"'/);
    const include = pascalInclude(parts);
    assert.match(include, /^function ServiceCommandHead: String;/m);
    assert.match(include, /^function ServiceCommandTail: String;/m);
  });

  it('writes a definition WinSW reads, escaping what XML must', () => {
    const xml = serviceXml('D:\\Apps\\R&D <x>', 'C:\\s\\config.json', 'C:\\s');
    assert.ok(xml.includes('<executable>D:\\Apps\\R&amp;D &lt;x&gt;\\node\\node.exe</executable>'));
    assert.ok(xml.includes('<env name="MARKDOWN_NOTEBOOK_STATE_DIR" value="C:\\s"/>'));
    assert.ok(!serviceXmlTemplate().includes('serviceaccount'), 'the account is asked for at install, never written down');
    assert.doesNotMatch(xml, /password|LocalSystem/i);
  });

  it('is recognised by the installer as this install’s, whatever the app folder’s name holds', () => {
    // The installer looks for the <executable> line, escaped by its XmlEscape, in the definition it
    // reads as UTF-8 text. Apply its replacements, in its order, to the folders the definition was made for.
    const iss = readFileSync(join(root, 'installer/markdown-notebook.iss'), 'utf8');
    const body = /function XmlEscape\(S: String\): String;[\s\S]*?\nend;/.exec(iss)?.[0] ?? '';
    const steps = [...body.matchAll(/StringChangeEx\(Result, '((?:[^']|'')+)', '([^']+)', True\);/g)].map((m) => [m[1]!.replace(/''/g, "'"), m[2]!] as const);
    const xmlEscape = (text: string) => steps.reduce((s, [from, to]) => s.replaceAll(from, to), text);
    const ours = /function ServiceIsOurs: Boolean;[\s\S]*?\nend;/.exec(iss)?.[0] ?? '';
    assert.match(ours, /LoadStringsFromFile\(/, 'the definition is UTF-8: read as text, not as bytes');
    assert.match(ours, /'<executable>' \+ XmlEscape\(RemoveBackslashUnlessRoot\(ExpandConstant\('\{app\}'\)\)\) \+ '\\node\\node\.exe<\/executable>'/);
    for (const app of ["D:\\Kit O'Harlow\\Programs\\Markdown Notebook", 'D:\\R&D <Vale>\\"Markdown Notebook"', 'D:\\Zoë\\Apps']) {
      const line = serviceXml(app, 'C:\\s\\config.json', 'C:\\s').split('\r\n').find((l) => l.includes('<executable>'))!;
      assert.ok(line.includes(`<executable>${xmlEscape(app)}\\node\\node.exe</executable>`), app);
    }
  });

  it('reaches PowerShell intact, whatever the paths hold', { skip: !windows }, () => {
    for (const path of awkward) {
      const d: ServiceDetails = { action: 'check', account: 'PC\\Kit Harlow', appDir: path, configFile: `${path}\\config.json`, stateDir: path, winswFrom: '-' };
      const res = run(d);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(Buffer.from(res.stdout, 'base64').toString('utf8'), ['check', 'PC\\Kit Harlow', path, `${path}\\config.json`, path, '-'].join('\n'));
    }
    const broken = spawnSync(powershell, [`${parts.head}00410${parts.tail}`], { windowsVerbatimArguments: true, encoding: 'utf8' });
    assert.equal(broken.status, 90);
  });

  it('refuses an account that is not a person\'s, before doing anything', { skip: !windows }, () => {
    for (const account of ['NT AUTHORITY\\SYSTEM', 'NT AUTHORITY\\LocalService', 'NT AUTHORITY\\NetworkService', 'BUILTIN\\Administrators', 'nobody-here\\no-such-account']) {
      const res = run({ action: 'install', account, appDir: 'C:\\x', configFile: 'C:\\x\\c.json', stateDir: 'C:\\x', winswFrom: 'C:\\x\\w.exe' });
      assert.equal(res.status, 2, `${account}: ${res.stdout}${res.stderr}`);
    }
  });

  it('refuses paths it could not keep as they are (as this person, nothing installed)', { skip: !windows || !process.env.USERNAME }, () => {
    const account = `${process.env.USERDOMAIN ?? '.'}\\${process.env.USERNAME}`;
    const res = run({ action: 'install', account, appDir: 'C:\\x"y', configFile: 'C:\\c.json', stateDir: 'C:\\%TEMP%', winswFrom: '-' });
    // 3 if this computer already has a Markdown Notebook service that is not this one; it is left alone either way.
    assert.ok(res.status === 6 || res.status === 3, `${res.status}: ${res.stdout}`);
    const stop = run({ action: 'stop', account, appDir: 'C:\\x', configFile: 'C:\\c.json', stateDir: 'C:\\x', winswFrom: '-' });
    assert.ok(stop.status === 0 || stop.status === 3, `${stop.status}: ${stop.stdout}`);
  });
});
