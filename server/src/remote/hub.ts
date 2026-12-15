import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HashCache, scanTree, type FileEntry, type SyncRules } from './manifest.js';

/** A file a device has that the hub only lists. Same shape as a manifest entry. */
export type ListedFile = FileEntry;

/** Everything one device has that the hub does not store, as it last said. */
export interface DeviceListing {
  device: string;
  /** The folder on that device, for showing ("Copy path"). */
  root: string;
  /** When the device last sent it. */
  updated: string;
  files: ListedFile[];
}

/** What a device that syncs with this notebook last did. */
export interface DeviceSeen {
  device: string;
  /** Its last request of any kind: "is it online". */
  lastSeen: string;
  /** The last file it sent or deleted here. */
  lastChange: string | null;
  address: string | null;
}

export interface HubStatus {
  epoch: string;
  generation: number;
  devices: DeviceSeen[];
}

/** A device is shown as connected if it was heard from this recently. */
export const ONLINE_WINDOW_MS = 2 * 60_000;
/** Devices remembered per notebook; the one heard from longest ago makes room. */
export const MAX_DEVICES = 64;
/** Files one device may list here, all devices together, and devices with a listing. */
export const MAX_LISTED_PER_DEVICE = 20_000;
export const MAX_LISTED_TOTAL = 100_000;
export const MAX_LISTING_DEVICES = 16;
/** A listing file larger than this is not read back (20,000 entries take far less). */
const LISTING_FILE_MAX_BYTES = 16 * 1024 * 1024;

/** A listing over the limits above. */
export class ListingTooLarge extends Error {}

/** A device's name: what it calls itself in `X-Sync-Device`. Shown in the app and in conflict copies. */
export const DEVICE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._'-]{0,63}$/u;

/**
 * The hub side of a notebook that other computers sync with.
 *
 * **Why a generation number.** A replica needs to know whether anything changed here since it last
 * looked, and walking the notebook to find out on every poll would cost a full walk per device per
 * poll. Instead every change this app sees (a save in the app, a file a device sent, an edit the
 * folder watcher caught) adds one to a counter, and a poll compares two numbers. The epoch changes
 * on every start, because a restart forgets the counter and whatever happened while the app was
 * stopped; a replica that sees a new epoch compares everything.
 *
 * A change the watcher missed is not lost: replicas compare the whole manifest every few minutes
 * anyway.
 */
export class SyncHub {
  readonly epoch = randomUUID();
  private generation_ = 0;
  private readonly devices = new Map<string, DeviceSeen>();
  private readonly cache: HashCache;
  private scanning: Promise<FileEntry[]> | null = null;
  private total: number | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listingsDir: string | null;
  private readonly listings_ = new Map<string, DeviceListing>();
  private readonly writing = new Map<string, Promise<void>>();

  constructor(
    private readonly root: string,
    /** Where it keeps its hash cache and the devices' listings; null: in memory only (tests). */
    stateDir: string | null,
    private readonly exclude: SyncRules = {},
  ) {
    this.cache = new HashCache(stateDir ? join(stateDir, 'hub-hashes.json') : null);
    this.listingsDir = stateDir ? join(stateDir, 'listings') : null;
    this.loadListings();
  }

  get generation(): number {
    return this.generation_;
  }

  /** Something in the notebook changed. */
  bump(): number {
    return ++this.generation_;
  }

  /** A device made contact (and, if `changed`, changed a file). */
  seen(device: string | undefined, address: string | undefined, changed = false): void {
    if (!device) return;
    const now = new Date().toISOString();
    const prior = this.devices.get(device);
    if (!prior && this.devices.size >= MAX_DEVICES) {
      const oldest = [...this.devices.values()].sort((a, b) => a.lastSeen.localeCompare(b.lastSeen))[0];
      if (oldest) this.devices.delete(oldest.device);
    }
    this.devices.set(device, {
      device,
      lastSeen: now,
      lastChange: changed ? now : (prior?.lastChange ?? null),
      address: address ?? prior?.address ?? null,
    });
  }

  status(): HubStatus {
    return {
      epoch: this.epoch,
      generation: this.generation_,
      devices: [...this.devices.values()].sort((a, b) => a.device.localeCompare(b.device)),
    };
  }

