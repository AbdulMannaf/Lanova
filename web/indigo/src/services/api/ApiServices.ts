import type {
  FileKind,
  FileTypeInfo,
  DuplicateGroup,
  HostTask,
  TaskRequest,
  DuplicateMode,
  EmptyKind,
  LinkTarget,
  ShutdownState,
  DuplicateScan,
  AccessLevel,
  Activity,
  AuthSession,
  AppSettings,
  ConflictResolution,
  Device,
  FileItem,
  FilePreviewData,
  MoveValidation,
  SearchOptions,
  ServerInfo,
  Share,
  SharePermission,
  StorageInfo,
  UploadDescriptor,
  VideoStreamInfo,
  ArchiveListing,
  FolderSummary,
  FolderSizes,
  FileHash,
} from '../../types';
import type { UserActivity, ActivityService, AuthService, DeviceService, DuplicateService, FileService, TaskService, TransferOptions, SettingsService, ShareService, StorageService, UploadOptions, UploadProgress } from '../types';
import { ServiceError, UploadBatchError, errorMessage } from '../errors';
import { emitChange } from '../events';
import { HttpClient, qs } from './http';
import { getFileKind } from '../../utils/files';
import { LocalSettingsService } from '../localSettings';
import { t } from '../../i18n';
import { addPendingUploads, readPendingUploads, removePendingUploads, type PendingUpload } from '../../utils/pendingUploads';

/** Ids are opaque (ADR-11): never parse them, but escape them for the URL path. */
const enc = (v: string) => encodeURIComponent(v);
/** Kinds the hosts may have thumbnails for (images everywhere; the rest depends on the host's OS). */
const THUMB_KINDS = new Set(['image', 'video', 'audio', 'pdf', 'document', 'presentation', 'spreadsheet']);
const id = (v: string | null) => (v ? enc(v) : 'root');
/** Kinds the browser can show natively from the content URL. */
const NATIVE_PREVIEW = new Set(['image', 'video', 'audio', 'pdf', 'text', 'code']);

/** REST implementation of FileService (docs/API.md). */
/** Chunked uploads (docs/API.md "Chunked uploads"). */
interface UploadSession {
  id: string;
  name: string;
  size: number;
  received: number;
  state: 'uploading' | 'finalizing' | 'done' | 'failed';
  finalized: number;
  item?: FileItem;
  code?: string;
  message?: string;
}
interface UploadBatch {
  chunkSize: number;
  uploads: UploadSession[];
}
const FINALIZE_POLL_MS = 400;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
/** A lost connection or a host that is briefly unavailable: worth trying again. */
const retryable = (e: unknown) => e instanceof ServiceError && (e.code === 'NETWORK' || e.status === 502 || e.status === 503 || e.status === 504);
/**
 * Waits before the n-th retry (1 s, 2 s, 4 s … at most 15 s), or less when the browser says it is
 * online again. Rejects when cancelled.
 */
function waitToRetry(n: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      signal?.removeEventListener('abort', stop);
      resolve();
    };
    const stop = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(done, Math.min(15_000, 1000 * 2 ** Math.min(4, n - 1)));
    window.addEventListener('online', done);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}
/** Progress of the current file: bytes stored, bytes in place. */
type FileReport = (received?: number, finalized?: number, phase?: UploadProgress['phase']) => void;

export class ApiFileService implements FileService {
  constructor(private http: HttpClient) {}

  private async mutate<T>(p: Promise<T>): Promise<T> {
    const r = await p;
    emitChange('files', 'activity', 'storage');
    return r;
  }

