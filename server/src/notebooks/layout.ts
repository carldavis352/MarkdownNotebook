import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { registerArrival } from '../live/writeRegistry.js';
import { createNote } from '../notes/notes.js';
import { locate, NotebookError } from '../notes/paths.js';

/**
 * The recommended notebook layout: a suggestion, never a requirement.
 *
 *   Atlas/       knowledge: what you know, kept for good
 *   Calendar/    time: daily notes, and what was done when
 *   Efforts/     things to do: projects, tasks, plans
 *   AIOS/        for AI: instruction notes (a `me.md` telling your AI what it may and may not
 *                edit, daily-brief instructions), skills, and `templates/` (the note templates)
 *   private/     yours alone: AI tools never see it (see notes/private.ts)
 *
 * The app can offer it for a new notebook, and add whichever folders a notebook lacks. It never
 * moves, renames or replaces a file. What an AI may edit is set by the person, in their AI's own
 * instructions; the app adds no rules of its own beyond the private folder.
 */

export const LAYOUT_FOLDERS = ['Atlas', 'Calendar', 'Efforts', 'AIOS', 'private'] as const;
/** Where the layout keeps note templates. */
export const LAYOUT_TEMPLATES = 'AIOS/templates';
/** Where the layout keeps daily notes. */
export const LAYOUT_DAILY = 'Calendar';

/** The layout's starter templates: generic, so they suit anyone's notebook. */
const STARTER_TEMPLATES: Record<string, string> = {
  'Daily.md': ['---', 'date: {{date}}', '---', '', '# {{date}}', '', '## Plan', '', '- [ ] ', '', '## Done', '', '- ', '', '## Notes', '', ''].join('\n'),
  'Effort.md': ['---', 'status: active', 'started: {{date}}', '---', '', '# {{title}}', '', '## Why', '', '', '## Next steps', '', '- [ ] ', '', '## Log', '', '- {{date}}: started', ''].join('\n'),
};

/** The top-level folder named `name` in any letter case, as it is on disk; null when there is none. */
function existingTop(root: string, name: string): string | null {
  try {
    const found = readdirSync(root, { withFileTypes: true }).find((e) => e.isDirectory() && !e.isSymbolicLink() && e.name.toLowerCase() === name.toLowerCase());
    return found?.name ?? null;
  } catch {
    return null;
  }
}

/** Whether anything at all (a folder, a file, a link, a broken link) has this name at the top, in any case. */
function anyTop(root: string, name: string): boolean {
  try {
    return readdirSync(root).some((n) => n.toLowerCase() === name.toLowerCase());
  } catch {
    return true;
  }
}

/**
 * Where the starter templates would go: `AIOS/templates` in the AIOS folder that is there (in its
 * own letter case), or a new one. Null when something other than a real folder (a link, a junction,
 * a file) is called AIOS: the layout leaves it alone.
 */
function templatesPlace(root: string): string | null {
  const aios = existingTop(root, 'AIOS');
  if (!aios && anyTop(root, 'AIOS')) return null;
  return `${aios ?? 'AIOS'}/templates`;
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
  // Anything already called that (even a link, or a file) is left as it is.
  for (const folder of LAYOUT_FOLDERS) if (!anyTop(root, folder)) missing.push(`${folder}/`);
  const templates = templatesPlace(root);
  if (!templates) return missing;
  let full: string;
  try {
    full = locate(root, templates, 'folder');
  } catch {
    return missing; // reached through a link, or a name that can't be used: left alone
  }
  // A notebook that already has templates there keeps them, with no starters added between.
  if (isDir(full) && readdirSync(full).length > 0) return missing;
  for (const name of Object.keys(STARTER_TEMPLATES)) missing.push(`${templates}/${name}`);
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
    try {
      mkdirSync(full);
    } catch (err) {
      // Something appeared there meanwhile (or a broken link has the name): leave it alone.
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      // Never the full path on this computer in the answer.
      throw new NotebookError('BAD_REQUEST', `The folder "${folder}" could not be made (${(err as NodeJS.ErrnoException).code ?? 'error'}).`);
    }
    made.push(`${folder}/`);
  }
  const templates = templatesPlace(root);
  for (const [name, text] of Object.entries(STARTER_TEMPLATES)) {
    const path = `${templates}/${name}`;
    if (!templates || !want.includes(path)) continue;
    try {
      createNote(root, path, text, { makeFolders: true });
      made.push(path);
    } catch (err) {
      if (err instanceof NotebookError && (err.code === 'EXISTS' || err.code === 'BAD_PATH')) continue;
      if (err instanceof NotebookError) throw err;
      throw new NotebookError('BAD_REQUEST', `The starter template "${path}" could not be made (${(err as NodeJS.ErrnoException).code ?? 'error'}).`);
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
