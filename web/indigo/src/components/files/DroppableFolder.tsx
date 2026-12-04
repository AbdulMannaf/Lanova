import { useMemo, type ReactNode } from 'react';
import { Ban } from 'lucide-react';
import { useDropTarget } from '../../hooks/useDragDrop';
import { cn } from '../../utils/format';

/** Wraps a folder tile/row so items can be dropped directly into that folder. */
export function DroppableFolder({ folderId, chainIds, readOnly, className, children }: { folderId: string; chainIds: string[]; readOnly?: boolean; className?: string; children: ReactNode }) {
  const chain = useMemo(() => [...chainIds, folderId], [chainIds, folderId]);
  const { dropState, dropHandlers } = useDropTarget({ folderId, chainIds: chain, readOnly, nested: true });
  return (
    <div
      {...dropHandlers}
      data-drop-folder={folderId}
      className={cn(
        'relative transition-transform duration-100',
        dropState === 'valid' && 'z-[1] scale-[1.02] rounded-lg outline-2 outline-offset-2 outline-accent [&>*]:!bg-accent-soft',
        dropState === 'invalid' && 'rounded-lg outline-2 outline-offset-2 outline-danger/70 outline-dashed',
        className,
      )}
    >
      {children}
      {dropState === 'invalid' && (
        <span className="pointer-events-none absolute top-1 right-1 z-[2] flex size-5 items-center justify-center rounded-full bg-danger text-white shadow">
          <Ban className="size-3" />
        </span>
      )}
    </div>
  );
}
