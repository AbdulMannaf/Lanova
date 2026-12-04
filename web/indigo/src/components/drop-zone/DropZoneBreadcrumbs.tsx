import type { FileItem } from '../../types';
import { useBrowser } from '../../stores/browserStore';
import { Breadcrumbs } from '../layout/Breadcrumbs';

/** Same breadcrumb component as the main browser, bound to the Drop Zone's own navigation state. */
export function DropZoneBreadcrumbs({ path }: { path: FileItem[] }) {
  const navigate = useBrowser((s) => s.navigate);
  return (
    <div className="flex border-b border-line px-2 py-1">
      <Breadcrumbs path={path} onNavigate={(id) => navigate('dropzone', id)} compact />
    </div>
  );
}
