import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { bridge, type About } from '../bridge';
import { Card } from '../ui';
import { useT } from '../i18n';

export default function AboutPage() {
  const { t } = useT();
  const [a, setA] = useState<About | null>(null);
  useEffect(() => {
    bridge.About().then(setA);
  }, []);
  if (!a) return <p className="text-muted">{t('common.states.loading')}</p>;
  const rows: [string, string, ('config' | 'data' | 'logs' | 'cache')?][] = [
    [t('desktop.about.version'), a.version],
    [t('desktop.about.computer'), a.hostName],
    [t('desktop.about.system'), a.platformLabel],
    [t('desktop.about.configFile'), a.configFile, 'config'],
    [t('desktop.about.dataDir'), a.dataDir, 'data'],
    [t('desktop.about.database'), a.database],
    [t('desktop.about.logs'), a.logDir, 'logs'],
    [t('desktop.about.cache'), a.cacheDir, 'cache'],
  ];
  return (
    <Card title={t('desktop.about.title')}>
      <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-2 text-[13px]">
        {rows.map(([k, v, folder]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="flex min-w-0 items-center gap-2">
              <span className="truncate font-mono text-[12.5px]" title={v}>
                {v}
              </span>
              {folder && (
                <button type="button" title={t('desktop.about.showInFolder')} onClick={() => bridge.OpenFolder(folder)} className="text-muted hover:text-fg">
                  <FolderOpen className="size-3.5" />
                </button>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
