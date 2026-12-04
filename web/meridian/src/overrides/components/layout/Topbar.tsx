/**
 * Meridian top app bar (overrides web/indigo/src/components/layout/Topbar.tsx; same exports).
 *
 * Material layout: a 64 px app bar on the page background. On the left the app name and a server
 * chip; on the right the action icons and the account avatar. On desktop the navigation toggle
 * lives in the navigation rail; on tablet and mobile a menu button opens the navigation drawer.
 * Every action of the Indigo top bar is kept: status, addresses (copy), devices, tasks, Drop Zone,
 * theme, language, settings, profile, shortcuts and sign-out.
 */
import { useNavigate } from 'react-router-dom';
import { ChevronDown, Copy, Keyboard, LogOut, Menu as MenuIcon, MonitorSmartphone, Moon, Monitor, Languages, PanelRight, Settings, ShieldCheck, Sun, Eye, ListTodo, Network, UserRound, QrCode } from 'lucide-react';
import { Badge, IconButton } from '@indigo/components/common/ui';
import { DropdownMenu } from '@indigo/components/common/Menu';
import { StatusDot } from '@indigo/components/common/DeviceIcon';
import { useServerInfo, useDevices, useServerOnline, addressLabel, useAppName } from '@indigo/hooks/useAppData';
import { useSettings, resolvedTheme } from '@indigo/stores/settingsStore';
import { useUi } from '@indigo/stores/uiStore';
import { useBrowser } from '@indigo/stores/browserStore';
import { dialogs } from '@indigo/stores/dialogStore';
import { toast } from '@indigo/stores/toastStore';
import { copyText, cn } from '@indigo/utils/format';
import { USE_MOCK_API } from '@indigo/services';
import { useAuth, currentAccessLevel, useCan } from '@indigo/stores/authStore';
import { errorMessage } from '@indigo/services/errors';
import { useT, t as tr } from '@indigo/i18n';
import type { MenuItem } from '@indigo/components/common/Menu';
import { QrButton, QrDialog } from '@indigo/components/common/QrCode';
import { useState } from 'react';

