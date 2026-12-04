import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Copy, Database, FlaskConical, Info, RotateCcw, Server, Settings as SettingsIcon, SlidersHorizontal } from 'lucide-react';
import { useSettings } from '../stores/settingsStore';
import { useServerInfo, useStorageInfo, useServerOnline, addressLabel } from '../hooks/useAppData';
import { Badge, Button, Card, IconButton, PageHeader, Progress, Select, Switch } from '../components/common/ui';
import { QrButton } from '../components/common/QrCode';
import { StatusDot } from '../components/common/DeviceIcon';
import { dialogs } from '../stores/dialogStore';
import { toast } from '../stores/toastStore';
import { USE_MOCK_API, resetMockData } from '../services';
import { formatBytes } from '../utils/files';
import { copyText, cn, formatDate } from '../utils/format';
import type { AppSettings, ServerInfo } from '../types';
import { browserWebTheme, effectiveWebTheme, loadedWebTheme, setBrowserWebTheme } from '../utils/webTheme';
import { useUi } from '../stores/uiStore';
import { t as tr, useT } from '../i18n';

// "simulation" (simulated access level) exists only in mock mode.
const SECTIONS = [
  { id: 'general', icon: SlidersHorizontal },
  { id: 'server', icon: Server },
  { id: 'storage', icon: Database },
  ...(USE_MOCK_API ? [{ id: 'simulation', icon: FlaskConical }] : []),
] as const;

/** Nearest ancestor that actually scrolls vertically; null means the window. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (/(auto|scroll|overlay)/.test(overflowY)) return p;
  }
  return null;
}

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-b border-line px-4 py-3.5 last:border-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <p className="text-[13px] font-medium">{label}</p>
        {hint && <p className="mt-0.5 text-[12px] text-muted">{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** Per-browser web interface theme (cookie read by the server); applies on reload, never mid-transfer. */
function WebThemeRow({ server }: { server?: ServerInfo }) {
  const { t, i18n } = useT();
  const [own, setOwn] = useState(browserWebTheme);
  const busy = useUi((s) => s.transfers.some((x) => x.kind !== 'scan' && (x.status === 'running' || x.status === 'paused')));
  const themes = server?.webThemes;
  if (!themes?.available.length) return null;
  const name = (id: string) => (i18n.exists(`settings.general.webThemes.${id}`) ? t(`settings.general.webThemes.${id}`) : id);
  const value = own && themes.available.includes(own) ? own : '';
  const pending = effectiveWebTheme(themes.available, themes.default, own) !== loadedWebTheme(themes.available, themes.default);
  const choose = (v: string) => {
    setBrowserWebTheme(v || null);
    setOwn(v || null);
  };
  return (
    <Row
      label={t('settings.general.webTheme')}
      hint={pending ? (busy ? t('settings.general.webThemeWaiting') : t('settings.general.webThemePending')) : t('settings.general.webThemeHint')}
    >
      <Select value={value} onChange={(e) => choose(e.target.value)} aria-label={t('settings.general.webTheme')}>
        <option value="">{t('settings.general.webThemeHostDefault', { name: name(themes.default) })}</option>
        {themes.available.map((id) => (
          <option key={id} value={id}>{name(id)}</option>
        ))}
      </Select>
      {pending && (
        <Button size="sm" variant="primary" disabled={busy} onClick={() => location.reload()}>
          {t('settings.general.webThemeReload')}
        </Button>
      )}
    </Row>
  );
}

function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-4">
      <h2 className="text-[15px] font-semibold">{title}</h2>
      {description && <p className="mt-0.5 mb-3 text-[12.5px] text-muted">{description}</p>}
      <Card>{children}</Card>
    </section>
  );
}

