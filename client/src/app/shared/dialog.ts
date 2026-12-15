import { Component, effect, ElementRef, Injectable, inject, signal, viewChild } from '@angular/core';

/**
 * The app's own dialogs: ask for a name, confirm a delete, pick a folder. Browser `prompt()` and
 * `confirm()` can't be styled, block the page, and some browsers let a page switch them off.
 */

export interface DialogRequest {
  kind: 'prompt' | 'confirm' | 'choose';
  title: string;
  message?: string;
  label?: string;
  value?: string;
  options?: { value: string; label: string }[];
  confirm: string;
  danger?: boolean;
  /** For `prompt`: why the typed text can't be used, or null. */
  validate?: (value: string) => string | null;
  /** For `prompt`: a second, optional choice below the text (a template for a new note, say). */
  extra?: { label: string; options: { value: string; label: string }[] };
  done(result: string | null, extra?: string): void;
}

@Injectable({ providedIn: 'root' })
export class DialogService {
  readonly current = signal<DialogRequest | null>(null);

  private open(request: Omit<DialogRequest, 'done'>): Promise<string | null> {
    return this.openWithExtra(request).then((r) => r.result);
  }

  private openWithExtra(request: Omit<DialogRequest, 'done'>): Promise<{ result: string | null; extra: string }> {
    this.current()?.done(null);
    return new Promise((resolve) =>
      this.current.set({
        ...request,
        done: (result, extra = '') => {
          this.current.set(null);
          resolve({ result, extra });
        },
      }),
    );
  }

  /** Ask for a name and a second choice. Resolves to both, or null when cancelled. */
  async promptWithChoice(o: {
    title: string;
    label: string;
    value?: string;
    confirm: string;
    message?: string;
    validate?: (v: string) => string | null;
    extra: { label: string; options: { value: string; label: string }[] };
  }): Promise<{ value: string; choice: string } | null> {
    const { result, extra } = await this.openWithExtra({ kind: 'prompt', ...o });
    return result === null ? null : { value: result.trim(), choice: extra };
  }

  /** Ask for a name. Resolves to the trimmed text, or null when cancelled. */
  prompt(o: { title: string; label: string; value?: string; confirm: string; message?: string; validate?: (v: string) => string | null }): Promise<string | null> {
    return this.open({ kind: 'prompt', ...o }).then((v) => (v === null ? null : v.trim()));
  }

  async confirm(o: { title: string; message: string; confirm: string; danger?: boolean }): Promise<boolean> {
    return (await this.open({ kind: 'confirm', ...o })) !== null;
  }

  choose(o: { title: string; label: string; options: { value: string; label: string }[]; value?: string; confirm: string }): Promise<string | null> {
    return this.open({ kind: 'choose', ...o });
  }
}

@Component({
  selector: 'app-dialog',
  template: `
    <dialog #box (cancel)="cancel($event)" (close)="closed()" aria-labelledby="dialog-title">
      @if (request(); as r) {
        <form method="dialog" (submit)="submit($event)">
          <h2 id="dialog-title">{{ r.title }}</h2>
          @if (r.message) {
            <p class="message">{{ r.message }}</p>
          }
          @if (r.kind === 'prompt') {
            <label>
              {{ r.label }}
              <input #field name="value" [value]="value()" (input)="value.set(field.value)" autocomplete="off" spellcheck="false" />
            </label>
            @if (problem()) {
              <p class="problem" role="alert">{{ problem() }}</p>
            }
            @if (r.extra; as x) {
              <label class="extra">
                {{ x.label }}
                <select #extraPick name="extra" (change)="extra.set(extraPick.value)">
                  @for (o of x.options; track o.value) {
                    <option [value]="o.value" [selected]="o.value === extra()">{{ o.label }}</option>
                  }
                </select>
              </label>
            }
          }
          @if (r.kind === 'choose') {
            <label>
              {{ r.label }}
              <select #pick name="value" (change)="value.set(pick.value)">
                @for (o of r.options; track o.value) {
                  <option [value]="o.value" [selected]="o.value === value()">{{ o.label }}</option>
                }
              </select>
            </label>
          }
          <div class="buttons">
            <button type="button" (click)="r.done(null)">Cancel</button>
            <button type="submit" class="primary" [class.danger]="r.danger">{{ r.confirm }}</button>
          </div>
        </form>
      }
    </dialog>
  `,
  styles: `
    dialog {
      border: 1px solid var(--border-strong); border-radius: 12px; padding: 18px 20px; min-width: 22rem; max-width: 32rem;
      background: var(--bg-sidebar); color: var(--text); box-shadow: 0 16px 48px var(--shadow); font-size: 14px;
    }
    dialog::backdrop { background: var(--backdrop); }
    h2 { margin: 0 0 10px; font-size: 16px; }
    .message { margin: 0 0 0.75rem; color: var(--text-secondary); }
    label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--text-secondary); }
    input, select { font: inherit; font-size: 14px; padding: 7px 9px; border: 1px solid var(--border-strong); border-radius: 6px; background: var(--surface); color: var(--text); }
    input:focus, select:focus { border-color: var(--accent); outline: none; }
    .extra { margin-top: 0.85rem; }
    .problem { color: var(--danger); margin: 0.5rem 0 0; font-size: 0.9rem; }
    .buttons { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1.25rem; }
  `,
})
export class DialogComponent {
  private readonly dialogs = inject(DialogService);
  readonly request = this.dialogs.current;
  readonly value = signal('');
  readonly extra = signal('');
  readonly problem = signal<string | null>(null);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  /** The request the dialog was last opened for. */
  private shown: DialogRequest | null = null;

  constructor() {
    effect(() => {
      const r = this.request();
      const box = this.box().nativeElement;
      if (!r) {
        if (box.open) box.close();
        return;
      }
      this.value.set(r.value ?? r.options?.[0]?.value ?? '');
      this.extra.set(r.extra?.options[0]?.value ?? '');
      this.problem.set(null);
      this.shown = r;
      if (!box.open) box.showModal();
      // Select the name without its extension, ready to type over.
      queueMicrotask(() => this.field()?.nativeElement.select());
    });
  }

  submit(ev: Event): void {
    ev.preventDefault();
    const r = this.request();
    if (!r) return;
    const problem = r.kind === 'prompt' ? (r.validate?.(this.value()) ?? null) : null;
    this.problem.set(problem);
    if (!problem) r.done(r.kind === 'confirm' ? 'yes' : this.value(), this.extra());
  }

  cancel(ev: Event): void {
    ev.preventDefault();
    this.request()?.done(null);
  }

  /**
   * The dialog closed some other way than its buttons. Not when it has already opened again for the
   * next question: closing is reported a moment later, and must not cancel that one.
   */
  closed(): void {
    const r = this.request();
    if (r && r === this.shown && !this.box().nativeElement.open) r.done(null);
  }
}
