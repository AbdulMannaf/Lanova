import { create } from 'zustand';
import type { DuplicateMode, TaskType, DateFilter, FileItem, FileKind, PanelId, SortDirection, SortField, ViewMode } from '../types';
import { useSettings } from './settingsStore';

export type PreviewSource = 'duplicates' | 'trash';

export interface Transfer {
  id: string;
  /** 'scan' = duplicate scan on the host: total is 100 and loaded a percentage. */
  kind: 'upload' | 'download' | 'scan' | 'task';
  scanId?: string;
  /** Scans: what the scan looks for (the panel names and icons follow it). */
  scanMode?: DuplicateMode;
  /** Background file task on the host (taskStore): only cancel applies. */
  taskId?: string;
  taskType?: TaskType;
  /** Replaces the byte counts (scans). */
  detail?: string;
  name: string;
  total: number;
  loaded: number;
  status: 'running' | 'paused' | 'done' | 'error' | 'cancelled';
  startedAt?: number;
  error?: string;
  /** false for real uploads and downloads: the browser can cancel them but not pause them. */
  pausable?: boolean;
  /**
   * Real uploads: `loaded` counts bytes stored on the host; once all are there the host moves the
   * files into place (`finalizing`, progress = `finalized`). Done only when every file is available.
   */
  phase?: 'uploading' | 'finalizing' | 'waiting';
  finalized?: number;
  filesDone?: number;
  fileCount?: number;
  /** Where the task reads from and writes to, shown on request in the task list. */
  info?: TaskInfo[];
}

/** One line of a task's details: a label and its values (paths, names or a size). */
export interface TaskInfo {
  label: 'from' | 'to' | 'items' | 'folders' | 'archive' | 'minSize' | 'lookFor';
  values: string[];
  /** Values left out of a long list. */
  more?: number;
}

/** Newest first: the task list, panel and sidebar all show this order. */
const byNewest = (a: Transfer, b: Transfer) => (b.startedAt ?? 0) - (a.startedAt ?? 0);
/** Bounds memory; finished entries otherwise stay until the user clears them. */
const KEEP = 500;

/** Abort functions of browser uploads and downloads (functions stay out of the store). */
const aborts = new Map<string, () => void>();
export const setTransferAbort = (id: string, fn: (() => void) | null) => void (fn ? aborts.set(id, fn) : aborts.delete(id));
let onClear: (removed: Transfer[]) => void = () => {};
/** Registered by taskStore: cleared host tasks are deleted on the host too. */
export const setClearHandler = (fn: typeof onClear) => void (onClear = fn);

type TaskAction = 'pause' | 'resume' | 'cancel';
let scanControl: (scanId: string, action: TaskAction) => void = () => {};
/** Registered by duplicateStore: scans are controlled on the host, not in this list. */
export const setScanControl = (fn: typeof scanControl) => void (scanControl = fn);
let taskControl: (taskId: string) => void = () => {};
/** Registered by taskStore: host tasks are cancelled on the host. */
export const setTaskControl = (fn: typeof taskControl) => void (taskControl = fn);

interface UiStore {
  sidebarCollapsed: boolean;
  mobileNavOpen: boolean;
  /** File to select, scroll to and highlight once the main browser shows its folder ("Show in folder"). */
  reveal: { id: string; folderId: string | null } | null;
  /** Files page: the actions area below the breadcrumb is hidden (remembered per browser). */
  toolbarCollapsed: boolean;
  viewMode: ViewMode;
  sortField: SortField;
  sortDir: SortDirection;
  kindFilter: FileKind[];
  dateFilter: DateFilter;
  search: string;
  globalSearch: boolean;
  /** source: the page the preview was opened from, for actions only offered there (Duplicate files, Trash). */
  preview: { item: FileItem; siblings: FileItem[]; source?: PreviewSource } | null;
  /** Text/code file open in the editor (components/files/code/FileEditor). */
  editor: { item: FileItem } | null;
  clipboard: { mode: 'copy' | 'cut'; ids: string[]; names: string[] } | null;
  /** Ids that recently arrived via move/upload – used for a subtle drop animation. */
  flashIds: Set<string>;
  transfers: Transfer[];
  tasksOpen: boolean;
  dragging: { ids: string[]; source: PanelId; parentId: string | null; folderIds: string[] } | null;
  set: (p: Partial<Omit<UiStore, 'set'>>) => void;
  toggleSort: (f: SortField) => void;
  flash: (ids: string[]) => void;
  upsertTransfer: (t: Transfer) => void;
  setTransferInfo: (id: string, info: TaskInfo[]) => void;
  clearTransfers: () => void;
  /** Pause / resume / cancel the given task ids (only tasks in a compatible state change). */
  controlTransfers: (ids: string[], action: 'pause' | 'resume' | 'cancel') => void;
}

const SIDEBAR_KEY = 'lanova.sidebarCollapsed';
const TOOLBAR_KEY = 'lanova.toolbarCollapsed';