export default function SettingsPage() {
  const { t, i18n } = useT();
  const { settings: s, update, reset } = useSettings();
  const server = useServerInfo().data;
  const online = useServerOnline();
  const storage = useStorageInfo().data;
  const [active, setActive] = useState<string>('general');
  const rootRef = useRef<HTMLDivElement>(null);
  // While a clicked link scrolls smoothly, scrolling must not move the highlight (target section id).
  const pending = useRef<{ id: string; until: number; top: number; settled: boolean } | null>(null);

  // Scroll-spy: on scroll/resize (rAF-throttled) the active section is the last one whose top has
  // passed an activation line in the real scrolling element (the app's <main>). At the very bottom
  // the last section wins even when it is too short to reach the top.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scroller = scrollParent(root);
    const target: HTMLElement | Window = scroller ?? window;
    let frame = 0;
    let timer = 0;
    let settle = 0;
    const compute = () => {
      clearTimeout(settle);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = timer = 0;
      const els = SECTIONS.map(({ id }) => document.getElementById(id)).filter((e): e is HTMLElement => !!e);
      if (!els.length) return;
      const view = scroller ? scroller.getBoundingClientRect() : { top: 0, height: window.innerHeight };
      const scrollTop = scroller ? scroller.scrollTop : window.scrollY;
      const scrollHeight = scroller ? scroller.scrollHeight : document.documentElement.scrollHeight;
      const clientHeight = scroller ? scroller.clientHeight : window.innerHeight;
      const lock = pending.current;
      if (lock) {
        // A clicked link keeps the highlight while its smooth scroll runs and after it settles
        // (even where the section can't reach the top), until the user scrolls on.
        const now = Date.now();
        const moved = Math.abs(scrollTop - lock.top) >= 1;
        lock.top = scrollTop;
        if (lock.settled) {
          if (!moved) return setActive(lock.id);
          pending.current = null;
        } else {
          // Where scrollIntoView ends: the section's top (minus its scroll-margin), clamped to the scroll range.
          const el = document.getElementById(lock.id);
          const margin = el ? parseFloat(getComputedStyle(el).scrollMarginTop) || 0 : 0;
          const end = el ? Math.min(Math.max(0, scrollTop + el.getBoundingClientRect().top - view.top - margin), scrollHeight - clientHeight) : scrollTop;
          if (Math.abs(scrollTop - end) > 2 && now < lock.until) {
            settle = window.setTimeout(schedule, 160);
            return;
          }
          lock.settled = true;
          return setActive(lock.id);
        }
      }
      let id = els[0].id;
      if (scrollTop + clientHeight >= scrollHeight - 2) id = els[els.length - 1].id;
      else {
        // The activation line moves from near the top (scrolled to the top) to the bottom edge
        // (scrolled to the end), so on short pages every section still gets its turn.
        const max = Math.max(1, scrollHeight - clientHeight);
        const start = Math.min(120, view.height * 0.25);
        const line = view.top + start + (scrollTop / max) * (view.height - start);
        for (const el of els) if (el.getBoundingClientRect().top <= line) id = el.id;
      }
      setActive(id);
    };
    // rAF-throttled; the timeout covers pages where rAF is paused (background or embedded views).
    const schedule = () => {
      if (frame || timer) return;
      frame = requestAnimationFrame(compute);
      timer = window.setTimeout(compute, 100);
    };
    // The user takes over (wheel, touch, keys): stop waiting for the clicked section.
    const release = () => {
      pending.current = null;
    };
    schedule();
    target.addEventListener('scroll', schedule, { passive: true });
    target.addEventListener('wheel', release, { passive: true });
    target.addEventListener('touchstart', release, { passive: true });
    target.addEventListener('keydown', release);
    window.addEventListener('resize', schedule);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    ro?.observe(root);
    if (scroller) ro?.observe(scroller);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      clearTimeout(settle);
      target.removeEventListener('scroll', schedule);
      target.removeEventListener('wheel', release);
      target.removeEventListener('touchstart', release);
      target.removeEventListener('keydown', release);
      window.removeEventListener('resize', schedule);
      ro?.disconnect();
    };
  }, []);
  const goToSection = (id: string) => {
    setActive(id);
    pending.current = { id, until: Date.now() + 1500, top: rootRef.current ? (scrollParent(rootRef.current)?.scrollTop ?? window.scrollY) : 0, settled: false };
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => {
    update({ [k]: v } as Partial<AppSettings>);
  };

  return (
    <div ref={rootRef} className="pb-10">
      <PageHeader
        icon={<SettingsIcon className="size-4" />}
        title={t('settings.title')}
        description={t('settings.description')}
        actions={
          <Button
            icon={<RotateCcw className="size-3.5" />}
            onClick={async () => {
              if (await dialogs.confirm({ title: tr('settings.resetConfirm.title'), message: tr('settings.resetConfirm.message'), confirmLabel: tr('settings.resetConfirm.confirm') })) {
                await reset();
                toast.success(tr('settings.resetDone'));
              }
            }}
          >
            {t('settings.resetDefaults')}
          </Button>
        }
      />
      <div className="mx-auto flex max-w-5xl gap-8 p-4 md:p-6">
        <nav className="sticky top-4 hidden h-fit w-44 shrink-0 flex-col gap-0.5 md:flex" aria-label={t('settings.sectionsNav')}>
          {SECTIONS.map(({ id, icon: I }) => (
            <a key={id} href={`#${id}`} aria-current={active === id ? 'location' : undefined} onClick={(e) => { e.preventDefault(); goToSection(id); }} className={cn('transition-colors', 'flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] font-medium', active === id ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover hover:text-fg')}>
              <I className="size-4" /> {t(`settings.sections.${id}`)}
            </a>
          ))}
        </nav>
        <div className="grid min-w-0 flex-1 gap-8">
          <Section id="general" title={t('settings.sections.general')} description={t('settings.general.description')}>
            <Row label={t('common.language.label')} hint={t('settings.general.languageHint')}>
              <Select value={s.language} onChange={(e) => update({ language: e.target.value })} aria-label={t('common.language.label')}>
                {i18n.languages().map((l) => (
                  <option key={l.code} value={l.code}>{l.nativeName === l.name ? l.nativeName : t('settings.general.languageOption', { nativeName: l.nativeName, name: l.name })}</option>
                ))}
              </Select>
            </Row>
            <Row label={t('common.theme.label')} hint={s.theme === 'system' ? t('common.theme.systemHint') : undefined}>
              <div className="flex rounded-md border border-line p-0.5" role="radiogroup" aria-label={t('common.theme.label')}>
                {(['light', 'dark', 'system'] as const).map((th) => (
                  <button key={th} role="radio" aria-checked={s.theme === th} title={th === 'system' ? t('common.theme.systemHint') : undefined} onClick={() => set('theme', th)} className={cn('rounded px-3 py-1 text-[12.5px] font-medium', s.theme === th ? 'bg-accent-soft text-accent' : 'text-muted hover:text-fg')}>
                    {t(`common.theme.${th}`)}
                  </button>
                ))}
              </div>
            </Row>
            <WebThemeRow server={server} />
            <Row label={t('settings.general.defaultView')} hint={t('settings.general.defaultViewHint')}>
              <Select value={s.defaultView} onChange={(e) => set('defaultView', e.target.value as AppSettings['defaultView'])} aria-label={t('settings.general.defaultView')}>
                <option value="grid">{t('settings.general.view.grid')}</option>
                <option value="list">{t('settings.general.view.list')}</option>
              </Select>
            </Row>
            <Row label={t('settings.general.dateFormat')} hint={t('settings.general.preview', { value: formatDate(new Date().toISOString()) })}>
              <Select value={s.dateFormat} onChange={(e) => set('dateFormat', e.target.value as AppSettings['dateFormat'])} aria-label={t('settings.general.dateFormat')}>
                <option value="short">{t('settings.general.date.short')}</option>
                <option value="medium">{t('settings.general.date.medium')}</option>
                <option value="long">{t('settings.general.date.long')}</option>
                <option value="iso">{t('settings.general.date.iso')}</option>
                <option value="relative">{t('settings.general.date.relative')}</option>
              </Select>
            </Row>
            <Row label={t('settings.general.timeFormat')} hint={t('settings.general.preview', { value: formatDate(new Date().toISOString(), true) })}>
              <Select value={s.timeFormat} onChange={(e) => set('timeFormat', e.target.value as AppSettings['timeFormat'])} aria-label={t('settings.general.timeFormat')}>
                <option value="24h">{t('settings.general.time.24h')}</option>
                <option value="12h">{t('settings.general.time.12h')}</option>
              </Select>
            </Row>
            <Row label={t('settings.general.showHidden')} hint={t('settings.general.showHiddenHint')}>
              <Switch label={t('settings.general.showHidden')} checked={s.showHiddenFiles} onChange={(v) => set('showHiddenFiles', v)} />
            </Row>
            <Row label={t('settings.general.detectMismatch')} hint={t('settings.general.detectMismatchHint')}>
              <Switch label={t('settings.general.detectMismatch')} checked={s.detectTypeMismatch} onChange={(v) => set('detectTypeMismatch', v)} />
            </Row>
            <Row label={t('settings.general.confirmTrash')} hint={t('settings.general.confirmTrashHint')}>
              <Switch label={t('settings.general.confirmTrash')} checked={s.confirmBeforeTrash} onChange={(v) => set('confirmBeforeTrash', v)} />
            </Row>
          </Section>

          <Section id="server" title={t('settings.sections.server')} description={t('settings.server.description')}>
            <Row label={t('settings.server.status')}>
              <span className="flex items-center gap-2 text-[13px]">
                <StatusDot status={online ? 'online' : 'offline'} pulse />
                {t('settings.server.statusValue', { status: online ? t('settings.server.online') : t('settings.server.offline'), host: server?.hostName ?? '' })}
              </span>
              {USE_MOCK_API && <Badge tone="warning">{t('settings.server.mock')}</Badge>}
            </Row>
            {/* Full-width list (not a Row): long addresses wrap instead of overflowing on phones. */}
            <div className="border-b border-line px-4 py-3.5">
              <p className="text-[13px] font-medium">{t('settings.server.addresses')}</p>
              <p className="mt-0.5 text-[12px] text-muted">{t('settings.server.addressesHint')}</p>
              <ul className="mt-2.5 grid gap-1.5 @container">
                {server?.addresses.map((a) => (
                  <li key={a.url} className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-surface-2 py-1 pr-1 pl-3">
                    <div className="min-w-0 flex-1 py-0.5">
                      <p className="font-mono text-[12.5px] break-all">{a.url}</p>
                      <p className="text-[11px] text-faint">{addressLabel(a, server)}</p>
                    </div>
                    <IconButton size="sm" label={t('settings.server.copyAddress', { url: a.url })} onClick={async () => ((await copyText(a.url)) ? toast.success(tr('settings.server.copied'), a.url) : toast.error(tr('settings.server.copyFailed')))}>
                      <Copy className="size-3.5" />
                    </IconButton>
                    <QrButton url={a.url} />
                  </li>
                ))}
              </ul>
            </div>
            <Row label={t('settings.server.platform')}>
              <span className="text-[13px] text-muted">{server?.platformLabel || server?.platform || '—'}</span>
            </Row>
            <Row label={t('settings.server.version')}>
              <code className="rounded bg-surface-2 px-2 py-1 font-mono text-[12.5px]">{server?.version || '—'}</code>
            </Row>
            <p className="flex items-start gap-2 px-4 py-3 text-[12px] text-muted">
              <Info className="mt-px size-3.5 shrink-0" /> {t('settings.server.managedInDesktop')}
            </p>
          </Section>

          <Section id="storage" title={t('settings.sections.storage')}>
            <Row label={t('settings.storage.usage')} hint={storage ? t('settings.storage.usageHint', { used: formatBytes(storage.usedBytes), total: formatBytes(storage.totalBytes), count: storage.fileCount }) : undefined}>
              <div className="w-48">
                <Progress value={storage && storage.totalBytes ? (storage.usedBytes / storage.totalBytes) * 100 : 0} />
              </div>
            </Row>
            {USE_MOCK_API && resetMockData && (
              <Row label={t('settings.storage.resetMock')} hint={t('settings.storage.resetMockHint')}>
                <Button
                  variant="outline"
                  className="text-danger"
                  onClick={async () => {
                    if (await dialogs.confirm({ title: tr('settings.storage.resetMockConfirm.title'), message: tr('settings.storage.resetMockConfirm.message'), confirmLabel: tr('settings.storage.resetMockConfirm.confirm'), danger: true })) {
                      resetMockData?.();
                      toast.success(tr('settings.storage.resetMockDone'));
                    }
                  }}
                >
                  {t('settings.storage.resetData')}
                </Button>
              </Row>
            )}
          </Section>

          {USE_MOCK_API && (
            <Section id="simulation" title={t('settings.sections.simulation')} description={t('settings.simulation.description')}>
              <Row label={t('settings.security.simulatedAccess')} hint={t('settings.security.simulatedAccessHint')}>
                <Select value={s.simulatedAccessLevel ?? 'read-write'} onChange={(e) => set('simulatedAccessLevel', e.target.value as AppSettings['simulatedAccessLevel'])} aria-label={t('settings.security.simulatedAccess')}>
                  <option value="read-write">{t('common.access.read-write')}</option>
                  <option value="read-only">{t('common.access.read-only')}</option>
                </Select>
              </Row>
            </Section>
          )}
          <p className="flex items-center gap-2 text-[12px] text-faint">
            <Info className="size-3.5" /> {USE_MOCK_API ? t('settings.footer.mock') : t('settings.footer.api')}
          </p>
        </div>
      </div>
    </div>
  );
}
