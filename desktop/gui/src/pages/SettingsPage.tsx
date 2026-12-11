import { useEffect, useState } from 'react';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import type { ThemePref } from '../bridge';
import { bridge, errorText } from '../bridge';
import { useT } from '../i18n';
import { savePreferences, usePreferences } from '../prefs';
import { Card, Toggle, cn } from '../ui';

const themes: { id: ThemePref; icon: typeof Sun }[] = [
  { id: 'system', icon: Monitor },
  { id: 'light', icon: Sun },
  { id: 'dark', icon: Moon },
];

export default function SettingsPage() {
  const { t, i18n } = useT();
  const prefs = usePreferences();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(prefs.appName);
  const [webThemes, setWebThemes] = useState<string[]>([]);
  useEffect(() => {
    bridge.WebThemes().then((l) => setWebThemes(l ?? []), () => setWebThemes([]));
  }, []);
  const [remoteShutdown, setRemoteShutdown] = useState<boolean | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);
  useEffect(() => {
    bridge.RemoteShutdown().then(setRemoteShutdown, (e) => setHostError(errorText(e)));
  }, []);
  const saveRemoteShutdown = (on: boolean) => {
    setHostError(null);
    setRemoteShutdown(on);
    bridge.SetRemoteShutdown(on).then(setRemoteShutdown, (e) => {
      setHostError(errorText(e));
      bridge.RemoteShutdown().then(setRemoteShutdown, () => undefined);
    });
  };
  useEffect(() => setName(prefs.appName), [prefs.appName]);
  const saveName = () => {
    if (name.trim() !== prefs.appName.trim()) save({ appName: name.trim() });
  };
  const save = (patch: Parameters<typeof savePreferences>[0]) => {
    setError(null);
    savePreferences(patch).catch((e) => setError(errorText(e)));
  };

  /** Display name of a web theme id; ids without a translation are shown as-is. */
  const themeText = (id: string, field: 'name' | 'description') => {
    const key = `desktop.settings.webThemes.${id}.${field}`;
    return i18n.exists(key) ? t(key) : field === 'name' ? id : '';
  };

  return (
    <div className="grid gap-4">
    <Card title={t('desktop.settings.appearance')} description={t('desktop.settings.appearanceDescription')}>
      <div className="grid gap-5">
        <form
          className="grid max-w-xs gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            saveName();
          }}
        >
          <label className="grid gap-1.5">
            <span className="text-[12.5px] font-medium">{t('desktop.settings.appName')}</span>
            <input
              value={name}
              maxLength={40}
              placeholder={t('common.appName')}
              onChange={(e) => setName(e.target.value)}
              onBlur={saveName}
              className="h-8 rounded-md border border-line bg-surface-2 px-2.5 text-[13px] outline-none focus:border-accent"
            />
          </label>
          <span className="text-[12px] text-muted">{t('desktop.settings.appNameHint')}</span>
        </form>

        <label className="grid max-w-xs gap-1.5">
          <span className="text-[12.5px] font-medium">{t('common.language.label')}</span>
          <select
            value={prefs.language}
            onChange={(e) => save({ language: e.target.value })}
            className="h-8 rounded-md border border-line bg-surface-2 px-2 text-[13px] outline-none focus:border-accent"
          >
            {i18n.languages().map((l) => (
              <option key={l.code} value={l.code} lang={l.intl}>
                {l.nativeName === l.name ? l.nativeName : `${l.nativeName} (${l.name})`}
              </option>
            ))}
          </select>
          <span className="text-[12px] text-muted">{t('desktop.settings.languageHint')}</span>
        </label>

        <div className="grid gap-1.5">
          <span className="text-[12.5px] font-medium">{t('common.theme.label')}</span>
          <div role="radiogroup" aria-label={t('common.theme.label')} className="inline-flex w-fit rounded-md border border-line bg-surface-2 p-0.5">
            {themes.map(({ id, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={prefs.theme === id}
                onClick={() => save({ theme: id })}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded px-3 text-[12.5px] font-medium',
                  prefs.theme === id ? 'bg-accent-soft text-accent' : 'text-muted hover:text-fg',
                )}
              >
                <Icon className="size-3.5" />
                {t(`common.theme.${id}`)}
              </button>
            ))}
          </div>
          <span className="text-[12px] text-muted">{t('desktop.settings.themeHint')}</span>
        </div>
        {error && <p className="text-[12.5px] text-danger">{error}</p>}
      </div>
    </Card>

    <Card title={t('desktop.settings.webInterface')} description={t('desktop.settings.webInterfaceDescription')}>
      <div className="grid gap-2">
        <span id="web-theme-label" className="text-[12.5px] font-medium">{t('desktop.settings.webTheme')}</span>
        <div role="radiogroup" aria-labelledby="web-theme-label" className="grid gap-2 sm:grid-cols-2">
          {webThemes.map((id) => {
            const active = prefs.webTheme === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => !active && save({ webTheme: id })}
                className={cn(
                  'flex min-w-0 items-start gap-2.5 rounded-md border p-3 text-left transition',
                  active ? 'border-accent bg-accent-soft' : 'border-line bg-surface-2 hover:border-line-strong',
                )}
              >
                <span className={cn('mt-0.5 size-6 shrink-0 rounded-full', id === 'aurora' ? 'bg-gradient-to-br from-indigo-500 via-violet-500 to-blue-500' : id === 'meridian' ? 'bg-gradient-to-br from-teal-600 to-amber-400' : id === 'neon' ? 'bg-gradient-to-br from-cyan-400 via-violet-600 to-pink-500' : 'bg-accent')} aria-hidden />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-[13px] font-medium">{themeText(id, 'name')}</span>
                  {themeText(id, 'description') && <span className="text-[12px] text-muted">{themeText(id, 'description')}</span>}
                </span>
                {active && <Check className="size-4 shrink-0 text-accent" />}
              </button>
            );
          })}
        </div>
        <span className="text-[12px] text-muted">{t('desktop.settings.webThemeHint')}</span>
      </div>
    </Card>

    <Card title={t('desktop.settings.host')} description={t('desktop.settings.hostDescription')}>
      <div className="grid gap-2">
        {remoteShutdown !== null && (
          <Toggle
            checked={remoteShutdown}
            onChange={saveRemoteShutdown}
            label={t('desktop.settings.allowRemoteShutdown')}
            hint={t('desktop.settings.allowRemoteShutdownHint')}
          />
        )}
        {hostError && <p className="text-[12.5px] text-danger">{hostError}</p>}
      </div>
    </Card>
    </div>
  );
}
