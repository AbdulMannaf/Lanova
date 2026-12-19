import { Sha256, sha256Blob } from '../../utils/sha256';
import type { ItemChoice, FileHash, ArchiveListing, FolderSummary, FolderSizes, SizeEntry, ConflictResolution, FileItem, FilePreviewData, FileTypeInfo, LinkTarget, MoveConflict, MoveValidation, SearchOptions, UploadDescriptor, VideoStreamInfo } from '../../types';
import type { FileService } from '../types';
import { ConflictError, ServiceError } from '../errors';
import { emitChange } from '../events';
import { db, delay } from './db';
import { buildPreview } from './previews';
import { getExtension, getFileKind, makeId, splitName, uniqueName, validateName } from '../../utils/files';
import { mockImageUrl } from '../../utils/mockMedia';
import { t as tr } from '../../i18n';

const now = () => new Date().toISOString();
const DAY = 86400000;

function requireFolder(id: string | null): FileItem | null {
  if (id === null) return null;
  const f = db.get(id);
  if (!f || f.type !== 'folder' || db.isHidden(f)) throw new ServiceError('NOT_FOUND', tr('service.notFound.destination'));
  return f;
}

const SEP = '\\';
const MOCK_HOME = ['C:', 'Users', 'demo'].join(SEP);

function requireItem(id: string): FileItem {
  const it = db.get(id);
  if (!it) throw new ServiceError('NOT_FOUND', tr('service.notFound.item'));
  return it;
}

type WriteAction = 'modify' | 'createFolders' | 'rename' | 'delete' | 'copyInto' | 'duplicate' | 'upload';

function assertWritable(folderId: string | null, action: WriteAction = 'modify') {
  if (db.accessLevel === 'read-only') throw new ServiceError('FORBIDDEN', tr('service.readOnlyAccess'));
  if (db.isReadOnly(folderId)) {
    const name = (folderId ? db.get(folderId)?.name : undefined) ?? tr('service.home');
    throw new ServiceError('FORBIDDEN', tr(`service.forbidden.${action}`, { name }));
  }
}

function touch(folderId: string | null) {
  if (!folderId) return;
  const f = db.get(folderId);
  if (f) f.modifiedAt = now();
}

const siblingNames = (parentId: string | null, excludeIds: Set<string> = new Set()) =>
  new Set(db.children(parentId).filter((c) => !excludeIds.has(c.id)).map((c) => c.name));

function commit(...extra: ('shares' | 'activity' | 'storage')[]) {
  db.persist();
  emitChange('files', 'activity', 'storage', ...extra);
}

function setName(item: FileItem, name: string) {
  item.name = name;
  if (item.type === 'file') item.extension = getExtension(name);
}

function deepCopy(src: FileItem, parentId: string | null, name: string): FileItem[] {
  const t = now();
  const copy: FileItem = { ...src, id: makeId(src.type === 'folder' ? 'd' : 'f'), parentId, name, createdAt: t, modifiedAt: t, accessedAt: t, isShared: false, isStarred: false };
  delete copy.isTrashed;
  delete copy.trashedAt;
  delete copy.readOnly;
  const blob = db.blobs.get(src.id);
  if (blob) db.blobs.set(copy.id, blob);
  const out = [copy];
  if (src.type === 'folder') for (const c of db.children(src.id)) out.push(...deepCopy(c, copy.id, c.name));
  return out;
}

/** Chosen names for clashing items (resolution "rename"): every clash needs a valid, free name. */
export function checkRenames(conflicts: MoveConflict[], destinationFolderId: string | null, names: Record<string, string>) {
  const taken = new Set(db.children(destinationFolderId).map((c) => c.name.toLowerCase()));
  const still: MoveConflict[] = [];
  for (const c of conflicts) {
    const n = names[c.itemId]?.trim();
    if (!n) {
      still.push(c);
      continue;
    }
    const bad = validateName(n);
    if (bad) throw new ServiceError('INVALID', bad);
    if (taken.has(n.toLowerCase())) still.push({ ...c, name: n, self: undefined });
    taken.add(n.toLowerCase());
  }
  if (still.length) throw new ConflictError(still);
}

