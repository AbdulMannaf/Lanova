import type { VideoStreamInfo } from '../types';
import type { PendingUpload } from '../utils/pendingUploads';
import type {
  FileKind,
  Activity,
  ArchiveListing,
  FolderSummary,
  FolderSizes,
  AppSettings,
  ConflictResolution,
  Device,
  FileItem,
  FilePreviewData,
  FileTypeInfo,
  DuplicateGroup,
  HostTask,
  TaskRequest,
  DuplicateMode,
  EmptyKind,
  LinkTarget,
  ShutdownState,
  DuplicateScan,
  MoveValidation,
  SearchOptions,
  ServerInfo,
  Share,
  SharePermission,
  StorageInfo,
  UploadDescriptor,
  FileHash,
  AccessLevel,
  AuthSession,
} from '../types';

/**
 * Contract shared by MockFileService and ApiFileService.
 * React code only ever talks to this interface (via services/index.ts).
 */
/** Progress and cancel for uploads and downloads. Aborting rejects with an AbortError. */
export interface TransferOptions {
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * Upload state as the host reports it: `received` bytes are stored on the host, `finalized` bytes
 * belong to files that are already in their folder; `filesDone` files are available.
 */
export interface UploadProgress {
  /** waiting = the connection was lost; the upload continues when it is back. */
  phase: 'uploading' | 'finalizing' | 'waiting';
  received: number;
  finalized: number;
  total: number;
  filesDone: number;
  files: number;
}

export interface UploadOptions {
  onUpload?: (p: UploadProgress) => void;
  signal?: AbortSignal;
}

export interface FileService {
  getFiles(folderId: string | null): Promise<FileItem[]>;
  getFileById(id: string): Promise<FileItem>;
  /** Ancestors from root to the folder itself (empty for root). */
  getFolderPath(folderId: string | null): Promise<FileItem[]>;
  getFolderTree(): Promise<FileItem[]>;
  createFolder(name: string, parentId: string | null): Promise<FileItem>;
  renameFile(id: string, newName: string): Promise<void>;
  /** Moves a single item to Trash. */
  deleteFile(id: string): Promise<void>;
  deleteItems(ids: string[], options?: { permanent?: boolean }): Promise<void>;
  moveFile(id: string, destinationId: string | null, resolution?: ConflictResolution): Promise<void>;
  validateMove(itemIds: string[], destinationFolderId: string | null, mode?: 'move' | 'copy'): Promise<MoveValidation>;
  /** Atomic: validates the whole selection first, throws ConflictError / ServiceError without partial changes. */
  /** resolution 'rename': the clashing items in `names` (item id → name) get those names. */
  moveItems(itemIds: string[], destinationFolderId: string | null, resolution?: ConflictResolution, names?: Record<string, string>): Promise<void>;
  copyFile(id: string, destinationId: string | null, resolution?: ConflictResolution): Promise<FileItem[]>;
  copyItems(itemIds: string[], destinationFolderId: string | null, resolution?: ConflictResolution, names?: Record<string, string>): Promise<FileItem[]>;
  duplicateFile(id: string): Promise<FileItem>;
  searchFiles(query: string, options?: SearchOptions): Promise<FileItem[]>;
  getRecentFiles(limit?: number): Promise<FileItem[]>;
  getStarredFiles(): Promise<FileItem[]>;
  getSharedFiles(): Promise<FileItem[]>;
  getTrashFiles(): Promise<FileItem[]>;
  /** Read-only contents of a trashed folder (or a folder inside one), for preview. */
  getTrashChildren(id: string): Promise<FileItem[]>;
  restoreFile(id: string): Promise<{ restoredToRoot: boolean }>;
  restoreItems(ids: string[]): Promise<{ restoredToRoot: number }>;
  emptyTrash(): Promise<number>;
  /** Host paths of the folders where this user's trashed items are stored (may be empty). */
  getTrashLocations(): Promise<string[]>;
  /** Opens the item in the host's file manager; only when ServerInfo.client.canReveal. */
  revealOnHost(id: string): Promise<void>;
  /** What a shortcut (.lnk, .url, .desktop, link) points to. */
  getLinkTarget(id: string): Promise<LinkTarget>;
  setStarred(ids: string[], starred: boolean): Promise<void>;
  /**
   * Uploads files. Real hosts receive them in chunks after checking space for the whole batch
   * (hosts without chunked uploads get one form upload); resolves once every file is in place.
   */
  uploadFiles(files: UploadDescriptor[], parentId: string | null, opts?: UploadOptions): Promise<FileItem[]>;
  /** Uploads started in this browser that the host still holds (can be continued), with the bytes it has. */
  getPendingUploads(): Promise<{ upload: PendingUpload; received: number }[]>;
  /** Continues pending uploads with the same files picked again. */
  resumeUploads(pairs: { upload: PendingUpload; file: File }[], opts?: UploadOptions): Promise<FileItem[]>;
  /** Gives up pending uploads: the host removes what it received. */
  discardPendingUploads(ids: string[]): void;
  /** SHA-256 of a file on the host, to tell whether an upload would be an exact copy. */
  getFileHash(id: string): Promise<FileHash>;
  /** Records a download; mock mode does not transfer bytes. */
  /**
   * Downloads the items (one file, or a ZIP). Real hosts stream it with progress and save it;
   * `expectedBytes` above the in-memory limit hands it to the browser's own download instead
   * (resolves `'browser'`). Mock mode only records the download.
   */
  recordDownload(ids: string[], opts?: TransferOptions & { expectedBytes?: number }): Promise<'saved' | 'browser' | void>;
  /** `as`: preview the content as this kind (its type does not match the extension). */
  getPreview(id: string, as?: FileKind): Promise<FilePreviewData>;
  /** Counts files, folders and total size inside a folder (slow on big trees; only on request). */
  getFolderSummary(id: string): Promise<FolderSummary>;
  /** The folder's direct children with their total sizes, largest first (size map). */
  /** `cached`: a saved measurement when the host has one (instant); otherwise measures. */
  getFolderSizes(id: string, opts?: { cached?: boolean; signal?: AbortSignal }): Promise<FolderSizes>;
  /** Absolute paths on the host, in its own format (C:\… on Windows, /… elsewhere), in the order of `ids`. */
  getHostPaths(ids: string[]): Promise<string[]>;
  /** The item at a typed host path; ServiceError NOT_FOUND when nothing the user can open exists there. */
  resolveHostPath(path: string): Promise<FileItem>;
  /** Lists an archive's files and folders without extracting it (ZIP, TAR, TAR.GZ, GZ). */
  getArchiveContents(id: string): Promise<ArchiveListing>;
  /** Type detected from the content, never from the extension. */
  getFileType(id: string): Promise<FileTypeInfo>;
  /** Replaces a text file's content. baseModified = the modifiedAt the editor loaded (409 "modified" if it changed); null overwrites. */
  saveFileContent(id: string, text: string, baseModified: string | null): Promise<FileItem>;
  /**
   * Synchronous URL of a scaled thumbnail (lazy-loaded by <img>), size = longest edge in pixels.
   * Undefined for kinds that never have one; the host may still answer 404 when it has none.
   */
  getThumbnailUrl(item: FileItem, size?: number): string | undefined;
  /** Synchronous URL of the file's content (same origin), e.g. to decode HEIC in the browser. */
  getContentUrl(item: FileItem): string | undefined;
  /** Length and codecs of a video the host can convert; 501 not_supported where it cannot. */
  getVideoStreamInfo(id: string): Promise<VideoStreamInfo>;
  /** URL of the video converted to MP4 from `start` seconds (played by <video>, the cookie authorizes it). */
  getVideoStreamUrl(id: string, start: number): string;
}

/** Background file tasks on the host with progress (docs/API.md "Background tasks"). */
export interface TaskService {
  startTask(req: TaskRequest): Promise<HostTask>;
  getTasks(): Promise<HostTask[]>;
  getTask(id: string): Promise<HostTask>;
  cancelTask(id: string): Promise<HostTask>;
  /** Removes a task from the host's list (cancels it first when active). */
  deleteTask(id: string): Promise<void>;
}

/** Background duplicate scans on the host; they only read (docs/API.md "Duplicate scans"). */
export interface DuplicateService {
  /** Folder or drive ids; null = every location of the user. */
  startScan(folderIds: string[] | null, mode: DuplicateMode, empty?: EmptyKind[], minSize?: number): Promise<DuplicateScan>;
  getScans(): Promise<DuplicateScan[]>;
  getScan(id: string): Promise<{ scan: DuplicateScan; groups: DuplicateGroup[] }>;
  controlScan(id: string, action: 'pause' | 'resume' | 'cancel'): Promise<DuplicateScan>;
  deleteScan(id: string): Promise<void>;
}

export interface DeviceService {
  getDevices(): Promise<Device[]>;
  getDevice(id: string): Promise<Device>;
  disconnectDevice(id: string): Promise<void>;
  blockDevice(id: string): Promise<void>;
  unblockDevice(id: string): Promise<void>;
  setDeviceAccess(id: string, level: AccessLevel): Promise<void>;
}

export interface StorageService {
  getStorageInfo(): Promise<StorageInfo>;
  getServerInfo(): Promise<ServerInfo>;
  getShutdown(): Promise<ShutdownState | null>;
  scheduleShutdown(afterTasks: boolean): Promise<ShutdownState>;
  cancelShutdown(): Promise<void>;
}

/** Recent activity of the signed-in user (docs/API.md "Recent activity (current user)"). */
export type UserActivityType = 'upload' | 'download' | 'rename' | 'move' | 'copy' | 'create_folder' | 'trash' | 'delete_permanent' | 'restore' | 'edit';
export type UndoUnavailableReason = 'irreversible' | 'already_undone' | 'changed' | 'missing' | 'not_owner' | 'forbidden';

export interface UserActivity {
  id: string;
  type: UserActivityType;
  itemName: string;
  itemType: 'file' | 'folder';
  location: string;
  timestamp: string;
  device: string;
  /** Free text (mock) or `{ from?, to?, undone? }` with names only, never absolute paths. */
  details?: string | { from?: string; to?: string; undone?: boolean };
  undo: { available: boolean; reason?: UndoUnavailableReason | string };
}

export interface ActivityService {
  getActivities(limit?: number): Promise<Activity[]>;
  /** Current user's activity, newest first. */
  getMyActivity(limit?: number): Promise<UserActivity[]>;
  /** Throws ServiceError (409, apiCode `undo_unavailable` | `undo_conflict`) when it cannot be undone. Emits 'files' + 'activity'. */
  undoActivity(id: string): Promise<void>;
}

export interface ShareService {
  getShares(): Promise<Share[]>;
  createShare(itemId: string, permission: SharePermission, expiresInDays: number | null): Promise<Share>;
  updateShare(id: string, patch: Partial<Pick<Share, 'permission' | 'status'>>): Promise<void>;
  removeShare(id: string): Promise<void>;
  getShareLink(share: Share): string;
}

export interface SettingsService {
  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<void>;
  resetSettings(): Promise<AppSettings>;
}

export interface AuthService {
  /** Throws ServiceError with apiCode `invalid_credentials` or `locked` (retryAfterSeconds). */
  login(username: string, password: string): Promise<AuthSession>;
  logout(): Promise<void>;
  /** Current session, or null when not signed in (401). */
  me(): Promise<AuthSession | null>;
  /** PATCH /auth/me. Throws ServiceError with apiCode `invalid_displayName`. */
  updateProfile(displayName: string): Promise<AuthSession>;
  /** POST /auth/password; other sessions are signed out. apiCode `wrong_password` | `weak_password` | `locked`. */
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
}
