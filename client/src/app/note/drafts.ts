/**
 * Unsaved text, kept in the browser (localStorage) by note path until it is saved, so a reload, a
 * crash or a server that was briefly down never loses what was typed. Opening the note again puts
 * the draft back: as the note's text if the file hasn't changed since, or as a conflict to resolve
 * if it has.
 */

export interface Draft {
  text: string;
  /** The hash of the file's text the draft was typed over. */
  baseHash: string;
  savedAt: number;
}

export interface DraftStore {
  get(path: string): Draft | null;
  set(path: string, draft: Draft): void;
  clear(path: string): void;
}

const PREFIX = 'markdown-notebook.draft:';

/** Drafts in localStorage. Quota errors (a huge note, a full store) are ignored: saving still works. */
export const localDrafts: DraftStore = {
  get(path) {
    try {
      const raw = localStorage.getItem(PREFIX + path);
      if (!raw) return null;
      const d = JSON.parse(raw) as Partial<Draft>;
      return typeof d.text === 'string' && typeof d.baseHash === 'string' ? { text: d.text, baseHash: d.baseHash, savedAt: Number(d.savedAt) || 0 } : null;
    } catch {
      return null;
    }
  },
  set(path, draft) {
    try {
      localStorage.setItem(PREFIX + path, JSON.stringify(draft));
    } catch {
      // No room: the draft is only a safety net.
    }
  },
  clear(path) {
    try {
      localStorage.removeItem(PREFIX + path);
    } catch {
      // ignore
    }
  },
};

/** Drafts kept in memory, for tests. */
export function memoryDrafts(): DraftStore & { all: Map<string, Draft> } {
  const all = new Map<string, Draft>();
  return {
    all,
    get: (path) => all.get(path) ?? null,
    set: (path, draft) => void all.set(path, draft),
    clear: (path) => void all.delete(path),
  };
}