/** Saved size maps, like the hosts keep them (in memory, for this page load). */
const mockSizeCache = new Map<string, FolderSizes>();

export class MockFileService implements FileService {
  async getFiles(folderId: string | null) {
    await delay();
    if (folderId !== null) requireFolder(folderId);
    return db.children(folderId).map((i) => db.view(i));
  }

  async getFileById(id: string) {
    await delay(60);
    return db.view(requireItem(id), true);
  }

  async getFolderPath(folderId: string | null) {
    await delay(40);
    if (folderId === null) return [];
    requireFolder(folderId);
    return db.ancestors(folderId).map((a) => ({ ...a }));
  }

  async getFolderTree() {
    await delay(80);
    return [...db.items.values()].filter((i) => i.type === 'folder' && !db.isHidden(i)).map((i) => ({ ...i, readOnly: db.isReadOnly(i.id) || undefined }));
  }

  async createFolder(name: string, parentId: string | null) {
    await delay();
    const err = validateName(name);
    if (err) throw new ServiceError('INVALID', err);
    requireFolder(parentId);
    assertWritable(parentId, 'createFolders');
    const clean = name.trim();
    if ([...siblingNames(parentId)].some((n) => n.toLowerCase() === clean.toLowerCase())) throw new ServiceError('CONFLICT', tr('service.nameExists', { name: clean }));
    const t = now();
    const f: FileItem = { id: makeId('d'), name: clean, type: 'folder', size: 0, parentId, createdAt: t, modifiedAt: t, isStarred: false, isShared: false };
    db.items.set(f.id, f);
    touch(parentId);
    db.log('create_folder', f);
    commit();
    return db.view(f);
  }

  async renameFile(id: string, newName: string) {
    await delay();
    const it = requireItem(id);
    const err = validateName(newName);
    if (err) throw new ServiceError('INVALID', err);
    const clean = newName.trim();
    if (clean === it.name) return;
    assertWritable(it.parentId, 'rename');
    if (it.readOnly) throw new ServiceError('FORBIDDEN', tr('service.itemReadOnly'));
    if ([...siblingNames(it.parentId, new Set([id]))].some((n) => n.toLowerCase() === clean.toLowerCase())) throw new ServiceError('CONFLICT', tr('service.nameExists', { name: clean }));
    const old = it.name;
    setName(it, clean);
    it.modifiedAt = now();
    db.log('rename', it, `Renamed from "${old}"`);
    commit();
  }

  async deleteFile(id: string) {
    return this.deleteItems([id]);
  }

  async deleteItems(ids: string[], options: { permanent?: boolean } = {}) {
    await delay();
    const items = ids.map(requireItem);
    for (const it of items) {
      assertWritable(it.parentId, 'delete');
      if (it.readOnly) throw new ServiceError('FORBIDDEN', tr('service.cannotDeleteReadOnly', { name: it.name }));
    }
    const t = now();
    for (const it of items) {
      if (options.permanent) {
        for (const d of db.descendants(it.id)) {
          db.items.delete(d.id);
          db.blobs.delete(d.id);
        }
        db.items.delete(it.id);
        db.blobs.delete(it.id);
        db.shares = db.shares.filter((s) => db.items.has(s.itemId));
      } else {
        it.isTrashed = true;
        it.trashedAt = t;
      }
      touch(it.parentId);
      db.log('delete', it, options.permanent ? 'Permanently deleted' : 'Moved to Trash');
    }
    commit('shares');
  }

