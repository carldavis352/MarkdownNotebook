import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { registerArrival } from '../live/writeRegistry.js';
import { createNote } from '../notes/notes.js';
import { locate, nameProblem, NotebookError } from '../notes/paths.js';
import { isPrivate } from '../notes/private.js';

/**
 * The recommended notebook layout, and the rules for what AI apps may reach in a notebook.
 *
 *   Atlas/       knowledge: what you know, kept for good
 *   Calendar/    time: daily notes, and what was done when
 *   Efforts/     things to do: projects, tasks, plans
 *   AIOS/        for AI: instructions, skills, and `templates/` (the note templates)
 *   private/     yours alone: AI apps never reach it
 *
 * Nothing here needs the layout: it is a suggestion the app can make for a new notebook, and a
 * command that adds whichever folders are missing. It never moves, renames or replaces a file.
 *
 * **AI access** (`ai` in a notebook's settings, notebooks.json) says which folders the MCP server
 * may read and which it may also change:
 *
 *   "ai": { "read": ["Atlas", "Calendar", "Efforts", "AIOS"], "write": ["AIOS"] }
 *
 * A folder in `write` can be read too. Notes at the top of the notebook can be read, never changed.
 * Everything else is neither listed, read nor searched. `private/` is never reachable, whatever the
 * lists say. A notebook without `ai` keeps the MCP server's own rules (mcp/vault.ts) and nothing
 * more. The rules are matched in mcp/vault.ts, by whole folder names.
 */

export const LAYOUT_FOLDERS = ['Atlas', 'Calendar', 'Efforts', 'AIOS', 'private'] as const;
/** Where the layout keeps note templates. */
export const LAYOUT_TEMPLATES = 'AIOS/templates';
/** Where the layout keeps daily notes. */
export const LAYOUT_DAILY = 'Calendar';

export interface AiRules {
  /** Folders AI apps may read. */
  read: string[];
  /** Folders AI apps may read and change. */
  write: string[];
}

/** The rules the layout comes with: read Atlas, Calendar, Efforts and AIOS; change only AIOS. */
export const RECOMMENDED_AI: Readonly<AiRules> = Object.freeze({ read: ['Atlas', 'Calendar', 'Efforts', 'AIOS'], write: ['AIOS'] });

/** The most folders in one list. */
export const MAX_AI_FOLDERS = 50;

/** The layout's starter templates: generic, so they suit anyone's notebook. */
const STARTER_TEMPLATES: Record<string, string> = {
  'Daily.md': ['---', 'date: {{date}}', '---', '', '# {{date}}', '', '## Plan', '', '- [ ] ', '', '## Done', '', '- ', '', '## Notes', '', ''].join('\n'),
  'Effort.md': ['---', 'status: active', 'started: {{date}}', '---', '', '# {{title}}', '', '## Why', '', '', '## Next steps', '', '- [ ] ', '', '## Log', '', '- {{date}}: started', ''].join('\n'),
};

/** A folder list as written: each a folder inside the notebook, `/` between names, no slashes at the ends. */
function folderList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new NotebookError('BAD_REQUEST', `AI access: "${label}" must be a list of folders.`);
  if (value.length > MAX_AI_FOLDERS) throw new NotebookError('BAD_REQUEST', `AI access: at most ${MAX_AI_FOLDERS} folders in "${label}".`);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new NotebookError('BAD_REQUEST', `AI access: each folder in "${label}" must be text.`);
    let start = 0;
    let end = item.length;
    while (start < end && (item[start] === '/' || item[start] === ' ')) start++;
    while (end > start && (item[end - 1] === '/' || item[end - 1] === ' ')) end--;
    const folder = item.slice(start, end);
    if (!folder) continue;
    if (folder.length > 200 || folder.includes('\\')) throw new NotebookError('BAD_REQUEST', `AI access: "${folder}" must be a folder inside the notebook, with / between folders.`);
    for (const name of folder.split('/')) {
      const problem = nameProblem(name);
      if (problem) throw new NotebookError('BAD_REQUEST', `AI access: "${folder}" can't be used: ${problem}.`);
    }
    if (isPrivate(folder)) throw new NotebookError('BAD_REQUEST', `AI access: "${folder}" is the private folder, which AI apps can never reach.`);
    if (!out.some((f) => f.toLowerCase() === folder.toLowerCase())) out.push(folder);
  }
  return out;
}

