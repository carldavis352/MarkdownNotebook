// The colour tokens in client/src/styles/theme.css, checked for WCAG contrast in both palettes
// (Classic and Sage), each in light and dark: body text 7:1, other text 4.5:1, control borders and
// the focus ring 3:1, against every layer they sit on.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

const root = resolve(import.meta.dirname, '..');
const css = readFileSync(join(root, 'client/src/styles/theme.css'), 'utf8');

type Tokens = Map<string, string>;
type Rgba = [number, number, number, number];

/** The custom properties of the first rule whose selector line is `selector`. */
function block(selector: string): Tokens {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `theme.css has no rule for ${selector}`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  const tokens: Tokens = new Map();
  for (const line of body.split(/;\s*/)) {
    const at = line.indexOf('--');
    const colon = line.indexOf(':', at);
    if (at >= 0 && colon > at) tokens.set(line.slice(at + 2, colon).trim(), line.slice(colon + 1).trim());
  }
  return tokens;
}

function parse(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const rgb = /^rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)$/.exec(value);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  throw new Error(`can't read the colour ${value}`);
}

/** A colour drawn over an opaque one. */
function over(top: Rgba, under: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i]! * a + under[i]! * (1 - a)).concat(1) as Rgba;
}

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const LAYERS = ['bg', 'bg-sidebar', 'surface', 'surface-overlay', 'code-bg'];
const HL = ['hl-comment', 'hl-keyword', 'hl-string', 'hl-number', 'hl-title', 'hl-builtin', 'hl-deletion'];

/** [foreground, backgrounds, minimum ratio]. A translucent background is drawn over each layer. */
const RULES: [string, string[], number][] = [
  ['text', [...LAYERS, 'hover', 'selected', 'selection', 'code-inline-bg', 'mark-bg', 'search-mark-bg', 'info-bg', 'warn-bg', 'header-bg', 'toolbar-bg', 'chip-bg'], 7],
  ['code-text', ['code-bg', 'code-inline-bg'], 7],
  ['text-secondary', [...LAYERS, 'hover', 'selected', 'warn-bg', 'info-bg', 'header-bg', 'toolbar-bg', 'chip-bg', 'count-bg'], 4.5],
  ['text-muted', [...LAYERS, 'hover'], 4.5],
  ['text-faint', [...LAYERS, 'hover'], 4.5],
  ['accent', [...LAYERS, 'hover', 'selected'], 4.5],
  ['danger', [...LAYERS, 'hover', 'danger-bg'], 4.5],
  ['accent-contrast', ['accent'], 4.5],
  ['danger-contrast', ['danger'], 4.5],
  ...HL.map((t): [string, string[], number] => [t, ['code-bg'], 4.5]),
  ['border-control', LAYERS, 3],
  ['focus-ring', [...LAYERS, 'selected'], 3],
  ['warn', ['bg', 'surface', 'warn-bg'], 3],
  ['ok', [...LAYERS, 'header-bg'], 3],
];

const themes = {
  'Classic light': block(":root,\n:root[data-theme='light']"),
  'Classic dark': block(":root[data-theme='dark']"),
  'Sage light': block(":root[data-palette='sage']"),
  'Sage dark': block(":root[data-palette='sage'][data-theme='dark']"),
};

/**
 * Checks the Classic palette is let off, keeping the original app's exact colours (matching its
 * look matters more there; Sage meets every check). Each is the lowest ratio that colour reaches.
 */
const CLASSIC_EXCEPTIONS: Record<string, number> = {
  // Its faint text (text-faint in the original), used for secondary details: 3.00 at the lowest,
  // on a hovered row. --text-muted is the same colour.
  'text-muted': 2.95,
  'text-faint': 2.95,
  // Its dark accent on a hovered or selected row: 4.40 and 3.66.
  accent: 3.6,
};

describe('the colour themes', () => {
  it('give the dark values once for the system setting and once for data-theme="dark"', () => {
    assert.deepEqual([...block("  :root:not([data-theme='light'])")], [...themes['Classic dark']]);
    assert.deepEqual([...block("  :root[data-palette='sage']:not([data-theme='light'])")], [...themes['Sage dark']]);
  });

  it('set the same tokens in every palette, light and dark', () => {
    const keys = [...themes['Classic light'].keys()].sort();
    for (const tokens of Object.values(themes)) assert.deepEqual([...tokens.keys()].sort(), keys);
  });

  for (const [name, tokens] of Object.entries(themes)) {
    it(`are readable in ${name}`, () => {
      const colour = (t: string) => {
        const value = tokens.get(t);
        assert.ok(value, `${name} has no --${t}`);
        return parse(value);
      };
      const failures: string[] = [];
      for (const [fg, backs, wanted] of RULES) {
        const min = name.startsWith('Classic') ? Math.min(wanted, CLASSIC_EXCEPTIONS[fg] ?? wanted) : wanted;
        for (const back of backs) {
          const b = colour(back);
          // A translucent background (hover) is checked over each layer it can sit on.
          const unders = b[3] < 1 ? LAYERS.map((l) => over(b, colour(l))) : [b];
          for (const under of unders) {
            const ratio = contrast(over(colour(fg), under), under);
            if (ratio < min) failures.push(`--${fg} on --${back}: ${ratio.toFixed(2)} < ${min}`);
          }
        }
      }
      assert.deepEqual(failures, []);
    });
  }

  it('are the only place colours are written', () => {
    const literal = /#[0-9a-f]{3,8}\b|\brgba?\(/i;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(path);
        else if (path.endsWith('.css') && !path.endsWith('/theme.css')) {
          if (literal.test(readFileSync(join(root, path), 'utf8'))) offenders.push(path);
        } else if (path.endsWith('.ts') && !path.endsWith('.spec.ts')) {
          const source = readFileSync(join(root, path), 'utf8');
          const styles = source.split('styles: `')[1]?.split('`')[0] ?? '';
          if (literal.test(styles)) offenders.push(path);
        }
      }
    };
    walk('client/src');
    assert.deepEqual(offenders, []);
  });
});
