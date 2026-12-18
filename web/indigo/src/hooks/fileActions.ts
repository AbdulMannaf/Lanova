import { fileService } from '../services';
import { planUpload } from './uploadPlan';
import { planTransfer } from './transferPlan';
import { describeTransfer, type InfoPart, type InfoRef } from '../stores/taskInfo';
import { ConflictError, ServiceError, UploadBatchError, errorMessage } from '../services/errors';
import { useBrowser } from '../stores/browserStore';
import { dialogs, type CompressChoice } from '../stores/dialogStore';
import { useSettings } from '../stores/settingsStore';
import { toast } from '../stores/toastStore';
import { startScan } from '../stores/duplicateStore';
import { clearSelections, runTask } from '../stores/taskStore';
import { setTransferAbort, useUi, type PreviewSource } from '../stores/uiStore';
import type { FileItem, MoveConflict, PanelId, UploadDescriptor } from '../types';
import type { UploadProgress } from '../services/types';
import type { PendingUpload } from '../utils/pendingUploads';
import { formatBytes, isShortcut, makeId, splitName, uniqueName, validateName } from '../utils/files';
import { goTo } from '../utils/navigation';
import { byName } from '../utils/bulkRename';
import { emitChange } from '../services/events';
import { copyText } from '../utils/format';
import { t } from '../i18n';
import { can } from '../stores/authStore';
import { USE_MOCK_API } from '../services';
import { WRITE_PERMISSIONS, type Permission } from '../utils/permissions';

/** Params for plural keys whose "one" form names the single item and "other" form counts them. */
const itemParams = (items: { name: string }[]) => ({ count: items.length, name: items[0]?.name ?? '' });
const label = (items: { name: string }[]) => t('actions.itemsLabel', itemParams(items));

/**
 * UI permission check (the server enforces permissions anyway). With a permission id it checks
 * that permission; without one it checks for any write permission.
 */
export const canWrite = (p?: Permission) => (p ? can(p) : WRITE_PERMISSIONS.some((x) => can(x as Permission)));

function guardWrite(p: Permission): boolean {
  if (can(p)) return true;
  toast.error(t('actions.readOnly.title'), t('actions.readOnly.message'));
  return false;
}

async function folderName(id: string | null) {
  if (!id) return t('actions.home');
  try {
    return (await fileService.getFileById(id)).name;
  } catch {
    return t('actions.folderFallback');
  }
}

/** A free name ("Report (2).pdf") in the destination for each clashing item, none used twice. */
async function suggestNames(conflicts: MoveConflict[], destinationId: string | null): Promise<Record<string, string>> {
  let taken = new Set<string>();
  try {
    taken = new Set((await fileService.getFiles(destinationId)).map((f) => f.name));
  } catch {
    /* suggestions only: the host still checks */
  }
  const out: Record<string, string> = {};
  for (const c of conflicts) {
    taken.add(c.name);
    out[c.itemId] = uniqueName(c.name, taken);
    taken.add(out[c.itemId]);
  }
  return out;
}

function report(e: unknown, title = t('actions.failed')) {
  if (e instanceof ServiceError && e.details && e.details.length > 1) {
    void dialogs.alert({ title, message: e.message, detail: e.details });
  } else toast.error(title, errorMessage(e));
}

/** Simulated transfer progress at LAN-like speeds. */
function simulateTransfer(kind: 'upload' | 'download', name: string, total: number, info?: InfoPart[]): Promise<boolean> {
  const id = makeId('t');
  const ui = useUi.getState();
  const bytesPerTick = Math.max(total / 40, 3_000_000); // ≥ 30 MB/s at 100 ms ticks
  let loaded = 0;
  ui.upsertTransfer({ id, kind, name, total, loaded, status: 'running', startedAt: Date.now() });
  if (info) describeTransfer(id, info);
  return new Promise((resolve) => {
    const timer = window.setInterval(() => {
      const t = useUi.getState().transfers.find((x) => x.id === id);
      if (!t || t.status === 'cancelled') {
        window.clearInterval(timer);
        resolve(false);
        return;
      }
      if (t.status === 'paused') return;
      loaded = Math.min(total, loaded + bytesPerTick * (0.6 + Math.random() * 0.8));
      const done = loaded >= total;
      useUi.getState().upsertTransfer({ ...t, loaded, status: done ? 'done' : 'running' });
      if (done) {
        window.clearInterval(timer);
        resolve(true);
      }
    }, 100);
  });
}

/** An item in task details: shown by name until the host reports its path. */
const ref = (i: Pick<FileItem, 'id' | 'name'>): InfoRef => ({ id: i.id, name: i.name });

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/**
 * Upload packed into one archive: the files go into a hidden working folder in the destination,
 * the host compresses them into the destination (a background task), and the working folder is
 * removed whatever the outcome. Only existing endpoints are used, so every host supports it.
 */