  getFiles(folderId: string | null) {
    return this.http.get<FileItem[]>(`/folders/${id(folderId)}/children`);
  }
  getFileById(fileId: string) {
    return this.http.get<FileItem>(`/files/${enc(fileId)}`);
  }
  getFolderPath(folderId: string | null) {
    return folderId ? this.http.get<FileItem[]>(`/folders/${enc(folderId)}/path`) : Promise.resolve([]);
  }
  getFolderTree() {
    return this.http.get<FileItem[]>('/folders/tree');
  }
  createFolder(name: string, parentId: string | null) {
    return this.mutate(this.http.post<FileItem>('/folders', { name, parentId }));
  }
  renameFile(fileId: string, newName: string) {
    return this.mutate(this.http.patch<void>(`/files/${enc(fileId)}`, { name: newName }));
  }
  deleteFile(fileId: string) {
    return this.deleteItems([fileId]);
  }
  deleteItems(ids: string[], options: { permanent?: boolean } = {}) {
    return this.mutate(this.http.post<void>('/files/delete', { ids, permanent: !!options.permanent }));
  }
  moveFile(fileId: string, destinationId: string | null, resolution?: ConflictResolution) {
    return this.moveItems([fileId], destinationId, resolution);
  }
  validateMove(itemIds: string[], destinationFolderId: string | null, mode: 'move' | 'copy' = 'move') {
    return this.http.post<MoveValidation>('/files/validate-move', { itemIds, destinationFolderId, mode });
  }
  moveItems(itemIds: string[], destinationFolderId: string | null, resolution?: ConflictResolution, names?: Record<string, string>) {
    return this.mutate(this.http.post<void>('/files/move', { itemIds, destinationFolderId, resolution, names }));
  }
  copyFile(fileId: string, destinationId: string | null, resolution?: ConflictResolution) {
    return this.copyItems([fileId], destinationId, resolution);
  }
  copyItems(itemIds: string[], destinationFolderId: string | null, resolution?: ConflictResolution, names?: Record<string, string>) {
    return this.mutate(this.http.post<FileItem[]>('/files/copy', { itemIds, destinationFolderId, resolution, names }));
  }
  duplicateFile(fileId: string) {
    return this.mutate(this.http.post<FileItem>(`/files/${enc(fileId)}/duplicate`));
  }
  searchFiles(query: string, o: SearchOptions = {}) {
    return this.http.get<FileItem[]>(`/search${qs({ q: query, folderId: o.folderId, global: o.global, kinds: o.kinds, date: o.date, limit: o.limit })}`);
  }
  getRecentFiles(limit = 60) {
    return this.http.get<FileItem[]>(`/files/recent${qs({ limit })}`);
  }
  getStarredFiles() {
    return this.http.get<FileItem[]>('/files/starred');
  }
  getSharedFiles() {
    return this.http.get<FileItem[]>('/files/shared');
  }
  getTrashFiles() {
    return this.http.get<FileItem[]>('/trash');
  }
  getTrashChildren(trashId: string) {
    return this.http.get<FileItem[]>(`/trash/${enc(trashId)}/children`);
  }

