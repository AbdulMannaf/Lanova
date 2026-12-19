// ---------- Filesystem ----------
export type FileKind =
  | 'folder'
  | 'pdf'
  | 'image'
  | 'video'
  | 'audio'
  | 'text'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'archive'
  | 'code'
  | 'unknown';

export interface FileItem {
  id: string;
  name: string;
  type: 'file' | 'folder';
  mimeType?: string;
  extension?: string;
  size: number;
  parentId: string | null;
  modifiedAt: string;
  createdAt: string;
  accessedAt?: string;
  isStarred: boolean;
  isShared: boolean;
  isTrashed?: boolean;
  trashedAt?: string;
  readOnly?: boolean;
  /**
   * Protected system location (docs/API.md "Protected locations"): `item` = this item can't be
   * renamed, moved or deleted; `tree` = additionally nothing inside it can be modified.
   */
  protected?: 'item' | 'tree';
  /** Present on folders returned by list endpoints. */
  itemCount?: number;
  /** IDs of up to 3 image children, for folder previews. */
  previewIds?: string[];
  /** Human readable location (for flat lists: search, recent, starred, trash). */
  location?: string;
}

export type SortField = 'name' | 'size' | 'modifiedAt' | 'type';
export type SortDirection = 'asc' | 'desc';
export type ViewMode = 'grid' | 'list';
export type DateFilter = 'any' | 'today' | 'week' | 'month' | 'year' | 'older';

export interface SearchOptions {
  folderId?: string | null;
  global?: boolean;
  kinds?: FileKind[];
  date?: DateFilter;
  limit?: number;
}

/** rename: the items in `names` (item id → new name) are placed under those names. */
export type ConflictResolution = 'replace' | 'keepBoth' | 'rename';

export interface MoveConflict {
  itemId: string;
  name: string;
  existingId: string;
  /** The item would be copied onto itself (copy into its own folder): it can only get another name. */
  self?: boolean;
}

export interface MoveValidation {
  ok: boolean;
  errors: string[];
  conflicts: MoveConflict[];
  noop: boolean;
}

export interface UploadDescriptor {
  name: string;
  size: number;
  type: string;
  lastModified: number;
  /** Relative path for folder uploads, e.g. "photos/2024/a.jpg". */
  relativePath?: string;
  /** A file already at the target is moved to Trash instead of keeping both (needs files.trash). */
  replace?: boolean;
  /** Original browser File, kept client-side only for previews. Never sent anywhere in mock mode. */
  file?: File;
}

/** SHA-256 (lowercase hex) and size of a file on the host (docs/API.md "File hash"). */
export interface FileHash {
  sha256: string;
  size: number;
}

export interface FilePreviewData {
  kind: FileKind;
  /** Object URL / data URL for media. */
  url?: string;
  /** Text content for text/code/doc mocks. */
  text?: string;
  /** Rows for spreadsheet mocks. */
  rows?: string[][];
  /** Page texts for PDF mock. */
  pages?: string[];
  simulated: boolean;
}

// ---------- Devices ----------
export type DeviceStatus = 'online' | 'idle' | 'offline' | 'blocked';
export type AccessLevel = 'read-write' | 'read-only' | 'none';
export type OsFamily = 'windows' | 'macos' | 'linux' | 'android' | 'ios';

export interface Device {
  id: string;
  name: string;
  kind: 'desktop' | 'laptop' | 'phone' | 'tablet' | 'unknown';
  os: string;
  osFamily: OsFamily;
  ipv4: string;
  macAddress: string;
  browser: string;
  status: DeviceStatus;
  accessLevel: AccessLevel;
  connectedAt: string;
  lastActiveAt: string;
  isHost?: boolean;
  isCurrent?: boolean;
  transferredBytes: number;
}

// ---------- Server / storage ----------
export interface ServerAddress {
  label: string;
  url: string;
  kind: 'localhost' | 'ipv4';
}

export interface ServerInfo {
  /** Name set in the desktop app's Settings; empty or absent means the product name. */
  appName?: string;
  hostName: string;
  platform: OsFamily;
  platformLabel: string;
  status: 'online' | 'offline' | 'starting';
  port: number;
  addresses: ServerAddress[];
  version: string;
  startedAt: string;
  /** Filled from the session by the host. Prefer the auth store (`useAuth`) for user display. */
  currentUser?: { name: string; initials: string; role: string; accessLevel: AccessLevel };
  /** The requesting browser, as seen by the server: `isHost` = it runs on the host device (docs/API.md). */
  client?: ServerClient;
  /** Packaged web interface themes; absent on older servers. */
  webThemes?: WebThemes;
  /** Shutting the host down from the browser; absent on older hosts. */
  shutdown?: { available: boolean; pending: ShutdownState | null };
}