  async validateMove(itemIds: string[], destinationFolderId: string | null, mode: 'move' | 'copy' = 'move'): Promise<MoveValidation> {
    const errors: string[] = [];
    const conflicts: MoveConflict[] = [];
    let dest: FileItem | null = null;
    try {
      dest = requireFolder(destinationFolderId);
    } catch (e) {
      return { ok: false, errors: [(e as Error).message], conflicts, noop: false };
    }
    if (db.isReadOnly(destinationFolderId)) errors.push(tr('service.move.destinationReadOnly', { name: dest?.name ?? tr('service.home') }));
    const items: FileItem[] = [];
    for (const id of itemIds) {
      const it = db.get(id);
      if (!it || db.isHidden(it)) {
        errors.push(tr('service.notFound.selected'));
        continue;
      }
      items.push(it);
      if (mode === 'move' && db.isReadOnly(it.parentId)) errors.push(tr('service.move.sourceReadOnly', { name: it.name }));
      if (it.type === 'folder' && destinationFolderId) {
        if (it.id === destinationFolderId) errors.push(tr(mode === 'move' ? 'service.move.moveIntoItself' : 'service.move.copyIntoItself', { name: it.name }));
        else if (db.isDescendant(destinationFolderId, it.id)) errors.push(tr(mode === 'move' ? 'service.move.moveIntoSubfolder' : 'service.move.copyIntoSubfolder', { name: it.name }));
      }
    }
    const moving = items.filter((i) => mode === 'copy' || i.parentId !== destinationFolderId);
    const noop = mode === 'move' && items.length > 0 && moving.length === 0;
    if (!noop && !errors.length) {
      const existing = db.children(destinationFolderId).filter((c) => mode === 'copy' || !itemIds.includes(c.id));
      const seen = new Map<string, string>();
      for (const it of moving) {
        const key = it.name.toLowerCase();
        const clash = existing.find((e) => e.name.toLowerCase() === key && e.id !== it.id);
        if (clash) conflicts.push({ itemId: it.id, name: it.name, existingId: clash.id });
        else if (seen.has(key)) conflicts.push({ itemId: it.id, name: it.name, existingId: seen.get(key)! });
        seen.set(key, it.id);
      }
      if (mode === 'copy') {
        // Copying into the item's own folder: a clash with itself, which only another name solves.
        for (const it of moving) if (it.parentId === destinationFolderId && !conflicts.some((c) => c.itemId === it.id)) conflicts.push({ itemId: it.id, name: it.name, existingId: it.id, self: true });
      }
    }
    return { ok: errors.length === 0 && conflicts.length === 0 && !noop, errors: [...new Set(errors)], conflicts, noop };
  }

  async moveFile(id: string, destinationId: string | null, resolution?: ConflictResolution) {
    return this.moveItems([id], destinationId, resolution);
  }

  async moveItems(itemIds: string[], destinationFolderId: string | null, resolution?: ConflictResolution, names?: Record<string, string>) {
    await delay(200);
    if (db.accessLevel === 'read-only') assertWritable(null);
    const v = await this.validateMove(itemIds, destinationFolderId, 'move');
    if (v.errors.length) throw new ServiceError('INVALID', v.errors[0], v.errors);
    if (v.noop) return;
    if (v.conflicts.length && !resolution) throw new ConflictError(v.conflicts);
    if (resolution === 'rename') checkRenames(v.conflicts, destinationFolderId, names ?? {});

    // Validation passed: apply atomically.
    const t = now();
    const conflictIds = new Map(v.conflicts.map((c) => [c.itemId, c.existingId]));
    const taken = siblingNames(destinationFolderId, new Set(itemIds));
    const sources = new Set<string | null>();
    for (const id of itemIds) {
      const it = db.get(id)!;
      if (it.parentId === destinationFolderId) continue;
      const existingId = conflictIds.get(id);
      if (existingId) {
        const existing = db.get(existingId);
        if (resolution === 'replace' && existing && existing.parentId === destinationFolderId) {
          existing.isTrashed = true;
          existing.trashedAt = t;
          taken.delete(existing.name);
        } else if (resolution === 'rename' && names?.[id]) {
          setName(it, names[id].trim());
        } else {
          setName(it, uniqueName(it.name, taken));
        }
      }
      sources.add(it.parentId);
      it.parentId = destinationFolderId;
      taken.add(it.name);
    }
    sources.forEach(touch);
    touch(destinationFolderId);
    const destName = destinationFolderId ? db.get(destinationFolderId)!.name : 'Home';
    if (itemIds.length === 1) db.log('move', db.get(itemIds[0])!, `Moved to ${destName}`);
    else db.log('move', { id: itemIds[0], name: `${itemIds.length} items`, type: 'file' }, `Moved to ${destName}`);
    commit();
  }