  restoreFile(fileId: string) {
    return this.mutate(this.http.post<{ restoredToRoot: boolean }>(`/trash/${enc(fileId)}/restore`));
  }
  restoreItems(ids: string[]) {
    return this.mutate(this.http.post<{ restoredToRoot: number }>('/trash/restore', { ids }));
  }
  emptyTrash() {
    return this.mutate(this.http.del<number>('/trash'));
  }
  async getTrashLocations() {
    return (await this.http.get<{ paths: string[] }>('/trash/locations')).paths ?? [];
  }
  revealOnHost(id: string) {
    return this.http.post<void>(`/files/${enc(id)}/reveal`);
  }
  getFileHash(id: string) {
    return this.http.get<FileHash>(`/files/${enc(id)}/hash`);
  }
  getLinkTarget(id: string) {
    return this.http.get<LinkTarget>(`/files/${enc(id)}/link-target`);
  }
  setStarred(ids: string[], starred: boolean) {
    return this.mutate(this.http.post<void>('/files/star', { ids, starred }));
  }
  /**
   * One batch: every file goes in its own requests, one file after another. A file that fails does
   * not stop the others; the batch then rejects with UploadBatchError. Cancelling removes the
   * current file's partial data on the host; files already finished stay.
   */
  async uploadFiles(files: UploadDescriptor[], parentId: string | null, opts: UploadOptions = {}) {
    const list = files.filter((f) => f.file);
    const total = list.reduce((n, f) => n + f.file!.size, 0);
    let batch: UploadBatch | null = null;
    try {
      batch = await this.http.post<UploadBatch>('/uploads', { parentId: id(parentId), files: list.map((f) => ({ name: f.relativePath ?? f.name, size: f.file!.size, ...(f.replace ? { replace: true } : {}) })) });
    } catch (e) {
      // Hosts without chunked uploads (404/405) get one form request per file.
      // A missing folder fails there with its own error.
      if (!(e instanceof ServiceError && (e.status === 404 || e.status === 405))) throw e;
    }
    const b = batch;
    // Remembered in this browser, so the upload can be continued after the page was closed.
    if (b) addPendingUploads(b.uploads.map((u, i) => ({ id: u.id, parentId, name: list[i].relativePath ?? list[i].name, size: list[i].file!.size, lastModified: list[i].file!.lastModified, chunkSize: b.chunkSize, at: Date.now() })));
    try {
      return await this.mutate(this.sendBatch(list, total, opts, (i, report) => (b ? this.sendChunked(list[i], b.uploads[i], b.chunkSize, report, opts.signal) : this.sendForm(list[i], parentId, report, opts.signal))));
    } finally {
      // Sessions not finished (cancelled or failed) are removed with their staged data.
      if (b) this.dropSessions(b.uploads.map((u) => u.id));
    }
  }

  discardPendingUploads(ids: string[]) {
    this.dropSessions(ids);
  }

  private dropSessions(ids: string[]) {
    removePendingUploads(ids);
    for (const id of ids) void this.http.del(`/uploads/${enc(id)}`).catch(() => undefined);
  }

  /** Uploads started earlier in this browser that the host still holds, with the bytes it has. */
  async getPendingUploads() {
    const found: { upload: PendingUpload; received: number }[] = [];
    const gone: string[] = [];
    for (const e of readPendingUploads()) {
      try {
        const s = await this.http.get<UploadSession>(`/uploads/${enc(e.id)}`);
        if (s.state === 'uploading') found.push({ upload: e, received: s.received });
        else gone.push(e.id);
      } catch (err) {
        // Unknown to the host (expired, host restarted, another user): nothing left to continue.
        if (err instanceof ServiceError && (err.status === 404 || err.status === 403)) gone.push(e.id);
      }
    }
    removePendingUploads(gone);
    return found;
  }

  /** Continues pending uploads with the files the user picked again; same results as uploadFiles. */
  async resumeUploads(pairs: { upload: PendingUpload; file: File }[], opts: UploadOptions = {}) {
    const list: UploadDescriptor[] = pairs.map(({ upload, file }) => ({ name: file.name, size: file.size, type: file.type, lastModified: file.lastModified, relativePath: upload.name, file }));
    const total = list.reduce((n, f) => n + f.size, 0);
    try {
      return await this.mutate(this.sendBatch(list, total, opts, (i, report) => this.sendChunked(list[i], { id: pairs[i].upload.id } as UploadSession, pairs[i].upload.chunkSize, report, opts.signal, true)));
    } finally {
      this.dropSessions(pairs.map((p) => p.upload.id));
    }
  }

  /** The bytes the host has stored for an upload; waits while the connection is lost. */
  private async receivedOf(id: string, report: FileReport, offset: number, signal?: AbortSignal) {
    for (let n = 1; ; n++) {
      try {
        return (await this.http.get<UploadSession>(`/uploads/${enc(id)}`)).received;
      } catch (e) {
        if (isAbort(e) || !retryable(e)) throw e;
        report(offset, 0, 'waiting');
        await waitToRetry(n, signal);
      }
    }
  }

