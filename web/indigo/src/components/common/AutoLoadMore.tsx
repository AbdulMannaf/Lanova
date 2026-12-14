import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { useT } from '../../i18n';

/**
 * Infinite scroll: placed after a list, it asks for more when it comes within 600 px of view (the
 * list's scroll container or the window). A small button stays for keyboards and when the
 * observer is unavailable; while loading it shows a spinner.
 */
export function AutoLoadMore({ onMore, loading, label }: { onMore: () => void; loading?: boolean; label?: string }) {
  const { t } = useT();
  const ref = useRef<HTMLDivElement>(null);
  const more = useRef(onMore);
  more.current = onMore;
  useEffect(() => {
    const el = ref.current;
    if (!el || loading || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && more.current(), { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [loading]);
  return (
    <div ref={ref} className="flex justify-center py-3">
      {loading ? (
        <span className="flex items-center gap-2 text-[12.5px] text-muted">
          <Loader2 className="size-3.5 animate-spin" />
          {t('common.loadingMore')}
        </span>
      ) : (
        <button type="button" onClick={onMore} className="rounded px-2 py-1 text-[12.5px] text-muted hover:text-accent">
          {label ?? t('common.showMore')}
        </button>
      )}
    </div>
  );
}
