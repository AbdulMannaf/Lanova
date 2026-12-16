/** Meridian app shell (overrides web/indigo/src/components/layout/AppLayout.tsx; same exports and behaviour). */
import { startServerEvents, stopServerEvents } from '@indigo/services/serverEvents';
import { useWindowTitle } from '@indigo/hooks/useAppData';
import { useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import { Topbar } from '@indigo/components/layout/Topbar';
import { BottomNav, Sidebar } from './Sidebar';
import { DropZonePanel } from '@indigo/components/drop-zone/DropZonePanel';
import { Toaster } from '@indigo/components/common/Toaster';
import { ResumeUploads } from '@indigo/components/layout/ResumeUploads';
import { DialogHost } from '@indigo/components/dialogs/DialogHost';
import { TransfersPanel } from '@indigo/components/layout/TransfersPanel';
import { TaskListPanel } from '@indigo/components/layout/TaskListPanel';
import { FilePreview } from '@indigo/components/files/FilePreview';
import { setNavigator } from '@indigo/utils/navigation';
import { useUi } from '@indigo/stores/uiStore';
import { dialogs } from '@indigo/stores/dialogStore';
import { useBrowser } from '@indigo/stores/browserStore';
import { cn } from '@indigo/utils/format';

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
  const dropZoneOpen = useBrowser((s) => s.dropzone.isOpen);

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
    <div className="flex h-full flex-col overflow-hidden bg-bg">
      <Topbar />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        {/* Content sits on a rounded surface container (Material "body" pane) beside the navigation. */}
        <div className={cn('flex min-w-0 flex-1 overflow-hidden bg-surface sm:mr-3 sm:mb-3 sm:!rounded-[24px] sm:shadow-sm', desktop ? '' : 'flex-col')}>
          <main className="min-h-0 min-w-0 flex-1 overflow-auto">
            <Outlet />
          </main>
          <DropZonePanel mobile={!desktop} />
        </div>
      </div>
      {/* The Drop Zone needs the height; the menu button in the app bar still opens navigation. */}
      {!dropZoneOpen && <BottomNav />}
      <TransfersPanel />
      <TaskListPanel />
      <ResumeUploads />
      <Toaster />
      <DialogHost />
      {preview && <FilePreview />}
    </div>
  );
}
