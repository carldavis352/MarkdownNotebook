/** What GET /api/health answers (see server/src/app.ts). */
export interface Health {
  ok: boolean;
  app: string;
  version: string;
  configured: boolean;
  notes: 'ready' | 'not-set' | 'missing';
  notebook: string | null;
  /** Version history: working, off, or why not. */
  history?: { state: 'off' | 'starting' | 'ready' | 'unavailable' | 'error'; message: string | null; warning?: string | null };
}

export interface Status {
  tone: 'ok' | 'warn';
  title: string;
  detail: string;
}

/** What the start page says about the notes folder. */
export function describe(health: Health | null, error: string | null = null): Status {
  if (error || !health) {
    return { tone: 'warn', title: 'The server does not answer', detail: error ?? 'Start Markdown Notebook, then reload this page.' };
  }
  switch (health.notes) {
    case 'ready':
      return { tone: 'ok', title: `Notebook: ${health.notebook}`, detail: 'Your notes folder is ready.' };
    case 'missing':
      return {
        tone: 'warn',
        title: `Notebook: ${health.notebook} cannot be found`,
        detail: 'The notes folder is not there. If it is on a cloud or removable drive, check that the drive is connected; the app picks it up when it appears.',
      };
    default:
      return { tone: 'warn', title: 'No notes folder yet', detail: 'Set "notesRoot" in config.json to the folder your notes are in, then restart Markdown Notebook.' };
  }
}

/** "0.0.0-development" is a build from source, not a release. */
export const versionLabel = (version: string): string => (version.endsWith('-development') ? 'development build' : `version ${version}`);
