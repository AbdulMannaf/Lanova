import { startServerEvents, stopServerEvents } from '../../services/serverEvents';
import { useWindowTitle } from '../../hooks/useAppData';
import { useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import { Topbar } from './Topbar';
import { Sidebar } from './Sidebar';
import { DropZonePanel } from '../drop-zone/DropZonePanel';
import { Toaster } from '../common/Toaster';
import { ResumeUploads } from './ResumeUploads';
import { DialogHost } from '../dialogs/DialogHost';
import { TransfersPanel } from './TransfersPanel';
import { TaskListPanel } from './TaskListPanel';
import { FilePreview } from '../files/FilePreview';
import { setNavigator } from '../../utils/navigation';
import { useUi } from '../../stores/uiStore';
import { dialogs } from '../../stores/dialogStore';
import { useBrowser } from '../../stores/browserStore';

export function useMediaQuery(q: string) {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    window.addEventListener('resize', on);
    return () => {
      mq.removeEventListener('change', on);
      window.removeEventListener('resize', on);
    };
  }, [q]);
  return m;
}

export function AppLayout() {
  const navigate = useNavigate();
  const desktop = useMediaQuery('(min-width: 1024px)');
  const preview = useUi((s) => s.preview);

  useEffect(() => setNavigator((to) => navigate(to)), [navigate]);

  // Live online status for the signed-in session; closed again on sign-out (unmount).
  useEffect(() => {
    startServerEvents();
    return stopServerEvents;
  }, []);

  const title = useWindowTitle();
  useEffect(() => {
    document.title = title;
  }, [title]);

  // Global shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [role=dialog]')) return;
      if (e.key === '?' ) dialogs.shortcuts();
      if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        useBrowser.getState().toggleDropZone();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        const ui = useUi.getState();
        ui.set({ sidebarCollapsed: !ui.sidebarCollapsed });
      }
    };
    window.addEventListener('keydown', onKey);
    // Clear stale drag state if a drag ends outside any handler.
    const end = () => useUi.getState().dragging && useUi.getState().set({ dragging: null });
    window.addEventListener('dragend', end);
    window.addEventListener('drop', end);
    // Prevent the browser from opening files dropped outside a drop target.
    const prevent = (e: DragEvent) => {
      if (!e.dataTransfer || e.defaultPrevented) return;
      const types = [...e.dataTransfer.types];
      if (types.includes('Files') && !types.includes('application/x-lanova-items')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'none';
      }
    };
    window.addEventListener('dragover', prevent);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('dragend', end);
      window.removeEventListener('drop', end);
      window.removeEventListener('dragover', prevent);
    };
  }, []);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <Topbar />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <div className={desktop ? 'flex min-w-0 flex-1' : 'flex min-w-0 flex-1 flex-col'}>
          <main className="min-h-0 min-w-0 flex-1 overflow-auto bg-bg">
            <Outlet />
          </main>
          <DropZonePanel mobile={!desktop} />
        </div>
      </div>
      <TransfersPanel />
      <TaskListPanel />
      <ResumeUploads />
      <Toaster />
      <DialogHost />
      {preview && <FilePreview />}
    </div>
  );
}
