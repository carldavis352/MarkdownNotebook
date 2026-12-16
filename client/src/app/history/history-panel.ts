import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import type { DeletedNote, HistoryStatus, Version } from '../api/notebook-api';
import { NotebookService } from '../notebook.service';
import { DialogService } from '../shared/dialog';
import { noteTitle } from '../tree/tree-model';
import { describeVersion, diffLines, type DiffLine } from './diff-lines';

/**
 * Version history, beside the note: the open note's saved versions, what changed in each, and a
 * button to bring one back; and the notes that were deleted, to restore. Restoring a version is an
 * ordinary save of its text, so it is refused, as any save is, if the note changed meanwhile.
 */
@Component({
  selector: 'app-history-panel',
  templateUrl: './history-panel.html',
  styleUrl: './history-panel.css',
})
export class HistoryPanelComponent {
  readonly notebook = inject(NotebookService);
  private readonly dialog = inject(DialogService);

  readonly tab = signal<'note' | 'deleted'>('note');
  readonly status = signal<HistoryStatus | null>(null);
  readonly versions = signal<Version[]>([]);
  readonly deleted = signal<DeletedNote[]>([]);
  /** Where the next page of deleted notes starts, if there is one. */
  readonly deletedNext = signal<string | null>(null);
  readonly selected = signal<Version | null>(null);
  readonly diff = signal<DiffLine[]>([]);
  readonly cut = signal(false);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly busy = signal(false);

  /** The open note; null when nothing, or a file that isn't a note (a picture), is open. */
  readonly path = computed(() => {
    const open = this.notebook.openPath();
    return open && /\.md$/i.test(open) ? open : null;
  });
  readonly title = computed(() => noteTitle(this.path() ?? ''));
  /** This computer's own history is running (it can save versions). */
  readonly own = computed(() => this.status()?.state === 'ready' || this.status()?.state === 'error');
  /** Versions can be read: this computer's own history, or the one another computer shares. */
  readonly working = computed(() => this.own() || this.status()?.shared?.available === true);
  /** Versions come from another computer's shared history (read-only here). */
  readonly fromShared = computed(() => !this.own() && this.status()?.shared?.available === true);

  constructor() {
    // Reload whenever the open note or the tab changes, or the notebook changed elsewhere.
    effect(() => {
      const path = this.path();
      const tab = this.tab();
      untracked(() => void this.load(tab, path));
    });
  }

  async load(tab = this.tab(), path = this.path()): Promise<void> {
    this.error.set('');
    this.selected.set(null);
    this.diff.set([]);
    try {
      this.status.set(await this.notebook.api.historyStatus());
      // The shared history is being read for the first time, in the background: look again shortly.
      if (this.status()?.shared?.reading && !this.status()?.shared?.available) setTimeout(() => void this.load(), 1500);
      if (!this.working()) return;
      this.loading.set(true);
      if (tab === 'deleted') {
        const page = await this.notebook.api.deletedNotes();
        this.deleted.set(page.notes);
        this.deletedNext.set(page.next);
      }
      else if (path) {
        const { versions } = await this.notebook.api.versions(path);
        this.versions.set(versions);
        if (versions[0]) await this.select(versions[0]);
      } else this.versions.set([]);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.loading.set(false);
    }
  }

  /** The next page of deleted notes. */
  async moreDeleted(): Promise<void> {
    const before = this.deletedNext();
    if (!before) return;
    try {
      const page = await this.notebook.api.deletedNotes(before);
      const seen = new Set(this.deleted().map((d) => d.path));
      this.deleted.update((list) => [...list, ...page.notes.filter((n) => !seen.has(n.path))]);
      this.deletedNext.set(page.next);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    }
  }

  async select(version: Version): Promise<void> {
    this.selected.set(version);
    this.diff.set([]);
    this.cut.set(false);
    if (version.status === 'D') return; // nothing to show: the note was deleted here
    const list = this.versions();
    const before = list[list.indexOf(version) + 1] ?? null;
    try {
      const { diff, cut } = await this.notebook.api.diff(version, before && { id: before.id, path: before.path });
      if (this.selected() !== version) return;
      this.diff.set(diffLines(diff));
      this.cut.set(cut);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    }
  }

  describe(v: Version): string {
    return describeVersion(v.status, v.path, this.path() ?? '');
  }

  when(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  /** Save a version of everything as it is now. */
  async saveNow(): Promise<void> {
    this.busy.set(true);
    try {
      await this.notebook.flushOpen(true);
      const { saved } = await this.notebook.api.saveVersion();
      this.notebook.notice.set({ text: saved ? 'Saved a version.' : 'Nothing has changed since the last version.', tone: 'info' });
      await this.load();
    } catch (err) {
      this.notebook.fail(err);
    } finally {
      this.busy.set(false);
    }
  }

  /** Make the selected version the note's text (the current text stays in the history). */
  async restore(version: Version): Promise<void> {
    const ok = await this.dialog.confirm({
      title: 'Restore this version?',
      message: this.own()
        ? `The note's text becomes the version from ${this.when(version.date)}. What it says now is saved as a version first, so you can come back to it.`
        : `The note's text becomes the version from ${this.when(version.date)}. The computer that keeps the history saves what it says now once the change reaches it.`,
      confirm: 'Restore',
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.notebook.flushOpen(true);
      // What the note says now is kept as a version first, where this computer keeps the history.
      if (this.own()) await this.notebook.api.saveVersion();
      const { content } = await this.notebook.api.version(version.id, version.path);
      this.notebook.restoreOpen(content);
      this.notebook.notice.set({ text: `Restored the version from ${this.when(version.date)}.`, tone: 'info' });
    } catch (err) {
      this.notebook.fail(err);
    } finally {
      this.busy.set(false);
    }
  }

  /** Bring in the versions an older install kept in the notebook's .git folder (only read from). */
  async importOlder(): Promise<void> {
    this.busy.set(true);
    try {
      const { versions } = await this.notebook.api.importOlderHistory();
      this.notebook.notice.set({
        text: versions ? `Brought in ${versions} older version${versions === 1 ? '' : 's'}. They are listed with each note's versions.` : 'The older versions are in the history already.',
        tone: 'info',
      });
      await this.load();
    } catch (err) {
      this.notebook.fail(err);
    } finally {
      this.busy.set(false);
    }
  }

  /** Turn version history on or off on this computer. Off keeps the history saved so far. */
  async toggle(event: Event): Promise<void> {
    const box = event.target as HTMLInputElement;
    const enabled = box.checked;
    if (!enabled) {
      const ok = await this.dialog.confirm({
        title: 'Turn off version history here?',
        message:
          'This computer stops saving versions of this notebook. The history saved so far is kept, not deleted: turn it on again any time to carry on from it.',
        confirm: 'Turn off',
      });
      if (!ok) {
        box.checked = true;
        return;
      }
    }
    this.busy.set(true);
    try {
      if (enabled) await this.notebook.flushOpen(true);
      this.status.set(await this.notebook.api.setHistoryEnabled(enabled));
      await this.load();
    } catch (err) {
      box.checked = !enabled;
      this.notebook.fail(err);
    } finally {
      this.busy.set(false);
    }
  }

  async undelete(note: DeletedNote): Promise<void> {
    this.busy.set(true);
    try {
      const { content } = await this.notebook.api.version(note.id, note.path);
      if (await this.notebook.restoreDeleted(note.path, content)) {
        this.notebook.notice.set({ text: `Restored ${note.path}.`, tone: 'info' });
        this.tab.set('note');
      }
    } catch (err) {
      this.notebook.fail(err);
    } finally {
      this.busy.set(false);
    }
  }
}
