// Builds the Windows installer (installer/markdown-notebook.iss). On Windows, after npm run build:
//   1. the pinned Node.js (installer/node.json) is downloaded, or taken from the cache, and its
//      SHA-256 checked: a file that does not match is deleted and the build stops;
//   2. the app is staged (scripts/package.ts), and the tray program compiled beside it with the
//      C# compiler that is part of Windows;
//   3. the pinned WinSW (installer/winsw.json), for the optional Windows service, is downloaded or
//      taken from the cache and checked the same way, and the service step's script is built in;
//   4. Inno Setup 6 makes installer/output/markdown-notebook-setup-<version>.exe, when it is installed.
//
//   node scripts/build-installer.ts [v1.2.3]
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { root, run, stageApp } from './package.ts';
import { commandParts, elevatedScript, pascalInclude } from './service-command.ts';
import { cleanVersion } from './stamp-version.ts';

export interface NodePin {
  version: string;
  url: string;
  sha256: string;
}

/** installer/node.json, checked: a version, the nodejs.org address for it, and a SHA-256. */
export function readPin(text: string): NodePin {
  const pin = JSON.parse(text) as NodePin;
  if (!/^\d+\.\d+\.\d+$/.test(pin.version)) throw new Error('installer/node.json: "version" must be like 26.15.0');
  if (pin.url !== `https://nodejs.org/dist/v${pin.version}/node-v${pin.version}-win-x64.zip`) throw new Error('installer/node.json: "url" must be the nodejs.org win-x64 zip of that version');
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) throw new Error('installer/node.json: "sha256" must be 64 hex digits');
  return pin;
}

export interface WinswPin {
  version: string;
  url: string;
  sha256: string;
}

/** installer/winsw.json, checked: a WinSW 2.x release's x64 program, and its SHA-256. */
export function readWinswPin(text: string): WinswPin {
  const pin = JSON.parse(text) as WinswPin;
  if (!/^2\.\d+\.\d+$/.test(pin.version)) throw new Error('installer/winsw.json: "version" must be a WinSW 2 release, like 2.12.0');
  if (pin.url !== `https://github.com/winsw/winsw/releases/download/v${pin.version}/WinSW-x64.exe`) throw new Error('installer/winsw.json: "url" must be that release\'s WinSW-x64.exe on GitHub');
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) throw new Error('installer/winsw.json: "sha256" must be 64 hex digits');
  return pin;
}

/** Windows' file details want four numbers: 1.2.3 is 1.2.3.0. */
export const versionInfo = (version: string): string => `${/^\d+\.\d+\.\d+/.exec(version)![0]}.0`;

/** Starts the MCP server with the bundled Node.js. `%~dp0` is the folder the file is in. */
export const MCP_CMD = '@"%~dp0node\\node.exe" "%~dp0app\\server\\dist\\mcp\\server.js" %*\r\n';


const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The cached file's bytes, when it is there. */
function cached(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
}

/**
 * A pinned download, from the cache when it is there and matches. A download is checked in memory
 * against its pin before it is written anywhere, so a file that does not match never reaches disk.
 */
export async function pinned(what: string, pin: { url: string; sha256: string }, file: string): Promise<string> {
  const have = cached(file);
  if (have && sha256Of(have) === pin.sha256) return file;
  await mkdir(dirname(file), { recursive: true });
  console.log(`Downloading ${pin.url}`);
  const res = await fetch(pin.url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`Downloading ${what} failed: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (sha256Of(bytes) !== pin.sha256) throw new Error(`The ${what} download does not match its pin: not used.`);
  writeFileSync(file, bytes);
  return file;
}

const nodeZip = (pin: NodePin, cache: string): Promise<string> => pinned('Node.js', pin, join(cache, `node-v${pin.version}-win-x64.zip`));

function iscc(): string | undefined {
  const { ISCC, ProgramFiles, LOCALAPPDATA } = process.env;
  const places = [ISCC, process.env['ProgramFiles(x86)'], ProgramFiles, LOCALAPPDATA && join(LOCALAPPDATA, 'Programs')];
  return places.map((p, i) => p && (i === 0 ? p : join(p, 'Inno Setup 6', 'ISCC.exe'))).find((p): p is string => !!p && existsSync(p));
}

async function build(version: string): Promise<void> {
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  const out = join(root, 'installer/output');
  const stage = join(out, 'stage');
  await rm(stage, { recursive: true, force: true });
  await stageApp(join(stage, 'app'), version);

  // Only node.exe is needed to run the app; npm and the rest stay out.
  const pin = readPin(readFileSync(join(root, 'installer/node.json'), 'utf8'));
  const zip = await nodeZip(pin, join(out, 'cache'));
  const unzipped = join(out, 'unzipped');
  await rm(unzipped, { recursive: true, force: true });
  await mkdir(unzipped, { recursive: true });
  await mkdir(join(stage, 'node'), { recursive: true });
  await run(join(windows, 'System32/tar.exe'), ['-xf', zip, '-C', unzipped]);
  for (const file of ['node.exe', 'LICENSE']) await cp(join(unzipped, `node-v${pin.version}-win-x64`, file), join(stage, 'node', file));
  await rm(unzipped, { recursive: true, force: true });

  // The MCP server for AI apps (docs/mcp-server.md), with the bundled Node.js.
  writeFileSync(join(stage, 'markdown-notebook-mcp.cmd'), MCP_CMD);
  // WinSW for the optional Windows service, named after its XML (both written by the service step).
  const winsw = readWinswPin(readFileSync(join(root, 'installer/winsw.json'), 'utf8'));
  const winswExe = await pinned('WinSW', winsw, join(out, 'cache', `WinSW-x64-${winsw.version}.exe`));
  await mkdir(join(stage, 'service'), { recursive: true });
  await cp(winswExe, join(stage, 'service', 'MarkdownNotebookService.exe'));
  await cp(join(root, 'installer/winsw-LICENSE.txt'), join(stage, 'service', 'WinSW-LICENSE.txt'));
  // The elevated service step, built into the installer (scripts/service-command.ts).
  writeFileSync(join(stage, 'service-command.iss'), pascalInclude(commandParts(elevatedScript(root, winsw.sha256))));

  const info = join(out, 'version.cs');
  writeFileSync(info, `[assembly: System.Reflection.AssemblyVersion("${versionInfo(version)}")]\n`);
  await run(join(windows, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), [
    '/nologo',
    '/target:winexe',
    '/optimize+',
    '/warnaserror+',
    '/reference:System.Web.Extensions.dll',
    '/reference:System.ServiceProcess.dll',
    `/win32icon:${join(root, 'installer/markdown-notebook.ico')}`,
    `/out:${join(stage, 'MarkdownNotebook.exe')}`,
    join(root, 'installer/MarkdownNotebook.cs'),
    info,
  ]);

  const compiler = iscc();
  if (!compiler) {
    console.log(`Staged in ${stage}. Inno Setup 6 is not installed, so no installer was made.`);
    return;
  }
  await run(compiler, ['/Qp', `/DAppVersion=${version}`, `/DVersionInfo=${versionInfo(version)}`, `/DStageDir=${stage}`, `/DOutputDir=${out}`, join(root, 'installer/markdown-notebook.iss')]);
  console.log(`Built installer/output/markdown-notebook-setup-${version}.exe`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.platform !== 'win32') throw new Error('The Windows installer is built on Windows.');
  await build(cleanVersion(process.argv[2] || '0.0.0-development'));
}
