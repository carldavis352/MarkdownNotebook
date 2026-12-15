import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDir, userConfigPath } from './config.js';

/**
 * The Windows service, an option in the installer (docs/install.md). Markdown Notebook normally
 * runs from the tray program while you are signed in; as a service it runs from start-up, signed
 * in or not. The service is run by WinSW (a small, pinned program that hosts any program as a
 * service), which reads its definition from an XML file beside it. This writes that file:
 *
 *   node service.js --write-xml <file> --app-dir <the installed app's folder>
 *
 * It runs as the person installing (not elevated), so the paths in it are theirs: their settings
 * file and the app's state folder. The service is given them in its environment, because a service
 * does not get the person's own environment variables.
 *
 * Which account runs it:
 *   - `user` (what the installer does): the person's own Windows account. WinSW asks for it and its
 *     password when the service is installed (`install /p`); Windows keeps the password, never this
 *     file. The service then reads and writes exactly what the person can (notes in OneDrive or the
 *     Documents folder, their settings), and files it makes are theirs.
 *   - `LocalService`: a built-in account with few rights and no password. It can't read folders in
 *     a person's profile, so it suits only notes and settings kept elsewhere, with access given to
 *     it. Written only by hand (`--account LocalService`).
 *
 * Never LocalSystem: the app has no sign-in and trusts whoever reaches its port, so as LocalSystem
 * anyone on this computer could read and write files through it with the system's full rights.
 */

export const SERVICE_ID = 'MarkdownNotebook';
/** WinSW's file, beside its XML: `service\MarkdownNotebookService.exe` in the installed folder. */
export const SERVICE_EXE = 'MarkdownNotebookService.exe';

export type ServiceAccount = 'user' | 'LocalService';

export interface ServiceOptions {
  /** The installed app's folder (it has `node\node.exe` and `app\server\dist\server.js`). */
  appDir: string;
  /** The settings file the service reads. */
  configFile: string;
  /** The app's state folder (history, notebooks, Drive token). */
  stateFolder: string;
  account: ServiceAccount;
}

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** A value WinSW takes as it is. (It expands %NAME%, so paths with a % are refused below.) */
const literal = escapeXml;

function checkPath(name: string, path: string): string {
  // eslint-disable-next-line no-control-regex
  if (!isAbsolute(path) || /[\u0000-\u001f"%]/.test(path)) throw new Error(`${name} must be a full path, without quotes or %`);
  return resolve(path);
}

/** The service's definition for WinSW 2.x. */
export function serviceXml(options: ServiceOptions): string {
  const app = checkPath('The app folder', options.appDir);
  const config = checkPath('The settings file', options.configFile);
  const state = checkPath('The state folder', options.stateFolder);
  if (options.account !== 'user' && options.account !== 'LocalService') throw new Error('The account must be "user" or "LocalService"');
  const account =
    options.account === 'LocalService'
      ? ['  <serviceaccount>', '    <domain>NT AUTHORITY</domain>', '    <user>LocalService</user>', '  </serviceaccount>']
      : ['  <!-- Run as the person who installs it: WinSW asks which account when it is installed (install /p). -->'];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!-- Markdown Notebook as a Windows service, run by WinSW. Written by the installer (server/src/service.ts). -->',
    '<service>',
    `  <id>${SERVICE_ID}</id>`,
    '  <name>Markdown Notebook</name>',
    '  <description>Markdown Notebook: your notes app, on http://127.0.0.1 (this computer only, unless its settings say otherwise).</description>',
    `  <executable>${literal(join(app, 'node', 'node.exe'))}</executable>`,
    `  <arguments>"${literal(join(app, 'app', 'server', 'dist', 'server.js'))}"</arguments>`,
    `  <workingdirectory>${literal(join(app, 'app'))}</workingdirectory>`,
    `  <env name="MARKDOWN_NOTEBOOK_CONFIG" value="${literal(config)}"/>`,
    `  <env name="MARKDOWN_NOTEBOOK_STATE_DIR" value="${literal(state)}"/>`,
    ...account,
    '  <startmode>Automatic</startmode>',
    '  <delayedAutoStart>true</delayedAutoStart>',
    // Time to save the last version in the history on the way out.
    '  <stoptimeout>15 sec</stoptimeout>',
    '  <onfailure action="restart" delay="10 sec"/>',
    '  <onfailure action="restart" delay="60 sec"/>',
    `  <logpath>${literal(join(state, 'service-logs'))}</logpath>`,
    '  <log mode="roll-by-size">',
    '    <sizeThreshold>5120</sizeThreshold>',
    '    <keepFiles>4</keepFiles>',
    '  </log>',
    '</service>',
    '',
  ].join('\r\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const arg = (name: string): string | undefined => {
    const at = process.argv.indexOf(name);
    return at > 0 ? process.argv[at + 1] : undefined;
  };
  const file = arg('--write-xml');
  const appDir = arg('--app-dir');
  if (!file || !appDir) {
    console.error('usage: node service.js --write-xml <file> --app-dir <folder> [--account user|LocalService]');
    process.exitCode = 2;
  } else {
    try {
      const configFile = process.env.MARKDOWN_NOTEBOOK_CONFIG ? resolve(process.env.MARKDOWN_NOTEBOOK_CONFIG) : userConfigPath();
      const xml = serviceXml({ appDir, configFile, stateFolder: stateDir(), account: (arg('--account') ?? 'user') as ServiceAccount });
      mkdirSync(dirname(resolve(file)), { recursive: true });
      const temp = `${resolve(file)}.${process.pid}.tmp`;
      writeFileSync(temp, xml);
      renameSync(temp, resolve(file));
      console.log(`Service definition written to ${file}`);
    } catch (e) {
      console.error(`service: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  }
}