export interface WebThemes {
  /** Theme ids (web/<theme>/), host default first. */
  available: string[];
  /** The host's default theme, used by browsers that did not choose one. */
  default: string;
}

export interface ServerClient {
  ip: string;
  isHost: boolean;
  /** The host can open its file manager for this browser (only on the host itself, where supported). */
  canReveal?: boolean;
}

// ---------- Authentication ----------
export interface AuthRole {
  id: string;
  name: string;
}

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  initials: string;
  roles: AuthRole[];
  /** Permission ids such as `files.rename` (docs/API.md). */
  permissions: string[];
  accessLevel: AccessLevel;
  isRoot: boolean;
}

export interface AuthSession {
  user: AuthUser;
  csrfToken: string;
}

export interface Volume {
  id: string;
  name: string;
  mountPath: string;
  kind: 'internal' | 'removable' | 'system' | 'sdcard' | 'network';
  fileSystem: string;
  totalBytes: number;
  usedBytes: number;
  rootFolderId: string | null;
  access: AccessLevel;
  note?: string;
}

export interface StorageInfo {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  rootLabel: string;
  breakdown: { kind: FileKind; bytes: number }[];
  volumes: Volume[];
  fileCount: number;
  folderCount: number;
}

// ---------- Activity ----------
export type ActivityType = 'upload' | 'download' | 'rename' | 'move' | 'create_folder' | 'delete' | 'share' | 'copy' | 'restore' | 'edit';

export interface Activity {
  id: string;
  type: ActivityType;
  itemId: string;
  itemName: string;
  itemType: 'file' | 'folder';
  device: string;
  timestamp: string;
  details?: string;
}

// ---------- Shares ----------
export type SharePermission = 'view' | 'download' | 'edit';

export interface Share {
  id: string;
  itemId: string;
  token: string;
  permission: SharePermission;
  status: 'active' | 'expired' | 'disabled';
  createdAt: string;
  expiresAt: string | null;
  sharedWith: string;
  accessCount: number;
  /** Joined client-side for display. */
  item?: FileItem;
}

// ---------- Settings ----------
export type ThemeSetting = 'dark' | 'light' | 'system';

export interface AppSettings {
  language: string;
  theme: ThemeSetting;
  defaultView: ViewMode;
  dateFormat: 'short' | 'medium' | 'long' | 'iso' | 'relative';
  timeFormat: '12h' | '24h';
  /** Mock mode only: preview the UI as a read-only client. Ignored with the real API. */
  simulatedAccessLevel?: 'read-write' | 'read-only';
  showHiddenFiles: boolean;
  confirmBeforeTrash: boolean;
  /** Warn when a file's content does not match its extension (GET /files/{id}/type). Default on. */
  detectTypeMismatch: boolean;
}

// ---------- Background tasks (docs/API.md) ----------
export type TaskType = 'move' | 'copy' | 'trash' | 'delete' | 'emptyTrash' | 'extract' | 'compress';

/**
 * Per-item answer to a name clash in a move or copy (docs/API.md "Per-item choices"): replace (the old item
 * goes to Trash), rename to `name`, or merge a folder into the existing one. `files` answers clashing files
 * inside a merged folder by path relative to it; unanswered ones keep both.
 */
export interface ItemChoice {
  action: 'replace' | 'rename' | 'merge';
  name?: string;
  files?: Record<string, { action: 'replace' | 'rename' | 'skip'; name?: string }>;
}

export type TaskRequest =
  | { type: 'move' | 'copy'; itemIds: string[]; destinationFolderId: string | null; resolution?: ConflictResolution; names?: Record<string, string>; items?: Record<string, ItemChoice> }
  | { type: 'trash' | 'delete'; ids: string[] }
  | { type: 'emptyTrash' }
  | { type: 'extract'; itemId: string; destinationFolderId?: string | null; name?: string }
  | { type: 'compress'; itemIds: string[]; destinationFolderId?: string | null; name: string; format?: ArchiveFormat; level?: CompressLevel };

/** Totals inside a folder, computed by the host only when asked (docs/API.md "Folder summary"). */
export interface FolderSummary {
  files: number;
  folders: number;
  /** Total size of the files, in bytes. */
  size: number;
  /** Entries that could not be read. */
  skipped: number;
  /** The host stopped early (time limit); the numbers are a lower bound. */
  partial: boolean;
}

