import { statSync } from 'node:fs';
import { allNoteLinks, markdownNote, type NoteLinks } from './backlinks.js';
import { moveFolder } from './folders.js';
import { bodyOf } from './frontmatter.js';
import { decoded, folderOf, indexNotes, joinPath, resolveWikilink, type NoteIndex, type MarkdownLink } from './links.js';
import { hashOf, moveNote, readNote, saveNote } from './notes.js';
import { locate, NotebookError } from './paths.js';

/**
 * Keeping links right when notes are renamed or moved. Before the move, every note is read for
 * links that lead to a note being moved, and its new text is worked out:
 *
 *   - `[[Tomato soup]]` becomes `[[Soup]]` when the note is renamed. A link that still finds the
 *     note after the move (a name, when the note only changed folder) is left as it is; one that
 *     wouldn't, or would find another note of the same name, is written as the note's path.
 *     Anything after the name (`#heading`, `|words to show`) stays as written.
 *   - `[Soup](../Recipes/Tomato%20soup.md)` gets the new relative path, written the same way.
 *   - A moved note's own relative Markdown links are changed so that they still lead where they did:
 *     to notes, and to pictures and other files (`![](../attachments/seed-tray.png)`).
 *   - A new name a wikilink can't hold (with `[`, `]`, `#`, `|` or `^`) makes the wikilink a Markdown
 *     link instead: `[[Soup]]` → `[Soup [old]](Soup%20%5Bold%5D.md)`.
 *   - In the frontmatter, wikilinks are changed only to names that keep the YAML valid, and Markdown
 *     links are left alone. Links in code are never changed.
 *
 * Then the move is made, and each changed note is saved the way the editor saves (refused if the
 * note changed since it was read). If any save fails, the notes already saved get their old text
 * back and the move is undone, so either everything changes or nothing does.
 */

export interface LinkChange {
  /** The note's path before the move. */
  path: string;
  /** Its path after the move (the same unless it is one of the notes moved). */
  newPath: string;
  /** How many links in it change. */
  links: number;
  before: string;
  after: string;
}

/** A relative link from a note to a note, each part encoded: `../Recipes/Tomato%20soup.md`. */
export function relativeHref(from: string, to: string, angle: boolean): string {
  const base = from ? from.split('/') : [];
  const target = to.split('/');
  let same = 0;
  while (same < base.length && same < target.length - 1 && base[same] === target[same]) same++;
  const parts = [...base.slice(same).map(() => '..'), ...target.slice(same)];
  return parts.map((p) => (p === '..' || angle ? p : encodeURIComponent(p).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))).join('/');
}

/**
 * What a wikilink should say to find `path` in the notebook as it will be: its name when that is
 * enough (and the link was written as a name), otherwise its path.
 */
function wikiTarget(after: NoteIndex, path: string, asPath: boolean): string {
  const name = path.slice(path.lastIndexOf('/') + 1, -3);
  return !asPath && resolveWikilink(after, name) === path ? name : path.slice(0, -3);
}

/** Where a file that is not a note will be after the move, or null if there is no such file. */
type FileAfter = (path: string) => string | null;

/**
 * A moved note's relative link to a file that is not a note (a picture, a PDF), changed to lead to
 * the same file from the note's new folder; null to leave it as it is. A link that finds no file
 * from the note's folder (written from the top of the notebook, or to nothing) is left alone.
 */
