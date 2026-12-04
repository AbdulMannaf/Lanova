import { useNavigate } from 'react-router-dom';
import { ChevronDown, Copy, Keyboard, LogOut, Menu as MenuIcon, MonitorSmartphone, Moon, Monitor, Languages, PanelLeftClose, PanelLeftOpen, PanelRight, Server, Settings, ShieldCheck, Sun, Eye, ListTodo, Network, UserRound, QrCode } from 'lucide-react';
import { Badge, IconButton } from '../common/ui';
import { DropdownMenu } from '../common/Menu';
import { StatusDot } from '../common/DeviceIcon';
import { useServerInfo, useDevices, useServerOnline, addressLabel, useAppName } from '../../hooks/useAppData';
import { useSettings, resolvedTheme } from '../../stores/settingsStore';
import { useUi } from '../../stores/uiStore';
import { useBrowser } from '../../stores/browserStore';
import { dialogs } from '../../stores/dialogStore';
import { toast } from '../../stores/toastStore';
import { copyText, cn } from '../../utils/format';
import { USE_MOCK_API } from '../../services';
import { useAuth, currentAccessLevel, useCan } from '../../stores/authStore';
import { errorMessage } from '../../services/errors';
import { useT, t as tr } from '../../i18n';
import type { MenuItem } from '../common/Menu';
import { QrButton, QrDialog } from '../common/QrCode';
import { useState } from 'react';

export function Logo({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="flex size-7 items-center justify-center rounded-lg bg-accent text-white shadow-sm shadow-accent/30">
        <svg viewBox="0 0 32 32" className="size-4" fill="none" aria-hidden>
          <path d="M9 7v17h14" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="21.5" cy="10.5" r="3.2" fill="currentColor" />
        </svg>
      </div>
      <span className="text-[15px] font-semibold tracking-tight">{name}</span>
    </div>
  );
}

async function copyUrl(url: string) {
  const ok = await copyText(url);
  ok ? toast.success(tr('common.actions.copied'), url) : toast.error(tr('layout.topbar.copyFailed'), tr('layout.topbar.clipboardBlocked'));
}

