/**
 * Meridian navigation (overrides web/indigo/src/components/layout/Sidebar.tsx; same `Sidebar`
 * export, plus `BottomNav`).
 *
 * - Desktop (≥1024 px): a navigation drawer (pill indicators, recent tasks, storage card) that
 *   collapses to an 80 px navigation rail (icon pill + label). Ctrl+B and the menu button toggle it.
 * - Tablet (640–1023 px): the navigation rail; the menu button opens the full drawer as a modal.
 * - Mobile (<640 px): a bottom navigation bar with the main destinations and "More" for the drawer.
 * Destinations, the trash count, recent tasks and the storage summary match the Indigo sidebar.
 */
import { NavLink, useLocation } from 'react-router-dom';
import { Activity, ChevronRight, Clock, Files, FolderClock, Gauge, HardDrive, ListTodo, Menu as MenuIcon, MoreHorizontal, Share2, Star, Trash, X, type LucideIcon } from 'lucide-react';
import { useStorageInfo, useAppName } from '@indigo/hooks/useAppData';
import { useUi } from '@indigo/stores/uiStore';
import { useBrowser } from '@indigo/stores/browserStore';
import { filesPath } from '@indigo/utils/navigation';
import { TaskKindIcon, TaskStatus, isActive, taskDetail, taskPercent } from '@indigo/components/layout/TaskListPanel';
import { IconButton, Progress } from '@indigo/components/common/ui';
import { Logo } from '@indigo/components/layout/Topbar';
import { formatBytes } from '@indigo/utils/files';
import { cn } from '@indigo/utils/format';
import { useServiceQuery } from '@indigo/hooks/useServiceQuery';
import { fileService } from '@indigo/services';
import { useT } from '@indigo/i18n';
import { TOOLS, useToolsGroup } from '@indigo/components/layout/navGroups';

interface Dest {
  to: string;
  labelKey: string;
  icon: LucideIcon;
  end?: boolean;
}

const NAV: Dest[] = [
  { to: '/', labelKey: 'layout.nav.overview', icon: Gauge, end: true },
  { to: '/files', labelKey: 'layout.nav.allFiles', icon: Files },
  { to: '/volumes', labelKey: 'layout.nav.volumes', icon: HardDrive },
  { to: '/recent', labelKey: 'layout.nav.recent', icon: Clock },
  { to: '/recent-folders', labelKey: 'layout.nav.recentFolders', icon: FolderClock },
  { to: '/activity', labelKey: 'layout.nav.activity', icon: Activity },
  { to: '/starred', labelKey: 'layout.nav.starred', icon: Star },
  { to: '/shared', labelKey: 'layout.nav.shared', icon: Share2 },
  { to: '/trash', labelKey: 'layout.nav.trash', icon: Trash },
];

/** Bottom navigation destinations (mobile); the rest are under "More". */
const BOTTOM = ['/', '/files', '/recent', '/starred'];

/** Link props shared by every navigation style: "All files" remembers the last folder. */
function useDestLink() {
  const location = useLocation();
  const lastFolder = useBrowser((s) => s.main.currentFolderId);
  return (to: string, onNavigate?: () => void) => ({
    to: to === '/files' && location.pathname !== '/files' ? filesPath(lastFolder) : to,
    onClick: (e: React.MouseEvent) => {
      // On Files, "All files" goes to Home; from elsewhere it returns to the last folder.
      if (to === '/files' && location.pathname === '/files') {
        e.preventDefault();
        useBrowser.getState().navigate('main', null);
      }
      onNavigate?.();
    },
  });
}

function useTrashCount() {
  return useServiceQuery(() => fileService.getTrashFiles(), [], ['files']).data?.length ?? 0;
}

function useStoragePct() {
  const storage = useStorageInfo().data;
  return { storage, pct: storage ? (storage.usedBytes / storage.totalBytes) * 100 : 0 };
}

