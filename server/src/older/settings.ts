import { isAbsolute, resolve } from 'node:path';
import { nameProblem } from '../notes/paths.js';

/**
 * Settings written for the older app Markdown Notebook replaces, read as aliases of today's.
 *
 * That app's `config.json` had its Google Drive settings at the top level, and some other
 * defaults. A config.json from it still works here: each old key is read as the key it became,
 * unless the new key is set too (the new one wins). Nothing is written back to the file.
 *
 *   driveFolder           drive.enabled: true, drive.folderName (its last name), drive.scope: "full"
 *                         (that app asked Google for the whole Drive). Setting it turned sync on, so
 *                         it does here too; one that can't be used turns nothing on, with a warning.
 *   driveTokenPath        drive.tokenPath
 *   driveIntervalSeconds  drive.intervalSeconds (at least 15 here)
 *   driveExclude          drive.exclude
 *   driveStatePath        where that app kept what the last Drive sync agreed on: brought in once
 *                         (see older/state.ts)
 *
 * And defaults that changed: that app put daily notes in `Calendar`, so a config.json with any
 * of its keys gets `dailyFolder: "Calendar"` unless it says otherwise. It read templates from a
 * `templates` folder inside a top-level folder: a notebook that has one such folder (and no
 * `Templates`) keeps using it unless `templatesFolder` says otherwise (see older/state.ts, which
 * looks at the notebook folder).
 *
 * What was read is said once at start (server.ts), naming the keys, never their values.
 */

export interface OlderSettings {
  /** The old keys that were read (or ignored because the new key is set), for the start-up notice. */
  used: string[];
  /** Old values that could not be used, each said at start. */
  warnings: string[];
  /** `driveStatePath`, absolute, to bring the last sync's records in from. */
  driveStatePath: string | null;
  /** `driveFolder` named a folder inside another one: only usable with that folder's id (from the old records). */
  driveFolderNested: boolean;
  /** Whether config.json sets `dailyFolder` itself (else an older install's `Calendar` may apply). */
  dailyFolderSet: boolean;
  /** Whether config.json sets `templatesFolder` itself (else an older install's folder may apply). */
  templatesFolderSet: boolean;
}

/** Old top-level key → key in today's `drive` block. */
const DRIVE_KEYS: Record<string, string> = {
  driveTokenPath: 'tokenPath',
  driveIntervalSeconds: 'intervalSeconds',
  driveExclude: 'exclude',
};

/** The older app's folder for daily notes, when it wasn't told another. */
export const OLDER_DAILY_FOLDER = 'Calendar';

/**
 * Today's settings object for `raw`, with old keys read into the new ones. `raw` itself is not
 * changed. `baseDir` is the settings file's folder (relative paths are from there).
 */
export function readOlderSettings(raw: Record<string, unknown>, baseDir: string): { raw: Record<string, unknown>; older: OlderSettings } {
  const older: OlderSettings = { used: [], warnings: [], driveStatePath: null, driveFolderNested: false, dailyFolderSet: raw['dailyFolder'] !== undefined, templatesFolderSet: raw['templatesFolder'] !== undefined };
  const has = (key: string) => Object.hasOwn(raw, key) && raw[key] !== undefined && raw[key] !== null;
  const oldKeys = [...Object.keys(DRIVE_KEYS), 'driveFolder', 'driveStatePath'].filter(has);
  if (oldKeys.length === 0) return { raw, older };

  const out: Record<string, unknown> = { ...raw };
  const given = raw['drive'];
  // A `drive` block that isn't an object is config.ts's to refuse; nothing is merged into it.
  if (given !== undefined && (typeof given !== 'object' || given === null || Array.isArray(given))) return { raw, older };
  const drive: Record<string, unknown> = { ...((given ?? {}) as Record<string, unknown>) };
  const newer = (key: string) => drive[key] !== undefined;

  for (const [old, key] of Object.entries(DRIVE_KEYS)) {
    if (!has(old)) continue;
    older.used.push(newer(key) ? `${old} (ignored: drive.${key} is set)` : old);
    if (newer(key)) continue;
    let value = raw[old];
    if (key === 'intervalSeconds' && typeof value === 'number' && value < 15) {
      older.warnings.push(`"driveIntervalSeconds" is below 15 seconds; Google Drive sync runs every 15 seconds at most often.`);
      value = 15;
    }
    drive[key] = value;
  }

  if (has('driveStatePath')) {
    older.used.push('driveStatePath');
    const p = raw['driveStatePath'];
    if (typeof p === 'string' && p.trim()) older.driveStatePath = isAbsolute(p.trim()) ? resolve(p.trim()) : resolve(baseDir, p.trim());
  }

  if (has('driveFolder')) {
    const folder = raw['driveFolder'];
    if (newer('enabled')) older.used.push('driveFolder (ignored: drive.enabled is set)');
    else {
      older.used.push('driveFolder');
      const path = typeof folder === 'string' ? folder.split('/').map((n) => n.trim()).filter(Boolean) : null;
      const name = path?.[path.length - 1];
      if (!path || !name) {
        older.warnings.push(
          '"driveFolder" names My Drive itself (or is not text). Markdown Notebook syncs with one folder, so Google Drive sync stays off: turn it on with "drive.enabled", then choose the folder in the Google Drive panel.',
        );
      } else if (nameProblem(name)) {
        older.warnings.push(`"driveFolder" ends in a name that can't be a folder name here, so Google Drive sync stays off: choose the folder in the Google Drive panel.`);
      } else {
        drive['enabled'] = true;
        if (!newer('folderName')) drive['folderName'] = name;
        if (!newer('scope')) drive['scope'] = 'full';
        older.driveFolderNested = path.length > 1;
      }
    }
  }

  out['drive'] = drive;
  if (!older.dailyFolderSet) {
    out['dailyFolder'] = OLDER_DAILY_FOLDER;
    older.used.push(`(daily notes in "${OLDER_DAILY_FOLDER}", as the older app kept them)`);
  }
  return { raw: out, older };
}

/**
 * The one start-up line about an older install: the keys read (never their values) and what was
 * brought in (see older/state.ts). Null when there was nothing.
 */
export function olderNotice(older: OlderSettings | undefined, brought: readonly string[] = []): string | null {
  const used = older?.used ?? [];
  if (used.length === 0 && brought.length === 0) return null;
  const parts = [
    ...(used.length > 0 ? [`settings from an older install were read: ${used.join(', ')} (they keep working; today's names are in config.example.json)`] : []),
    ...(brought.length > 0 ? [`brought in from an older install: ${brought.join(', ')}`] : []),
  ];
  return parts.join('; ');
}
