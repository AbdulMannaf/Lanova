/**
 * Mock duplicate scans. Mock files have no bytes, so the results are invented from the folder's
 * files; only the flow (queue, progress, review, delete) is realistic.
 */
import type { DuplicateGroup, DuplicateMode, DuplicateScan, EmptyKind, FileItem } from '../../types';
import type { DuplicateService } from '../types';
import { ServiceError } from '../errors';
import { db, delay } from './db';
import { getFileKind, makeId } from '../../utils/files';
import { t as tr } from '../../i18n';

const TICKS = 24;

export class MockDuplicateService implements DuplicateService {
  private scans: { scan: DuplicateScan; sets: string[][]; tick: number; timer: number }[] = [];

  private find(id: string) {
    const s = this.scans.find((x) => x.scan.id === id);
    if (!s) throw new ServiceError('NOT_FOUND', tr('service.notFound.scan'));
    return s;
  }

  async startScan(folderIds: string[] | null, mode: DuplicateMode, empty?: EmptyKind[], minSize?: number) {
    await delay(80);
    const inside = new Set(folderIds?.flatMap((id) => db.descendants(id).map((d) => d.id)));
    const files = [...db.items.values()].filter((i) => i.type === 'file' && !i.isTrashed && (!folderIds || inside.has(i.id)));
    const images = files.filter((i) => getFileKind(i) === 'image');
    const pool = mode === 'visual' ? images : files;
    const sets: string[][] = [];
    const want = mode === 'empty' ? (empty?.length ? empty : (['files', 'folders'] as EmptyKind[])) : null;
    if (want) {
      // [empty files, empty folders]; the mock invents a few zero-byte files when it has none.
      const folders = [...db.items.values()].filter((i) => i.type === 'folder' && !i.isTrashed && i.parentId && (!folderIds || (inside.has(i.id) && !folderIds.includes(i.id))));
      sets.push(want.includes('files') ? files.filter((f) => f.size === 0).concat(files.slice(0, 3)).map((f) => f.id) : []);
      sets.push(want.includes('folders') ? folders.filter((f) => this.isEmpty(f.id)).concat(folders.slice(0, 2)).map((f) => f.id) : []);
    } else if (mode === 'large') sets.push(files.filter((f) => f.size >= (minSize ?? 0)).map((f) => f.id));
    else for (let i = 0; i + 2 < pool.length && sets.length < 6; i += 3) sets.push(pool.slice(i, i + (sets.length % 2 ? 3 : 2)).map((f) => f.id));
    const scan: DuplicateScan = {
      id: makeId('dup'), folderIds: folderIds ?? ['root'], folderNames: folderIds ? folderIds.map((id) => db.items.get(id)?.name ?? '') : [''], folderId: folderIds?.[0] ?? 'root', folderName: folderIds ? (db.items.get(folderIds[0])?.name ?? '') : '', mode, empty: want, minSize: mode === 'large' ? (minSize ?? null) : null, status: 'running', phase: 'listing',
      processed: 0, total: 0, filesFound: pool.length, skipped: 0, groupCount: 0, duplicateCount: 0, reclaimableBytes: 0, truncated: false,
      startedAt: new Date().toISOString(), finishedAt: null, error: null,
    };
    const entry = { scan, sets, tick: 0, timer: 0 };
    entry.timer = window.setInterval(() => this.advance(entry), 300);
    this.scans.unshift(entry);
    return { ...scan };
  }

  private advance(e: (typeof this.scans)[number]) {
    if (e.scan.status !== 'running') return;
    e.tick++;
    Object.assign(e.scan, { phase: 'hashing', total: e.scan.filesFound, processed: Math.round((e.scan.filesFound * e.tick) / TICKS) });
    if (e.tick < TICKS) return;
    const groups = this.groups(e.sets, e.scan.mode);
    const isEmpty = e.scan.mode === 'empty' || e.scan.mode === 'large';
    Object.assign(e.scan, {
      status: 'done', finishedAt: new Date().toISOString(), groupCount: groups.length,
      duplicateCount: groups.reduce((n, g) => n + g.items.length - (isEmpty ? 0 : 1), 0),
      reclaimableBytes: groups.reduce((n, g) => n + g.items.slice(e.scan.mode === 'large' ? 0 : 1).reduce((m, i) => m + i.size, 0), 0),
    });
    window.clearInterval(e.timer);
  }

  private isEmpty(id: string) {
    return !db.descendants(id).some((d) => d.id !== id && d.type === 'file' && !d.isTrashed);
  }

  private groups(sets: string[][], mode: DuplicateMode): DuplicateGroup[] {
    if (mode === 'large') {
      const items = (sets[0] ?? []).map((id) => db.items.get(id)).filter((i): i is FileItem => !!i && !i.isTrashed).sort((a, b) => b.size - a.size);
      return items.length ? [{ id: 'large', kind: 'largeFile' as const, items: items.map((it) => ({ ...it, location: db.location(it), similarity: 100, width: null, height: null, exactSet: null })) }] : [];
    }
    if (mode === 'empty')
      return sets
        .map((ids, k) => ({ k, items: ids.map((id) => db.items.get(id)).filter((i): i is FileItem => !!i && !i.isTrashed) }))
        .filter((g) => g.items.length)
        .map(({ k, items }) => ({
          id: k ? 'folders' : 'files',
          kind: k ? ('emptyFolder' as const) : ('emptyFile' as const),
          items: items.map((it) => ({ ...it, location: db.location(it), size: k ? it.size : 0, similarity: 100, width: null, height: null, exactSet: null })),
        }));
    return sets
      .map((ids) => ids.map((id) => db.items.get(id)).filter((i): i is FileItem => !!i && !i.isTrashed))
      .filter((items) => items.length > 1)
      .map((items, g) => ({
        id: `g${g}`,
        kind: mode as 'exact' | 'visual',
        items: items.map((it, n) => ({
          ...it,
          location: db.location(it),
          size: mode === 'exact' ? items[0].size : it.size,
          similarity: mode === 'exact' ? 100 : 100 - n * 3,
          width: mode === 'visual' ? 4000 / (n + 1) : null,
          height: mode === 'visual' ? 3000 / (n + 1) : null,
          exactSet: mode === 'exact' ? 1 : null,
        })),
      }));
  }

  async getScans() {
    await delay(40);
    return this.scans.map((s) => ({ ...s.scan }));
  }
  async getScan(id: string) {
    await delay(60);
    const s = this.find(id);
    return { scan: { ...s.scan }, groups: s.scan.status === 'done' ? this.groups(s.sets, s.scan.mode) : [] };
  }
  async controlScan(id: string, action: 'pause' | 'resume' | 'cancel') {
    const s = this.find(id).scan;
    s.status = action === 'pause' ? 'paused' : action === 'resume' ? 'running' : 'cancelled';
    return { ...s };
  }
  async deleteScan(id: string) {
    window.clearInterval(this.find(id).timer);
    this.scans = this.scans.filter((s) => s.scan.id !== id);
  }
}
