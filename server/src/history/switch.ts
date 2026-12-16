import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../notes/atomicWrite.js';

/**
 * Whether THIS computer keeps a notebook's version history: `history-enabled.json` in the
 * notebook's state folder (outside the notes), which wins over `history` in the settings.
 *
 * The settings say whether the feature is wanted at all; this says whether this computer is the
 * one keeping it. When a notebook is open on two computers (a synced folder, a server and a
 * laptop), each would keep a history of its own: two partial histories that never meet, both full
 * of changes the other made. One should keep it, and the other be told to stop, from the app,
 * because the one to silence is usually the computer you are not sitting at.
 *
 * Turning it off keeps the history repository: nothing is deleted, and turning it on again carries
 * on where it stopped.
 */

export const HISTORY_CHOICE_FILE = 'history-enabled.json';

/** The choice made in the app, or null when none was (or the file can't be read: then the settings decide). */
export function readHistoryChoice(stateDir: string | null): boolean | null {
  if (!stateDir) return null;
  const file = join(stateDir, HISTORY_CHOICE_FILE);
  if (!existsSync(file)) return null;
  try {
    const text = readFileSync(file, 'utf8');
    const parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as { enabled?: unknown } | null;
    return typeof parsed?.enabled === 'boolean' ? parsed.enabled : null;
  } catch {
    return null;
  }
}

export function writeHistoryChoice(stateDir: string, enabled: boolean): void {
  mkdirSync(stateDir, { recursive: true });
  writeFileAtomic(join(stateDir, HISTORY_CHOICE_FILE), `${JSON.stringify({ enabled }, null, 2)}\n`);
}
