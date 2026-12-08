import { FolderClock, Trash2 } from 'lucide-react';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { FlatListPage } from './FlatListPage';
import { Button, EmptyState } from '../components/common/ui';
import { forgetFolders, loadFolderHistory } from '../utils/recentFolders';
import { useT } from '../i18n';

/** Folders recently opened in this browser, newest first (kept in this browser only). */
export default function RecentFoldersPage() {
  const { t } = useT();
  const q = useServiceQuery(() => loadFolderHistory('visited'), [], ['files']);
  return (
    <FlatListPage
      title={t('pages.recentFolders.title')}
      description={t('pages.recentFolders.description')}
      icon={<FolderClock className="size-4" />}
      query={q}
      keepOrder
      extraActions={
        <Button
          size="sm"
          variant="ghost"
          icon={<Trash2 className="size-3.5" />}
          disabled={!q.data?.length}
          onClick={() => {
            forgetFolders('visited');
            q.refetch();
          }}
        >
          {t('pages.recentFolders.clear')}
        </Button>
      }
      empty={<EmptyState icon={<FolderClock className="size-5" />} title={t('pages.recentFolders.empty')} description={t('pages.recentFolders.emptyHint')} />}
    />
  );
}