/** Full navigation drawer: destinations, recent tasks and storage. */
function DrawerBody({ onNavigate, header }: { onNavigate?: () => void; header: React.ReactNode }) {
  const { t } = useT();
  const link = useDestLink();
  const trash = useTrashCount();
  const { storage, pct } = useStoragePct();
  const transfers = useUi((s) => s.transfers);
  const setUi = useUi((s) => s.set);
  const recentTasks = transfers.slice(0, 4);
  const tools = useToolsGroup();
  const openTasks = () => {
    onNavigate?.();
    setUi({ tasksOpen: true });
  };

  return (
    // The menu and recent tasks scroll together when they don't fit (Clean up open); the storage
    // card stays at the bottom.
    <div className="flex h-full flex-col">
      {header}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <nav className="flex shrink-0 flex-col gap-0.5 px-3 pb-2" aria-label={t('layout.nav.main')}>
        {NAV.map(({ to, labelKey, icon: Icon, end }) => [
          to === '/trash' && (
            <div key="tools" className="flex flex-col gap-0.5">
              <button type="button" aria-expanded={tools.open} onClick={tools.toggle} className={cn('flex h-12 items-center gap-3 !rounded-full px-4 text-[14px] font-medium hover:bg-hover hover:text-fg', tools.inside && !tools.open ? 'text-fg' : 'text-muted')}>
                <TOOLS.icon className="size-5 shrink-0" strokeWidth={1.8} />
                <span className="flex-1 truncate text-left">{t(TOOLS.labelKey)}</span>
                <ChevronRight className={cn('size-4 shrink-0 transition-transform', tools.open && 'rotate-90')} />
              </button>
              {tools.open &&
                TOOLS.items.map((d) => (
                  <NavLink key={d.to} {...link(d.to, onNavigate)} className={({ isActive }) => cn('flex h-11 items-center gap-3 !rounded-full pr-4 pl-10 text-[14px] font-medium', isActive ? 'bg-accent-soft text-fg' : 'text-muted hover:bg-hover hover:text-fg')}>
                    <d.icon className="size-5 shrink-0" strokeWidth={1.8} />
                    <span className="flex-1 truncate">{t(d.labelKey)}</span>
                  </NavLink>
                ))}
            </div>
          ),
          <NavLink
            key={to}
            end={end}
            {...link(to, onNavigate)}
            className={({ isActive }) =>
              cn('flex h-12 items-center gap-3 !rounded-full px-4 text-[14px] font-medium', isActive ? 'bg-accent-soft text-fg' : 'text-muted hover:bg-hover hover:text-fg')
            }
          >
            {({ isActive }) => (
              <>
                <Icon className="size-5 shrink-0" strokeWidth={isActive ? 2.2 : 1.8} />
                <span className="flex-1 truncate">{t(labelKey)}</span>
                {to === '/trash' && trash > 0 && <span className="text-[12px] text-muted tabular-nums">{trash}</span>}
              </>
            )}
          </NavLink>,
        ])}
      </nav>

      <div className="flex-1 px-3 py-2">
        <div className="flex items-center justify-between px-4 pt-2 pb-1">
          <span className="text-[13px] font-medium text-muted">{t('layout.sidebar.recentTasks')}</span>
          <button type="button" onClick={openTasks} className="!rounded-full px-2 py-1 text-[12.5px] font-medium text-accent hover:bg-hover">
            {t('layout.sidebar.viewAll')}
          </button>
        </div>
        {!recentTasks.length && <p className="px-4 py-2 text-[12.5px] text-faint">{t('layout.sidebar.noRecentTasks')}</p>}
        {recentTasks.map((x) => (
          <button key={x.id} type="button" onClick={openTasks} className="flex w-full items-center gap-3 !rounded-2xl px-4 py-2 text-left text-muted hover:bg-hover hover:text-fg">
            <TaskKindIcon t={x} className="size-5" />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="flex justify-between gap-2">
                <p className="truncate text-[13px] text-fg">{x.name}</p>
                <span className="shrink-0 text-[11.5px]"><TaskStatus t={x} /></span>
              </div>
              {isActive(x) ? (
                <Progress value={taskPercent(x)} className="mt-1.5" tone={x.status === 'paused' ? 'warning' : 'accent'} />
              ) : (
                <p className="truncate text-[11.5px] text-faint tabular-nums">{x.kind === 'scan' || x.kind === 'task' || x.fileCount ? taskDetail(x) : formatBytes(x.total)}</p>
              )}
            </div>
          </button>
        ))}
      </div>
      </div>

      <div className="shrink-0 p-3">
        <NavLink to="/volumes" onClick={onNavigate} className="block !rounded-[20px] bg-container-high p-4 hover:brightness-[0.98] dark:hover:brightness-110">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="flex items-center gap-2 text-[13px] font-medium">
              <HardDrive className="size-4 text-accent" /> {t('layout.sidebar.storage')}
            </span>
            <span className="text-[13px] font-medium tabular-nums">{pct.toFixed(0)}%</span>
          </div>
          <Progress value={pct} tone={pct > 90 ? 'danger' : pct > 75 ? 'warning' : 'accent'} />
          <div className="mt-2.5 flex justify-between text-[12px] tabular-nums">
            <span className="text-muted">{t('layout.sidebar.used', { size: storage ? formatBytes(storage.usedBytes) : '—' })}</span>
            <span className="text-faint">{t('layout.sidebar.free', { size: storage ? formatBytes(storage.freeBytes) : '—' })}</span>
          </div>
        </NavLink>
      </div>
    </div>
  );
}

