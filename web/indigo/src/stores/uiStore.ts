import { create } from 'zustand';
import type { TaskType, DateFilter, FileItem, FileKind, PanelId, SortDirection, SortField, ViewMode } from '../types';
import { useSettings } from './settingsStore';

export interface Transfer {
  id: string;
  /** 'scan' = duplicate scan on the host: total is 100 and loaded a percentage. */
  kind: 'upload' | 'download' | 'scan' | 'task';
  scanId?: string;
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
}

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
  preview: { item: FileItem; siblings: FileItem[] } | null;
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
      if (i === -1) return { transfers: [t, ...s.transfers].slice(0, 30) };
      const next = [...s.transfers];
      next[i] = t;
      return { transfers: next };
    }),
  clearTransfers: () => set((s) => ({ transfers: s.transfers.filter((t) => t.status === 'running' || t.status === 'paused') })),
  controlTransfers: (ids, action) => {
    const from = action === 'pause' ? ['running'] : action === 'resume' ? ['paused'] : ['running', 'paused'];
    get().transfers.forEach((t) => t.kind === 'scan' && t.scanId && ids.includes(t.id) && from.includes(t.status) && scanControl(t.scanId, action));
    if (action === 'cancel') get().transfers.forEach((t) => t.kind === 'task' && t.taskId && ids.includes(t.id) && t.status === 'running' && taskControl(t.taskId));
    set((s) => ({
      transfers: s.transfers.map((t) => {
        if (!ids.includes(t.id) || t.kind === 'scan' || t.kind === 'task') return t;
        if (action === 'pause' && t.status === 'running') return { ...t, status: 'paused' };
        if (action === 'resume' && t.status === 'paused') return { ...t, status: 'running' };
        if (action === 'cancel' && (t.status === 'running' || t.status === 'paused')) return { ...t, status: 'cancelled' };
        return t;
      }),
    }));
  },
}));
