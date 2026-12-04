import { Star } from 'lucide-react';
import { fileService } from '../services';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { FlatListPage } from './FlatListPage';
import { EmptyState } from '../components/common/ui';
import { useT } from '../i18n';

export default function StarredPage() {
  const { t } = useT();
  const q = useServiceQuery(() => fileService.getStarredFiles(), [], ['files']);
  return (
    <FlatListPage
      title={t('pages.starred.title')}
      description={t('pages.starred.description')}
      icon={<Star className="size-4" />}
      query={q}
      empty={<EmptyState icon={<Star className="size-5" />} title={t('pages.starred.emptyTitle')} description={t('pages.starred.emptyDescription')} />}
    />
  );
}
