import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Ellipsis, Folder, House } from 'lucide-react';
import type { FileItem } from '../../types';
import { useDropTarget } from '../../hooks/useDragDrop';
import { DropdownMenu } from '../common/Menu';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';

interface Props {
  path: FileItem[];
  onNavigate: (folderId: string | null) => void;
  rootLabel?: string;
  compact?: boolean;
}

const crumbClass = (compact?: boolean) => cn('flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors', compact ? 'text-[12.5px]' : 'text-[13px]');

function Crumb({ id, chainIds, label, current, onClick, compact, icon, iconOnly }: { id: string | null; chainIds: string[]; label: string; current: boolean; onClick: () => void; compact?: boolean; icon?: React.ReactNode; iconOnly?: boolean }) {
  // Breadcrumb segments are drop targets too, like Finder/Explorer.
  const { dropState, dropHandlers } = useDropTarget({ folderId: current ? undefined : id, chainIds, nested: true });
  return (
    <button
      type="button"
      {...dropHandlers}
      onClick={onClick}
      title={label}
      aria-label={iconOnly ? label : undefined}
      aria-current={current ? 'page' : undefined}
      className={cn(
        crumbClass(compact),
        !current && 'shrink-0',
        current ? 'font-medium text-fg' : 'text-muted hover:bg-hover hover:text-fg',
        dropState === 'valid' && 'bg-accent-soft text-accent ring-1 ring-accent',
        dropState === 'invalid' && 'ring-1 ring-danger/50',
      )}
    >
      {icon}
      {!iconOnly && <span className="max-w-[160px] truncate">{label}</span>}
    </button>
  );
}

/**
 * Path of a panel. As many trailing folders as fit are shown; when some don't fit (phones, narrow
 * Drop Zone, deep paths), a "…" button opens the complete path and every folder in it.
 */
export function Breadcrumbs({ path, onNavigate, rootLabel, compact }: Props) {
  const { t } = useT();
  const home = rootLabel ?? t('layout.breadcrumbs.home');
  const chains = useMemo(() => path.map((_, i) => path.slice(0, i + 1).map((p) => p.id)), [path]);
  const navRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(path.length);
  const sig = path.map((p) => p.name).join('\u0000') + home;

  useLayoutEffect(() => {
    const nav = navRef.current;
    const measure = measureRef.current;
    if (!nav || !measure) return;
    const SEPARATOR = 18;
    const compute = () => {
      const [homeW = 0, ...widths] = [...measure.children].map((c) => (c as HTMLElement).offsetWidth);
      const all = widths.reduce((n, w) => n + w + SEPARATOR, homeW);
      if (all <= nav.clientWidth) return setVisible(widths.length);
      // Collapsed: home icon + "…" button, then as many trailing folders as fit (at least one).
      let used = 28 + SEPARATOR + 26;
      let n = 0;
      for (let i = widths.length - 1; i >= 0; i--) {
        used += widths[i] + SEPARATOR;
        if (used > nav.clientWidth) break;
        n++;
      }
      setVisible(Math.max(1, n));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(nav);
    ro.observe(measure); // fonts and language
    return () => ro.disconnect();
  }, [sig, compact]);

  const count = Math.min(visible, path.length);
  const [tight, setTight] = useState(false);
  // One folder left and its name is still cut off: the full path must stay reachable.
  useLayoutEffect(() => {
    const widths = [...(measureRef.current?.children ?? [])].map((c) => (c as HTMLElement).offsetWidth);
    setTight(path.length > 0 && widths.reduce((n, w) => n + w + 18, -18) > (navRef.current?.clientWidth ?? 0));
  }, [sig, visible, path.length]);
  const collapsed = count < path.length || tight;
  const shown = path.slice(path.length - count);
  const offset = path.length - count;

  return (
    <nav ref={navRef} aria-label={t('layout.breadcrumbs.label')} className="relative flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
      <Crumb id={null} chainIds={[]} label={home} current={path.length === 0} onClick={() => onNavigate(null)} compact={compact} icon={<House className="size-3.5 shrink-0 -translate-y-px" />} iconOnly={collapsed} />
      {collapsed && (
        <>
          <ChevronRight className="size-3.5 shrink-0 -translate-y-px text-faint" />
          <DropdownMenu
            minWidth={220}
            header={<p className="px-2 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{t('layout.breadcrumbs.fullPath')}</p>}
            trigger={({ onClick, open }) => (
              <button type="button" onClick={onClick} aria-label={t('layout.breadcrumbs.showFull')} title={t('layout.breadcrumbs.showFull')} aria-haspopup="menu" aria-expanded={open} className={cn('shrink-0 rounded-md px-1 py-0.5 text-muted hover:bg-hover hover:text-fg', open && 'bg-hover text-fg')}>
                <Ellipsis className="size-4" />
              </button>
            )}
            items={[
              { key: 'home', label: home, icon: <House />, onSelect: () => onNavigate(null) },
              ...path.map((p, i) => ({ key: p.id, label: p.name, title: p.name, icon: <Folder />, indent: i + 1, checked: i === path.length - 1, onSelect: () => onNavigate(p.id) })),
            ]}
          />
        </>
      )}
      {shown.map((p, i) => (
        <Fragment key={p.id}>
          <ChevronRight className="size-3.5 shrink-0 -translate-y-px text-faint" />
          <Crumb id={p.id} chainIds={chains[i + offset]} label={p.name} current={i === shown.length - 1} onClick={() => onNavigate(p.id)} compact={compact} />
        </Fragment>
      ))}
      {/* Invisible copy used only to measure the full widths. */}
      <div ref={measureRef} aria-hidden className="pointer-events-none invisible absolute top-0 left-0 flex whitespace-nowrap">
        {[home, ...path.map((p) => p.name)].map((name, i) => (
          <span key={i} className={cn(crumbClass(compact), 'shrink-0', i === path.length && 'font-medium')}>
            {i === 0 && <House className="size-3.5 shrink-0" />}
            <span className="max-w-[160px] truncate">{name}</span>
          </span>
        ))}
      </div>
    </nav>
  );
}
