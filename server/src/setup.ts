import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRawConfig, userConfigPath } from './config.js';

/**
 * Used by the Windows installer once the files are in place:
 *
 *   node setup.js --notes-root "D:\Notes"
 *
 * Makes the notes folder if needed, and writes the settings file (`userConfigPath`, or
 * `MARKDOWN_NOTEBOOK_CONFIG`) with it. The version history is kept beside the settings, outside
 * the notes folder, so a sync client never touches git's files. Other settings are kept.
 */
export function setNotesRoot(notesRoot: string, settingsFile: string): Record<string, unknown> {
  if (!isAbsolute(notesRoot)) throw new Error('The notes folder must be a full path');
  const folder = resolve(notesRoot);
  mkdirSync(folder, { recursive: true });
  const raw = readRawConfig(settingsFile);
  const config: Record<string, unknown> = { ...raw, notesRoot: folder };
  config.historyGitDir ??= join(dirname(settingsFile), 'history.git');
  mkdirSync(dirname(settingsFile), { recursive: true });
  const temp = `${settingsFile}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(temp, settingsFile);
  return config;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const at = process.argv.indexOf('--notes-root');
  const notesRoot = at > 0 ? process.argv[at + 1] : undefined;
  if (!notesRoot) {
    console.error('usage: node setup.js --notes-root <folder>');
    process.exitCode = 2;
  } else {
    const file = process.env.MARKDOWN_NOTEBOOK_CONFIG ? resolve(process.env.MARKDOWN_NOTEBOOK_CONFIG) : userConfigPath();
    try {
      setNotesRoot(notesRoot, file);
      console.log(`Notes folder set in ${file}`);
    } catch (e) {
      console.error(`setup: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  }
}
