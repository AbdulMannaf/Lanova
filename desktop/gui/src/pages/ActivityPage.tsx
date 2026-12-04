import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { bridge, errorText, onEvent, type ActivityEntry } from '../bridge';
import { Button, Card } from '../ui';
import { useT } from '../i18n';

// Stable activity type ids (e.g. "server.start") map to desktop.activity.types.<id>; ids are never shown.

export default function ActivityPage() {
  const { t, i18n } = useT();
  const typeKey = (type: string) => `desktop.activity.types.${type}`;
  const [list, setList] = useState<ActivityEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    bridge
      .Activity(200)
      .then((l) => setList(l ?? []))
      .catch((e) => setError(errorText(e)));
  useEffect(() => {
    load();
    return onEvent('server:status', load);
  }, []);

  return (
    <Card
      title={t('desktop.activity.title')}
      description={t('desktop.activity.description')}
      actions={
        <Button variant="ghost" icon={<RotateCw className="size-3.5" />} onClick={load}>
          {t('common.actions.refresh')}
        </Button>
      }
    >
      {error && <p className="text-danger">{error}</p>}
      {list && list.length === 0 && <p className="text-muted">{t('desktop.activity.empty')}</p>}
      <ul className="divide-y divide-line">
        {list?.map((e) => (
          <li key={e.id} className="flex items-baseline gap-3 py-2 text-[13px]">
            <span className="w-36 shrink-0 text-[12px] text-muted tabular-nums">{new Date(e.at).toLocaleString(i18n.meta.intl)}</span>
            {/* Messages stored in the database are English details; the translated type is the headline. */}
            <span className="font-medium">{i18n.exists(typeKey(e.type)) ? t(typeKey(e.type)) : e.message}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