  /**
   * Demo of per-item choices: merges folders (with the answers for clashing files inside), moves replaced
   * items' counterparts to Trash, and returns the items left for a plain move/copy plus their new names.
   */
  applyChoices(itemIds: string[], destId: string | null, mode: 'move' | 'copy', items: Record<string, ItemChoice>) {
    const t = now();
    const rest: string[] = [];
    const names: Record<string, string> = {};
    const there = (parent: string | null, name: string) => db.children(parent).find((c) => c.name.toLowerCase() === name.toLowerCase());
    const trash = (it: FileItem) => {
      it.isTrashed = true;
      it.trashedAt = t;
    };
    const place = (src: FileItem, parent: string | null, name: string) => {
      if (mode === 'move') {
        src.parentId = parent;
        setName(src, name);
      } else deepCopy(src, parent, name).forEach((c) => db.items.set(c.id, c));
    };
    const merge = (src: FileItem, target: FileItem, rel: string, files: NonNullable<ItemChoice['files']>) => {
      for (const c of db.children(src.id)) {
        const r = rel ? `${rel}/${c.name}` : c.name;
        const ex = there(target.id, c.name);
        if (!ex) place(c, target.id, c.name);
        else if (c.type === 'folder' && ex.type === 'folder') merge(c, ex, r, files);
        else {
          const f = files[r];
          if (f?.action === 'skip') continue;
          if (f?.action === 'replace') {
            trash(ex);
            place(c, target.id, c.name);
          } else place(c, target.id, uniqueName(f?.action === 'rename' && f.name ? f.name : c.name, siblingNames(target.id)));
        }
      }
      if (mode === 'move' && !db.children(src.id).length) trash(src);
      touch(target.id);
    };
    for (const id of itemIds) {
      const ch = items[id];
      const src = db.get(id)!;
      const ex = there(destId, src.name);
      if (ch?.action === 'merge' && ex?.type === 'folder' && src.type === 'folder') merge(src, ex, '', ch.files ?? {});
      else {
        if (ch?.action === 'replace' && ex && ex.id !== id) trash(ex);
        if (ch?.action === 'rename' && ch.name) names[id] = ch.name;
        rest.push(id);
      }
    }
    commit();
    return { rest, names };
  }

  async copyFile(id: string, destinationId: string | null, resolution?: ConflictResolution) {
    return this.copyItems([id], destinationId, resolution);
  }

  async copyItems(itemIds: string[], destinationFolderId: string | null, resolution?: ConflictResolution, names?: Record<string, string>) {
    await delay(220);
    assertWritable(destinationFolderId, 'copyInto');
    const v = await this.validateMove(itemIds, destinationFolderId, 'copy');
    if (v.errors.length) throw new ServiceError('INVALID', v.errors[0], v.errors);
    if (v.conflicts.length && !resolution) throw new ConflictError(v.conflicts);
    if (resolution === 'replace' && v.conflicts.some((c) => c.self)) throw new ServiceError('INVALID', tr('service.move.replaceSelf'));
    if (resolution === 'rename') checkRenames(v.conflicts, destinationFolderId, names ?? {});
    const t = now();
    const taken = siblingNames(destinationFolderId);
    const created: FileItem[] = [];
    const conflictIds = new Map(v.conflicts.map((c) => [c.itemId, c.existingId]));
    for (const id of itemIds) {
      const src = db.get(id)!;
      let name = src.name;
      const existingId = conflictIds.get(id);
      if (existingId && resolution === 'rename' && names?.[id]) name = names[id].trim();
      else if (existingId && resolution === 'replace') {
        const ex = db.get(existingId);
        if (ex && ex.parentId === destinationFolderId) {
          ex.isTrashed = true;
          ex.trashedAt = t;
          taken.delete(ex.name);
        }
      } else name = uniqueName(name, taken);
      taken.add(name);
      const copies = deepCopy(src, destinationFolderId, name);
      copies.forEach((c) => db.items.set(c.id, c));
      created.push(copies[0]);
    }
    touch(destinationFolderId);
    const destName = destinationFolderId ? db.get(destinationFolderId)!.name : 'Home';
    db.log('copy', created.length === 1 ? created[0] : { id: created[0].id, name: `${created.length} items`, type: 'file' }, `Copied to ${destName}`);
    commit();
    return created.map((c) => db.view(c));
  }