  /**
   * Every file in the notebook with its hash. Callers at the same moment share one walk: two
   * devices polling together should not cost two.
   */
  async manifest(): Promise<FileEntry[]> {
    if (!this.scanning) {
      this.scanning = scanTree(this.root, this.cache, this.exclude)
        .then((files) => {
          this.cache.save();
          const list = [...files.values()];
          this.total = list.reduce((n, f) => n + f.size, 0);
          return list;
        })
        .finally(() => {
          this.scanning = null;
        });
    }
    return this.scanning;
  }

  /** What was just written, so the next manifest need not hash it again. */
  remember(path: string, size: number, mtimeMs: number, hash: string): void {
    if (this.total !== null) this.total += size - this.cache.sizeOf(path);
    this.cache.set(path, size, mtimeMs, hash);
  }

  forget(path: string): void {
    if (this.total !== null) this.total -= this.cache.sizeOf(path);
    this.cache.delete(path);
  }

  /** How many bytes the notebook holds: from the last look, kept up to date with sync's own writes. */
  async totalBytes(): Promise<number> {
    if (this.total === null) await this.manifest();
    return this.total ?? 0;
  }

  /**
   * Run `fn` with no other sync write in flight in this notebook. A write checks the file's hash
   * and then replaces it; two of those interleaving would let both pass the check and the second
   * silently undo the first.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The cached hash for a path at this stat, if any. */
  cachedHash(path: string, size: number, mtimeMs: number): string | null {
    return this.cache.get(path, size, mtimeMs);
  }

  // What devices have that this hub only lists.

  listings(): DeviceListing[] {
    return [...this.listings_.values()].sort((a, b) => a.device.localeCompare(b.device));
  }

  /**
   * Replace a device's listing: it always sends the whole of it. Each device's is kept in a file of
   * its own, written in the background, so one device's large list never costs the others' or
   * holds up the server.
   */
  async setListing(device: string, root: string, files: ListedFile[]): Promise<void> {
    if (files.length > MAX_LISTED_PER_DEVICE) throw new ListingTooLarge(`A device can list at most ${MAX_LISTED_PER_DEVICE} files.`);
    const others = [...this.listings_.values()].filter((l) => l.device !== device);
    if (others.reduce((n, l) => n + l.files.length, files.length) > MAX_LISTED_TOTAL) {
      throw new ListingTooLarge(`The devices together can list at most ${MAX_LISTED_TOTAL} files here.`);
    }
    if (!this.listings_.has(device) && this.listings_.size >= MAX_LISTING_DEVICES) {
      const oldest = others.sort((a, b) => a.updated.localeCompare(b.updated))[0];
      if (oldest) {
        this.listings_.delete(oldest.device);
        if (this.listingsDir) await this.write(oldest.device, null);
      }
    }
    const listing = { device, root, updated: new Date().toISOString(), files };
    this.listings_.set(device, listing);
    if (this.listingsDir) await this.write(device, listing);
  }

  /** Write (or with null, remove) one device's listing file, one write per device at a time. */
  private write(device: string, listing: DeviceListing | null): Promise<void> {
    const file = join(this.listingsDir!, `${createHash('sha256').update(device).digest('hex').slice(0, 24)}.json`);
    const prior = this.writing.get(device) ?? Promise.resolve();
    const next = prior
      .catch(() => undefined)
      .then(async () => {
        if (listing === null) {
          await rm(file, { force: true });
          return;
        }
        await mkdir(this.listingsDir!, { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify(listing));
        await rename(tmp, file);
      });
    this.writing.set(device, next);
    return next;
  }

  private loadListings(): void {
    if (!this.listingsDir || !existsSync(this.listingsDir)) return;
    let total = 0;
    for (const name of readdirSync(this.listingsDir)) {
      if (!name.endsWith('.json') || this.listings_.size >= MAX_LISTING_DEVICES) continue;
      try {
        const text = readFileSync(join(this.listingsDir, name), 'utf8');
        if (text.length > LISTING_FILE_MAX_BYTES) continue;
        const l = JSON.parse(text) as DeviceListing;
        if (!l || typeof l.device !== 'string' || !DEVICE_NAME.test(l.device) || !Array.isArray(l.files) || l.files.length > MAX_LISTED_PER_DEVICE) continue;
        if (total + l.files.length > MAX_LISTED_TOTAL) continue;
        total += l.files.length;
        this.listings_.set(l.device, l);
      } catch {
        // A lost listing comes back with that device's next pass.
      }
    }
  }
}
