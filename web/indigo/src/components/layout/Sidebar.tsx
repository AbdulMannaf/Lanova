import { NavLink, useLocation } from 'react-router-dom';
import { Activity, ChevronRight, Clock, Files, FolderClock, Gauge, HardDrive, ListTodo, Share2, Star, Trash, X } from 'lucide-react';
import { useStorageInfo } from '../../hooks/useAppData';
import { useUi } from '../../stores/uiStore';
import { useBrowser } from '../../stores/browserStore';
import { filesPath } from '../../utils/navigation';
import { TaskKindIcon, TaskStatus, isActive, taskDetail, taskPercent } from './TaskListPanel';
import { IconButton, Progress } from '../common/ui';
import { Logo } from './Topbar';
import { formatBytes } from '../../utils/files';
import { cn } from '../../utils/format';
import { useServiceQuery } from '../../hooks/useServiceQuery';
import { fileService } from '../../services';
import { useT } from '../../i18n';
import { TOOLS, useToolsGroup } from './navGroups';

const NAV = [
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

function SidebarBody({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const { t } = useT();
  const storage = useStorageInfo().data;
  const transfers = useUi((s) => s.transfers);
  const setUi = useUi((s) => s.set);
  const recentTasks = transfers.slice(0, 4);
  const active = transfers.filter(isActive).length;
  const openTasks = () => {
    onNavigate?.();
    setUi({ tasksOpen: true });
  };
  const trash = useServiceQuery(() => fileService.getTrashFiles(), [], ['files']).data;
  const location = useLocation();
  const lastFolder = useBrowser((s) => s.main.currentFolderId);
  const pct = storage ? (storage.usedBytes / storage.totalBytes) * 100 : 0;
  const tools = useToolsGroup();
  const linkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors',
      collapsed && 'justify-center px-0',
      isActive ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover hover:text-fg',
    );
  const toolLinks = (indent: boolean) =>
    TOOLS.items.map(({ to, labelKey, icon: Icon }) => (
      <NavLink key={to} to={to} title={collapsed ? t(labelKey) : undefined} onClick={() => onNavigate?.()} className={(s) => cn(linkClass(s), indent && 'pl-7')}>
        <Icon className="size-4 shrink-0" strokeWidth={1.9} />
        {!collapsed && <span className="flex-1 truncate">{t(labelKey)}</span>}
      </NavLink>
    ));

  return (
    // The menu and recent tasks scroll together when they don't fit (Clean up open); the storage
    // card stays at the bottom.
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <nav className="flex shrink-0 flex-col gap-0.5 p-2" aria-label={t('layout.nav.main')}>
        {NAV.map(({ to, labelKey, icon: Icon, end }) => {
          const label = t(labelKey);
          const item = (
          <NavLink
            key={to}
            to={to === '/files' && location.pathname !== '/files' ? filesPath(lastFolder) : to}
            end={end}
            title={collapsed ? label : undefined}
            onClick={(e) => {
              // On Files, "All files" goes to Home; from elsewhere it returns to the last folder.
              if (to === '/files' && location.pathname === '/files') {
                e.preventDefault();
                useBrowser.getState().navigate('main', null);
              }
              onNavigate?.();
            }}
            className={({ isActive }) =>
              cn(
                'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors',
                collapsed && 'justify-center px-0',
                isActive ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover hover:text-fg',
              )
            }
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.9} />
            {!collapsed && <span className="flex-1 truncate">{label}</span>}
            {!collapsed && to === '/trash' && !!trash?.length && <span className="text-[11px] text-faint tabular-nums">{trash.length}</span>}
          </NavLink>
          );
          if (to !== '/trash') return item;
          // Tools group before Trash; a collapsed sidebar shows the tools as plain icons.
          return [
            collapsed ? (
              toolLinks(false)
            ) : (
              <div key="tools" className="flex flex-col gap-0.5">
                <button type="button" aria-expanded={tools.open} onClick={tools.toggle} className={cn('flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors hover:bg-hover hover:text-fg', tools.inside && !tools.open ? 'text-accent' : 'text-muted')}>
                  <TOOLS.icon className="size-4 shrink-0" strokeWidth={1.9} />
                  <span className="flex-1 truncate text-left">{t(TOOLS.labelKey)}</span>
                  <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', tools.open && 'rotate-90')} />
                </button>
                {tools.open && toolLinks(true)}
              </div>
            ),
            item,
          ];
        })}
      </nav>

      <div className="mx-3 h-px bg-line" />

      <div className="flex-1 p-2">
        {!collapsed && (
          <div className="flex items-center justify-between px-2.5 pt-1 pb-1.5">
            <span className="text-[11px] font-semibold tracking-wider text-faint uppercase">{t('layout.sidebar.recentTasks')}</span>
            <button type="button" onClick={openTasks} className="text-[11.5px] text-muted hover:text-accent">
              {t('layout.sidebar.viewAll')}
            </button>
          </div>
        )}
        <div className="flex flex-col gap-0.5">
          {collapsed && (
            <button type="button" onClick={openTasks} title={active ? t('layout.sidebar.tasksActive', { count: active }) : t('layout.sidebar.tasks')} className="relative flex h-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg">
              <ListTodo className="size-4" />
              {active > 0 && <span className="absolute top-1 right-2.5 size-1.5 rounded-full bg-accent" />}
            </button>
          )}
          {!collapsed && !recentTasks.length && <p className="px-2.5 py-1.5 text-[12px] text-faint">{t('layout.sidebar.noRecentTasks')}</p>}
          {!collapsed &&
            recentTasks.map((t) => (
              <button key={t.id} type="button" onClick={openTasks} className="flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-muted transition-colors hover:bg-hover hover:text-fg">
                <TaskKindIcon t={t} className="size-4" />
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="flex justify-between gap-2">
                    <p className="truncate text-[12.5px] text-fg">{t.name}</p>
                    <span className="shrink-0 text-[11px]"><TaskStatus t={t} /></span>
                  </div>
                  {isActive(t) ? (
                    <Progress value={taskPercent(t)} className="mt-1 h-1" tone={t.status === 'paused' ? 'warning' : 'accent'} />
                  ) : (
                    <p className="truncate text-[11px] text-faint tabular-nums">{t.kind === 'scan' || t.kind === 'task' || t.fileCount ? taskDetail(t) : formatBytes(t.total)}</p>
                  )}
                </div>
              </button>
            ))}
        </div>
      </div>
      </div>

      <div className="shrink-0 border-t border-line p-3">
        {collapsed ? (
          <div title={storage ? t('layout.sidebar.storageUsedOf', { used: formatBytes(storage.usedBytes), total: formatBytes(storage.totalBytes) }) : ''} className="flex flex-col items-center gap-1.5">
            <HardDrive className="size-4 text-muted" />
            <div className="h-12 w-1.5 overflow-hidden rounded-full bg-surface-2">
              <div className="w-full rounded-full bg-accent" style={{ height: `${pct}%`, marginTop: `${100 - pct}%` }} />
            </div>
          </div>
        ) : (
          <NavLink to="/volumes" onClick={onNavigate} className="block rounded-md p-1 hover:bg-hover">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[12px] font-medium">
                <HardDrive className="size-3.5 text-muted" /> {t('layout.sidebar.storage')}
              </span>
              <span className="text-[11.5px] text-muted tabular-nums">{pct.toFixed(0)}%</span>
            </div>
            <Progress value={pct} tone={pct > 90 ? 'danger' : pct > 75 ? 'warning' : 'accent'} />
            <div className="mt-2 flex justify-between text-[11.5px] tabular-nums">
              <span className="text-muted">{t('layout.sidebar.used', { size: storage ? formatBytes(storage.usedBytes) : '—' })}</span>
              <span className="text-faint">{t('layout.sidebar.free', { size: storage ? formatBytes(storage.freeBytes) : '—' })}</span>
            </div>
          </NavLink>
        )}
      </div>
    </div>
  );
}

export function Sidebar() {
  const { t } = useT();
  const { sidebarCollapsed, mobileNavOpen, set } = useUi();
  return (
    <>
      <aside className={cn('hidden shrink-0 border-r border-line bg-surface transition-[width] duration-200 lg:block', sidebarCollapsed ? 'w-[60px]' : 'w-[236px]')}>
        <SidebarBody collapsed={sidebarCollapsed} />
      </aside>
      {mobileNavOpen && (
        <div className="fixed inset-0 z-[60] lg:hidden" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-black/50 animate-fade" onClick={() => set({ mobileNavOpen: false })} />
          <aside className="absolute inset-y-0 left-0 flex w-[272px] flex-col border-r border-line bg-surface shadow-2xl animate-slide-up">
            <div className="flex h-12 items-center justify-between border-b border-line px-3">
              <Logo name="Lanova" />
              <IconButton label={t('layout.sidebar.closeNavigation')} onClick={() => set({ mobileNavOpen: false })}>
                <X className="size-4" />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1">
              <SidebarBody collapsed={false} onNavigate={() => set({ mobileNavOpen: false })} />
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