/** 80 px navigation rail: icon in a pill indicator with the label underneath. */
function Rail({ onMenu, menuLabel }: { onMenu: () => void; menuLabel: string }) {
  const { t } = useT();
  const link = useDestLink();
  const trash = useTrashCount();
  const { storage, pct } = useStoragePct();
  const active = useUi((s) => s.transfers.filter(isActive).length);
  const tools = useToolsGroup();
  const setUi = useUi((s) => s.set);

  return (
    <div className="flex h-full w-20 flex-col items-center gap-1 overflow-y-auto py-2">
      <IconButton label={menuLabel} onClick={onMenu} className="mb-2">
        <MenuIcon className="size-5" />
      </IconButton>
      <nav className="flex flex-col items-center gap-1" aria-label={t('layout.nav.main')}>
        {[...NAV.slice(0, -1), { to: TOOLS.items[0].to, labelKey: TOOLS.labelKey, icon: TOOLS.icon, end: false }, NAV[NAV.length - 1]].map(({ to, labelKey, icon: Icon, end }) => (
          <NavLink key={labelKey} end={end} {...link(to)} title={t(labelKey)} className="group flex w-16 flex-col items-center gap-1 py-1 text-[11.5px] font-medium">
            {({ isActive: linkActive }) => {
              const isActive = linkActive || (labelKey === TOOLS.labelKey && tools.inside);
              return (
              <>
                <span className={cn('relative flex h-8 w-14 items-center justify-center !rounded-full', isActive ? 'bg-accent-soft text-fg' : 'text-muted group-hover:bg-hover group-hover:text-fg')}>
                  <Icon className="size-5" strokeWidth={isActive ? 2.2 : 1.8} />
                  {to === '/trash' && trash > 0 && <span className="absolute top-0.5 right-2.5 size-2 rounded-full bg-danger" />}
                </span>
                <span className={cn('w-full truncate text-center leading-4', isActive ? 'text-fg' : 'text-muted')}>{t(labelKey)}</span>
              </>
              );
            }}
          </NavLink>
        ))}
      </nav>
      <div className="mt-auto flex flex-col items-center gap-3 pb-2">
        <button type="button" onClick={() => setUi({ tasksOpen: true })} title={active ? t('layout.sidebar.tasksActive', { count: active }) : t('layout.sidebar.tasks')} aria-label={t('layout.sidebar.tasks')} className="relative flex size-10 items-center justify-center !rounded-full text-muted hover:bg-hover hover:text-fg">
          <ListTodo className="size-5" />
          {active > 0 && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent" />}
        </button>
        <NavLink to="/volumes" title={storage ? t('layout.sidebar.storageUsedOf', { used: formatBytes(storage.usedBytes), total: formatBytes(storage.totalBytes) }) : t('layout.sidebar.storage')} aria-label={t('layout.sidebar.storage')} className="flex flex-col items-center gap-1.5 !rounded-full px-2 py-2 hover:bg-hover">
          <HardDrive className="size-4 text-muted" />
          <div className="h-12 w-1.5 overflow-hidden rounded-full bg-accent-soft">
            <div className="w-full rounded-full bg-accent" style={{ height: `${pct}%`, marginTop: `${100 - pct}%` }} />
          </div>
        </NavLink>
      </div>
    </div>
  );
}

export function Sidebar() {
  const { t } = useT();
  const appName = useAppName();
  const { sidebarCollapsed, mobileNavOpen, set } = useUi();
  const toggleLabel = sidebarCollapsed ? t('layout.topbar.expandSidebar') : t('layout.topbar.collapseSidebar');
  const close = () => set({ mobileNavOpen: false });

  return (
    <>
      {/* Desktop: drawer or rail */}
      <aside className="hidden shrink-0 bg-bg lg:block">
        {sidebarCollapsed ? (
          <Rail onMenu={() => set({ sidebarCollapsed: false })} menuLabel={toggleLabel} />
        ) : (
          <div className="h-full w-[280px]">
            <DrawerBody
              header={
                <div className="flex h-14 items-center px-4">
                  <IconButton label={toggleLabel} onClick={() => set({ sidebarCollapsed: true })}>
                    <MenuIcon className="size-5" />
                  </IconButton>
                </div>
              }
            />
          </div>
        )}
      </aside>

      {/* Tablet: rail; its menu button opens the modal drawer */}
      <aside className="hidden shrink-0 bg-bg sm:block lg:hidden">
        <Rail onMenu={() => set({ mobileNavOpen: true })} menuLabel={t('layout.topbar.openNavigation')} />
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-[60] lg:hidden" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-black/40 animate-fade" onClick={close} />
          <aside className="absolute inset-y-0 left-0 flex w-[300px] max-w-[86vw] flex-col !rounded-r-[28px] bg-surface shadow-2xl animate-slide-up">
            <DrawerBody
              onNavigate={close}
              header={
                <div className="flex h-16 items-center justify-between px-5">
                  <Logo name={appName} />
                  <IconButton label={t('layout.sidebar.closeNavigation')} onClick={close}>
                    <X className="size-5" />
                  </IconButton>
                </div>
              }
            />
          </aside>
        </div>
      )}
    </>
  );
}

