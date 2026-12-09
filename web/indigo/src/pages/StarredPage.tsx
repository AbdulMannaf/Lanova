import { Star, StarOff } from 'lucide-react';
import { fileService } from '../services';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { canWrite } from '../hooks/fileActions';
import { FlatListPage } from './FlatListPage';
import { Button, EmptyState } from '../components/common/ui';
import { dialogs } from '../stores/dialogStore';
import { toast } from '../stores/toastStore';
import { errorMessage } from '../services/errors';
import { t as tr, useT } from '../i18n';

export default function StarredPage() {
  const { t } = useT();
  const q = useServiceQuery(() => fileService.getStarredFiles(), [], ['files']);
  const all = q.data ?? [];
  // "Clear list" here removes the stars (the files themselves are not touched).
  const clear = async () => {
    const ok = await dialogs.confirm({
      title: tr('pages.starred.clearTitle'),
      message: tr('pages.starred.clearMessage', { count: all.length }),
      confirmLabel: tr('pages.starred.clear'),
    });
    if (!ok) return;
    try {
      await fileService.setStarred(
        all.map((i) => i.id),
        false,
      );
      toast.success(tr('pages.starred.cleared', { count: all.length }));
    } catch (e) {
      toast.error(tr('actions.failed'), errorMessage(e));
    }
  };
  return (
    <FlatListPage
      title={t('pages.starred.title')}
      description={t('pages.starred.description')}
      icon={<Star className="size-4" />}
      query={q}
      extraActions={
        <Button variant="outline" icon={<StarOff className="size-3.5" />} disabled={!all.length || !canWrite('files.star')} onClick={() => void clear()}>
          {t('pages.starred.clear')}
        </Button>
      }
      empty={<EmptyState icon={<Star className="size-5" />} title={t('pages.starred.emptyTitle')} description={t('pages.starred.emptyDescription')} />}
    />
  );
}
