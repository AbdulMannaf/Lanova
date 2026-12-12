import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight } from 'lucide-react';
import { cn } from '../../utils/format';

export interface MenuItem {
  key: string;
  label?: string;
  icon?: ReactNode;
  shortcut?: string;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  hidden?: boolean;
  hint?: string;
  /** Tooltip, e.g. why the item is disabled. */
  title?: string;
  submenu?: MenuItem[];
  /** Icon buttons at the end of the row (e.g. Copy and QR code of an address). */
  actions?: { key: string; label: string; icon: ReactNode; onSelect: () => void }[];
  /** Nesting level (full breadcrumb path). */
  indent?: number;
}

interface MenuProps {
  items: MenuItem[];
  x: number;
  y: number;
  onClose: () => void;
  /** Align right edge to x (for buttons on the right side). */
  alignRight?: boolean;
  minWidth?: number;
  header?: ReactNode;
}

/** Space kept between a menu and the bottom of the window. */
const BOTTOM_GAP = 24;

/** Positioned popup menu rendered in a portal, clamped to the viewport. Used for context and dropdown menus. */
export function Menu({ items, x, y, onClose, alignRight, minWidth = 210, header }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, ready: false });
  const [active, setActive] = useState(-1);
  const [sub, setSub] = useState<{ key: string; x: number; y: number } | null>(null);
  const visible = items.filter((i) => !i.hidden);
  const actionable = visible.map((it, i) => ({ it, i })).filter(({ it }) => !it.separator && !it.disabled);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const r = el.getBoundingClientRect();
      let left = alignRight ? x - r.width : x;
      let top = y;
      if (left + r.width > window.innerWidth - 8) left = window.innerWidth - r.width - 8;
      // Below the pointer if it fits, else above it, else as low as fits; a menu taller than the
      // window scrolls (max-height below), so every item stays reachable.
      // A clear gap is kept below the menu, so a long one never touches the bottom edge.
      if (top + r.height > window.innerHeight - BOTTOM_GAP) top = Math.min(y - r.height >= 8 ? y - r.height : Infinity, window.innerHeight - r.height - BOTTOM_GAP);
      setPos({ left: Math.max(8, left), top: Math.max(8, top), ready: true });
    };
    place();
    // Items that appear later (loaded on open) make the menu taller: place it again.
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [x, y, alignRight]);

  useEffect(() => {
    ref.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('[data-menu]')) onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', onScroll);
    window.addEventListener('blur', onScroll);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('blur', onScroll);
    };
  }, [onClose]);

  // Index of visible[i] among the rendered buttons (separators are not buttons).
  const actionableIndex = (i: number) => visible.slice(0, i).filter((v) => !v.separator).length;

  // Arrow keys in a menu taller than the window: keep the active item in view.
  useEffect(() => {
    if (active < 0) return;
    ref.current?.querySelectorAll<HTMLElement>('[role=menuitem]')[actionableIndex(active)]?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    // A focused row action handles its own Enter / Space.
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).closest('[data-menu-action]')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = actionable.findIndex((a) => a.i === active);
      const next = e.key === 'ArrowDown' ? (idx + 1) % actionable.length : (idx - 1 + actionable.length) % actionable.length;
      setActive(actionable[next]?.i ?? -1);
    } else if ((e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') && visible[active]?.submenu) {
      e.preventDefault();
      const el = ref.current?.querySelectorAll<HTMLElement>('[role=menuitem]')[actionableIndex(active)];
      const r = el?.getBoundingClientRect();
      if (r) setSub({ key: visible[active].key, x: r.right + 2, y: r.top - 4 });
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const it = visible[active];
      if (it && !it.disabled && !it.submenu) {
        onClose();
        it.onSelect?.();
      }
    }
  };

  return createPortal(
    <div
      ref={ref}
      data-menu
      role="menu"
      tabIndex={-1}
      onKeyDown={onKey}
      onContextMenu={(e) => e.preventDefault()}
      className={cn('fixed z-[85] rounded-lg border border-line bg-elevated p-1 shadow-xl shadow-black/20 outline-none animate-pop', !pos.ready && 'invisible')}
      style={{ left: pos.left, top: pos.top, minWidth: `min(${minWidth ?? 0}px, calc(100vw - 16px))`, maxWidth: 'calc(100vw - 16px)', maxHeight: `calc(100dvh - ${8 + BOTTOM_GAP}px)`, overflowY: 'auto', overscrollBehavior: 'contain' }}
    >
      {header}
      {visible.map((it, i) =>
        it.separator ? (
          <div key={it.key} className="my-1 h-px bg-line" />
        ) : (
          <div key={it.key} className="flex items-center gap-0.5">
          <button
            role="menuitem"
            type="button"
            title={it.title}
            disabled={it.disabled}
            // Submenus (theme, language, …) open only on click or Enter / →, never on hover.
            aria-haspopup={it.submenu ? 'menu' : undefined}
            aria-expanded={it.submenu ? sub?.key === it.key : undefined}
            onMouseEnter={() => setActive(i)}
            onClick={(e) => {
              if (it.submenu) {
                const r = e.currentTarget.getBoundingClientRect();
                setSub(sub?.key === it.key ? null : { key: it.key, x: r.right + 2, y: r.top - 4 });
                return;
              }
              onClose();
              it.onSelect?.();
            }}
            style={it.indent ? { paddingLeft: 8 + Math.min(it.indent, 8) * 12 } : undefined}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors disabled:opacity-40',
              active === i && !it.disabled && (it.danger ? 'bg-danger-soft' : 'bg-hover'),
              it.danger ? 'text-danger' : 'text-fg',
            )}
          >
            <span className={cn('flex size-4 items-center justify-center [&>svg]:size-[15px]', it.danger ? 'text-danger' : 'text-muted')}>{it.checked ? <Check className="size-3.5 text-accent" /> : it.icon}</span>
            <span className="flex-1 truncate">
              {it.label}
              {it.hint && <span className="ml-1.5 text-[11px] text-faint">{it.hint}</span>}
            </span>
            {it.shortcut && <span className="ml-4 text-[11px] text-faint">{it.shortcut}</span>}
            {it.submenu && <ChevronRight className="size-3.5 text-faint" />}
          </button>
          {it.actions?.map((a) => (
            <button
              key={a.key}
              type="button"
              data-menu-action
              title={a.label}
              aria-label={a.label}
              onClick={() => {
                onClose();
                a.onSelect();
              }}
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg [&>svg]:size-[15px]"
            >
              {a.icon}
            </button>
          ))}
          </div>
        ),
      )}
      {sub && <Menu items={visible.find((v) => v.key === sub.key)?.submenu ?? []} x={sub.x} y={sub.y} onClose={onClose} minWidth={170} />}
    </div>,
    document.body,
  );
}

/** Button that toggles a dropdown Menu anchored below it. */
export function DropdownMenu({ trigger, items, align = 'left', header, minWidth }: { trigger: (p: { onClick: (e: React.MouseEvent) => void; open: boolean }) => ReactNode; items: MenuItem[]; align?: 'left' | 'right'; header?: ReactNode; minWidth?: number }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      {trigger({
        open: !!at,
        onClick: (e) => {
          e.stopPropagation();
          if (at) return setAt(null);
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setAt({ x: align === 'right' ? r.right : r.left, y: r.bottom + 4 });
        },
      })}
      {at && <Menu items={items} x={at.x} y={at.y} alignRight={align === 'right'} onClose={() => setAt(null)} header={header} minWidth={minWidth} />}
    </>
  );
}