/** One direct child of a folder with everything inside it (docs/API.md "Folder sizes"). */
export interface SizeEntry {
  id: string;
  name: string;
  type: 'file' | 'folder';
  size: number;
  /** Files inside (1 for a file). */
  files: number;
}
/** A folder's totals and its direct children, largest first, for the size map. */
export interface FolderSizes extends FolderSummary {
  /** At most 500; smaller children are summed in otherSize / otherCount. */
  items: SizeEntry[];
  otherSize: number;
  otherCount: number;
  /** When the folder was measured (ISO-8601 UTC); hosts before saved maps leave it out. */
  measuredAt?: string;
  /** A saved measurement returned for `cached: true`; measure again to catch changes. */
  cached?: boolean;
}

/** Formats hosts can write (compress); ZIP is the default. */
export type ArchiveFormat = 'zip' | 'tar' | 'tgz';

/** How hard ZIP and TAR.GZ compress (TAR never does); 'normal' is the default. */
export type CompressLevel = 'store' | 'fast' | 'normal' | 'max';

/** One entry of an archive listing (docs/API.md "Archive contents"). */
export interface ArchiveEntry {
  path: string;
  type: 'file' | 'folder';
  size: number;
  modifiedAt?: string;
}

/** The contents of an archive, read without extracting it. */
export interface ArchiveListing {
  format: 'zip' | 'tar' | 'tgz' | 'gz';
  entries: ArchiveEntry[];
  files: number;
  folders: number;
  size: number;
  truncated: boolean;
}

export interface HostTask {
  id: string;
  type: TaskType;
  status: 'queued' | 'running' | 'done' | 'cancelled' | 'error';
  name: string;
  processed: number;
  total: number;
  unit: 'bytes' | 'items';
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  errorCode: string | null;
  resultIds: string[];
}

// ---------- Duplicate scans (docs/API.md) ----------
export type DuplicateMode = 'exact' | 'visual' | 'empty' | 'large';
/** What an `empty` scan looks for. */
export type EmptyKind = 'files' | 'folders';

export interface DuplicateScan {
  id: string;
  /** The chosen folders; ["root"] = every location. */
  folderIds: string[];
  /** Their names; [""] for every location. */
  folderNames: string[];
  /** First of folderIds / folderNames (older hosts send only these). */
  folderId: string;
  folderName: string;
  mode: DuplicateMode;
  /** Mode `empty` only: empty files, folders or both; null otherwise. */
  empty?: EmptyKind[] | null;
  /** Smallest size in bytes a `large` scan lists; null for other modes. */
  minSize?: number | null;
  status: 'queued' | 'running' | 'paused' | 'done' | 'cancelled' | 'error';
  phase: 'listing' | 'hashing' | 'comparing';
  processed: number;
  total: number;
  filesFound: number;
  skipped: number;
  groupCount: number;
  duplicateCount: number;
  reclaimableBytes: number;
  truncated: boolean;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

export interface DuplicateItem extends FileItem {
  /** 0-100, compared with the first item of the group. */
  similarity: number;
  width: number | null;
  height: number | null;
  /** Shared by byte-identical items of the group. */
  exactSet: number | null;
}

export interface DuplicateGroup {
  id: string;
  kind: 'exact' | 'visual' | 'emptyFile' | 'emptyFolder' | 'largeFile';
  items: DuplicateItem[];
}

/** GET /files/{id}/link-target: what a shortcut points to (docs/API.md "Shortcuts and links"). */
export interface LinkTarget {
  kind: 'symlink' | 'lnk' | 'url' | 'desktop';
  /** The item at the target path; null for web links. */
  target: FileItem | null;
  /** http(s) address of a web link; null otherwise. */
  url: string | null;
}

/** A pending shutdown of the host (docs/API.md "Shutting down the host"). */
export interface ShutdownState {
  afterTasks: boolean;
  requestedBy: string;
  requestedAt: string;
  /** null while waiting for tasks; then when the power-off begins. */
  startsAt: string | null;
}

/** GET /files/{id}/type: the type detected from the file's content (docs/API.md). */
export interface FileTypeInfo {
  mimeType: string;
  /** Extension that fits the content; null when the current one matches or the type is unknown. */
  detectedExtension: string | null;
  extensionMatches: boolean;
  /** Text content, small enough, and this user may change it. */
  editable: boolean;
  text: boolean;
}

// ---------- Browser panels ----------
export type PanelId = 'main' | 'dropzone';

export interface FileBrowserState {
  currentFolderId: string | null;
  navigationHistory: (string | null)[];
  historyIndex: number;
  selectedIds: string[];
  anchorId: string | null;
  focusedId: string | null;
}

export interface DropZoneState extends FileBrowserState {
  isOpen: boolean;
  viewMode: ViewMode;
  width: number;
  mobileSize: 'collapsed' | 'default' | 'expanded';
}

/** A video converted while it is watched (docs/API.md "Video streaming"); duration in seconds. */
export interface VideoStreamInfo {
  duration: number;
  videoCodec: string;
  audioCodec: string;
}
