/**
 * Unsaved text, kept in the browser (localStorage) until it is saved, so a reload, a crash or a
 * server that was briefly down never loses what was typed. Opening the note again puts the draft
 * back and asks what to do with it.
 *
 * Drafts are kept per notebook (by an id the server gives, never the folder's location) and path,
 * for 30 days at most. One draft is at most about 2 MB, and all of them together about 5 MB: the
 * oldest go first when there is no room.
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
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Characters (UTF-16, so about 2 MB). */
export const MAX_DRAFT = 1_000_000;
export const MAX_TOTAL = 2_500_000;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

function parse(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<Draft>;
    return typeof d.text === 'string' && typeof d.baseHash === 'string' ? { text: d.text, baseHash: d.baseHash, savedAt: Number(d.savedAt) || 0 } : null;
  } catch {
    return null;
  }
}

/** Every draft in the store, of every notebook: key, size and age. */
function all(storage: Storage): { key: string; size: number; savedAt: number }[] {
  const out = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const raw = storage.getItem(key) ?? '';
    out.push({ key, size: raw.length, savedAt: parse(raw)?.savedAt ?? 0 });
  }
  return out;
}

/** Drop drafts older than 30 days, of every notebook. */
export function pruneDrafts(storage: Storage = localStorage, now = Date.now()): void {
  try {
    for (const d of all(storage)) if (now - d.savedAt > MAX_AGE_MS) storage.removeItem(d.key);
  } catch {
    // no storage: nothing to prune
  }
}

/** The drafts of one notebook. Storage errors are ignored: a draft is only a safety net. */
export function localDrafts(notebookId: string, storage: Storage = localStorage, now = () => Date.now()): DraftStore {
  const key = (path: string) => `${PREFIX}${notebookId}:${path}`;
  const store: DraftStore = {
    get(path) {
      try {
        const draft = parse(storage.getItem(key(path)));
        if (draft && now() - draft.savedAt > MAX_AGE_MS) {
          store.clear(path);
          return null;
        }
        return draft;
      } catch {
        return null;
      }
    },
    set(path, draft) {
      try {
        const k = key(path);
        if (draft.text.length > MAX_DRAFT) {
          storage.removeItem(k);
          return;
        }
        const raw = JSON.stringify(draft);
        // Make room: the oldest drafts go first.
        const others = all(storage).filter((d) => d.key !== k).sort((a, b) => a.savedAt - b.savedAt);
        let total = others.reduce((n, d) => n + d.size, 0) + raw.length;
        for (const d of others) {
          if (total <= MAX_TOTAL) break;
          storage.removeItem(d.key);
          total -= d.size;
        }
        storage.setItem(k, raw);
      } catch {
        // No room: saving still works.
      }
    },
    clear(path) {
      try {
        storage.removeItem(key(path));
      } catch {
        // ignore
      }
    },
  };
  return store;
}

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
