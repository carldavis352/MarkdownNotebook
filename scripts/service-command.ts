// The Windows service option's elevated step (installer/service.ps1), as the installer runs it.
//
// The installer can't trust anything in the app's folder or its own temporary folder once it asks
// for an administrator: the person (or a program running as them) can change those. So the script
// that runs as administrator is built into the installer itself, here, at build time: WinSW's
// pinned SHA-256 and the service definition are filled in, and it becomes two constants in a
// generated Pascal include. At install time the installer adds only this install's details, as hex
// digits, and runs Windows' own PowerShell with the result as its command line:
//
//   powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$d='<hex>';$s='<base64>';& ([scriptblock]::Create(...)) $d"
//
// Hex and base64 have nothing any parser would read specially, so no path (spaces, &, ^, %, quotes)
// can change what runs. `elevatedParams` here does exactly what the installer's Pascal does, for
// the tests.
import { readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';

export const SERVICE_ID = 'MarkdownNotebook';

export interface ServiceDetails {
  action: 'install' | 'start' | 'stop' | 'uninstall' | 'check';
  /** DOMAIN\name of the person installing. */
  account: string;
  appDir: string;
  configFile: string;
  stateDir: string;
  /** WinSW as the installer unpacked it (checked again after it is copied). `-` when not installing. */
  winswFrom: string;
}

/**
 * The service definition for WinSW 2.x, with `__APP__`, `__CONFIG__` and `__STATE__` for the
 * installed app's folder, the settings file and the state folder (XML-escaped when filled in).
 */
export function serviceXmlTemplate(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!-- Markdown Notebook as a Windows service, run by WinSW. Written by the installer. -->',
    '<service>',
    `  <id>${SERVICE_ID}</id>`,
    '  <name>Markdown Notebook</name>',
    '  <description>Markdown Notebook: your notes app, on http://127.0.0.1 (this computer only, unless its settings say otherwise).</description>',
    `  <executable>${win32.join('__APP__', 'node', 'node.exe')}</executable>`,
    `  <arguments>"${win32.join('__APP__', 'app', 'server', 'dist', 'server.js')}"</arguments>`,
    `  <workingdirectory>${win32.join('__APP__', 'app')}</workingdirectory>`,
    '  <env name="MARKDOWN_NOTEBOOK_CONFIG" value="__CONFIG__"/>',
    '  <env name="MARKDOWN_NOTEBOOK_STATE_DIR" value="__STATE__"/>',
    '  <startmode>Automatic</startmode>',
    '  <delayedAutoStart>true</delayedAutoStart>',
    // Time to save the last version in the history on the way out.
    '  <stoptimeout>15 sec</stoptimeout>',
    '  <onfailure action="restart" delay="10 sec"/>',
    '  <onfailure action="restart" delay="60 sec"/>',
    `  <logpath>${win32.join('__STATE__', 'service-logs')}</logpath>`,
    '  <log mode="roll-by-size">',
    '    <sizeThreshold>5120</sizeThreshold>',
    '    <keepFiles>4</keepFiles>',
    '  </log>',
    '</service>',
  ].join('\r\n');
}

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** The definition filled in, as the elevated script does it (for the build's own check and the tests). */
export function serviceXml(appDir: string, configFile: string, stateDir: string): string {
  return serviceXmlTemplate().replaceAll('__APP__', escapeXml(appDir)).replaceAll('__CONFIG__', escapeXml(configFile)).replaceAll('__STATE__', escapeXml(stateDir));
}

/** installer/service.ps1 with its pin and template filled in, comments and blank lines left out. */
export function elevatedScript(root: string, winswSha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(winswSha256)) throw new Error('WinSW SHA-256 must be 64 hex digits');
  const source = readFileSync(join(root, 'installer/service.ps1'), 'utf8').replace(/\r\n/g, '\n');
  const lines = source.split('\n').filter((line) => line.trim() !== '' && !/^\s*#/.test(line));
  const script = lines.join('\n').replace('__WINSW_SHA256__', winswSha256).replace('__XML_TEMPLATE__', serviceXmlTemplate().replace(/\r\n/g, '\n'));
  if (script.includes('__WINSW_SHA256__') || script.includes('__XML_TEMPLATE__')) throw new Error('installer/service.ps1: a placeholder was not filled in');
  return script;
}

/** The command line's two constant parts: the details' hex goes between them. */
export function commandParts(script: string): { head: string; tail: string } {
  const b64 = Buffer.from(script, 'utf8').toString('base64');
  return {
    head: `-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$d='`,
    tail: `';$s='${b64}';& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)))) $d"`,
  };
}

/** Each UTF-16 unit as four hex digits: what the installer's HexOf does. */
export const hexOf = (text: string): string => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')).join('');

/** The whole parameter string the installer passes to powershell.exe. */
export function elevatedParams(parts: { head: string; tail: string }, d: ServiceDetails): string {
  const fields = [d.action, d.account, d.appDir, d.configFile, d.stateDir, d.winswFrom];
  return parts.head + hexOf(fields.join('\n')) + parts.tail;
}

/** A Pascal string expression, in short pieces. */
function pascal(text: string): string {
  const pieces = text.match(/[\s\S]{1,100}/g) ?? [''];
  return pieces.map((p) => `'${p.replace(/'/g, "''")}'`).join(' +\n    ');
}

/** The generated include for installer/markdown-notebook.iss. */
export function pascalInclude(parts: { head: string; tail: string }): string {
  return [
    '{ Generated by scripts/service-command.ts when the installer is built. Do not edit. }',
    'function ServiceCommandHead: String;',
    'begin',
    `  Result := ${pascal(parts.head)};`,
    'end;',
    '',
    'function ServiceCommandTail: String;',
    'begin',
    `  Result := ${pascal(parts.tail)};`,
    'end;',
    '',
  ].join('\r\n');
}
