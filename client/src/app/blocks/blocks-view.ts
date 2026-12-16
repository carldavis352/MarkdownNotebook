import { Component, computed, effect, input, output, signal } from '@angular/core';
import { BlockCardComponent } from './block-card';
import { BlockEdits } from './block-edits';
import { appendBlock, forEditing, lineBreakOf, parseNote, removeBlock, withLineBreaksOf } from './blocks';
import { columnLayout, DEFAULT_BLOCK_HEIGHT, DEFAULT_BLOCK_WIDTH, DEFAULT_FONT_SIZE, MAX_FONT_SIZE, MIN_BLOCK_SIZE, MIN_FONT_SIZE, pinAll, placeBlocks, removeBlockAt, surfaceExtent, withBox, type PlacedBlock } from './layout';
import type { LayoutSession } from './layout-session';

/** A box being dragged or resized: shown as it goes, saved when the pointer is let go. */
interface Gesture {
  index: number;
  kind: 'move' | 'resize';
  startX: number;
  startY: number;
  box: PlacedBlock;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The Blocks view: a note as cards, one per block (see blocks.ts). As a **column** (the file's own
 * order, top to bottom), or as a **freeform board** where each card is a box you can drag and size,
 * with the boxes kept beside the note (layout.ts) and never in it.
 *
 * Each card is edited on its own; its text is put back into the note in place, so the rest of the
 * file keeps every byte, and the note is saved the usual way (`textChange`, `commit`).
 */
@Component({
  selector: 'app-blocks-view',
  imports: [BlockCardComponent],
  templateUrl: './blocks-view.html',
  styleUrl: './blocks-view.css',
  host: { '(document:click)': 'menu.set(null)', '(document:keydown.escape)': 'menu.set(null)' },
})
export class BlocksViewComponent {
  readonly text = input.required<string>();
  readonly path = input.required<string>();
  /** Changes when the note's text was replaced from outside: open editors close. */
  readonly revision = input(0);
  /** Typing in a card is saved as it goes; off, a card has Save and Cancel. */
  readonly autoSave = input(true);
  /** The note's layout: whether it is a board, and where its boxes are. */
  readonly layout = input<LayoutSession | null>(null);
  readonly textChange = output<string>();
  /** Save now. */
  readonly commit = output<void>();
  readonly follow = output<MouseEvent>();

  /**
   * The note's blocks, as the cards show and edit them: with `\n` line breaks, whatever the file
   * has. Edits go back with the file's own (see `edited`).
   */
  readonly blocks = computed(() => {
    const text = this.text();
    const crlf = lineBreakOf(text) === '\r\n';
    return parseNote(text).blocks.map((b) => (crlf ? { ...b, content: forEditing(b.content) } : b));
  });
  readonly freeform = computed(() => this.layout()?.layout().view === 'freeform');
  private readonly gesture = signal<Gesture | null>(null);
  /** Every block with a box, the one being dragged or resized where the pointer has it. */
  readonly placed = computed(() => {
    const placed = placeBlocks(this.blocks().length, this.layout()?.layout() ?? null);
    const g = this.gesture();
    if (g && placed[g.index]) placed[g.index] = { ...placed[g.index]!, x: g.x, y: g.y, w: g.w, h: g.h };
    return placed;
  });
  readonly extent = computed(() => surfaceExtent(this.placed()));
  readonly movingIndex = computed(() => this.gesture()?.index ?? -1);
  /** The right-click menu: where it shows, and where on the board a new block would go. */
  readonly menu = signal<{ x: number; y: number; bx: number; by: number } | null>(null);

  private readonly edits = new BlockEdits();
  /**
   * The note's text as this view last saw or made it. The `text` input only catches up at the next
   * change detection, and fast typing can come first.
   */
  private latest = '';

  constructor() {
    effect(() => (this.latest = this.text()));
  }

  private emit(text: string): void {
    if (text === this.latest) return;
    this.latest = text;
    this.textChange.emit(text);
  }

  /**
   * The note's text now has changes made elsewhere to other blocks (see NoteSession): edits from
   * here on go into it, even before the `text` input catches up.
   */
  merged(text: string): void {
    this.latest = text;
  }

  started(index: number): void {
    this.edits.start(this.latest, index);
  }

