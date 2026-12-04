import { create } from 'zustand';
import type { DropZoneState, FileBrowserState, PanelId } from '../types';
import { filesPath, goTo } from '../utils/navigation';

const MAIN_HIST_KEY = 'lanova.mainHistory';

/** Folder of each browser-history entry (by router `idx`) that showed the Files page. */
function loadMainEntries(): Record<number, string | null> {
  try {
    const raw = sessionStorage.getItem(MAIN_HIST_KEY);
    if (raw) return JSON.parse(raw) as Record<number, string | null>;
  } catch {
    /* ignore */
  }
  return {};
}

function historyIdx(): number {
  const st = window.history.state as { idx?: number } | null;
  return typeof st?.idx === 'number' ? st.idx : 0;
}

const DZ_KEY = 'lanova.dropzone';

const emptyNav = (folderId: string | null = null): FileBrowserState => ({
  currentFolderId: folderId,
  navigationHistory: [folderId],
  historyIndex: 0,
  selectedIds: [],
  anchorId: null,
  focusedId: null,
});

function loadDz(): DropZoneState {
  const base: DropZoneState = { ...emptyNav('d_000q'), isOpen: false, viewMode: 'list', width: 360, mobileSize: 'default' };
  try {
    const raw = localStorage.getItem(DZ_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<DropZoneState>;
      return { ...base, ...p, navigationHistory: [p.currentFolderId ?? null], historyIndex: 0, selectedIds: [], anchorId: null, focusedId: null };
    }
  } catch {
    /* ignore */
  }
  return base;
}

interface BrowserStore {
  main: FileBrowserState;
  dropzone: DropZoneState;
  activePanel: PanelId;
  navigate: (panel: PanelId, folderId: string | null) => void;
  back: (panel: PanelId) => void;
  forward: (panel: PanelId) => void;
  setSelection: (panel: PanelId, ids: string[], anchorId?: string | null) => void;
  setFocused: (panel: PanelId, id: string | null) => void;
  clearSelection: (panel: PanelId) => void;
  setActivePanel: (panel: PanelId) => void;
  toggleDropZone: (open?: boolean) => void;
  openInDropZone: (folderId: string | null) => void;
  setDropZone: (patch: Partial<Pick<DropZoneState, 'viewMode' | 'width' | 'mobileSize'>>) => void;
  /** Remove ids that no longer exist from selections. */
  pruneSelection: (panel: PanelId, validIds: Set<string>) => void;
  /** Files page: the URL changed; adopt its folder and record the history entry. */
  syncMainFromUrl: (folderId: string | null, action: 'POP' | 'PUSH' | 'REPLACE') => void;
  /** Folder per browser-history index, used for the main back / forward buttons. */
  mainEntries: Record<number, string | null>;
  mainIdx: number;
}

function persistDz(d: DropZoneState) {
  const { isOpen, currentFolderId, viewMode, width, mobileSize } = d;
  localStorage.setItem(DZ_KEY, JSON.stringify({ isOpen, currentFolderId, viewMode, width, mobileSize }));
}

export const useBrowser = create<BrowserStore>((set, get) => {
  const patchPanel = (panel: PanelId, patch: Partial<FileBrowserState>) => {
    if (panel === 'main') set((s) => ({ main: { ...s.main, ...patch } }));
    else {
      set((s) => ({ dropzone: { ...s.dropzone, ...patch } }));
      persistDz(get().dropzone);
    }
  };
  const nav = (panel: PanelId) => (panel === 'main' ? get().main : get().dropzone);

  return {
    main: emptyNav(null),
    dropzone: loadDz(),
    activePanel: 'main',
    mainEntries: loadMainEntries(),
    mainIdx: historyIdx(),

    syncMainFromUrl: (folderId, action) => {
      const idx = historyIdx();
      const entries = { ...get().mainEntries };
      if (action === 'PUSH') for (const k of Object.keys(entries)) if (Number(k) > idx) delete entries[Number(k)];
      entries[idx] = folderId;
      try {
        sessionStorage.setItem(MAIN_HIST_KEY, JSON.stringify(entries));
      } catch {
        /* ignore */
      }
      const m = get().main;
      const changed = m.currentFolderId !== folderId;
      set({
        mainEntries: entries,
        mainIdx: idx,
        main: changed ? { ...m, currentFolderId: folderId, selectedIds: [], anchorId: null, focusedId: null } : m,
      });
    },

    navigate: (panel, folderId) => {
      if (panel === 'main') {
        // The main browser's folder lives in the URL (#/files?folder=<id>).
        const onFiles = window.location.hash.replace(/^#/, '').split('?')[0] === '/files';
        if (onFiles && get().main.currentFolderId === folderId) return;
        goTo(filesPath(folderId), true);
        return;
      }
      const n = nav(panel);
      if (n.currentFolderId === folderId) return;
      const history = [...n.navigationHistory.slice(0, n.historyIndex + 1), folderId].slice(-100);
      patchPanel(panel, { currentFolderId: folderId, navigationHistory: history, historyIndex: history.length - 1, selectedIds: [], anchorId: null, focusedId: null });
    },
    back: (panel) => {
      if (panel === 'main') {
        if (get().mainEntries[get().mainIdx - 1] !== undefined) window.history.back();
        return;
      }
      const n = nav(panel);
      if (n.historyIndex <= 0) return;
      const i = n.historyIndex - 1;
      patchPanel(panel, { currentFolderId: n.navigationHistory[i], historyIndex: i, selectedIds: [], anchorId: null, focusedId: null });
    },
    forward: (panel) => {
      if (panel === 'main') {
        if (get().mainEntries[get().mainIdx + 1] !== undefined) window.history.forward();
        return;
      }
      const n = nav(panel);
      if (n.historyIndex >= n.navigationHistory.length - 1) return;
      const i = n.historyIndex + 1;
      patchPanel(panel, { currentFolderId: n.navigationHistory[i], historyIndex: i, selectedIds: [], anchorId: null, focusedId: null });
    },
    setSelection: (panel, ids, anchorId) => patchPanel(panel, { selectedIds: ids, ...(anchorId !== undefined ? { anchorId } : {}) }),
    setFocused: (panel, id) => patchPanel(panel, { focusedId: id }),
    clearSelection: (panel) => nav(panel).selectedIds.length && patchPanel(panel, { selectedIds: [], anchorId: null }),
    setActivePanel: (panel) => get().activePanel !== panel && set({ activePanel: panel }),
    toggleDropZone: (open) => {
      set((s) => ({ dropzone: { ...s.dropzone, isOpen: open ?? !s.dropzone.isOpen } }));
      persistDz(get().dropzone);
    },
    openInDropZone: (folderId) => {
      set((s) => ({ dropzone: { ...s.dropzone, isOpen: true, mobileSize: s.dropzone.mobileSize === 'collapsed' ? 'default' : s.dropzone.mobileSize } }));
      get().navigate('dropzone', folderId);
      persistDz(get().dropzone);
    },
    setDropZone: (patch) => {
      set((s) => ({ dropzone: { ...s.dropzone, ...patch } }));
      persistDz(get().dropzone);
    },
    pruneSelection: (panel, valid) => {
      const n = nav(panel);
      const next = n.selectedIds.filter((id) => valid.has(id));
      if (next.length !== n.selectedIds.length) patchPanel(panel, { selectedIds: next });
    },
  };
});