  async duplicateFile(id: string) {
    await delay();
    const src = requireItem(id);
    assertWritable(src.parentId, 'duplicate');
    const [base, ext] = splitName(src.name);
    const name = uniqueName(src.type === 'folder' ? `${src.name} copy` : `${base} copy${ext}`, siblingNames(src.parentId));
    const copies = deepCopy(src, src.parentId, name);
    copies.forEach((c) => db.items.set(c.id, c));
    touch(src.parentId);
    db.log('copy', copies[0], `Duplicated from "${src.name}"`);
    commit();
    return db.view(copies[0]);
  }

  async searchFiles(query: string, options: SearchOptions = {}) {
    await delay(180);
    const q = query.trim().toLowerCase();
    const scope = options.global ? null : options.folderId ?? null;
    const limit = options.limit ?? 500;
    const cutoff = dateCutoff(options.date);
    const out: FileItem[] = [];
    for (const it of db.items.values()) {
      if (it.isTrashed) continue;
      if (q && !it.name.toLowerCase().includes(q)) continue;
      if (options.kinds?.length && !options.kinds.includes(getFileKind(it))) continue;
      if (cutoff && !cutoff(Date.parse(it.modifiedAt))) continue;
      if (scope && !db.isDescendant(it.id, scope)) continue;
      if (it.id === scope) continue;
      if (db.isHidden(it)) continue;
      out.push(db.view(it, true));
      if (out.length >= limit) break;
    }
    return out;
  }

  async getRecentFiles(limit = 60) {
    await delay();
    const ts = (i: FileItem) => Math.max(Date.parse(i.accessedAt ?? i.modifiedAt), Date.parse(i.modifiedAt));
    return [...db.items.values()]
      .filter((i) => i.type === 'file' && !db.isHidden(i))
      .sort((a, b) => ts(b) - ts(a))
      .slice(0, limit)
      .map((i) => db.view(i, true));
  }

  async getStarredFiles() {
    await delay();
    return [...db.items.values()].filter((i) => i.isStarred && !db.isHidden(i)).map((i) => db.view(i, true));
  }

  async getSharedFiles() {
    await delay();
    return [...db.items.values()].filter((i) => i.isShared && !db.isHidden(i)).map((i) => db.view(i, true));
  }

  async getTrashFiles() {
    await delay();
    return [...db.items.values()]
      .filter((i) => i.isTrashed && !db.ancestors(i.parentId).some((a) => a.isTrashed))
      .sort((a, b) => (b.trashedAt ?? '').localeCompare(a.trashedAt ?? ''))
      .map((i) => db.view(i, true));
  }  async getTrashChildren(id: string) {
    await delay(80);
    requireItem(id);
    return db.children(id, true).map((c) => ({ ...db.view(c), isTrashed: true }));
  }


  async restoreFile(id: string) {
    const r = await this.restoreItems([id]);
    return { restoredToRoot: r.restoredToRoot > 0 };
  }

  async restoreItems(ids: string[]) {
    await delay();
    let toRoot = 0;
    for (const id of ids) {
      const it = requireItem(id);
      const parent = it.parentId ? db.get(it.parentId) : null;
      if (it.parentId && (!parent || db.isHidden(parent))) {
        it.parentId = null;
        toRoot++;
      }
      setName(it, uniqueName(it.name, siblingNames(it.parentId, new Set([it.id]))));
      delete it.isTrashed;
      delete it.trashedAt;
      touch(it.parentId);
      db.log('restore', it, toRoot ? 'Restored to Home (original folder unavailable)' : 'Restored from Trash');
    }
    commit();
    return { restoredToRoot: toRoot };
  }

  async getTrashLocations() {
    await delay(40);
    return [[MOCK_HOME, 'AppData', 'Roaming', 'Lanova', 'trash'].join(SEP)];
  }

  async revealOnHost(id: string) {
    await delay(80);
    requireItem(id);
  }