  /** Runs the files one after another and reports overall progress of the batch. */
  private async sendBatch(list: UploadDescriptor[], total: number, opts: UploadOptions, send: (i: number, report: FileReport) => Promise<FileItem>) {
    const items: FileItem[] = [];
    const failed: { name: string; message: string }[] = [];
    let received = 0; // bytes stored on the host (finished or skipped files)
    let finalized = 0; // bytes of files already in place (or skipped)
    const report = (r = 0, f = 0, phase: UploadProgress['phase'] = 'uploading') =>
      opts.onUpload?.({ phase, received: Math.min(total, received + r), finalized: Math.min(total, finalized + f), total, filesDone: items.length, files: list.length });
    for (let i = 0; i < list.length; i++) {
      if (opts.signal?.aborted) throw new UploadBatchError('cancelled', items, failed, list.length);
      const size = list[i].file!.size;
      try {
        items.push(await send(i, report));
      } catch (e) {
        if (isAbort(e)) throw new UploadBatchError('cancelled', items, failed, list.length);
        failed.push({ name: list[i].relativePath ?? list[i].name, message: errorMessage(e) });
      }
      received += size;
      finalized += size;
      report(0, 0, i === list.length - 1 ? 'finalizing' : 'uploading');
    }
    if (failed.length) throw new UploadBatchError('failed', items, failed, list.length);
    return items;
  }