/** Mobile bottom navigation bar (<640 px). */
export function BottomNav() {
  const { t } = useT();
  const link = useDestLink();
  const set = useUi((s) => s.set);
  return (
    <nav className="m-bottom-safe flex shrink-0 items-stretch justify-around bg-container-high sm:hidden" aria-label={t('layout.nav.main')}>
      {NAV.filter((d) => BOTTOM.includes(d.to)).map(({ to, labelKey, icon: Icon, end }) => (
        <NavLink key={to} end={end} {...link(to)} className="group flex min-w-0 flex-1 flex-col items-center gap-1 pt-3 pb-3 text-[12px] font-medium">
          {({ isActive }) => (
            <>
              <span className={cn('flex h-8 w-16 items-center justify-center !rounded-full', isActive ? 'bg-accent-soft text-fg' : 'text-muted')}>
                <Icon className="size-5" strokeWidth={isActive ? 2.2 : 1.8} />
              </span>
              <span className={cn('max-w-full truncate px-1', isActive ? 'text-fg' : 'text-muted')}>{t(labelKey)}</span>
            </>
          )}
        </NavLink>
      ))}
      <button type="button" onClick={() => set({ mobileNavOpen: true })} className="flex min-w-0 flex-1 flex-col items-center gap-1 pt-3 pb-3 text-[12px] font-medium text-muted">
        <span className="flex h-8 w-16 items-center justify-center !rounded-full">
          <MoreHorizontal className="size-5" />
        </span>
        <span className="max-w-full truncate px-1">{t('layout.nav.more')}</span>
      </button>
    </nav>
  );
}
