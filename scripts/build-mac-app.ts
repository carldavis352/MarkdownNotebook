// Builds the Mac app, "Markdown Notebook.app", and the disk image people download. On a Mac with
// the Xcode command line tools, after npm run build:
//   1. the pinned Node.js for Apple silicon and for Intel (installer/mac/node.json) is downloaded,
//      or taken from the cache, and its SHA-256 checked: a file that does not match is not used;
//   2. the app is staged (scripts/package.ts) in the bundle's Resources, beside both Node.js
//      programs and the SHA-256 of each, which the menu bar program checks with --self-test;
//   3. the menu bar program (installer/mac/*.swift) is compiled for both kinds of Mac and joined
//      into one universal program, and the icon is drawn from the web app's;
//   4. the bundle is signed ad hoc (no Apple developer account: it is not notarized), and
//      installer/output/markdown-notebook-<version>-macos.dmg is made with hdiutil.
//
//   node scripts/build-mac-app.ts [v1.2.3]
import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinned } from './build-installer.ts';
import { root, run, stageApp } from './package.ts';
import { cleanVersion } from './stamp-version.ts';

export const APP = 'Markdown Notebook.app';
export const EXECUTABLE = 'MarkdownNotebook';
export const BUNDLE_ID = 'io.github.markdown-notebook';
/** The oldest macOS the bundled Node.js runs on. */
export const MIN_MACOS = '13.5';
/** Each kind of Mac: its name in Swift and in the bundle, and in Node.js's file names. */
export const ARCHES = [
  { arch: 'arm64', node: 'arm64' },
  { arch: 'x86_64', node: 'x64' },
] as const;
export const SWIFT_SOURCES = ['main.swift', 'Paths.swift', 'MenuBar.swift'];

export interface MacNodePin {
  version: string;
  arm64: { url: string; sha256: string };
  x86_64: { url: string; sha256: string };
}

/** installer/mac/node.json, checked: a version, and the nodejs.org file and SHA-256 for each kind of Mac. */
export function readMacPin(text: string): MacNodePin {
  const pin = JSON.parse(text) as MacNodePin;
  if (!/^\d+\.\d+\.\d+$/.test(pin.version)) throw new Error('installer/mac/node.json: "version" must be like 26.15.0');
  for (const { arch, node } of ARCHES) {
    const one = pin[arch];
    if (!one || one.url !== `https://nodejs.org/dist/v${pin.version}/node-v${pin.version}-darwin-${node}.tar.gz`) {
      throw new Error(`installer/mac/node.json: "${arch}.url" must be the nodejs.org darwin-${node} tar.gz of that version`);
    }
    if (!/^[0-9a-f]{64}$/.test(one.sha256)) throw new Error(`installer/mac/node.json: "${arch}.sha256" must be 64 hex digits`);
  }
  return pin;
}