async function uploadPacked(descriptors: UploadDescriptor[], parentId: string | null, choice: CompressChoice) {
  const { name: archive, format, level } = choice;
  let work: FileItem;
  try {
    work = await fileService.createFolder(makeId('.lanova-upload'), parentId);
  } catch (e) {
    return report(e, t('actions.upload.failed'));
  }
  const cleanup = async () => {
    try {
      await fileService.deleteItems([work.id], { permanent: true });
    } catch {
      // Without permission to delete permanently, the working folder goes to the Trash.
      await fileService.deleteItems([work.id]).catch(() => {});
    }
    emitChange('files');
  };
  const total = descriptors.reduce((s, d) => s + d.size, 0);
  const info: InfoPart[] = [{ label: 'from', values: descriptors.map((d) => d.relativePath || d.name) }, { label: 'to', refs: [{ id: parentId, name: '' }] }, { label: 'archive', values: [archive] }];
  if (USE_MOCK_API && !(await simulateTransfer('upload', archive, Math.max(total, 1), info))) {
    await cleanup();
    return void toast.info(t('actions.upload.cancelled'), archive);
  }
  const tr = USE_MOCK_API ? null : trackTransfer('upload', archive, total, descriptors.length, info);
  try {
    await fileService.uploadFiles(descriptors, work.id, tr ? { onUpload: tr.upload, signal: tr.signal } : undefined);
    tr?.finish('done');
  } catch (e) {
    await cleanup();
    if (isAbort(e) || (e instanceof UploadBatchError && e.outcome === 'cancelled')) {
      tr?.finish('cancelled');
      return void toast.info(t('actions.upload.cancelled'), archive);
    }
    tr?.finish('error', errorMessage(e));
    if (e instanceof UploadBatchError) return void dialogs.alert({ title: t('actions.upload.failed'), message: e.message, detail: e.details });
    return report(e, t('actions.upload.failed'));
  }
  const items = await fileService.getFiles(work.id).catch(() => [] as FileItem[]);
  if (!items.length) return cleanup();
  const started = await runTask(
    { type: 'compress', itemIds: items.map((i) => i.id), destinationFolderId: parentId, name: archive, format, ...(format === 'tar' ? {} : { level }) },
    archive,
    undefined,
    [{ label: 'to', refs: [{ id: parentId, name: '' }] }, { label: 'archive', values: [archive] }],
    () => void cleanup(),
  );
  if (!started) await cleanup();
}

/**
 * A real upload or download in the task list: progress from the browser, cancel through an
 * AbortController (no pause). `total` 0 means unknown until the response says.
 */
function trackTransfer(kind: 'upload' | 'download', name: string, total: number, fileCount?: number, info?: InfoPart[]) {
  const id = makeId('t');
  const ctrl = new AbortController();
  const ui = () => useUi.getState();
  const current = () => ui().transfers.find((x) => x.id === id);
  ui().upsertTransfer({ id, kind, name, total, loaded: 0, status: 'running', startedAt: Date.now(), pausable: false, ...(kind === 'upload' ? { phase: 'uploading' as const, finalized: 0, filesDone: 0, fileCount } : {}) });
  setTransferAbort(id, () => ctrl.abort());
  if (info) describeTransfer(id, info);
  let last = 0;
  return {
    signal: ctrl.signal,
    progress(loaded: number, size: number) {
      const t = current();
      // At most ~10 updates a second, so large transfers don't flood the store.
      if (!t || t.status !== 'running' || (Date.now() - last < 100 && loaded < (size || t.total))) return;
      last = Date.now();
      ui().upsertTransfer({ ...t, loaded, total: size || Math.max(t.total, loaded) });
    },
    /** Host-reported upload state (bytes stored, files in place). */
    upload(p: UploadProgress) {
      const t = current();
      const done = p.phase === 'finalizing' && p.finalized >= p.total;
      if (!t || t.status !== 'running' || (Date.now() - last < 100 && !done && p.phase === t.phase)) return;
      last = Date.now();
      ui().upsertTransfer({ ...t, loaded: p.received, total: p.total, phase: p.phase === 'waiting' ? 'waiting' : p.received >= p.total ? 'finalizing' : 'uploading', finalized: p.finalized, filesDone: p.filesDone, fileCount: p.files });
    },
    finish(status: 'done' | 'error' | 'cancelled', error?: string) {
      setTransferAbort(id, null);
      const t = current();
      if (!t) return;
      const done = status === 'done';
      ui().upsertTransfer({
        ...t, status, error, loaded: done ? Math.max(t.total, t.loaded) : t.loaded, total: Math.max(t.total, t.loaded),
        ...(done && t.phase ? { finalized: t.total, filesDone: t.fileCount } : {}),
      });
    },
  };
}