  /** One file in chunks, then waits until the host has moved it into place. */
  /**
   * One file in chunks, then waits until the host has moved it into place. A lost connection never
   * fails the upload: it waits ("Waiting for connection") and continues from the bytes the host has,
   * until it is cancelled or the host no longer knows the upload.
   */
  private async sendChunked(f: UploadDescriptor, up: UploadSession, chunkSize: number, report: FileReport, signal?: AbortSignal, resume = false) {
    const file = f.file!;
    const aborted = () => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    };
    let offset = resume ? await this.receivedOf(up.id, report, 0, signal) : 0;
    let failures = 0;
    while (offset < file.size) {
      aborted();
      try {
        const s = await this.http.send<UploadSession>('PUT', `/uploads/${enc(up.id)}${qs({ offset })}`, file.slice(offset, offset + chunkSize), (loaded) => report(offset + loaded), signal);
        offset = s.received;
        failures = 0;
        report(offset);
      } catch (e) {
        if (isAbort(e) || !(retryable(e) || (e instanceof ServiceError && e.apiCode === 'offset_mismatch'))) throw e;
        // Lost connection or response: continue from what the host actually stored.
        if (retryable(e)) {
          if (++failures > 1) report(offset, 0, 'waiting');
          await waitToRetry(failures, signal);
        }
        offset = await this.receivedOf(up.id, report, offset, signal);
      }
    }
    aborted();
    let s: UploadSession | null = null;
    for (let n = 1; !s; n++) {
      try {
        s = await this.http.post<UploadSession>(`/uploads/${enc(up.id)}/complete`);
      } catch (e) {
        if (isAbort(e) || !retryable(e)) throw e;
        report(file.size, 0, 'waiting');
        await waitToRetry(n, signal);
        // The request may have arrived before the connection was lost.
        const now = await this.http.get<UploadSession>(`/uploads/${enc(up.id)}`).catch(() => null);
        if (now && now.state !== 'uploading') s = now;
      }
    }
    for (let n = 1; s.state === 'finalizing'; ) {
      report(file.size, s.finalized, 'finalizing');
      await sleep(FINALIZE_POLL_MS);
      aborted();
      try {
        s = await this.http.get<UploadSession>(`/uploads/${enc(up.id)}`);
        n = 1;
      } catch (e) {
        if (isAbort(e) || !retryable(e)) throw e;
        report(file.size, s.finalized, 'waiting');
        await waitToRetry(n++, signal);
      }
    }
    if (s.state !== 'done' || !s.item) throw new ServiceError('UNKNOWN', s.message ?? t('service.api.upload_failed'), undefined, { apiCode: s.code ?? 'upload_failed' });
    removePendingUploads([up.id]);
    return s.item;
  }

  /** One file as one form request (hosts without chunked uploads). */
  private async sendForm(f: UploadDescriptor, parentId: string | null, report: FileReport, signal?: AbortSignal) {
    const form = new FormData();
    form.set('parentId', id(parentId));
    form.append('files', f.file!, f.relativePath ?? f.name);
    const size = f.file!.size;
    const out = await this.http.upload<FileItem[]>('/files/upload', form, (loaded, all) => {
      const sent = Math.min(size, all ? Math.round((loaded / all) * size) : loaded);
      report(sent, 0, sent >= size ? 'finalizing' : 'uploading');
    }, signal);
    if (!out[0]) throw new ServiceError('UNKNOWN', t('service.api.upload_failed'), undefined, { apiCode: 'upload_failed' });
    return out[0];
  }

  async recordDownload(ids: string[], opts: TransferOptions & { expectedBytes?: number } = {}) {
    const url = this.http.url(`/files/download${qs({ ids })}`);
    const save = (href: string, name = '') => {
      const a = document.createElement('a');
      a.href = href;
      a.download = name;
      a.click();
    };
    // Progress needs the bytes in memory before saving; very large downloads go to the browser.
    if ((opts.expectedBytes ?? 0) > DOWNLOAD_IN_MEMORY_LIMIT) {
      save(url);
      return 'browser' as const;
    }
    let res: Response;
    try {
      res = await fetch(url, { credentials: 'include', signal: opts.signal });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      throw new ServiceError('NETWORK', t('common.errors.network'));
    }
    if (!res.ok || !res.body) {
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      throw new ServiceError(res.status === 404 ? 'NOT_FOUND' : res.status === 403 ? 'FORBIDDEN' : 'UNKNOWN', data.message ?? t('common.errors.requestFailed', { status: res.status }), undefined, { status: res.status });
    }
    const total = Number(res.headers.get('Content-Length')) || 0;
    const reader = res.body.getReader();
    const parts: BlobPart[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      loaded += value.byteLength;
      opts.onProgress?.(loaded, total);
    }
    const blob = new Blob(parts, { type: res.headers.get('Content-Type') ?? 'application/octet-stream' });
    const href = URL.createObjectURL(blob);
    save(href, fileNameOf(res.headers.get('Content-Disposition')));
    window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
    return 'saved' as const;
  }
  async getPreview(fileId: string, as?: FileKind): Promise<FilePreviewData> {
    const item = await this.getFileById(fileId);
    const kind = as ?? getFileKind(item);
    const url = this.contentUrl(fileId);
    if (!NATIVE_PREVIEW.has(kind)) throw new ServiceError('NOT_IMPLEMENTED', 'No browser preview for this file type');
    if (kind === 'text' || kind === 'code') {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new ServiceError(res.status === 404 ? 'NOT_FOUND' : res.status === 403 ? 'FORBIDDEN' : 'UNKNOWN', `HTTP ${res.status}`, undefined, { status: res.status });
      return { kind, text: await res.text(), simulated: false };
    }
    return { kind, url, simulated: false };
  }
  getFolderSummary(folderId: string) {
    return this.http.get<FolderSummary>(`/folders/${enc(folderId)}/summary`);
  }
  getFolderSizes(folderId: string, opts: { cached?: boolean; signal?: AbortSignal } = {}) {
    return this.http.request<FolderSizes>('GET', `/folders/${enc(folderId)}/sizes${opts.cached ? '?cached=true' : ''}`, undefined, { signal: opts.signal });
  }
  async getHostPaths(ids: string[]) {
    return (await this.http.post<{ paths: string[] }>('/files/paths', { ids })).paths;
  }
  resolveHostPath(path: string) {
    return this.http.post<FileItem>('/files/resolve-path', { path });
  }
  getArchiveContents(fileId: string) {
    return this.http.get<ArchiveListing>(`/files/${enc(fileId)}/archive`);
  }
  getFileType(fileId: string) {
    return this.http.get<FileTypeInfo>(`/files/${enc(fileId)}/type`);
  }
  saveFileContent(fileId: string, text: string, baseModified: string | null) {
    const headers: Record<string, string> = { 'Content-Type': 'text/plain; charset=utf-8' };
    if (baseModified) headers['X-Lanova-Base-Modified'] = baseModified;
    return this.mutate(this.http.raw<FileItem>('PUT', `/files/${enc(fileId)}/content`, text, headers));
  }
  /** Raw content URL (same origin; the session cookie authorizes it). */
  contentUrl(fileId: string) {
    return this.http.url(`/files/${enc(fileId)}/content`);
  }
  getContentUrl(item: FileItem) {
    return item.type === 'folder' ? undefined : this.contentUrl(item.id);
  }
  getVideoStreamInfo(id: string) {
    return this.http.get<VideoStreamInfo>(`/files/${enc(id)}/stream/info`);
  }
  getVideoStreamUrl(id: string, start: number) {
    return this.http.url(`/files/${enc(id)}/stream${qs({ start: start > 0 ? start.toFixed(2) : undefined })}`);
  }
  getThumbnailUrl(item: FileItem, size = 320) {
    if (item.type === 'folder' || !THUMB_KINDS.has(getFileKind(item))) return undefined;
    // The modification time in the URL makes a changed file load a new thumbnail despite caching.
    const v = item.modifiedAt ? `&v=${encodeURIComponent(item.modifiedAt)}` : '';
    return this.http.url(`/files/${enc(item.id)}/thumbnail?size=${size}${v}`);
  }
}