export const useUi = create<UiStore>((set, get) => ({
  sidebarCollapsed: localStorage.getItem(SIDEBAR_KEY) === '1',
  mobileNavOpen: false,
  reveal: null,
  toolbarCollapsed: localStorage.getItem(TOOLBAR_KEY) === '1',
  viewMode: useSettings.getState().settings.defaultView,
  sortField: 'name',
  sortDir: 'asc',
  kindFilter: [],
  dateFilter: 'any',
  search: '',
  globalSearch: false,
  preview: null,
  editor: null,
  clipboard: null,
  flashIds: new Set(),
  transfers: [],
  tasksOpen: false,
  dragging: null,
  set: (p) => {
    if (p.sidebarCollapsed !== undefined) localStorage.setItem(SIDEBAR_KEY, p.sidebarCollapsed ? '1' : '0');
    if (p.toolbarCollapsed !== undefined) localStorage.setItem(TOOLBAR_KEY, p.toolbarCollapsed ? '1' : '0');
    set(p);
  },
  toggleSort: (f) => {
    const { sortField, sortDir } = get();
    set(sortField === f ? { sortDir: sortDir === 'asc' ? 'desc' : 'asc' } : { sortField: f, sortDir: f === 'name' || f === 'type' ? 'asc' : 'desc' });
  },
  flash: (ids) => {
    set({ flashIds: new Set(ids) });
    window.setTimeout(() => get().flashIds.size && set({ flashIds: new Set() }), 1400);
  },
  upsertTransfer: (t) =>
    set((s) => {
      const i = s.transfers.findIndex((x) => x.id === t.id);
      if (i === -1) return { transfers: [{ ...t, startedAt: t.startedAt ?? Date.now() }, ...s.transfers].sort(byNewest).slice(0, KEEP) };
      const next = [...s.transfers];
      // Details are set once (setTransferInfo); updates that don't carry them keep them.
      next[i] = { ...t, info: next[i].info ?? t.info, startedAt: t.startedAt ?? next[i].startedAt };
      return { transfers: next };
    }),
  setTransferInfo: (id, info) => set((s) => ({ transfers: s.transfers.map((x) => (x.id === id ? { ...x, info } : x)) })),
  clearTransfers: () => {
    const active = (t: Transfer) => t.status === 'running' || t.status === 'paused';
    const removed = get().transfers.filter((t) => !active(t));
    set((s) => ({ transfers: s.transfers.filter(active) }));
    onClear(removed);
  },
  controlTransfers: (ids, action) => {
    const from = action === 'pause' ? ['running'] : action === 'resume' ? ['paused'] : ['running', 'paused'];
    get().transfers.forEach((t) => t.kind === 'scan' && t.scanId && ids.includes(t.id) && from.includes(t.status) && scanControl(t.scanId, action));
    if (action === 'cancel') get().transfers.forEach((t) => t.kind === 'task' && t.taskId && ids.includes(t.id) && t.status === 'running' && taskControl(t.taskId));
    if (action === 'cancel') ids.forEach((id) => aborts.get(id)?.());
    set((s) => ({
      transfers: s.transfers.map((t) => {
        if (!ids.includes(t.id) || t.kind === 'scan' || t.kind === 'task') return t;
        if (action === 'pause' && t.status === 'running' && t.pausable !== false) return { ...t, status: 'paused' };
        if (action === 'resume' && t.status === 'paused') return { ...t, status: 'running' };
        if (action === 'cancel' && (t.status === 'running' || t.status === 'paused')) return { ...t, status: 'cancelled' };
        return t;
      }),
    }));
  },
}));

/**
 * Finished uploads and downloads are kept per browser and user for the lifetime of the host
 * process (its start time), so they survive a page reload until the user clears them.
 */
const SAVED = 'lanova_transfers';
let savedFor: string | null = null;

export function restoreBrowserTransfers(hostStartedAt: string, user: string) {
  savedFor = `${user}@${hostStartedAt}`;
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED) ?? 'null') as { host: string; items: Transfer[] } | null;
    // Another host run or another user: start empty (the next save replaces it).
    if (!raw || raw.host !== savedFor) return;
    const ui = useUi.getState();
    raw.items.filter((x) => !ui.transfers.some((y) => y.id === x.id)).forEach((x) => ui.upsertTransfer(x));
  } catch {
    /* storage unavailable */
  }
}

useUi.subscribe((s, prev) => {
  if (!savedFor || s.transfers === prev.transfers) return;
  const items = s.transfers.filter((t) => (t.kind === 'upload' || t.kind === 'download') && t.status !== 'running' && t.status !== 'paused');
  try {
    localStorage.setItem(SAVED, JSON.stringify({ host: savedFor, items }));
  } catch {
    /* storage full or unavailable */
  }
});

/** Session closed: stop saving; the saved list stays tied to its user and host run. */
export function forgetBrowserTransfers() {
  savedFor = null;
}