export function Topbar() {
  const { t, lang, i18n } = useT();
  const navigate = useNavigate();
  const server = useServerInfo().data;
  const devices = useDevices().data ?? [];
  const settings = useSettings((s) => s.settings);
  const update = useSettings((s) => s.update);
  const { sidebarCollapsed, set } = useUi();
  const dzOpen = useBrowser((s) => s.dropzone.isOpen);
  const toggleDz = useBrowser((s) => s.toggleDropZone);
  const online = devices.filter((d) => d.status === 'online' || d.status === 'idle').length;
  const theme = resolvedTheme(settings);
  const themeChoice = settings.theme;
  const themeIcon = (c: string) => (c === 'system' ? <Monitor /> : c === 'dark' ? <Moon /> : <Sun />);
  const themeName = (c: string) => t(`common.theme.${c}`);
  const themeItems: MenuItem[] = (['light', 'dark', 'system'] as const).map((c) => ({ key: c, label: themeName(c), icon: themeIcon(c), checked: themeChoice === c, hint: c === 'system' ? t(`common.theme.${theme}`) : undefined, onSelect: () => update({ theme: c }) }));
  const languageItems: MenuItem[] = i18n.languages().map((l) => ({ key: l.code, label: l.nativeName, hint: l.nativeName !== l.name ? l.name : undefined, checked: l.code === lang, onSelect: () => update({ language: l.code }) }));
  const currentLanguage = i18n.languages().find((l) => l.code === lang)?.nativeName ?? lang;
  const primary = server?.addresses.find((a) => a.kind === 'ipv4') ?? server?.addresses[0];
  const user = useAuth((s) => s.user);
  const logout = useAuth((s) => s.logout);
  useCan(); // re-render when the user or the simulated access level changes
  const accessLevel = currentAccessLevel();
  const roleNames = (user?.roles ?? []).map((r) => r.name).join(', ');
  const signOut = async () => {
    try {
      await logout();
    } catch (e) {
      toast.error(tr('layout.topbar.signOutFailed'), errorMessage(e));
    }
  };
  const transfers = useUi((s) => s.transfers);
  const activeTasks = transfers.filter((t) => t.status === 'running' || t.status === 'paused').length;
  const isOnline = useServerOnline();
  const appName = useAppName();
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  // Each address: copy it or show its QR code (scan from a phone on the same network).
  const addressItems: MenuItem[] = (server?.addresses ?? []).map((a) => ({
    key: a.url,
    label: a.url,
    hint: addressLabel(a, server),
    icon: <Network />,
    onSelect: () => copyUrl(a.url),
    actions: [
      { key: 'copy', label: t('layout.topbar.copyAddress', { url: a.url }), icon: <Copy />, onSelect: () => copyUrl(a.url) },
      { key: 'qr', label: t('ui.qr.show', { url: a.url }), icon: <QrCode />, onSelect: () => setQrUrl(a.url) },
    ],
  }));
  const addressHeader = <p className="px-2 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{t('layout.topbar.addressesHeader')}</p>;

  return (
    <header className="flex h-12 shrink-0 items-center gap-1.5 border-b sm:gap-2 border-line bg-surface px-2 md:px-3">
      <IconButton label={t('layout.topbar.openNavigation')} className="lg:hidden" onClick={() => set({ mobileNavOpen: true })}>
        <MenuIcon className="size-4" />
      </IconButton>
      <IconButton label={sidebarCollapsed ? t('layout.topbar.expandSidebar') : t('layout.topbar.collapseSidebar')} className="max-lg:hidden" onClick={() => set({ sidebarCollapsed: !sidebarCollapsed })}>
        {sidebarCollapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
      </IconButton>
      <button type="button" onClick={() => navigate('/')} className="rounded-md px-1 py-0.5 hover:bg-hover" aria-label={t('layout.topbar.goToOverview')}>
        <span className="max-[420px]:[&_span]:hidden"><Logo name={appName} /></span>
      </button>
      {USE_MOCK_API && (
        <Badge tone="warning" className="max-sm:hidden" >
          {t('layout.topbar.mockMode')}
        </Badge>
      )}

      <div className="mx-2 hidden h-5 w-px bg-line md:block" />

      {/* Mobile: status as a coloured dot only */}
      <span
        className="ml-1 flex md:hidden"
        role="status"
        aria-label={isOnline ? t('layout.topbar.serverOnline') : t('layout.topbar.serverOffline')}
        title={isOnline ? t('layout.topbar.serverOnline') : t('layout.topbar.serverOffline')}
      >
        <span className={cn('size-2.5 rounded-full ring-2', isOnline ? 'bg-success ring-success/25' : 'bg-danger ring-danger/25')} />
      </span>

      {/* Server status + host */}
      <div className="hidden min-w-0 items-center gap-2 md:flex" title={t('layout.topbar.serverStatusOn', { status: server ? (isOnline ? t('layout.topbar.online') : t('layout.topbar.offline')) : '…', host: server?.hostName ?? '…' })}>
        <StatusDot status={isOnline ? 'online' : 'offline'} pulse />
        <span className={cn('text-[12.5px] font-medium', isOnline ? 'text-success' : 'text-danger')}>{isOnline ? t('layout.topbar.online') : t('layout.topbar.offline')}</span>
        <Server className="ml-1 size-3.5 text-faint" />
        <span className="truncate text-[12.5px] text-muted">{server?.hostName ?? '—'}</span>
      </div>

      {/* Addresses */}
      {server && primary && (
        <div className="ml-1 hidden items-center rounded-md border border-line bg-surface-2 sm:flex">
          <DropdownMenu
            minWidth={290}
            header={<p className="px-2 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{t('layout.topbar.addressesHeader')}</p>}
            items={addressItems}
            trigger={({ onClick, open }) => (
              <button type="button" onClick={onClick} className={cn('flex h-7 items-center gap-1.5 rounded-l-md pr-1.5 pl-2.5 font-mono text-[12px] text-muted hover:text-fg', open && 'text-fg')} aria-label={t('layout.topbar.showAllAddresses')}>
                {primary.url.replace(/^https?:\/\//, '')}
                <span className="font-sans text-[11px] text-faint">+{server.addresses.length - 1}</span>
                <ChevronDown className="size-3" />
              </button>
            )}
          />
          <button type="button" onClick={() => copyUrl(primary.url)} title={t('layout.topbar.copyAddress', { url: primary.url })} aria-label={t('layout.topbar.copyServerUrl')} className="flex h-7 items-center border-l border-line px-2 text-muted hover:text-fg">
            <Copy className="size-3.5" />
          </button>
          <QrButton url={primary.url} className="h-7 w-8 rounded-none rounded-r-md border-l border-line" />
        </div>
      )}

      <div className="ml-auto flex items-center gap-0.5">
        {/* Mobile: server addresses panel */}
        {server && (
          <div className="sm:hidden">
            <DropdownMenu
              align="right"
              minWidth={270}
              header={addressHeader}
              items={addressItems}
              trigger={({ onClick, open }) => (
                <IconButton label={t('layout.topbar.serverAddresses')} active={open} onClick={onClick}>
                  <Network className="size-4" />
                </IconButton>
              )}
            />
          </div>
        )}
        <button
          type="button"
          onClick={() => navigate('/devices')}
          title={t('layout.topbar.connectedDevices', { count: online })}
          className="flex h-8 items-center gap-1.5 rounded-md px-2 text-muted max-sm:px-1.5 transition-colors hover:bg-hover hover:text-fg"
        >
          <MonitorSmartphone className="size-4" />
          <span className="text-[12.5px] font-medium tabular-nums max-sm:hidden">{online}</span>
          <span className="hidden text-[12.5px] xl:inline">{t('layout.topbar.connected')}</span>
        </button>
        <IconButton label={activeTasks ? t('layout.topbar.tasksActive', { count: activeTasks }) : t('layout.topbar.tasks')} onClick={() => set({ tasksOpen: true })} className="relative">
          <ListTodo className="size-4" />
          {activeTasks > 0 && <span className="absolute top-1 right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-1 text-[9.5px] font-semibold text-accent-fg tabular-nums">{activeTasks}</span>}
        </IconButton>
        <IconButton label={dzOpen ? t('layout.topbar.hideDropZone') : t('layout.topbar.showDropZone')} active={dzOpen} onClick={() => toggleDz()}>
          <PanelRight className="size-4" />
        </IconButton>
        <div className="max-sm:hidden">
          <DropdownMenu
            align="right"
            minWidth={190}
            header={<p className="px-2 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{t('common.theme.label')}</p>}
            items={themeItems}
            trigger={({ onClick, open }) => (
              <IconButton label={t('layout.topbar.themeCurrent', { theme: themeName(themeChoice) })} active={open} onClick={onClick}>
                <span className="[&>svg]:size-4">{themeIcon(themeChoice)}</span>
              </IconButton>
            )}
          />
        </div>
        <IconButton label={t('layout.topbar.settings')} onClick={() => navigate('/settings')} className="max-sm:hidden">
          <Settings className="size-4" />
        </IconButton>
        <DropdownMenu
          align="right"
          minWidth={240}
          header={
            <div className="mb-1 border-b border-line px-2 pt-1.5 pb-2.5">
              <p className="text-[13px] font-medium">{user?.displayName ?? t('layout.topbar.user')}</p>
              {user && user.username !== user.displayName && <p className="text-[12px] text-faint">@{user.username}</p>}
              <p className="text-[12px] text-muted">
                {t('layout.topbar.roleOnDevice', { role: roleNames || (user?.isRoot ? t('layout.topbar.rootRole') : t('layout.topbar.noRole')), device: devices.find((d) => d.isCurrent)?.name ?? t('layout.topbar.thisDevice') })}
              </p>
              <div className="mt-2">
                {accessLevel === 'read-write' ? (
                  <Badge tone="success">
                    <ShieldCheck className="size-3" /> {t('layout.topbar.readWriteAccess')}
                  </Badge>
                ) : accessLevel === 'read-only' ? (
                  <Badge tone="warning">
                    <Eye className="size-3" /> {t('layout.topbar.readOnlyAccess')}
                  </Badge>
                ) : (
                  <Badge tone="danger">{t('common.access.none')}</Badge>
                )}
              </div>
            </div>
          }
          items={[
            { key: 'profile', label: t('layout.topbar.profile'), icon: <UserRound />, onSelect: () => navigate('/profile') },
            { key: 'settings', label: t('layout.topbar.settings'), icon: <Settings />, onSelect: () => navigate('/settings') },
            { key: 'theme', label: t('common.theme.label'), hint: themeName(themeChoice), icon: themeIcon(themeChoice), submenu: themeItems },
            { key: 'language', label: t('common.language.label'), hint: currentLanguage, icon: <Languages />, submenu: languageItems },
            { key: 'devices', label: t('layout.topbar.connectedDevicesMenu'), icon: <MonitorSmartphone />, onSelect: () => navigate('/devices') },
            { key: 'keys', label: t('layout.topbar.keyboardShortcuts'), icon: <Keyboard />, shortcut: '?', onSelect: () => dialogs.shortcuts() },
            { key: 's', separator: true },
            { key: 'out', label: t('layout.topbar.signOut'), icon: <LogOut />, onSelect: () => void signOut() },
          ]}
          trigger={({ onClick }) => (
            <button type="button" onClick={onClick} aria-label={t('layout.topbar.accountMenu')} className="ml-1 flex size-8 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-500 text-[11.5px] font-semibold text-white ring-2 ring-transparent transition hover:ring-accent/40">
              {user?.initials || '··'}
            </button>
          )}
        />
      </div>
      {qrUrl && <QrDialog url={qrUrl} onClose={() => setQrUrl(null)} />}
    </header>
  );
}