  edited(index: number, content: string): void {
    // A note with Windows line endings keeps them.
    const next = this.edits.apply(this.latest, index, withLineBreaksOf(this.latest, content));
    if (next !== null) this.emit(next);
  }

  /** ＋ Add block: an empty block at the end. Returns its place. */
  add(): number {
    const { text, index } = appendBlock(this.latest);
    this.edits.forget();
    this.emit(text);
    this.commit.emit();
    return index;
  }

  remove(index: number): void {
    this.edits.forget();
    if (index >= parseNote(this.latest).blocks.length) return;
    this.emit(removeBlock(this.latest, index));
    this.commit.emit();
    // Boxes are known by place: the ones below move up with their blocks.
    const session = this.layout();
    if (session) {
      const layout = session.layout();
      if (Object.keys(layout.blocks).length) session.change(removeBlockAt(layout, index));
    }
  }

  // ---- the board ------------------------------------------------------------------------------

  /** Change one box, giving every block drawn without one its box first, so nothing else moves. */
  private changeBox(index: number, change: Parameters<typeof withBox>[2]): void {
    const session = this.layout();
    if (!session) return;
    session.change(withBox(pinAll(session.layout(), this.placed()), index, change));
  }

  font(block: PlacedBlock, step: -1 | 1): void {
    const size = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, block.fontSize + step));
    if (size !== block.fontSize) this.changeBox(block.index, { fontSize: size });
  }

  grab(ev: PointerEvent, block: PlacedBlock, kind: Gesture['kind']): void {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    (ev.target as HTMLElement).setPointerCapture?.(ev.pointerId);
    this.gesture.set({ index: block.index, kind, startX: ev.clientX, startY: ev.clientY, box: block, x: block.x, y: block.y, w: block.w, h: block.h });
  }

  drag(ev: PointerEvent): void {
    const g = this.gesture();
    if (!g) return;
    ev.preventDefault();
    const dx = Math.round(ev.clientX - g.startX);
    const dy = Math.round(ev.clientY - g.startY);
    if (g.kind === 'move') this.gesture.set({ ...g, x: Math.max(0, g.box.x + dx), y: Math.max(0, g.box.y + dy) });
    else this.gesture.set({ ...g, w: Math.max(MIN_BLOCK_SIZE, g.box.w + dx), h: Math.max(MIN_BLOCK_SIZE, g.box.h + dy) });
  }

  drop(ev: PointerEvent): void {
    const g = this.gesture();
    if (!g) return;
    (ev.target as HTMLElement).releasePointerCapture?.(ev.pointerId);
    const { box } = g;
    const changed = g.x !== box.x || g.y !== box.y || g.w !== box.w || g.h !== box.h;
    // Pin what is drawn before the gesture shows, so nothing else moves when it is saved.
    const session = this.layout();
    if (changed && session) {
      const drawn = placeBlocks(this.blocks().length, session.layout());
      session.change(withBox(pinAll(session.layout(), drawn), g.index, g.kind === 'move' ? { x: g.x, y: g.y } : { w: g.w, h: g.h }));
    }
    this.gesture.set(null);
  }

  /** Right-click on the empty board: ＋ Add block here. On a card the browser's own menu shows. */
  contextMenu(ev: MouseEvent): void {
    if ((ev.target as HTMLElement).closest('.node')) return;
    ev.preventDefault();
    const surface = ev.currentTarget as HTMLElement;
    const rect = surface.getBoundingClientRect();
    // Kept on screen near the right and bottom edges.
    this.menu.set({ x: Math.min(ev.clientX, window.innerWidth - 180), y: Math.min(ev.clientY, window.innerHeight - 48), bx: ev.clientX - rect.left + surface.scrollLeft, by: ev.clientY - rect.top + surface.scrollTop });
  }

  addHere(ev: MouseEvent): void {
    ev.stopPropagation();
    const m = this.menu();
    this.menu.set(null);
    if (!m) return;
    const drawn = this.placed();
    const index = this.add();
    const session = this.layout();
    if (!session) return;
    const box = { x: Math.max(0, Math.round(m.bx)), y: Math.max(0, Math.round(m.by)), w: DEFAULT_BLOCK_WIDTH, h: DEFAULT_BLOCK_HEIGHT, fontSize: DEFAULT_FONT_SIZE };
    session.change(withBox(pinAll(session.layout() ?? columnLayout(), drawn), index, box));
  }
}
