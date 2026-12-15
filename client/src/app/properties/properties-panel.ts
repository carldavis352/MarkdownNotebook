import { Component, computed, inject, input, output } from '@angular/core';
import { DialogService } from '../shared/dialog';
import { isPropertyKey, MAX_LINE, readProperties, removeProperty, setProperty, unreadLines, type Property } from './frontmatter';

/** Keys shown as a list of chips even when a note has them as one word (`tags: garden`). */
const LIST_KEYS = /^(tags?|aliases|cssclasses)$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The note's properties (YAML frontmatter) above it, to read and change. Each change rewrites only
 * that property's lines in the note's text and hands the new text up, where it is saved the way
 * typing is: with the hash of the text it replaces, so a change made elsewhere is never lost.
 */
@Component({
  selector: 'app-properties-panel',
  templateUrl: './properties-panel.html',
  styleUrl: './properties-panel.css',
})
export class PropertiesPanelComponent {
  private readonly dialogs = inject(DialogService);
  /** The note's whole text. */
  readonly text = input.required<string>();
  /** The new whole text, after a property was changed. */
  readonly changed = output<string>();

  readonly properties = computed(() => readProperties(this.text()));
  /** Frontmatter lines that aren't a property shown above (comments, say): shown as written. */
  readonly unread = computed(() => unreadLines(this.text()));
  readonly maxLength = MAX_LINE - 200;

  kindOf(p: Property): 'list' | 'day' | 'text' | 'complex' {
    if (p.kind === 'complex') return 'complex';
    if (p.kind === 'list' || LIST_KEYS.test(p.key)) return 'list';
    return /date|day|due/i.test(p.key) && (p.value === '' || DAY.test(p.value)) ? 'day' : 'text';
  }

  itemsOf(p: Property): string[] {
    if (p.kind === 'list') return p.items;
    return p.value.split(/[\s,]+/).filter(Boolean);
  }

  private apply(next: string | (() => string)): void {
    let text: string;
    try {
      text = typeof next === 'string' ? next : next();
    } catch (err) {
      // Such as a value too long to keep in the frontmatter: say so, and change nothing.
      void this.dialogs.confirm({ title: 'Not changed', message: err instanceof Error ? err.message : String(err), confirm: 'OK' });
      return;
    }
    if (text !== this.text()) this.changed.emit(text);
  }

  setText(p: Property, value: string): void {
    if (value === p.value) return;
    this.apply(() => setProperty(this.text(), p.key, value));
  }

  addItem(p: Property, box: HTMLInputElement): void {
    const items = this.itemsOf(p);
    // Tags are written without `#`; several can be typed at once, with commas.
    const fresh = box.value
      .split(',')
      .map((v) => (/^tags?$/i.test(p.key) ? v.trim().replace(/^#/, '').replace(/\s+/g, '-') : v.trim()))
      .filter((v) => v && !items.includes(v));
    box.value = '';
    if (fresh.length) this.apply(() => setProperty(this.text(), p.key, [...items, ...fresh]));
  }

  removeItem(p: Property, item: string): void {
    this.apply(() => setProperty(this.text(), p.key, this.itemsOf(p).filter((i) => i !== item)));
  }

  remove(p: Property): void {
    this.apply(removeProperty(this.text(), p.key));
  }

  async add(): Promise<void> {
    const have = new Set(this.properties().map((p) => p.key.toLowerCase()));
    const key = await this.dialogs.prompt({
      title: 'Add a property',
      label: 'Name',
      value: have.has('tags') ? '' : 'tags',
      confirm: 'Add',
      message: 'Such as tags, title, date or status.',
      validate: (v) => {
        const k = v.trim();
        if (!k) return 'Type a name.';
        if (!isPropertyKey(k)) return 'Use letters, numbers, spaces, - and _ only.';
        return have.has(k.toLowerCase()) ? 'The note already has that property.' : null;
      },
    });
    if (!key) return;
    this.apply(setProperty(this.text(), key, LIST_KEYS.test(key) ? [] : ''));
  }
}