/** The version macOS shows: only numbers, so 1.2.3-beta.1 is 1.2.3. */
export const bundleVersion = (version: string): string => /^\d+\.\d+\.\d+/.exec(version)![0];

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Contents/Info.plist. LSUIElement: it lives in the menu bar, with no Dock icon or window. */
export function infoPlist(version: string): string {
  const entries: [string, string | boolean][] = [
    ['CFBundleDevelopmentRegion', 'en'],
    ['CFBundleDisplayName', 'Markdown Notebook'],
    ['CFBundleExecutable', EXECUTABLE],
    ['CFBundleIconFile', 'AppIcon'],
    ['CFBundleIdentifier', BUNDLE_ID],
    ['CFBundleInfoDictionaryVersion', '6.0'],
    ['CFBundleName', 'Markdown Notebook'],
    ['CFBundlePackageType', 'APPL'],
    ['CFBundleShortVersionString', bundleVersion(version)],
    ['CFBundleVersion', bundleVersion(version)],
    ['LSApplicationCategoryType', 'public.app-category.productivity'],
    ['LSMinimumSystemVersion', MIN_MACOS],
    ['LSUIElement', true],
    ['NSHighResolutionCapable', true],
    ['NSHumanReadableCopyright', 'MIT License. Markdown Notebook contributors.'],
  ];
  const body = entries.map(([key, value]) => `\t<key>${xml(key)}</key>\n\t${typeof value === 'boolean' ? `<${value}/>` : `<string>${xml(value)}</string>`}`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
}

/**
 * Contents/Resources/markdown-notebook-mcp: the MCP server for AI apps (docs/mcp-server.md), with
 * the bundled Node.js and the Mac app's settings. Nothing but the protocol on stdout.
 */
export const MAC_MCP = `#!/bin/sh
# Markdown Notebook's MCP server: an AI app starts it and talks to it on stdin and stdout.
here=$(cd "$(dirname "$0")" && pwd) || exit 1
case "$(uname -m)" in arm64) arch=arm64 ;; *) arch=x86_64 ;; esac
support="$HOME/Library/Application Support/Markdown Notebook"
MARKDOWN_NOTEBOOK_CONFIG="\${MARKDOWN_NOTEBOOK_CONFIG:-$support/config.json}"
MARKDOWN_NOTEBOOK_STATE_DIR="\${MARKDOWN_NOTEBOOK_STATE_DIR:-$support}"
export MARKDOWN_NOTEBOOK_CONFIG MARKDOWN_NOTEBOOK_STATE_DIR
exec "$here/node/$arch/node" "$here/app/server/dist/mcp/server.js" "$@"
`;

/** The icon sizes macOS wants in an .iconset, each also at twice the size, drawn from the web app's 512-pixel icon. */
const TWICE = '@2x';
export const ICON_SIZES: [string, number][] = [16, 32, 128, 256].flatMap((size): [string, number][] => [
  [`icon_${size}x${size}.png`, size],
  [`icon_${size}x${size}${TWICE}.png`, size * 2],
]).concat([['icon_512x512.png', 512]]);

const sha256Of = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

async function build(version: string): Promise<void> {
  const out = join(root, 'installer/output');
  const work = join(out, 'mac');
  const cache = join(out, 'cache');
  const dmgDir = join(work, 'dmg');
  const app = join(dmgDir, APP);
  const contents = join(app, 'Contents');
  const resources = join(contents, 'Resources');
  await rm(work, { recursive: true, force: true });
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await mkdir(resources, { recursive: true });

  await stageApp(join(resources, 'app'), version);

  // Only the node program is needed; npm and the rest stay out. Its SHA-256 goes beside it.
  const pin = readMacPin(readFileSync(join(root, 'installer/mac/node.json'), 'utf8'));
  const sums: Record<string, string> = { version: pin.version };
  for (const { arch, node } of ARCHES) {
    const archive = await pinned(`Node.js (${arch})`, pin[arch], join(cache, `node-v${pin.version}-darwin-${node}.tar.gz`));
    const unpacked = join(work, `node-${arch}`);
    await mkdir(unpacked, { recursive: true });
    await run('tar', ['-xzf', archive, '-C', unpacked]);
    const from = join(unpacked, `node-v${pin.version}-darwin-${node}`);
    await mkdir(join(resources, 'node', arch), { recursive: true });
    await cp(join(from, 'bin/node'), join(resources, 'node', arch, 'node'));
    chmodSync(join(resources, 'node', arch, 'node'), 0o755);
    if (arch === 'arm64') await cp(join(from, 'LICENSE'), join(resources, 'node', 'LICENSE'));
    sums[arch] = sha256Of(join(resources, 'node', arch, 'node'));
    await rm(unpacked, { recursive: true, force: true });
  }
  writeFileSync(join(resources, 'node', 'node.json'), `${JSON.stringify(sums, null, 2)}\n`);

  writeFileSync(join(resources, 'markdown-notebook-mcp'), MAC_MCP);
  chmodSync(join(resources, 'markdown-notebook-mcp'), 0o755);
  writeFileSync(join(contents, 'Info.plist'), infoPlist(version));
  writeFileSync(join(contents, 'PkgInfo'), 'APPL????');

  // The menu bar program, for both kinds of Mac, as one universal program.
  const sources = SWIFT_SOURCES.map((s) => join(root, 'installer/mac', s));
  const slices: string[] = [];
  for (const { arch } of ARCHES) {
    const slice = join(work, `${EXECUTABLE}-${arch}`);
    await run('xcrun', ['swiftc', '-O', '-swift-version', '5', '-warnings-as-errors', '-target', `${arch}-apple-macos13.0`, '-o', slice, ...sources]);
    slices.push(slice);
  }
  await run('lipo', ['-create', '-output', join(contents, 'MacOS', EXECUTABLE), ...slices]);

  // The icon, from the web app's (client/public/icons).
  const iconset = join(work, 'AppIcon.iconset');
  await mkdir(iconset, { recursive: true });
  const source = join(root, 'client/public/icons/icon-512.png');
  for (const [name, size] of ICON_SIZES) await run('sips', ['-z', String(size), String(size), source, '--out', join(iconset, name)]);
  await run('iconutil', ['-c', 'icns', '-o', join(resources, 'AppIcon.icns'), iconset]);

  // Signed ad hoc: Apple silicon runs only signed programs. Node.js keeps its own signature.
  await run('codesign', ['--force', '--sign', '-', '--timestamp=none', app]);
  await run('codesign', ['--verify', '--strict', '--verbose=2', app]);

  // The disk image: the app, and a link to Applications to drag it to.
  symlinkSync('/Applications', join(dmgDir, 'Applications'));
  const dmg = join(out, `markdown-notebook-${version}-macos.dmg`);
  await rm(dmg, { force: true });
  await run('hdiutil', ['create', '-volname', 'Markdown Notebook', '-srcfolder', dmgDir, '-fs', 'HFS+', '-format', 'UDZO', '-ov', dmg]);
  console.log(`Built installer/output/markdown-notebook-${version}-macos.dmg`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.platform !== 'darwin') throw new Error('The Mac app is built on a Mac.');
  await build(cleanVersion(process.argv[2] || '0.0.0-development'));
}