export class ApiTaskService implements TaskService {
  constructor(private http: HttpClient) {}
  startTask(req: TaskRequest) {
    const body = 'destinationFolderId' in req && req.destinationFolderId === null && (req.type === 'move' || req.type === 'copy') ? { ...req, destinationFolderId: 'root' } : req;
    return this.http.post<HostTask>('/tasks', body);
  }
  getTasks() {
    return this.http.get<HostTask[]>('/tasks');
  }
  getTask(taskId: string) {
    return this.http.get<HostTask>(`/tasks/${enc(taskId)}`);
  }
  cancelTask(taskId: string) {
    return this.http.post<HostTask>(`/tasks/${enc(taskId)}/cancel`);
  }
  deleteTask(taskId: string) {
    return this.http.del<void>(`/tasks/${enc(taskId)}`);
  }
}

export class ApiDuplicateService implements DuplicateService {
  constructor(private http: HttpClient) {}
  startScan(folderIds: string[] | null, mode: DuplicateMode, empty?: EmptyKind[], minSize?: number) {
    return this.http.post<DuplicateScan>('/duplicates/scans', { folderIds: folderIds?.length ? folderIds : ['root'], mode, ...(mode === 'large' ? { minSize } : {}), ...(mode === 'empty' ? { empty: empty?.length ? empty : ['files', 'folders'] } : {}) });
  }
  getScans() {
    return this.http.get<DuplicateScan[]>('/duplicates/scans');
  }
  getScan(scanId: string) {
    return this.http.get<{ scan: DuplicateScan; groups: DuplicateGroup[] }>(`/duplicates/scans/${enc(scanId)}`);
  }
  controlScan(scanId: string, action: 'pause' | 'resume' | 'cancel') {
    return this.http.post<DuplicateScan>(`/duplicates/scans/${enc(scanId)}/${action}`);
  }
  deleteScan(scanId: string) {
    return this.http.del<void>(`/duplicates/scans/${enc(scanId)}`);
  }
}

