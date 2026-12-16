// Builds the sync client (server/src/remote/client-cli.ts, see docs/peer-sync.md) into one
// JavaScript file that needs only Node.js, and packs it for a release with its installer.
//
//   npm run build:sync-client                    packaging/sync-client/dist/sync-client.mjs
//   npm run package:sync-client [-- v1.2.3]      release-assets/markdown-notebook-sync-client-v1.2.3.zip
//
// The bundle holds only this repository's own code and Node's built-in modules: the build fails if
// anything from node_modules would end up in it.
import { crc32, deflateRawSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { cleanVersion } from './stamp-version.ts';

const root = resolve(fileURLToPath(import.meta.url), '../..');
export const PACKAGING = 'packaging/sync-client';
export const BUNDLE = `${PACKAGING}/dist/sync-client.mjs`;
/** What the release's zip holds, besides the bundle: from packaging/sync-client, and the licence. */
export const ZIP_PARTS = [`${PACKAGING}/README.md`, `${PACKAGING}/sync-client.example.json`, `${PACKAGING}/install-sync-client.ps1`, 'LICENSE'];

/** Bundle the client. Returns the files it was made from, relative to the repository. */
export async function buildSyncClient(version = '0.0.0-development', out = join(root, BUNDLE)): Promise<string[]> {
  const result = await build({
    entryPoints: [join(root, 'server/src/remote/client-cli.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: out,
    metafile: true,
    legalComments: 'none',
    banner: { js: `// Markdown Notebook sync client ${version}. MIT licence: https://github.com/carldavis352/MarkdownNotebook` },
    logLevel: 'warning',
  });
  const inputs = Object.keys(result.metafile.inputs);
  const foreign = inputs.filter((i) => i.includes('node_modules'));
  if (foreign.length) throw new Error(`the sync client must not bundle packages, but it takes in: ${foreign.join(', ')}`);
  return inputs;
}

/** A zip file (deflate) of these files, by the names they get inside it. */
export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  // 1 January 2026, 00:00: a fixed time, so the same files make the same zip.
  const time = 0;
  const date = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const packed = deflateRawSync(file.data, { level: 9 });
    const crc = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [command, tag] = process.argv.slice(2);
  const version = cleanVersion(tag || '0.0.0-development');
  const out = join(root, BUNDLE);
  await buildSyncClient(version, out);
  console.log(`Built ${BUNDLE}`);
  if (command === 'package') {
    const name = `markdown-notebook-sync-client-v${version}`;
    const files = [{ name: `${name}/sync-client.mjs`, data: readFileSync(out) }, ...ZIP_PARTS.map((p) => ({ name: `${name}/${p.slice(p.lastIndexOf('/') + 1)}`, data: readFileSync(join(root, p)) }))];
    const archive = join(root, 'release-assets', `${name}.zip`);
    mkdirSync(dirname(archive), { recursive: true });
    writeFileSync(archive, zip(files));
    console.log(`Built ${relative(root, archive)}`);
  }
}