export function Logo({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex size-9 items-center justify-center rounded-[12px] bg-accent text-accent-fg">
        <svg viewBox="0 0 32 32" className="size-5" fill="none" aria-hidden>
          <path d="M9 7v17h14" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="21.5" cy="10.5" r="3.2" fill="currentColor" />
        </svg>
      </div>
      <span className="text-[18px] leading-6 font-normal tracking-normal">{name}</span>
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
  const set = useUi((s) => s.set);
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
  const activeTasks = transfers.filter((x) => x.status === 'running' || x.status === 'paused').length;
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
  const addressHeader = <p className="px-3 pt-1.5 pb-2 text-[12px] font-medium text-muted">{t('layout.topbar.addressesHeader')}</p>;
  const statusText = isOnline ? t('layout.topbar.online') : t('layout.topbar.offline');

  return (
    <header className="flex h-16 shrink-0 items-center gap-1 bg-bg px-2 sm:gap-2 md:px-4">
      <IconButton label={t('layout.topbar.openNavigation')} className="sm:hidden" onClick={() => set({ mobileNavOpen: true })}>
        <MenuIcon className="size-5" />
      </IconButton>
      <button type="button" onClick={() => navigate('/')} className="!rounded-full py-1 pr-3 pl-1 hover:bg-hover" aria-label={t('layout.topbar.goToOverview')}>
        <span className="max-[420px]:[&_span]:hidden"><Logo name={appName} /></span>
      </button>
      {USE_MOCK_API && (
        <Badge tone="warning" className="max-sm:hidden">
          {t('layout.topbar.mockMode')}
        </Badge>
      )}

      {/* Server chip: status, host name and the primary address (menu lists every address). */}
      <div className="ml-1 flex min-w-0 items-center">
        <span className="flex xl:hidden" role="status" aria-label={isOnline ? t('layout.topbar.serverOnline') : t('layout.topbar.serverOffline')} title={isOnline ? t('layout.topbar.serverOnline') : t('layout.topbar.serverOffline')}>
          <span className={cn('size-2.5 rounded-full ring-4', isOnline ? 'bg-success ring-success/20' : 'bg-danger ring-danger/20')} />
        </span>
        {server && primary ? (
          <div className="ml-2 hidden h-9 min-w-0 items-center overflow-hidden rounded-full bg-surface-2 pl-3 sm:flex xl:ml-0" title={t('layout.topbar.serverStatusOn', { status: statusText, host: server.hostName })}>
            <span className="hidden items-center gap-2 xl:flex">
              <StatusDot status={isOnline ? 'online' : 'offline'} pulse />
              <span className={cn('text-[13px] font-medium', isOnline ? 'text-success' : 'text-danger')}>{statusText}</span>
              <span className="max-w-[10rem] truncate text-[13px] text-muted">· {server.hostName}</span>
              <span className="mx-1 h-4 w-px bg-line-strong" />
            </span>
            <DropdownMenu
              minWidth={300}
              header={addressHeader}
              items={addressItems}
              trigger={({ onClick, open }) => (
                <button type="button" onClick={onClick} className={cn('flex h-9 items-center gap-1.5 px-1.5 font-mono text-[12.5px] text-muted hover:text-fg', open && 'text-fg')} aria-label={t('layout.topbar.showAllAddresses')}>
                  {primary.url.replace(/^https?:\/\//, '')}
                  <span className="font-sans text-[11.5px] text-faint">+{server.addresses.length - 1}</span>
                  <ChevronDown className="size-3.5" />
                </button>
              )}
            />
            <button type="button" onClick={() => copyUrl(primary.url)} title={t('layout.topbar.copyAddress', { url: primary.url })} aria-label={t('layout.topbar.copyServerUrl')} className="mr-0.5 flex size-8 items-center justify-center !rounded-full text-muted hover:bg-hover hover:text-fg">
              <Copy className="size-4" />
            </button>
            <QrButton url={primary.url} className="mr-0.5 size-8" />
          </div>
        ) : (
          <span className="hidden text-[13px] text-muted xl:inline">{server?.hostName ?? '—'}</span>
        )}
      </div>

      <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
        {server && (
          <div className="sm:hidden">
            <DropdownMenu
              align="right"
              minWidth={270}
              header={addressHeader}
              items={addressItems}
              trigger={({ onClick, open }) => (
                <IconButton label={t('layout.topbar.serverAddresses')} active={open} onClick={onClick}>
                  <Network className="size-5" />
                </IconButton>
              )}
            />
          </div>
        )}
        <button
          type="button"
          onClick={() => navigate('/devices')}
          title={t('layout.topbar.connectedDevices', { count: online })}
          className="flex h-10 items-center gap-2 !rounded-full px-3 text-muted hover:bg-hover hover:text-fg max-sm:px-2.5"
        >
          <MonitorSmartphone className="size-5" />
          <span className="text-[13px] font-medium tabular-nums max-sm:hidden">{online}</span>
          <span className="hidden text-[13px] xl:inline">{t('layout.topbar.connected')}</span>
        </button>
        <IconButton label={activeTasks ? t('layout.topbar.tasksActive', { count: activeTasks }) : t('layout.topbar.tasks')} onClick={() => set({ tasksOpen: true })} className="relative">
          <ListTodo className="size-5" />
          {activeTasks > 0 && <span className="absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-medium text-white tabular-nums dark:text-[#690005]">{activeTasks}</span>}
        </IconButton>
        <IconButton label={dzOpen ? t('layout.topbar.hideDropZone') : t('layout.topbar.showDropZone')} active={dzOpen} onClick={() => toggleDz()}>
          <PanelRight className="size-5" />
        </IconButton>
        <div className="max-sm:hidden">
          <DropdownMenu
            align="right"
            minWidth={200}
            header={<p className="px-3 pt-1.5 pb-2 text-[12px] font-medium text-muted">{t('common.theme.label')}</p>}
            items={themeItems}
            trigger={({ onClick, open }) => (
              <IconButton label={t('layout.topbar.themeCurrent', { theme: themeName(themeChoice) })} active={open} onClick={onClick}>
                <span className="[&>svg]:size-5">{themeIcon(themeChoice)}</span>
              </IconButton>
            )}
          />
        </div>
        <IconButton label={t('layout.topbar.settings')} onClick={() => navigate('/settings')} className="max-sm:hidden">
          <Settings className="size-5" />
        </IconButton>
        <DropdownMenu
          align="right"
          minWidth={260}
          header={
            <div className="mb-1 flex items-start gap-3 px-3 pt-2 pb-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-tertiary-soft text-[14px] font-medium text-tertiary">{user?.initials || '··'}</span>
              <div className="min-w-0">
                <p className="truncate text-[14px] font-medium">{user?.displayName ?? t('layout.topbar.user')}</p>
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
            <button type="button" onClick={onClick} aria-label={t('layout.topbar.accountMenu')} className="ml-1 flex size-10 items-center justify-center !rounded-full bg-tertiary-soft text-[14px] font-medium text-tertiary ring-2 ring-transparent hover:ring-tertiary/40">
              {user?.initials || '··'}
            </button>
          )}
        />
      </div>
      {qrUrl && <QrDialog url={qrUrl} onClose={() => setQrUrl(null)} />}
    </header>
  );
}