function movedFileHref(m: MarkdownLink, from: string, to: string, fileAfter: FileAfter): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(m.href) || m.href.startsWith('#') || m.href.startsWith('/')) return null;
  const cut = m.href.search(/[?#]/);
  const file = joinPath(folderOf(from), decoded(cut < 0 ? m.href : m.href.slice(0, cut)));
  const target = file === null ? null : fileAfter(file);
  if (target === null) return null;
  const href = relativeHref(folderOf(to), target, m.angle) + (cut < 0 ? '' : m.href.slice(cut));
  return href === m.href ? null : href;
}

/** The text of a note with its links to moved notes changed, and how many changed. */
function rewrite(note: NoteLinks, moves: ReadonlyMap<string, string>, before: NoteIndex, after: NoteIndex, fileAfter: FileAfter): { text: string; links: number } {
  const edits: { from: number; to: number; text: string }[] = [];
  const newPath = moves.get(note.path) ?? note.path;
  const head = note.text.length - bodyOf(note.text).length;
  for (const w of note.wiki) {
    const old = resolveWikilink(before, w.target);
    const target = old === null ? null : moves.get(old);
    if (!target || resolveWikilink(after, w.target) === target) continue;
    const written = wikiTarget(after, target, w.target.includes('/'));
    if (w.from < head) {
      // In the frontmatter (`related: "[[Soup]]"`): only a name that can't upset YAML or the link.
      if (!/[[\]#|^'"\\]/.test(written)) edits.push({ from: w.targetFrom, to: w.targetTo, text: written });
    } else if (/[[\]#|^]/.test(written)) {
      // A name a wikilink can't hold (`Soup [old]`, `Soup #2`): a Markdown link to the note instead.
      const name = target.slice(target.lastIndexOf('/') + 1, -3);
      const label = (w.label || name).replace(/[[\]\\]/g, '\\$&');
      const anchor = w.heading ? `#${encodeURIComponent(w.heading)}` : '';
      edits.push({ from: w.embed ? w.from - 1 : w.from, to: w.to, text: `[${label}](${relativeHref(folderOf(newPath), target, false)}${anchor})` });
    } else {
      edits.push({ from: w.targetFrom, to: w.targetTo, text: written });
    }
  }
  for (const m of note.markdown) {
    // Markdown links in the frontmatter are left alone: there they are YAML text, not links.
    if (m.from < head) continue;
    const found = markdownNote(before, m.href, note.path);
    if (!found) {
      const href = newPath === note.path ? null : movedFileHref(m, note.path, newPath, fileAfter);
      if (href !== null) edits.push({ from: m.from, to: m.to, text: href });
      continue;
    }
    const target = moves.get(found.path) ?? found.path;
    if (target === found.path && newPath === note.path) continue;
    const top = m.href.startsWith('/');
    // Written from the top of the notebook (`/x.md`, or Obsidian's `x.md` that is not beside the
    // note): kept that way. Otherwise relative to the note's (new) folder.
    let href = found.fromTop ? relativeHref('', target, m.angle) : relativeHref(folderOf(newPath), target, m.angle);
    if (top) href = `/${href}`;
    const hash = m.href.indexOf('#');
    if (hash >= 0) href += m.href.slice(hash);
    if (href !== m.href) edits.push({ from: m.from, to: m.to, text: href });
  }
  if (!edits.length) return { text: note.text, links: 0 };
  let text = note.text;
  for (const e of edits.sort((a, b) => b.from - a.from)) text = text.slice(0, e.from) + e.text + text.slice(e.to);
  return { text, links: edits.length };
}

/**
 * The notes whose links a move would change, and how. Reads only; changes nothing. `folder`: the
 * folder being moved, if it is one, so that links to the files in it follow them.
 */
export function planLinkChanges(root: string, hidden: string[], moves: ReadonlyMap<string, string>, folder?: { from: string; to: string }): LinkChange[] {
  const notes = allNoteLinks(root, hidden);
  const fileAfter: FileAfter = (path) => {
    try {
      if (!statSync(locate(root, path, 'file')).isFile()) return null;
    } catch {
      return null; // not a file, or not a path in the notebook
    }
    return folder && path.startsWith(`${folder.from}/`) ? folder.to + path.slice(folder.from.length) : path;
  };
  const paths = notes.map((n) => n.path);
  const before = indexNotes(paths);
  const after = indexNotes(paths.map((p) => moves.get(p) ?? p));
  const out: LinkChange[] = [];
  for (const note of notes) {
    const { text, links } = rewrite(note, moves, before, after, fileAfter);
    if (links) out.push({ path: note.path, newPath: moves.get(note.path) ?? note.path, links, before: note.text, after: text });
  }
  return out;
}

/** The moves that moving a folder makes: every note in it, by its path before and after. */
export function folderMoves(root: string, hidden: string[], from: string, to: string): Map<string, string> {
  const moves = new Map<string, string>();
  for (const { path } of allNoteLinks(root, hidden)) {
    if (path.startsWith(`${from}/`)) moves.set(path, to + path.slice(from.length));
  }
  return moves;
}

type Save = typeof saveNote;

/** Save the planned changes after `move`; undo all of it if any save fails. Returns the changed notes. */
function applyAfter(root: string, changes: LinkChange[], move: () => void, undo: () => void, save: Save): string[] {
  // Refused before anything is moved if a note changed since it was planned.
  for (const c of changes) {
    if (readNote(root, c.path).hash !== hashOf(c.before)) throw new NotebookError('CONFLICT', `"${c.path}" changed while its links were being updated. Nothing was moved; try again.`);
  }
  move();
  const done: LinkChange[] = [];
  try {
    for (const c of changes) {
      save(root, c.newPath, c.after, hashOf(c.before));
      done.push(c);
    }
  } catch (err) {
    for (const c of done.reverse()) {
      try {
        saveNote(root, c.newPath, c.before, hashOf(c.after));
      } catch {
        // Changed again since: left as it is now, which is someone's newer text.
      }
    }
    undo();
    throw err instanceof NotebookError && err.code === 'CONFLICT'
      ? new NotebookError('CONFLICT', `A note changed while links were being updated, so nothing was moved. Try again.`)
      : err;
  }
  return changes.map((c) => c.newPath);
}

/** Rename or move a note, and update the links to it (and its own relative links). */
export function moveNoteKeepingLinks(root: string, hidden: string[], from: string, to: string, save: Save = saveNote): { updated: string[] } {
  if (from === to) return { updated: [] };
  const changes = planLinkChanges(root, hidden, new Map([[from, to]]));
  return {
    updated: applyAfter(
      root,
      changes,
      () => moveNote(root, from, to),
      () => moveNote(root, to, from),
      save,
    ),
  };
}

/** Rename or move a folder, and update the links to the notes in it. */
export function moveFolderKeepingLinks(root: string, hidden: string[], from: string, to: string, save: Save = saveNote): { updated: string[] } {
  if (from === to) return { updated: [] };
  const changes = planLinkChanges(root, hidden, folderMoves(root, hidden, from, to), { from, to });
  return {
    updated: applyAfter(
      root,
      changes,
      () => moveFolder(root, from, to),
      () => moveFolder(root, to, from),
      save,
    ),
  };
}
