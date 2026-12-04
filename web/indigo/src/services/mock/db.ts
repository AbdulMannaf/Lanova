/**
 * Mutable in-memory mock repository, initialised from the static JSON in src/mocks.
 * Imported JSON is deep-cloned and never mutated. State is persisted to localStorage
 * so mock changes survive reloads (Settings → Storage → "Reset mock data" clears it).
 */
import filesJson from '../../mocks/files.json';
import foldersJson from '../../mocks/folders.json';
import devicesJson from '../../mocks/devices.json';
import activitiesJson from '../../mocks/activities.json';
import sharesJson from '../../mocks/shares.json';
import storageJson from '../../mocks/storage.json';
import type { Activity, ActivityType, Device, FileItem, Share } from '../../types';
import { makeId } from '../../utils/files';
import { t as tr } from '../../i18n';

const KEY = 'lanova.mockdb.v1';
const REFERENCE_TIME = Date.parse('2026-11-28T09:00:00Z');

interface Persisted {
  items: FileItem[];
  devices: Device[];
  activities: Activity[];
  shares: Share[];
  initialBytes: number;
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** Shift every ISO timestamp so the mock data always looks "recent". */
function rebase<T>(value: T, offset: number): T {
  const isoRe = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string' && isoRe.test(v)) return new Date(Date.parse(v) + offset).toISOString();
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

function fresh(): Persisted {
  const offset = Date.now() - REFERENCE_TIME;
  const items = rebase(clone([...(foldersJson as FileItem[]), ...(filesJson as FileItem[])]), offset);
  return {
    items,
    devices: rebase(clone(devicesJson as Device[]), offset),
    activities: rebase(clone(activitiesJson as Activity[]), offset),
    shares: rebase(clone(sharesJson as Share[]), offset),
    initialBytes: items.reduce((s, i) => s + (i.type === 'file' ? i.size : 0), 0),
  };
}

function load(): Persisted {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as Persisted;
  } catch {
    /* corrupted → start fresh */
  }
  return fresh();
}

class MockDb {
  items = new Map<string, FileItem>();
  devices: Device[] = [];
  activities: Activity[] = [];
  shares: Share[] = [];
  initialBytes = 0;
  /** Browser File objects for uploaded items (client-side previews only, not persisted). */
  blobs = new Map<string, File>();
  accessLevel: 'read-write' | 'read-only' = 'read-write';
  readonly server = clone(storageJson.server);
  readonly storage = clone(storageJson.storage);
  private saveTimer: number | undefined;

  constructor() {
    this.hydrate(load());
  }

  private hydrate(p: Persisted) {
    this.items = new Map(p.items.map((i) => [i.id, i]));
    this.devices = p.devices;
    this.activities = p.activities;
    this.shares = p.shares;
    this.initialBytes = p.initialBytes;
  }

  reset() {
    localStorage.removeItem(KEY);
    this.blobs.clear();
    this.hydrate(fresh());
  }

  persist() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      try {
        const p: Persisted = { items: [...this.items.values()], devices: this.devices, activities: this.activities, shares: this.shares, initialBytes: this.initialBytes };
        localStorage.setItem(KEY, JSON.stringify(p));
      } catch {
        /* quota exceeded – keep in memory only */
      }
    }, 250);
  }

  // ---------- tree helpers ----------
  get(id: string) {
    return this.items.get(id);
  }

  children(parentId: string | null, includeTrashed = false): FileItem[] {
    const out: FileItem[] = [];
    for (const i of this.items.values()) if (i.parentId === parentId && (includeTrashed || !i.isTrashed)) out.push(i);
    return out;
  }

  ancestors(id: string | null): FileItem[] {
    const out: FileItem[] = [];
    let cur = id ? this.items.get(id) : undefined;
    let guard = 0;
    while (cur && guard++ < 256) {
      out.unshift(cur);
      cur = cur.parentId ? this.items.get(cur.parentId) : undefined;
    }
    return out;
  }

  /** Trashed itself or inside a trashed folder. */
  isHidden(item: FileItem): boolean {
    return this.ancestors(item.id).some((a) => a.isTrashed);
  }

  isDescendant(candidateId: string, ancestorId: string): boolean {
    return this.ancestors(candidateId).some((a) => a.id === ancestorId);
  }

  descendants(id: string): FileItem[] {
    const out: FileItem[] = [];
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const c of this.children(cur, true)) {
        out.push(c);
        if (c.type === 'folder') stack.push(c.id);
      }
    }
    return out;
  }

  isReadOnly(folderId: string | null): boolean {
    if (this.accessLevel === 'read-only') return true;
    return this.ancestors(folderId).some((a) => a.readOnly);
  }

  location(item: FileItem): string {
    const parts = this.ancestors(item.parentId).map((a) => a.name);
    return [tr('service.home'), ...parts].join(' / ');
  }

  /** Clone with derived fields used by the UI. */
  view(item: FileItem, withLocation = false): FileItem {
    const v: FileItem = { ...item };
    if (item.type === 'folder') {
      const kids = this.children(item.id);
      v.itemCount = kids.length;
      v.previewIds = kids.filter((k) => k.type === 'file' && /^(jpg|jpeg|png|webp|heic|gif)$/.test(k.extension ?? '')).slice(0, 3).map((k) => k.id);
    }
    if (withLocation) v.location = this.location(item);
    return v;
  }

  log(type: ActivityType, item: Pick<FileItem, 'id' | 'name' | 'type'>, details?: string) {
    const device = this.devices.find((d) => d.isCurrent)?.name ?? tr('service.device.thisBrowser');
    this.activities.unshift({ id: makeId('a'), type, itemId: item.id, itemName: item.name, itemType: item.type, device: `${device} (this browser)`, timestamp: new Date().toISOString(), details });
    if (this.activities.length > 200) this.activities.length = 200;
  }

  currentBytes(): number {
    let s = 0;
    for (const i of this.items.values()) if (i.type === 'file') s += i.size;
    return s;
  }
}

export const db = new MockDb();

export const delay = (ms = 160) => new Promise<void>((r) => setTimeout(r, ms * (0.6 + Math.random() * 0.8)));
