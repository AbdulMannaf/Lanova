import { Clock, Trash2 } from 'lucide-react';
import { fileService } from '../services';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { FlatListPage } from './FlatListPage';
import { Button, EmptyState } from '../components/common/ui';
import { clearRecentFiles, withoutCleared } from '../utils/recentFiles';
import { useT } from '../i18n';

export default function RecentPage() {
  const { t } = useT();
  const q = useServiceQuery(() => fileService.getRecentFiles(80).then(withoutCleared), [], ['files']);
  return (
    <FlatListPage
      title={t('pages.recent.title')}
      description={t('pages.recent.description')}
      icon={<Clock className="size-4" />}
      query={q}
      keepOrder
      extraActions={
        <Button
          variant="outline"
          icon={<Trash2 className="size-3.5" />}
          disabled={!q.data?.length}
          title={t('pages.recent.clearHint')}
          onClick={() => {
            clearRecentFiles(q.data ?? []);
            q.refetch();
          }}
        >
          {t('pages.recent.clear')}
        </Button>
      }
      empty={<EmptyState icon={<Clock className="size-5" />} title={t('pages.recent.empty')} />}
    />
  );
}
