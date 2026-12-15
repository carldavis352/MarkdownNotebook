import { inject, Injectable, signal } from '@angular/core';
import { NotebookService } from '../notebook.service';
import { attachmentMarkdown, formatSize, pastedName } from './files';

/**
 * Attaching files to a note: each is uploaded to the attachments folder, and the Markdown that
 * shows it comes back, ready to go where the cursor is. A file that can't be attached (too big, a
 * kind the app doesn't take) is named in a notice; the others still go in.
 */
@Injectable({ providedIn: 'root' })
export class AttachService {
  private readonly notebook = inject(NotebookService);
  /** How many uploads are under way. */
  readonly busy = signal(0);

  async attach(files: readonly File[], note: string): Promise<string> {
    const limit = this.notebook.settings().maxUploadMB * 1024 * 1024;
    const links: string[] = [];
    const problems: string[] = [];
    this.busy.update((n) => n + 1);
    try {
      for (const file of files) {
        if (file.size > limit) {
          problems.push(`${file.name} is ${formatSize(file.size)}; the limit is ${formatSize(limit)}.`);
          continue;
        }
        try {
          const saved = await this.notebook.api.upload(file, pastedName(file, new Date()));
          links.push(attachmentMarkdown(note, saved.path));
        } catch (err) {
          problems.push(`${file.name || 'The file'}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } finally {
      this.busy.update((n) => n - 1);
    }
    if (links.length) await this.notebook.refreshFiles();
    this.notebook.notice.set(problems.length ? { text: `Not attached. ${problems.join(' ')}`, tone: 'error' } : null);
    return links.join('\n');
  }
}
