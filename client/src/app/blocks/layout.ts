import type { BlockBox, NoteLayout } from '../api/notebook-api';

/**
 * Placing a note's blocks on its freeform board. Boxes are kept beside the note, by the block's
 * place (server/src/notes/layouts.ts), and other editors change notes without knowing about them,
 * so a note can have blocks its layout has never heard of. That is normal: every block gets a box,
 * stored or not.
 */

export const DEFAULT_BLOCK_WIDTH = 400;
export const DEFAULT_BLOCK_HEIGHT = 200;
export const DEFAULT_FONT_SIZE = 16;
export const MIN_BLOCK_SIZE = 80;
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 96;
/** Where the first block goes, and the gap between blocks placed one below another. */
export const SURFACE_ORIGIN = 24;
export const BLOCK_GAP = 16;
/** Room past the lowest and rightmost box, so it is never under the scrollbars. */
export const SURFACE_MARGIN = 48;

export const columnLayout = (): NoteLayout => ({ view: 'column', blocks: {} });

export interface PlacedBlock extends BlockBox {
  index: number;
  /** It has a stored box (false: placed below the others for now). */
  placed: boolean;
}

/**
 * A box for each of `count` blocks: the stored one, or a default one below every stored box (and
 * below the defaults before it), so a block added in another editor is never hidden under one the
 * person arranged.
 */
export function placeBlocks(count: number, layout: NoteLayout | null): PlacedBlock[] {
  const stored = layout?.blocks ?? {};
  let floor = SURFACE_ORIGIN - BLOCK_GAP;
  for (let i = 0; i < count; i++) {
    const box = stored[String(i)];
    if (box) floor = Math.max(floor, box.y + box.h);
  }
  const out: PlacedBlock[] = [];
  for (let i = 0; i < count; i++) {
    const box = stored[String(i)];
    if (box) {
      out.push({ ...box, index: i, placed: true });
      continue;
    }
    const y = floor + BLOCK_GAP;
    out.push({ index: i, x: SURFACE_ORIGIN, y, w: DEFAULT_BLOCK_WIDTH, h: DEFAULT_BLOCK_HEIGHT, fontSize: DEFAULT_FONT_SIZE, placed: false });
    floor = y + DEFAULT_BLOCK_HEIGHT;
  }
  return out;
}

/** How far the board scrolls: the boxes, and a margin. */
export function surfaceExtent(blocks: readonly PlacedBlock[]): { width: number; height: number } {
  let width = 0;
  let height = 0;
  for (const b of blocks) {
    width = Math.max(width, b.x + b.w);
    height = Math.max(height, b.y + b.h);
  }
  return { width: width + SURFACE_MARGIN, height: height + SURFACE_MARGIN };
}

/** The layout after block `index` was deleted here: its box goes, and the boxes below move up a place. */
export function removeBlockAt(layout: NoteLayout, index: number): NoteLayout {
  const blocks: Record<string, BlockBox> = {};
  for (const [key, box] of Object.entries(layout.blocks)) {
    const at = Number(key);
    if (at !== index) blocks[String(at > index ? at - 1 : at)] = box;
  }
  return { ...layout, blocks };
}

/** One block's box changed (filled in from the default where it had none). */
export function withBox(layout: NoteLayout, index: number, change: Partial<BlockBox>): NoteLayout {
  const key = String(index);
  const base: BlockBox = layout.blocks[key] ?? { x: 0, y: 0, w: DEFAULT_BLOCK_WIDTH, h: DEFAULT_BLOCK_HEIGHT, fontSize: DEFAULT_FONT_SIZE };
  return { ...layout, blocks: { ...layout.blocks, [key]: { ...base, ...change } } };
}

/**
 * Every block drawn without a stored box gets one where it is drawn now. Done before the first
 * change to any box: a block without one is placed below the others, so moving another block
 * would otherwise move it too.
 */
export function pinAll(layout: NoteLayout, drawn: readonly PlacedBlock[]): NoteLayout {
  let next = layout;
  for (const b of drawn) {
    if (!b.placed) next = withBox(next, b.index, { x: b.x, y: b.y, w: b.w, h: b.h, fontSize: b.fontSize });
  }
  return next;
}