/** `{ read, write }` checked. Throws a NotebookError saying what is wrong. */
export function checkAiRules(value: unknown): AiRules {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NotebookError('BAD_REQUEST', 'AI access must be { "read": [folders], "write": [folders] }, or null for no limits of its own.');
  }
  const o = value as Record<string, unknown>;
  for (const key of Object.keys(o)) if (key !== 'read' && key !== 'write') throw new NotebookError('BAD_REQUEST', `AI access has no setting "${key}".`);
  return { read: folderList(o['read'] ?? [], 'read'), write: folderList(o['write'] ?? [], 'write') };
}

/** The top-level folder named `name` in any letter case, as it is on disk; null when there is none. */
function existingTop(root: string, name: string): string | null {
  try {
    const found = readdirSync(root, { withFileTypes: true }).find((e) => e.isDirectory() && !e.isSymbolicLink() && e.name.toLowerCase() === name.toLowerCase());
    return found?.name ?? null;
  } catch {
    return null;
  }
}

const isDir = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;

/** Whether a notebook folder has nothing in it but tool folders (`.git`, `.layout`). */
export function isEmptyNotebook(root: string): boolean {
  try {
    return readdirSync(root).every((name) => name.startsWith('.'));
  } catch {
    return false;
  }
}

/** What the layout would add to a notebook: folders and templates, from the top. Empty when it has them all. */
export function missingFromLayout(root: string): string[] {
  const missing: string[] = [];
  for (const folder of LAYOUT_FOLDERS) if (!existingTop(root, folder)) missing.push(`${folder}/`);
  const aios = existingTop(root, 'AIOS') ?? 'AIOS';
  const templates = `${aios}/templates`;
  for (const name of Object.keys(STARTER_TEMPLATES)) {
    // A notebook that already has templates there keeps them, with no starters added between.
    if (isDir(locate(root, templates, 'folder')) && readdirSync(locate(root, templates, 'folder')).length > 0) break;
    missing.push(`${templates}/${name}`);
  }
  return missing;
}

/**
 * Add whatever of the layout a notebook lacks: the five folders, and the starter templates when
 * `AIOS/templates` is missing or empty. A folder already there in another letter case (`atlas`) is
 * used as it is. Nothing that exists is changed. Returns what was made, from the top.
 */
export function applyLayout(root: string): string[] {
  const made: string[] = [];
  const want = missingFromLayout(root);
  for (const folder of LAYOUT_FOLDERS) {
    if (!want.includes(`${folder}/`)) continue;
    const full = locate(root, folder, 'folder');
    if (existsSync(full)) continue;
    registerArrival(full);
    mkdirSync(full);
    made.push(`${folder}/`);
  }
  const aios = existingTop(root, 'AIOS') ?? 'AIOS';
  const templates = `${aios}/templates`;
  for (const [name, text] of Object.entries(STARTER_TEMPLATES)) {
    const path = `${templates}/${name}`;
    if (!want.includes(path)) continue;
    try {
      createNote(root, path, text, { makeFolders: true });
      made.push(path);
    } catch (err) {
      if (!(err instanceof NotebookError && err.code === 'EXISTS')) throw err;
    }
  }
  return made;
}

/**
 * The templates folder a notebook uses when no setting chooses one: `AIOS/templates` when the
 * notebook has it and has no `Templates` folder, else the configured one. `explicit`: a setting
 * chose it, so it stays.
 */
export function defaultTemplatesFolder(root: string | null, configured: string, explicit: boolean): string {
  if (explicit || !root) return configured;
  try {
    if (isDir(locate(root, configured, 'folder'))) return configured;
    const aios = existingTop(root, 'AIOS');
    if (aios && isDir(locate(root, `${aios}/templates`, 'folder'))) return `${aios}/templates`;
  } catch {
    // A folder that can't be used is no default.
  }
  return configured;
}
