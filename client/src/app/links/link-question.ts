import { noteTitle } from '../tree/tree-model';

/**
 * The question asked before a rename or move that would change links in other notes. Without
 * Angular, so it can be tested on its own.
 *
 * A note whose links would change may be open with typing that waits for Save (Auto-save off). Its
 * links can only be changed in the file, so the question says so, and saying yes saves that typing
 * first (`save`); the links are then changed in what was typed. Saying no changes nothing.
 */
export interface LinkQuestion {
  title: string;
  message: string;
  confirm: string;
  /** Open notes with unsaved typing whose links would change: saved first, on yes. */
  save: string[];
}

export function linkQuestion(changes: readonly { path: string; links: number }[], folder: boolean, unsaved: readonly string[]): LinkQuestion {
  const links = changes.reduce((n, c) => n + c.links, 0);
  const notes = changes.length;
  const listed = changes
    .slice(0, 5)
    .map((c) => noteTitle(c.path))
    .join(', ');
  const save = unsaved.filter((p) => changes.some((c) => c.path === p));
  const names = save.map((p) => `“${noteTitle(p)}”`).join(', ');
  const one = save.length === 1;
  const saving = save.length ? ` ${names} ${one ? 'has' : 'have'} text that isn’t saved: ${one ? 'it is' : 'they are'} saved first, so ${one ? 'its' : 'their'} links can be changed too.` : '';
  return {
    title: `Update ${links} link${links === 1 ? '' : 's'} in ${notes} note${notes === 1 ? '' : 's'}?`,
    message: `${listed}${notes > 5 ? ` and ${notes - 5} more` : ''} ${notes === 1 ? 'links' : 'link'} to ${folder ? 'notes in it' : 'it'}. Their links are changed to match, so they keep working.${saving}`,
    confirm: save.length ? (folder ? 'Save, move and update links' : 'Save, rename and update links') : folder ? 'Move and update links' : 'Rename and update links',
    save,
  };
}