export class ApiDeviceService implements DeviceService {
  constructor(private http: HttpClient) {}
  private async m(p: Promise<void>) {
    await p;
    emitChange('devices');
  }
  getDevices() {
    return this.http.get<Device[]>('/devices');
  }
  getDevice(id: string) {
    return this.http.get<Device>(`/devices/${enc(id)}`);
  }
  disconnectDevice(id: string) {
    return this.m(this.http.post(`/devices/${enc(id)}/disconnect`));
  }
  blockDevice(id: string) {
    return this.m(this.http.post(`/devices/${enc(id)}/block`));
  }
  unblockDevice(id: string) {
    return this.m(this.http.post(`/devices/${enc(id)}/unblock`));
  }
  setDeviceAccess(id: string, level: AccessLevel) {
    return this.m(this.http.patch(`/devices/${enc(id)}`, { accessLevel: level }));
  }
}

export class ApiStorageService implements StorageService {
  constructor(private http: HttpClient) {}
  getStorageInfo() {
    return this.http.get<StorageInfo>('/storage');
  }
  getServerInfo() {
    return this.http.get<ServerInfo>('/server');
  }
  getShutdown() {
    return this.http.get<ShutdownState | null>('/host/shutdown');
  }
  scheduleShutdown(afterTasks: boolean) {
    return this.http.post<ShutdownState>('/host/shutdown', { afterTasks });
  }
  cancelShutdown() {
    return this.http.del<void>('/host/shutdown');
  }
}

export class ApiActivityService implements ActivityService {
  constructor(private http: HttpClient) {}
  getActivities(limit = 50) {
    return this.http.get<Activity[]>(`/activity${qs({ limit })}`);
  }
  getMyActivity(limit = 100) {
    return this.http.get<UserActivity[]>(`/activity/mine${qs({ limit })}`);
  }
  async undoActivity(activityId: string) {
    await this.http.post<void>(`/activity/${enc(activityId)}/undo`);
    emitChange('files', 'activity', 'storage');
  }
}

export class ApiShareService implements ShareService {
  constructor(private http: HttpClient, private base: string) {}
  getShares() {
    return this.http.get<Share[]>('/shares');
  }
  async createShare(itemId: string, permission: SharePermission, expiresInDays: number | null) {
    const s = await this.http.post<Share>('/shares', { itemId, permission, expiresInDays });
    emitChange('shares', 'files');
    return s;
  }
  async updateShare(id: string, patch: Partial<Pick<Share, 'permission' | 'status'>>) {
    await this.http.patch(`/shares/${enc(id)}`, patch);
    emitChange('shares');
  }
  async removeShare(id: string) {
    await this.http.del(`/shares/${enc(id)}`);
    emitChange('shares', 'files');
  }
  getShareLink(share: Share) {
    return `${this.base.replace(/\/api\/?$/, '')}/s/${encodeURIComponent(share.token)}`;
  }
}

/** Settings are a per-browser preference in both modes. */
export class ApiSettingsService extends LocalSettingsService implements SettingsService {
  async saveSettings(s: AppSettings) {
    await super.saveSettings(s);
  }
}

export class ApiAuthService implements AuthService {
  constructor(private http: HttpClient) {}
  login(username: string, password: string) {
    return this.http.post<AuthSession>('/auth/login', { username, password });
  }
  async logout() {
    await this.http.post<void>('/auth/logout');
  }
  async me() {
    try {
      return await this.http.get<AuthSession>('/auth/me');
    } catch (e) {
      if (e instanceof ServiceError && e.status === 401) return null;
      throw e;
    }
  }
  updateProfile(displayName: string) {
    return this.http.patch<AuthSession>('/auth/me', { displayName });
  }
  async changePassword(currentPassword: string, newPassword: string) {
    await this.http.post<void>('/auth/password', { currentPassword, newPassword });
  }
}

/** Downloads up to this size are streamed with progress (they are held in memory until saved). */
const DOWNLOAD_IN_MEMORY_LIMIT = 1024 ** 3;

/** File name from a Content-Disposition header (RFC 6266 `filename*` first). */
function fileNameOf(header: string | null): string {
  if (!header) return '';
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      /* fall through */
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(header);
  return plain ? plain[1].trim() : '';
}
