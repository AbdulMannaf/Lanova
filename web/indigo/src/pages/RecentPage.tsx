import { Clock } from 'lucide-react';
import { fileService } from '../services';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { FlatListPage } from './FlatListPage';
import { EmptyState } from '../components/common/ui';
import { useT } from '../i18n';

export default function RecentPage() {
  const { t } = useT();
  const q = useServiceQuery(() => fileService.getRecentFiles(80), [], ['files']);
  return <FlatListPage title={t('pages.recent.title')} description={t('pages.recent.description')} icon={<Clock className="size-4" />} query={q} keepOrder empty={<EmptyState icon={<Clock className="size-5" />} title={t('pages.recent.empty')} />} />;
}