  /** Mock shortcuts have no content: a .url opens a website, the others the folder they are in. */
  /** Uploaded files are hashed for real; demo files get a stable made-up hash. */
  async getFileHash(id: string): Promise<FileHash> {
    await delay(80);
    const it = requireItem(id);
    if (it.type !== 'file') throw new ServiceError('NOT_FOUND', tr('service.api.not_file'), undefined, { apiCode: 'not_file', status: 400 });
    const blob = db.blobs.get(id);
    return { sha256: blob ? await sha256Blob(blob) : new Sha256().update(new TextEncoder().encode(`${id}:${it.size}`)).hex(), size: it.size };
  }

  async getLinkTarget(id: string): Promise<LinkTarget> {
    await delay(60);
    const it = requireItem(id);
    const ext = (it.extension ?? '').toLowerCase();
    if (!['lnk', 'url', 'desktop'].includes(ext)) throw new ServiceError('NOT_FOUND', tr('service.api.not_link'), undefined, { apiCode: 'not_link', status: 404 });
    if (ext === 'url') return { kind: 'url', target: null, url: 'https://example.com/' };
    const parent = it.parentId && it.parentId !== 'root' ? db.items.get(it.parentId) : undefined;
    if (!parent) throw new ServiceError('NOT_FOUND', tr('service.api.target_missing'), undefined, { apiCode: 'target_missing', status: 404 });
    return { kind: ext as 'lnk' | 'desktop', target: { ...parent }, url: null };
  }

  async emptyTrash() {
    await delay(300);
    const trashed = [...db.items.values()].filter((i) => i.isTrashed);
    let n = 0;
    for (const t of trashed) {
      if (!db.items.has(t.id)) continue;
      for (const d of db.descendants(t.id)) db.items.delete(d.id);
      db.items.delete(t.id);
      n++;
    }
    db.shares = db.shares.filter((s) => db.items.has(s.itemId));
    commit('shares');
    return n;
  }

  async setStarred(ids: string[], starred: boolean) {
    await delay(80);
    ids.forEach((id) => (requireItem(id).isStarred = starred));
    db.persist();
    emitChange('files');
  }

  /** The demo keeps nothing between page loads, so there is never an upload to continue. */
  async getPendingUploads() {
    return [];
  }

  async resumeUploads(): Promise<FileItem[]> {
    return [];
  }

  discardPendingUploads() {}

  async uploadFiles(files: UploadDescriptor[], parentId: string | null) {
    await delay(120);
    requireFolder(parentId);
    assertWritable(parentId, 'upload');
    const t = now();
    const created: FileItem[] = [];
    const folderCache = new Map<string, string | null>();
    const ensureFolder = (segments: string[]): string | null => {
      let cur = parentId;
      let key = '';
      for (const seg of segments) {
        key += '/' + seg;
        if (folderCache.has(key)) {
          cur = folderCache.get(key)!;
          continue;
        }
        const existing = db.children(cur).find((c) => c.type === 'folder' && c.name.toLowerCase() === seg.toLowerCase());
        if (existing) cur = existing.id;
        else {
          const f: FileItem = { id: makeId('d'), name: seg, type: 'folder', size: 0, parentId: cur, createdAt: t, modifiedAt: t, isStarred: false, isShared: false };
          db.items.set(f.id, f);
          if (cur === parentId) created.push(f);
          cur = f.id;
        }
        folderCache.set(key, cur);
      }
      return cur;
    };
    for (const d of files) {
      const segs = (d.relativePath ?? d.name).split('/').filter(Boolean);
      const fileName = segs.pop() ?? d.name;
      const folderId = segs.length ? ensureFolder(segs) : parentId;
      // replace: the file of that name goes to Trash first; a folder is never replaced.
      const old = d.replace ? db.children(folderId).find((c) => c.type === 'file' && c.name.toLowerCase() === fileName.toLowerCase()) : undefined;
      if (old) {
        old.isTrashed = true;
        old.trashedAt = t;
      }
      const name = uniqueName(fileName, siblingNames(folderId));
      const item: FileItem = {
        id: makeId('f'),
        name,
        type: 'file',
        mimeType: d.type || undefined,
        extension: getExtension(name),
        size: d.size,
        parentId: folderId,
        createdAt: t,
        modifiedAt: d.lastModified ? new Date(d.lastModified).toISOString() : t,
        accessedAt: t,
        isStarred: false,
        isShared: false,
      };
      db.items.set(item.id, item);
      if (d.file) db.blobs.set(item.id, d.file);
      if (folderId === parentId) created.push(item);
    }
    touch(parentId);
    db.log('upload', created.length === 1 ? created[0] : { id: created[0]?.id ?? '', name: `${files.length} files`, type: 'file' }, `Uploaded to ${parentId ? db.get(parentId)!.name : 'Home'}`);
    commit();
    return created.map((c) => db.view(c));
  }

