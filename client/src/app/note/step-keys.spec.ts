// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { stepKeyFor } from './step-keys';

function page(): { note: HTMLElement; button: HTMLButtonElement; text: HTMLElement; field: HTMLTextAreaElement } {
  document.body.innerHTML = '<header><button id="b">Save</button></header><div class="page"><p id="t">Text</p><textarea id="f"></textarea></div>';
  return {
    note: document.querySelector<HTMLElement>('.page')!,
    button: document.querySelector<HTMLButtonElement>('#b')!,
    text: document.querySelector<HTMLElement>('#t')!,
    field: document.querySelector<HTMLTextAreaElement>('#f')!,
  };
}

describe('Ctrl+Z and Ctrl+Y for saved versions', () => {
  it('are for the note when the key goes to it, or to the page itself', () => {
    const p = page();
    expect(stepKeyFor(document.body, p.note, document, false)).toBe(true);
    expect(stepKeyFor(p.text, p.note, document, false)).toBe(true);
  });

  it('are not when a button, a field or something outside the note has the key', () => {
    const p = page();
    expect(stepKeyFor(p.button, p.note, document, false)).toBe(false);
    expect(stepKeyFor(p.field, p.note, document, false)).toBe(false);
    expect(stepKeyFor(document.querySelector('header'), p.note, document, false)).toBe(false);
  });

  it('are not while the History panel, a dialog or a menu is open', () => {
    const p = page();
    expect(stepKeyFor(document.body, p.note, document, true)).toBe(false);
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    expect(stepKeyFor(document.body, p.note, document, false)).toBe(false);
    dialog.remove();
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.append(menu);
    expect(stepKeyFor(p.text, p.note, document, false)).toBe(false);
  });
});

describe('Ctrl+Z with lists that are there but closed', () => {
  it('does not count a hidden list', () => {
    document.body.innerHTML = '<div hidden><ul role="listbox"></ul></div><div class="page"><p id="t">x</p></div>';
    expect(stepKeyFor(document.body, document.querySelector('.page'), document, false)).toBe(true);
  });
});
