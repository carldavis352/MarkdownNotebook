import { describe, expect, it } from 'vitest';
import { parseLayout } from '../workspace/layout';
import { bringInOlderSettings, DONE_KEY, noteFromOldLink, olderTabs, rewriteOldLink, type Store } from './older-browser';

class MemoryStore implements Store {
  readonly map = new Map<string, string>();
  constructor(entries: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(entries)) this.map.set(k, v);
  }
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
}

describe('note links from an older install', () => {
  it('name the note, with .md, each part decoded', () => {
    expect(noteFromOldLink('/n/Garden%20Journal/Seed%20swap')).toBe('Garden Journal/Seed swap.md');
    expect(noteFromOldLink('/n/Daily/2026-03-14/')).toBe('Daily/2026-03-14.md');
    expect(noteFromOldLink('/n/Meetings/Plan%20v1.2')).toBe('Meetings/Plan v1.2.md');
    expect(noteFromOldLink('/n/Welcome.md')).toBe('Welcome.md');
  });

  it('are not links when a part could leave the notebook or is malformed', () => {
    for (const bad of ['/n/', '/n', '/x/Welcome', '/n/../secret', '/n/Garden/./x', '/n/a//b', '/n/a%2F..%2Fb', '/n/a%5Cb', '/n/%E0%A4%A', '/n/a%00b', `/n/${'a/'.repeat(3000)}x`]) {
      expect(noteFromOldLink(bad)).toBeNull();
    }
  });

  it('become this app’s address, keeping the notebook and the rest', () => {
    expect(rewriteOldLink({ pathname: '/n/Garden%20Journal/Seed%20swap', search: '', hash: '' })).toBe('/?note=Garden+Journal%2FSeed+swap.md');
    expect(rewriteOldLink({ pathname: '/n/Kickoff', search: '?notebook=acme-co', hash: '#top' })).toBe('/?notebook=acme-co&note=Kickoff.md#top');
    // One that isn't a note opens the app at its start.
    expect(rewriteOldLink({ pathname: '/n/../x', search: '?note=Welcome.md', hash: '' })).toBe('/');
    expect(rewriteOldLink({ pathname: '/', search: '?note=Welcome.md', hash: '' })).toBeNull();
    expect(new URLSearchParams(rewriteOldLink({ pathname: '/n/Recipes/Tomato%20%26%20basil', search: '', hash: '' })!.slice(1)).get('note')).toBe('Recipes/Tomato & basil.md');
  });

  it('are read in time, however long', () => {
    const start = performance.now();
    noteFromOldLink(`/n/${'%2F'.repeat(50_000)}${'/'.repeat(100_000)}x`);
    rewriteOldLink({ pathname: `/n/${'a'.repeat(4000)}${'/'.repeat(100_000)}`, search: '', hash: '' });
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

describe('settings from an older install', () => {
  it('are copied to this app’s names, checked, once', () => {
    const store = new MemoryStore({
      theme: 'dark',
      'ui.sidebarWidth': '900',
      'ui.sidebarSide': 'right',
      'ui.sidebarHidden': '1',
      'ui.treeSort': 'modified-new',
      'ui.autoSave': '1',
      'ui.headerCollapsed': '0',
      'ui.liveView': '1',
      notebook: 'acme-co',
      'ui.treeExpanded': '["Garden Journal", 7, "Recipes"]',
      'ui.treeExpanded@acme-co': '["Plans"]',
    });
    bringInOlderSettings(store);
    expect(Object.fromEntries([...store.map].filter(([k]) => k.startsWith('markdown-notebook.')))).toEqual({
      'markdown-notebook.theme': 'dark',
      'markdown-notebook.sidebar-width': '600',
      'markdown-notebook.sidebar-side': 'right',
      'markdown-notebook.sidebar-hidden': '1',
      'markdown-notebook.tree-sort': 'modified-new',
      'markdown-notebook.auto-save': '1',
      'markdown-notebook.header-folded': '0',
      'markdown-notebook.view-mode': 'live',
      'markdown-notebook.notebook': 'acme-co',
      'markdown-notebook.open-folders': '["Garden Journal","Recipes"]',
      'markdown-notebook.open-folders:acme-co': '["Plans"]',
      [DONE_KEY]: '1',
    });
    // The old values stay.
    expect(store.getItem('theme')).toBe('dark');
    // Once: a choice made afterwards (back to the default, which stores nothing) is not undone.
    store.map.delete('markdown-notebook.theme');
    expect(bringInOlderSettings(store)).toEqual([]);
    expect(store.getItem('markdown-notebook.theme')).toBeNull();
  });

  it('never replace a value this app has, and skip values it would not write', () => {
    const store = new MemoryStore({ theme: 'neon', 'ui.treeSort': 'random', 'ui.autoSave': 'yes', notebook: '../x', 'ui.sidebarSide': 'right', 'markdown-notebook.sidebar-side': 'left', 'ui.treeExpanded': '{oops' });
    expect(bringInOlderSettings(store)).toEqual([]);
    expect(store.getItem('markdown-notebook.sidebar-side')).toBe('left');
  });
});

describe('tabs from an older install', () => {
  it('are this app’s saved layout, with .md on the notes', () => {
    const old = { focused: 1, panes: [{ active: 1, grow: 1, tabs: [{ path: 'Welcome' }, { path: 'attachments/Seed list.pdf', file: true }] }, { active: 0, grow: 2, tabs: [{ path: 'Garden Journal/Seed swap' }] }] };
    const store = new MemoryStore({ 'ui.tabs': JSON.stringify(old), 'ui.tabs@acme-co': JSON.stringify({ focused: 0, panes: [{ active: 0, grow: 1, tabs: [{ path: 'Kickoff' }] }] }) });
    const layout = parseLayout(olderTabs(store, 'default'))!;
    expect(layout.focus).toBe(1);
    expect(layout.panes.map((p) => p.tabs.map((t) => t.path))).toEqual([['Welcome.md', 'attachments/Seed list.pdf'], ['Garden Journal/Seed swap.md']]);
    expect(layout.panes[0]!.active).toBe(1);
    expect(parseLayout(olderTabs(store, 'acme-co'))!.panes[0]!.tabs[0]!.path).toBe('Kickoff.md');
    expect(olderTabs(store, 'other')).toBeNull();
    expect(olderTabs(new MemoryStore({ 'ui.tabs': 'nope' }), 'default')).toBeNull();
    // Paths that could leave the notebook, or aren't paths, are dropped.
    const bad = { focused: 0, panes: [{ active: 0, grow: 1, tabs: ['../secret', '/etc/passwd', 'C:/x', 'a\\b', 'a//b', './x', 'ok\u0001', 'Garden/../x', 'Welcome'].map((path) => ({ path })) }] };
    const kept = parseLayout(olderTabs(new MemoryStore({ 'ui.tabs': JSON.stringify(bad) }), 'default'))!;
    expect(kept.panes[0]!.tabs.map((t) => t.path)).toEqual(['Welcome.md']);
  });
});