  async recordDownload(ids: string[]) {
    await delay(40);
    const t = now();
    const items = ids.map(requireItem);
    items.forEach((i) => (i.accessedAt = t));
    db.log('download', items.length === 1 ? items[0] : { id: items[0].id, name: `${items.length} items`, type: 'file' }, 'Simulated download');
    db.persist();
    emitChange('activity');
  }

  /** Demo host is Windows: top-level locations live in C:\Users\demo. */
  async getHostPaths(ids: string[]) {
    await delay(60);
    return ids.map((id) => {
      const it = requireItem(id);
      const chain = it.parentId ? db.ancestors(it.parentId) : [];
      return [MOCK_HOME, ...chain.map((c) => c.name), it.name].join(SEP);
    });
  }

  async resolveHostPath(path: string) {
    await delay(80);
    const text = path.trim().replace(/^["']|["']$/g, '').split('/').join(SEP).replace(/[\\]+$/, '');
    const missing = () => new ServiceError('NOT_FOUND', tr('service.notFound.item'));
    if (!text.toLowerCase().startsWith(MOCK_HOME.toLowerCase() + SEP)) throw missing();
    let parent: string | null = null;
    let hit: FileItem | undefined;
    for (const seg of text.slice(MOCK_HOME.length + 1).split(SEP).filter(Boolean)) {
      if (hit && hit.type !== 'folder') throw missing();
      hit = db.children(parent).find((c) => !db.isHidden(c) && c.name.toLowerCase() === seg.toLowerCase());
      if (!hit) throw missing();
      parent = hit.id;
    }
    if (!hit) throw missing();
    return db.view(hit, true);
  }

  async getFolderSummary(id: string): Promise<FolderSummary> {
    await delay(400);
    const root = requireItem(id);
    if (root.type !== 'folder') throw new ServiceError('INVALID', tr('service.notFound.destination'));
    const out: FolderSummary = { files: 0, folders: 0, size: 0, skipped: 0, partial: false };
    const walk = (parentId: string) => {
      for (const it of db.children(parentId)) {
        if (it.type === 'folder') {
          out.folders++;
          walk(it.id);
        } else {
          out.files++;
          out.size += it.size;
        }
      }
    };
    walk(root.id);
    return out;
  }
  async getFolderSizes(id: string, opts: { cached?: boolean } = {}): Promise<FolderSizes> {
    const saved = opts.cached ? mockSizeCache.get(id) : undefined;
    if (saved) return { ...saved, cached: true };
    const sum = await this.getFolderSummary(id);
    const total = (it: FileItem): { size: number; files: number } =>
      it.type !== 'folder'
        ? { size: it.size, files: 1 }
        : db.children(it.id).reduce((a, c) => {
            const x = total(c);
            return { size: a.size + x.size, files: a.files + x.files };
          }, { size: 0, files: 0 });
    const items: SizeEntry[] = db
      .children(id)
      .map((it) => ({ id: it.id, name: it.name, type: it.type === 'folder' ? ('folder' as const) : ('file' as const), ...total(it) }))
      .sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
    const out: FolderSizes = { ...sum, items: items.slice(0, 500), otherSize: items.slice(500).reduce((s, x) => s + x.size, 0), otherCount: Math.max(0, items.length - 500), measuredAt: new Date().toISOString() };
    mockSizeCache.set(id, out);
    return out;
  }
  async getArchiveContents(id: string): Promise<ArchiveListing> {
    await delay(150);
    const it = requireItem(id);
    if (getFileKind(it) !== 'archive') throw new ServiceError('INVALID', tr('files.archive.notListable'));
    // Mock archives hold no real data: a fixed sample structure.
    const base = splitName(it.name)[0].replace(/\.tar$/i, '') || 'archive';
    const entries: ArchiveListing['entries'] = [
      { path: base, type: 'folder', size: 0 },
      { path: `${base}/docs`, type: 'folder', size: 0 },
      { path: `${base}/docs/readme.txt`, type: 'file', size: 1840 },
      { path: `${base}/docs/notes.md`, type: 'file', size: 920 },
      { path: `${base}/images/photo.jpg`, type: 'file', size: Math.max(0, it.size - 2760) },
    ];
    return { format: 'zip', entries, files: 3, folders: 3, size: entries.reduce((n, e) => n + e.size, 0), truncated: false };
  }
  async getPreview(id: string): Promise<FilePreviewData> {
    await delay(120);
    const it = requireItem(id);
    it.accessedAt = now();
    db.persist();
    return buildPreview(it, db.blobs.get(id));
  }

  async getFileType(id: string): Promise<FileTypeInfo> {
    await delay(40);
    const it = requireItem(id);
    const kind = getFileKind(it);
    const text = kind === 'text' || kind === 'code' || it.extension === 'csv';
    // Mock data has no real bytes: the extension is trusted, so there is never a mismatch.
    return { mimeType: it.mimeType ?? 'application/octet-stream', detectedExtension: null, extensionMatches: true, text, editable: text && db.accessLevel === 'read-write' && !it.readOnly };
  }

  async saveFileContent(id: string, text: string, baseModified: string | null): Promise<FileItem> {
    await delay(150);
    const it = requireItem(id);
    if (db.accessLevel === 'read-only' || it.readOnly) throw new ServiceError('FORBIDDEN', tr('service.edit.readOnly'));
    if (baseModified && Math.floor(Date.parse(baseModified) / 1000) !== Math.floor(Date.parse(it.modifiedAt) / 1000)) {
      throw new ServiceError('CONFLICT', tr('service.edit.modified'), undefined, { apiCode: 'modified', status: 409 });
    }
    const file = new File([text], it.name, { type: it.mimeType ?? 'text/plain' });
    db.blobs.set(id, file);
    it.size = file.size;
    it.modifiedAt = now();
    db.log('edit', it);
    db.persist();
    emitChange('files', 'activity');
    return { ...it };
  }

  private blobUrls = new Map<string, string>();
  getContentUrl(item: FileItem) {
    const blob = db.blobs.get(item.id);
    if (!blob) return undefined;
    let u = this.blobUrls.get(item.id);
    if (!u) this.blobUrls.set(item.id, (u = URL.createObjectURL(blob)));
    return u;
  }
  /** Demo mode cannot convert videos, like a host without ffmpeg. */
  async getVideoStreamInfo(): Promise<VideoStreamInfo> {
    throw new ServiceError('UNKNOWN', 'This host cannot convert videos.', undefined, { apiCode: 'not_supported', status: 501 });
  }
  getVideoStreamUrl() {
    return '';
  }
  getThumbnailUrl(item: FileItem) {
    if (getFileKind(item) !== 'image') return undefined;
    // Demo mode: uploaded HEIC photos have no thumbnail, like a host without a HEIC decoder.
    if (/\.(heic|heif)$/i.test(item.name)) return `./__no-thumbnail/${item.id}`;
    const blob = db.blobs.get(item.id);
    if (blob) {
      let u = this.blobUrls.get(item.id);
      if (!u) this.blobUrls.set(item.id, (u = URL.createObjectURL(blob)));
      return u;
    }
    return mockImageUrl(item.id, 320, 210);
  }
}

function dateCutoff(f?: SearchOptions['date']): ((t: number) => boolean) | null {
  const n = Date.now();
  switch (f) {
    case 'today': {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      return (t) => t >= d.getTime();
    }
    case 'week':
      return (t) => t >= n - 7 * DAY;
    case 'month':
      return (t) => t >= n - 30 * DAY;
    case 'year':
      return (t) => t >= n - 365 * DAY;
    case 'older':
      return (t) => t < n - 365 * DAY;
    default:
      return null;
  }
}
