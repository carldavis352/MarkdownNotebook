import { describe as group, expect, it } from 'vitest';
import { describe, versionLabel, type Health } from './health';

const health = (h: Partial<Health>): Health => ({ ok: true, app: 'markdown-notebook', version: '0.1.0', configured: false, notes: 'not-set', notebook: null, ...h });

group('the start page', () => {
  it('names the notebook when it is ready', () => {
    expect(describe(health({ configured: true, notes: 'ready', notebook: 'Garden Journal' }))).toMatchObject({ tone: 'ok', title: 'Notebook: Garden Journal' });
  });

  it('says what to do when no folder is set, or it is missing', () => {
    expect(describe(health({})).title).toBe('No notes folder yet');
    expect(describe(health({ notes: 'missing', notebook: 'Notes' })).title).toContain('cannot be found');
  });

  it('says when the server does not answer', () => {
    expect(describe(null, 'Network error').tone).toBe('warn');
  });

  it('shows the version', () => {
    expect(versionLabel('0.1.0')).toBe('version 0.1.0');
    expect(versionLabel('0.0.0-development')).toBe('development build');
  });
});