export const fileActions = {
  openItem(item: FileItem, panel: PanelId, siblings: FileItem[] = []) {
    if (item.type === 'folder') {
      useBrowser.getState().navigate(panel, item.id);
      if (panel === 'main') goTo('/files');
    } else if (isShortcut(item) && !item.isTrashed) void fileActions.openShortcut(item, panel, siblings);
    else fileActions.preview(item, siblings);
  },

  /**
   * Opens what a shortcut (.lnk, .url, .desktop) points to. The host checks the target is inside
   * this user's locations; web links open in a new tab after asking. Files it cannot resolve are
   * previewed as they are.
   */
  async openShortcut(item: FileItem, panel: PanelId, siblings: FileItem[] = []) {
    try {
      const r = await fileService.getLinkTarget(item.id);
      if (r.url) {
        const ok = await dialogs.confirm({ title: t('actions.shortcut.webTitle'), message: t('actions.shortcut.webMessage', { url: r.url }), confirmLabel: t('actions.shortcut.webOpen') });
        if (ok) window.open(r.url, '_blank', 'noopener,noreferrer');
        return;
      }
      if (r.target) fileActions.openItem(r.target, panel, [r.target]);
    } catch (e) {
      if (e instanceof ServiceError && e.apiCode === 'not_link') return fileActions.preview(item, siblings);
      report(e, t('actions.shortcut.failed'));
    }
  },

  openFolderInMain(folderId: string | null) {
    useBrowser.getState().navigate('main', folderId);
    useUi.getState().set({ search: '' });
    goTo('/files');
  },

  /** Opens the folder that contains the item and selects, scrolls to and highlights the item. */
  showInFolder(item: Pick<FileItem, 'id' | 'parentId'>) {
    const folderId = item.parentId === 'root' ? null : item.parentId;
    useUi.getState().set({ reveal: { id: item.id, folderId } });
    fileActions.openFolderInMain(folderId);
  },

  openInDropZone(folderId: string | null) {
    useBrowser.getState().openInDropZone(folderId);
  },

  /** Extracts an archive into a new folder next to it (background task). */
  async extract(item: FileItem) {
    if (!guardWrite('files.extract')) return;
    // The new folder is named after the archive; when that name is taken, ask for another one.
    const folder = item.name.replace(/\.(tar\.gz|tgz|zip|tar|gz)$/i, '') || item.name;
    let siblings: FileItem[] = [];
    try {
      siblings = await fileService.getFiles(item.parentId);
    } catch {
      /* the host still makes the name unique */
    }
    let name: string | undefined;
    const existing = siblings.find((s) => s.name.toLowerCase() === folder.toLowerCase());
    let conflicts: MoveConflict[] = existing ? [{ itemId: item.id, name: folder, existingId: existing.id }] : [];
    for (;;) {
      if (conflicts.length) {
        const r = await dialogs.conflict({ conflicts, destinationName: await folderName(item.parentId), mode: 'extract', suggestions: { [item.id]: uniqueName(folder, new Set(siblings.map((s) => s.name))) } });
        if (!r || r.resolution !== 'rename') return;
        name = r.names[item.id];
      }
      try {
        await runTask({ type: 'extract', itemId: item.id, name }, item.name, undefined, [{ label: 'archive', refs: [ref(item)] }, { label: 'to', refs: [{ id: item.parentId, name: '' }] }, { label: 'items', values: [name ?? folder] }]);
        return;
      } catch (e) {
        if (!(e instanceof ConflictError)) return report(e, t('actions.failed'));
        conflicts = e.conflicts.length ? e.conflicts : [{ itemId: item.id, name: name ?? folder, existingId: '' }];
        siblings = await fileService.getFiles(item.parentId).catch(() => siblings);
      }
    }
  },

  /** Compresses items into an archive (ZIP, TAR or TAR.GZ) next to them (background task). */
  async compress(items: FileItem[]) {
    if (!items.length || !guardWrite('files.archive')) return;
    const suggested = items.length === 1 ? splitName(items[0].name)[0] || items[0].name : t('actions.compress.defaultName');
    const picked = await dialogs.compress({ title: t('actions.compress.title', itemParams(items)), base: suggested });
    if (!picked) return;
    const { name, format, level } = picked;
    const started = await runTask({ type: 'compress', itemIds: items.map((i) => i.id), name, format, ...(format === 'tar' ? {} : { level }) }, name, undefined, [{ label: 'from', refs: items.map(ref) }, { label: 'to', refs: [{ id: items[0].parentId, name: '' }] }, { label: 'archive', values: [name] }]);
    if (started) clearSelections();
  },

  /** Empties the Trash in the background, with progress. */
  async emptyTrash(count: number) {
    if (!guardWrite('files.deletePermanent')) return;
    if (!(await dialogs.confirm({ title: t('pages.trash.emptyConfirm.title'), message: t('pages.trash.emptyConfirm.message', { count }), confirmLabel: t('pages.trash.emptyConfirm.confirm'), danger: true }))) return;
    await runTask({ type: 'emptyTrash' }, t('tasks.title.emptyTrash'), () => toast.success(t('pages.trash.emptied'), t('pages.trash.emptiedDetail', { count })));
  },

  /** Asks for the kind of duplicates and starts a background scan (null = every location). */
  async findDuplicates(folder: { id: string; name: string } | { id: string; name: string }[] | null) {
    if (!guardWrite('files.read')) return;
    const folders = folder === null ? [] : Array.isArray(folder) ? folder.slice(0, 20) : [folder];
    const name = !folders.length ? t('duplicates.allLocations') : folders.length === 1 ? folders[0].name : t('duplicates.folderCount', { count: folders.length });
    const mode = await dialogs.findDuplicates(name);
    if (mode) await startScan(folders.length ? folders.map((f) => f.id) : null, mode);
  },

  /** Scans folders or drives (none = every location) for empty files and folders. */
  async findEmpty(folder: { id: string; name: string } | { id: string; name: string }[] | null) {
    if (!guardWrite('files.read')) return;
    const folders = folder === null ? [] : Array.isArray(folder) ? folder.slice(0, 20) : [folder];
    await startScan(folders.length ? folders.map((f) => f.id) : null, 'empty', ['files', 'folders']);
  },

  /** Scans folders or drives (none = every location) for files of at least a chosen size. */
  async findLarge(folder: { id: string; name: string } | { id: string; name: string }[] | null) {
    if (!guardWrite('files.read')) return;
    const folders = folder === null ? [] : Array.isArray(folder) ? folder.slice(0, 20) : [folder];
    const name = !folders.length ? t('duplicates.allLocations') : folders.length === 1 ? folders[0].name : t('duplicates.folderCount', { count: folders.length });
    const minSize = await dialogs.largeScan(name);
    if (minSize) await startScan(folders.length ? folders.map((f) => f.id) : null, 'large', undefined, minSize);
  },

  async findLargeIn(folderId: string | null) {
    await fileActions.findLarge(folderId ? { id: folderId, name: await folderName(folderId) } : null);
  },

  async findEmptyIn(folderId: string | null) {
    await fileActions.findEmpty(folderId ? { id: folderId, name: await folderName(folderId) } : null);
  },

  /** Same for a folder of which only the id is at hand. */
  async findDuplicatesIn(folderId: string | null) {
    await fileActions.findDuplicates(folderId ? { id: folderId, name: await folderName(folderId) } : null);
  },

  /** Opens a text or code file in the editor (closes the preview). */
  edit(item: FileItem) {
    if (!guardWrite('files.upload')) return;
    useUi.getState().set({ preview: null, editor: { item } });
    const [path, query = ''] = window.location.hash.replace(/^#/, '').split('?');
    const q = new URLSearchParams(query);
    if (q.has('preview')) {
      q.delete('preview');
      // Through location (not history.replaceState) so the router sees the change; otherwise it
      // still reads ?preview= and opens the preview again over the editor.
      window.location.replace(`#${path}${q.size ? `?${q}` : ''}`);
    }
  },

  /** Opens the size map on a folder. */
  openInSizeMap(folderId: string) {
    goTo(`/sizes?folder=${encodeURIComponent(folderId)}`);
  },

  preview(item: FileItem, siblings: FileItem[] = [], source?: PreviewSource) {
    const files = siblings.filter((s) => s.type === 'file');
    useUi.getState().set({ preview: { item, siblings: files.length ? files : [item], source } });
  },

  async createFolder(parentId: string | null, panel: PanelId = 'main') {
    if (!guardWrite('files.create')) return;
    let siblings: FileItem[] = [];
    try {
      siblings = await fileService.getFiles(parentId);
    } catch {
      /* fine */
    }
    const name = await dialogs.prompt({
      title: t('actions.newFolder.title'),
      label: t('actions.newFolder.label'),
      initial: uniqueName(t('actions.newFolder.defaultName'), new Set(siblings.map((s) => s.name))),
      confirmLabel: t('actions.newFolder.confirm'),
      validate: validateName,
    });
    if (!name) return;
    try {
      const f = await fileService.createFolder(name, parentId);
      useBrowser.getState().setSelection(panel, [f.id], f.id);
      useUi.getState().flash([f.id]);
      toast.success(t('actions.newFolder.created'), t('actions.newFolder.createdBody', { name: f.name }));
    } catch (e) {
      report(e, t('actions.newFolder.failed'));
    }
  },

  async rename(item: FileItem) {
    if (!guardWrite('files.rename')) return;
    const name = await dialogs.prompt({
      title: item.type === 'folder' ? t('actions.rename.titleFolder') : t('actions.rename.titleFile'),
      label: t('actions.rename.label'),
      initial: item.name,
      confirmLabel: t('common.actions.rename'),
      selectBaseName: item.type === 'file',
      validate: validateName,
    });
    if (!name || name === item.name) return;
    const [, oldExt] = splitName(item.name);
    const [, newExt] = splitName(name);
    if (item.type === 'file' && oldExt.toLowerCase() !== newExt.toLowerCase()) {
      const none = t('actions.rename.extNone');
      const ok = await dialogs.confirm({ title: t('actions.rename.extTitle'), message: t('actions.rename.extMessage', { from: oldExt || none, to: newExt || none }), confirmLabel: t('actions.rename.extConfirm') });
      if (!ok) return;
    }
    try {
      await fileService.renameFile(item.id, name);
      // Ids may change after a rename (ADR-11): drop selections that point at the old id.
      (['main', 'dropzone'] as const).forEach((p) => useBrowser.getState().clearSelection(p));
      if (USE_MOCK_API) useUi.getState().flash([item.id]);
      toast.success(t('actions.rename.done'), t('actions.rename.doneBody', { from: item.name, to: name.trim() }));
    } catch (e) {
      report(e, t('actions.rename.failed'));
    }
  },

  /** Renames several items: a name template with a counter, or a prefix and suffix. */
  async renameMany(items: FileItem[]) {
    if (items.length < 2) return items[0] ? fileActions.rename(items[0]) : undefined;
    if (!guardWrite('files.rename')) return;
    const sorted = [...items].sort(byName);
    const names = await dialogs.bulkRename(sorted);
    if (!names) return;
    const todo = sorted.filter((i) => names[i.id]);
    // A new name may be another selected item's current name ("a"→"b", "b"→"c"): those items first
    // get a temporary name, so no rename clashes with a name that is about to be freed.
    const current = new Set(todo.map((i) => `${i.parentId}/${i.name.toLowerCase()}`));
    const steps: { item: FileItem; id: string; from: string; to: string }[] = todo.map((i) => ({ item: i, id: i.id, from: i.name, to: names[i.id] }));
    let failed = 0;
    let first = '';
    const renameTo = async (s: (typeof steps)[number], name: string) => {
      await fileService.renameFile(s.id, name);
      // Ids may change after a rename (ADR-11): find the item again by its new name.
      s.id = (await fileService.getFiles(s.item.parentId).catch(() => [] as FileItem[])).find((f) => f.name === name)?.id ?? s.id;
      s.from = name;
    };
    for (const s of steps)
      if (current.has(`${s.item.parentId}/${s.to.toLowerCase()}`) && s.to.toLowerCase() !== s.from.toLowerCase())
        try {
          await renameTo(s, `.lanova-rename-${Math.random().toString(36).slice(2, 10)}${splitName(s.from)[1]}`);
        } catch (e) {
          failed++;
          first ||= errorMessage(e);
          s.to = '';
        }
    // Items on a temporary name go last: the names they want are freed by the others first.
    const temp = (s: (typeof steps)[number]) => s.from !== s.item.name;
    for (const s of [...steps.filter((x) => !temp(x)), ...steps.filter(temp)]) {
      if (!s.to) continue;
      try {
        await renameTo(s, s.to);
      } catch (e) {
        failed++;
        first ||= errorMessage(e);
        // Put a temporary name back to the original.
        if (s.from !== s.item.name) await fileService.renameFile(s.id, s.item.name).catch(() => {});
      }
    }
    (['main', 'dropzone'] as const).forEach((p) => useBrowser.getState().clearSelection(p));
    emitChange('files');
    const done = steps.length - failed;
    if (done) toast.success(t('actions.bulkRename.done', { count: done }));
    if (failed) toast.error(t('actions.bulkRename.failed', { count: failed }), first);
  },

  /** Resolves true once the task has started (false when cancelled or refused). */
  async trash(items: FileItem[]): Promise<boolean> {
    if (!items.length || !guardWrite('files.trash')) return false;
    if (useSettings.getState().settings.confirmBeforeTrash) {
      const ok = await dialogs.confirm({ title: t('actions.trash.confirmTitle'), message: t('actions.trash.confirmMessage', itemParams(items)), confirmLabel: t('actions.trash.confirmButton'), danger: true });
      if (!ok) return false;
    }
    // A background task: the selection clears at once and work goes on while it runs.
    const started = await runTask({ type: 'trash', ids: items.map((i) => i.id) }, label(items), () =>
      toast.success(t('actions.trash.moved', itemParams(items)), undefined, {
        label: t('actions.trash.undo'),
        onClick: () => fileService.restoreItems(items.map((i) => i.id)).then(() => toast.info(t('actions.trash.restored'), label(items))),
      }),
      [{ label: 'items', refs: items.map(ref) }],
    );
    if (started) clearSelections();
    return !!started;
  },

  /** Resolves true once the task has started (false when cancelled or refused). */
  async deletePermanently(items: FileItem[]): Promise<boolean> {
    if (!items.length || !guardWrite('files.deletePermanent')) return false;
    const folders = items.filter((i) => i.type === 'folder').length;
    const messageKey = folders > 1 ? 'actions.deletePermanently.messageWithFolders' : folders ? 'actions.deletePermanently.messageWithFolder' : 'actions.deletePermanently.message';
    const ok = await dialogs.confirm({
      title: t('actions.deletePermanently.title'),
      message: t(messageKey, itemParams(items)),
      confirmLabel: t('actions.deletePermanently.confirm'),
      danger: true,
      detail: items.length > 1 ? items.slice(0, 8).map((i) => i.name).concat(items.length > 8 ? [t('actions.deletePermanently.more', { count: items.length - 8 })] : []) : undefined,
    });
    if (!ok) return false;
    const started = await runTask({ type: 'delete', ids: items.map((i) => i.id) }, label(items), () => toast.success(t('actions.deletePermanently.done'), label(items)), [{ label: 'items', refs: items.map(ref) }]);
    if (started) clearSelections();
    return !!started;
  },

  /**
   * Shared move/copy flow used by drag-and-drop, paste and "Move to…".
   * Validates the whole selection, asks only on conflicts, never partially applies.
   */
  async transferItems(ids: string[], destinationId: string | null, mode: 'move' | 'copy' = 'move'): Promise<boolean> {
    if (!ids.length || !guardWrite(mode === 'move' ? 'files.move' : 'files.copy')) return false;
    const destName = await folderName(destinationId);
    const v = await fileService.validateMove(ids, destinationId, mode);
    if (v.noop) {
      toast.info(t('actions.transfer.nothingToMove'), t('actions.transfer.alreadyIn', { destination: destName }));
      return false;
    }
    const count = ids.length;
    const failTitle = () => (mode === 'move' ? t('actions.transfer.failedMove') : t('actions.transfer.failedCopy'));
    if (v.errors.length) {
      await dialogs.alert({ title: mode === 'move' ? t('actions.transfer.cantMove', { count }) : t('actions.transfer.cantCopy', { count }), message: v.errors.length === 1 ? v.errors[0] : t('actions.transfer.someInvalid'), detail: v.errors.length > 1 ? v.errors : undefined });
      return false;
    }
    // A background task with progress. Each name clash (found up front, or by the host when the task
    // starts) is asked about one by one: merge, rename, replace, keep both or skip; exact copies too.
    let conflicts = v.conflicts;
    for (let attempt = 0; attempt < 3; attempt++) {
      const plan = conflicts.length ? await planTransfer(ids, conflicts, destName, mode) : { itemIds: ids, items: {}, trashAfter: [] as FileItem[] };
      if (!plan) return false;
      // Exact copies the user chose to drop from a move: to Trash once the move is done.
      const trashCopies = () =>
        plan.trashAfter.length && void runTask({ type: 'trash', ids: plan.trashAfter.map((i) => i.id) }, label(plan.trashAfter), () => toast.success(t('actions.trash.moved', itemParams(plan.trashAfter))));
      if (!plan.itemIds.length) {
        if (plan.trashAfter.length) {
          trashCopies();
          clearSelections();
          return true;
        }
        toast.info(t('actions.transfer.nothingLeft'));
        return false;
      }
      const chosen = Object.keys(plan.items).length ? plan.items : undefined;
      const replaced = Object.values(plan.items).some((c) => c.action === 'replace' || Object.values(c.files ?? {}).some((f) => f.action === 'replace'));
      const n = plan.itemIds.length;
      try {
        const started = await runTask(
          { type: mode, itemIds: plan.itemIds, destinationFolderId: destinationId, items: chosen },
          t(mode === 'move' ? 'tasks.title.moveTo' : 'tasks.title.copyTo', { count: n, destination: destName }),
          () => {
            if (mode === 'move' && USE_MOCK_API) useUi.getState().flash(plan.itemIds);
            toast.success(mode === 'move' ? t('actions.transfer.moved', { count: n }) : t('actions.transfer.copied', { count: n }), t(replaced ? 'actions.transfer.toReplaced' : 'actions.transfer.to', { destination: destName }));
            trashCopies();
          },
          [{ label: 'from', refs: plan.itemIds.map((id) => ({ id, name: '' })) }, { label: 'to', refs: [{ id: destinationId, name: destName }] }],
        );
        if (started) clearSelections();
        return !!started;
      } catch (e) {
        if (!(e instanceof ConflictError)) {
          report(e, failTitle());
          return false;
        }
        // Something changed in the meantime: ask again about what clashes now.
        conflicts = e.conflicts;
      }
    }
    return false;
  },

  async moveTo(items: FileItem[], mode: 'move' | 'copy' = 'move') {
    if (!items.length || !guardWrite(mode === 'move' ? 'files.move' : 'files.copy')) return;
    const dest = await dialogs.pickFolder({
      title: t(mode === 'move' ? 'actions.moveTo.titleMove' : 'actions.moveTo.titleCopy', itemParams(items)),
      confirmLabel: mode === 'move' ? t('actions.moveTo.moveHere') : t('actions.moveTo.copyHere'),
      excludeIds: mode === 'move' ? items.filter((i) => i.type === 'folder').map((i) => i.id) : [],
      initialFolderId: items[0].parentId,
    });
    if (dest === undefined) return;
    await fileActions.transferItems(
      items.map((i) => i.id),
      dest,
      mode,
    );
  },

  /** Moves (or copies) items into the folder the Drop Zone shows; needs an open Drop Zone. */
  async moveToDropZone(items: FileItem[], mode: 'move' | 'copy' = 'move') {
    const dz = useBrowser.getState().dropzone;
    if (!dz.isOpen || !items.length) return;
    await fileActions.transferItems(
      items.map((i) => i.id),
      dz.currentFolderId,
      mode,
    );
  },

  copyToDropZone(items: FileItem[]) {
    return fileActions.moveToDropZone(items, 'copy');
  },

  /** Copies a folder's path on the host (the top level has none). */
  copyFolderPath(folderId: string | null) {
    if (folderId) return fileActions.copyPath([folderId]);
  },

  /**
   * Copies each item's real path on the host, in the host's own format (`C:\Users\…` on Windows,
   * `/home/…` on Linux, `/storage/emulated/0/…` on Android), one per line.
   */
  async copyPath(items: (FileItem | string)[]) {
    if (!items.length) return;
    try {
      const paths = await fileService.getHostPaths(items.map((i) => (typeof i === 'string' ? i : i.id)));
      if (await copyText(paths.join('\n'))) toast.success(t('actions.copyPath.done', { count: paths.length }), paths.length === 1 ? paths[0] : undefined);
      else toast.error(t('actions.copyPath.failed'));
    } catch (e) {
      report(e, t('actions.copyPath.failed'));
    }
  },

  /** Copies each item next to itself under a free name ("Report (2).pdf"); files and folders. */
  async duplicate(items: FileItem | FileItem[]) {
    const list = Array.isArray(items) ? items : [items];
    if (!list.length || !guardWrite('files.copy')) return;
    // A copy into the item's own folder under a free name, run as a background task so it shows
    // progress in the task list (large files and folders take a while). One task per folder.
    const byParent = new Map<string | null, FileItem[]>();
    for (const item of list) byParent.set(item.parentId, [...(byParent.get(item.parentId) ?? []), item]);
    for (const [parentId, items] of byParent) {
      const self: MoveConflict[] = items.map((i) => ({ itemId: i.id, name: i.name, existingId: i.id, self: true }));
      for (let attempt = 0; attempt < 3; attempt++) {
        const names = await suggestNames(self, parentId);
        try {
          const started = await runTask(
            { type: 'copy', itemIds: items.map((i) => i.id), destinationFolderId: parentId, resolution: 'rename', names },
            t('tasks.title.duplicate', { name: label(items) }),
            (task) => {
              const made = Object.values(names);
              toast.success(t('actions.duplicate.done', { count: task.resultIds.length || made.length }), made.length === 1 ? t('actions.duplicate.doneBody', { name: made[0] }) : undefined);
            },
            [{ label: 'from', refs: items.map(ref) }, { label: 'to', refs: [{ id: parentId, name: '' }] }],
          );
          if (started) clearSelections();
          break;
        } catch (e) {
          // Another change took a suggested name in the meantime: suggest again.
          if (!(e instanceof ConflictError) || attempt === 2) {
            report(e, t('actions.duplicate.failed'));
            break;
          }
        }
      }
    }
  },

  async download(items: FileItem[]) {
    if (!items.length) return;
    const total = items.reduce((s, i) => s + (i.type === 'folder' ? 25_000_000 : i.size), 0);
    const name = items.length === 1 ? (items[0].type === 'folder' ? `${items[0].name}.zip` : items[0].name) : `lanova-${items.length}-items.zip`;
    if (!USE_MOCK_API) {
      // Real mode: streamed with progress, then saved (very large ones go to the browser).
      const known = items.every((i) => i.type === 'file' || typeof i.size === 'number');
      const expected = items.reduce((s, i) => s + (i.size || 0), 0);
      const tr = trackTransfer('download', name, known ? expected : 0, undefined, [{ label: 'from', refs: items.map(ref) }]);
      try {
        const how = await fileService.recordDownload(items.map((i) => i.id), { onProgress: tr.progress, signal: tr.signal, expectedBytes: expected });
        tr.finish('done');
        if (how === 'browser') toast.info(t('actions.download.inBrowser'), t('actions.download.inBrowserBody', { name }));
      } catch (e) {
        if (isAbort(e)) {
          tr.finish('cancelled');
          return toast.info(t('actions.download.cancelled'), name);
        }
        tr.finish('error', errorMessage(e));
        report(e, t('actions.download.failed'));
      }
      return;
    }
    toast.info(t('actions.download.started'), t('actions.download.startedBody', { name, size: formatBytes(total) }));
    const ok = await simulateTransfer('download', name, total, [{ label: 'from', refs: items.map(ref) }]);
    if (!ok) return toast.info(t('actions.download.cancelled'), name);
    try {
      await fileService.recordDownload(items.map((i) => i.id));
      toast.success(t('actions.download.complete'), t('actions.download.completeBody', { name }));
    } catch (e) {
      report(e, t('actions.download.failed'));
    }
  },

  /**
   * Uploads files into a folder; resolves with the files that arrived (undefined when nothing was
   * sent, or when they were packed into one archive). With `offerArchive`, a folder or several files
   * may instead be packed into one archive.
   */
  async upload(files: File[], parentId: string | null, relativePaths = false, offerArchive = false): Promise<FileItem[] | undefined> {
    if (!files.length || !guardWrite('files.upload')) return;
    const descriptors: UploadDescriptor[] = files.map((f) => ({
      name: f.name,
      size: f.size,
      type: f.type,
      lastModified: f.lastModified,
      relativePath: relativePaths ? (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name : undefined,
      file: f,
    }));
    // A folder or several files: sent as they are, or packed into one archive on the host.
    if (offerArchive && (files.length > 1 || relativePaths) && can('files.archive')) {
      const tops = new Set(descriptors.map((d) => (d.relativePath ?? d.name).split('/')[0]));
      const base = relativePaths && tops.size === 1 ? [...tops][0] : t('actions.compress.defaultName');
      const choice = await dialogs.uploadChoice({ title: t('actions.upload.zip.title', { count: files.length }), base });
      if (!choice) return void toast.info(t('actions.upload.cancelled'), t('actions.upload.files', { count: files.length }));
      if (!choice.asIs) return void (await uploadPacked(descriptors, parentId, choice));
    }
    // Names already taken in the destination: merge, rename, replace or skip; exact copies are found here.
    const planned = await planUpload(descriptors, parentId, await folderName(parentId));
    if (!planned) return void toast.info(t('actions.upload.cancelled'), t('actions.upload.files', { count: files.length }));
    if (!planned.length) return void toast.info(t('actions.upload.nothingLeft'));
    descriptors.splice(0, descriptors.length, ...planned);
    files = planned.map((d) => d.file!);
    const total = files.reduce((s, f) => s + f.size, 0);
    const name = files.length === 1 ? (descriptors[0].relativePath ?? descriptors[0].name) : t('actions.upload.files', { count: files.length });
    const info: InfoPart[] = [{ label: 'from', values: descriptors.map((d) => d.relativePath || d.name) }, { label: 'to', refs: [{ id: parentId, name: '' }] }];
    // Mock mode simulates transfer progress; real hosts report the bytes sent.
    if (USE_MOCK_API && !(await simulateTransfer('upload', name, Math.max(total, 1), info))) return void toast.info(t('actions.upload.cancelled'), name);
    const tr = USE_MOCK_API ? null : trackTransfer('upload', name, total, files.length, info);
    try {
      const created = await fileService.uploadFiles(descriptors, parentId, tr ? { onUpload: tr.upload, signal: tr.signal } : undefined);
      tr?.finish('done');
      useUi.getState().flash(created.map((c) => c.id));
      if (USE_MOCK_API) toast.success(t('actions.upload.complete'), t('actions.upload.completeBody', { name, size: formatBytes(total) }));
      else toast.success(t('actions.upload.done'), t('actions.upload.doneBody', { count: files.length, size: formatBytes(total) }));
      return created;
    } catch (e) {
      // One notification for the whole batch; files that made it stay and are highlighted.
      if (e instanceof UploadBatchError) useUi.getState().flash(e.uploaded.map((c) => c.id));
      if (isAbort(e) || (e instanceof UploadBatchError && e.outcome === 'cancelled')) {
        tr?.finish('cancelled', e instanceof UploadBatchError ? e.message : undefined);
        toast.info(t('actions.upload.cancelled'), e instanceof UploadBatchError ? e.message : name);
        return e instanceof UploadBatchError ? e.uploaded : undefined;
      }
      tr?.finish('error', errorMessage(e));
      // The batch result names every file that failed.
      if (e instanceof UploadBatchError) void dialogs.alert({ title: t('actions.upload.failed'), message: e.message, detail: e.details });
      else report(e, t('actions.upload.failed'));
      return e instanceof UploadBatchError ? e.uploaded : undefined;
    }
  },

  /** Continues uploads that stopped when the page was closed, with the same files picked again. */
  async resumeUploads(pairs: { upload: PendingUpload; file: File }[]) {
    if (!pairs.length) return [];
    const total = pairs.reduce((s, p) => s + p.file.size, 0);
    const name = pairs.length === 1 ? pairs[0].upload.name : t('actions.upload.files', { count: pairs.length });
    const tr = trackTransfer('upload', name, total, pairs.length, [{ label: 'from', values: pairs.map((p) => p.upload.name) }, { label: 'to', refs: [{ id: pairs[0].upload.parentId, name: '' }] }]);
    try {
      const created = await fileService.resumeUploads(pairs, { onUpload: tr.upload, signal: tr.signal });
      tr.finish('done');
      useUi.getState().flash(created.map((c) => c.id));
      toast.success(t('actions.upload.done'), t('actions.upload.doneBody', { count: pairs.length, size: formatBytes(total) }));
      return created;
    } catch (e) {
      if (e instanceof UploadBatchError) useUi.getState().flash(e.uploaded.map((c) => c.id));
      if (isAbort(e) || (e instanceof UploadBatchError && e.outcome === 'cancelled')) {
        tr.finish('cancelled');
        toast.info(t('actions.upload.cancelled'), name);
        return e instanceof UploadBatchError ? e.uploaded : [];
      }
      tr.finish('error', errorMessage(e));
      if (e instanceof UploadBatchError) void dialogs.alert({ title: t('actions.upload.failed'), message: e.message, detail: e.details });
      else report(e, t('actions.upload.failed'));
      return e instanceof UploadBatchError ? e.uploaded : [];
    }
  },

  async toggleStar(items: FileItem[]) {
    if (!items.length || !guardWrite('files.star')) return;
    const starred = !items.every((i) => i.isStarred);
    try {
      await fileService.setStarred(
        items.map((i) => i.id),
        starred,
      );
      toast.success(starred ? t('actions.star.added') : t('actions.star.removed'), label(items));
    } catch (e) {
      report(e);
    }
  },

  share(item: FileItem) {
    if (!guardWrite('files.download')) return;
    void dialogs.share(item);
  },

  /** Get info: one item's details, or totals for a selection. */
  info(items: FileItem | FileItem[]) {
    const list = Array.isArray(items) ? items : [items];
    if (list.length === 1) void dialogs.info(list[0]);
    else if (list.length) void dialogs.infoMany(list);
  },

  /** Opens the item in the host's file manager (only offered to a browser on the host itself). */
  async reveal(item: FileItem) {
    try {
      await fileService.revealOnHost(item.id);
    } catch (e) {
      report(e, t('actions.reveal.failed'));
    }
  },

  copyToClipboard(items: FileItem[], mode: 'copy' | 'cut') {
    if (!items.length) return;
    if (mode === 'cut' && !guardWrite('files.move')) return;
    useUi.getState().set({ clipboard: { mode, ids: items.map((i) => i.id), names: items.map((i) => i.name) } });
    toast.info(mode === 'copy' ? t('actions.clipboard.copied') : t('actions.clipboard.cut'), t('actions.clipboard.body', itemParams(items)));
  },

  async paste(destinationId: string | null) {
    const clip = useUi.getState().clipboard;
    if (!clip) return toast.info(t('actions.clipboard.empty'));
    const ok = await fileActions.transferItems(clip.ids, destinationId, clip.mode === 'cut' ? 'move' : 'copy');
    if (ok && clip.mode === 'cut') useUi.getState().set({ clipboard: null });
  },

  async restore(items: FileItem[]) {
    if (!items.length || !guardWrite('files.restore')) return;
    try {
      const r = await fileService.restoreItems(items.map((i) => i.id));
      toast.success(t('actions.restore.done', itemParams(items)), r.restoredToRoot ? t('actions.restore.toRoot', { count: Number(r.restoredToRoot) }) : undefined);
    } catch (e) {
      report(e, t('actions.restore.failed'));
    }
  },
};
