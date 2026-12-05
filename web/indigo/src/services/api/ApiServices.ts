import type {
  FileTypeInfo,
  DuplicateGroup,
  HostTask,
  TaskRequest,
  DuplicateMode,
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
} from '../../types';
import type { UserActivity, ActivityService, AuthService, DeviceService, DuplicateService, FileService, TaskService, TransferOptions, SettingsService, ShareService, StorageService } from '../types';
import { ServiceError } from '../errors';
import { emitChange } from '../events';
import { HttpClient, qs } from './http';
import { getFileKind } from '../../utils/files';
import { LocalSettingsService } from '../localSettings';
import { t } from '../../i18n';

/** Ids are opaque (ADR-11): never parse them, but escape them for the URL path. */
const enc = (v: string) => encodeURIComponent(v);
const id = (v: string | null) => (v ? enc(v) : 'root');
/** Kinds the browser can show natively from the content URL. */
const NATIVE_PREVIEW = new Set(['image', 'video', 'audio', 'pdf', 'text', 'code']);

/** REST implementation of FileService (docs/API.md). */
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
  moveItems(itemIds: string[], destinationFolderId: string | null, resolution?: ConflictResolution) {
    return this.mutate(this.http.post<void>('/files/move', { itemIds, destinationFolderId, resolution }));
  }
  copyFile(fileId: string, destinationId: string | null, resolution?: ConflictResolution) {
    return this.copyItems([fileId], destinationId, resolution);
  }
  copyItems(itemIds: string[], destinationFolderId: string | null, resolution?: ConflictResolution) {
    return this.mutate(this.http.post<FileItem[]>('/files/copy', { itemIds, destinationFolderId, resolution }));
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
  }  getTrashChildren(trashId: string) {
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
  setStarred(ids: string[], starred: boolean) {
    return this.mutate(this.http.post<void>('/files/star', { ids, starred }));
  }
  async uploadFiles(files: UploadDescriptor[], parentId: string | null, opts?: TransferOptions) {
    const form = new FormData();
    form.set('parentId', id(parentId));
    files.forEach((f) => f.file && form.append('files', f.file, f.relativePath ?? f.name));
    return this.mutate(this.http.upload<FileItem[]>('/files/upload', form, opts?.onProgress, opts?.signal));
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
  async getPreview(fileId: string): Promise<FilePreviewData> {
    const item = await this.getFileById(fileId);
    const kind = getFileKind(item);
    const url = this.contentUrl(fileId);
    if (!NATIVE_PREVIEW.has(kind)) throw new ServiceError('NOT_IMPLEMENTED', 'No browser preview for this file type');
    if (kind === 'text' || kind === 'code') {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new ServiceError(res.status === 404 ? 'NOT_FOUND' : res.status === 403 ? 'FORBIDDEN' : 'UNKNOWN', `HTTP ${res.status}`, undefined, { status: res.status });
      return { kind, text: await res.text(), simulated: false };
    }
    return { kind, url, simulated: false };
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
  getThumbnailUrl(item: FileItem) {
    return getFileKind(item) === 'image' ? this.http.url(`/files/${enc(item.id)}/thumbnail`) : undefined;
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
  startScan(folderIds: string[] | null, mode: DuplicateMode) {
    return this.http.post<DuplicateScan>('/duplicates/scans', { folderIds: folderIds?.length ? folderIds : ['root'], mode });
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
