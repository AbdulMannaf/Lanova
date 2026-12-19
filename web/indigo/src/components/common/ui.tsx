import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { TriangleExclamationPoint, Inbox, LoaderCircle } from 'lucide-react';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
type Size = 'sm' | 'md';

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-fg hover:brightness-110 shadow-sm',
  secondary: 'bg-surface-2 text-fg border border-line hover:bg-hover',
  outline: 'border border-line text-fg hover:bg-hover',
  ghost: 'text-muted hover:text-fg hover:bg-hover',
  danger: 'bg-danger text-white hover:brightness-110 shadow-sm',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'secondary', size = 'md', icon, loading, className, children, disabled, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors duration-150 disabled:opacity-50 disabled:pointer-events-none select-none',
        size === 'sm' ? 'h-7 px-2.5 text-[12.5px]' : 'h-8 px-3 text-[13px]',
        variants[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <LoaderCircle className="size-3.5 animate-spin" /> : icon}
      {children}
    </button>
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  active?: boolean;
  size?: 'sm' | 'md';
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ label, active, size = 'md', className, children, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-md transition-colors duration-150 disabled:opacity-40 disabled:pointer-events-none',
        size === 'sm' ? 'size-7' : 'size-8',
        active ? 'bg-accent-soft text-accent' : 'text-muted hover:text-fg hover:bg-hover',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }>(function Input({ className, icon, ...rest }, ref) {
  return (
    <div className={cn('relative flex items-center', className)}>
      {icon && <span className="pointer-events-none absolute left-2.5 flex items-center text-faint">{icon}</span>}
      <input
        ref={ref}
        className={cn(
          'h-8 w-full rounded-md border border-line bg-surface px-2.5 text-[13px] text-fg placeholder:text-faint outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent-soft',
          icon ? 'pl-8' : '',
        )}
        {...rest}
      />
    </div>
  );
});

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn('h-8 rounded-md border border-line bg-surface px-2 text-[13px] text-fg outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft', className)}
      {...rest}
    >
      {children}
    </select>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn('relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 disabled:opacity-50', checked ? 'bg-accent' : 'bg-line-strong')}
    >
      <span className={cn('absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform duration-200', checked && 'translate-x-4')} />
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cn('size-4 animate-spin text-muted', className)} />;
}

export function Badge({ children, tone = 'neutral', className, title }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'; className?: string; title?: string }) {
  const tones = {
    neutral: 'bg-surface-2 text-muted border-line',
    // Text mixed 45 % towards the foreground: readable (WCAG AA) on light, dark and glass surfaces.
    accent: 'bg-accent-soft text-[color-mix(in_srgb,var(--c-accent)_60%,var(--c-fg))] border-transparent',
    success: 'bg-[color-mix(in_srgb,var(--c-success)_16%,var(--c-surface))] text-[color-mix(in_srgb,var(--c-success)_55%,var(--c-fg))] border-[color-mix(in_srgb,var(--c-success)_30%,transparent)]',
    warning: 'bg-[color-mix(in_srgb,var(--c-warning)_16%,var(--c-surface))] text-[color-mix(in_srgb,var(--c-warning)_50%,var(--c-fg))] border-[color-mix(in_srgb,var(--c-warning)_30%,transparent)]',
    danger: 'bg-danger-soft text-[color-mix(in_srgb,var(--c-danger)_65%,var(--c-fg))] border-transparent',
  };
  return <span title={title} className={cn('inline-flex items-center gap-1 rounded px-1.5 py-px text-[11px] font-medium border whitespace-nowrap', tones[tone], className)}>{children}</span>;
}

export function Progress({ value, className, tone = 'accent' }: { value: number; className?: string; tone?: 'accent' | 'warning' | 'danger' }) {
  const color = tone === 'danger' ? 'bg-danger' : tone === 'warning' ? 'bg-warning' : 'bg-accent';
  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-surface-2 border border-line/60', className)} role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn('h-full rounded-full transition-[width] duration-300', color)} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 p-8 text-center animate-fade">
      <div className="mb-1 flex size-11 items-center justify-center rounded-xl border border-line bg-surface-2 text-faint">{icon ?? <Inbox className="size-5" />}</div>
      <p className="font-medium">{title}</p>
      {description && <p className="max-w-sm text-[13px] text-muted">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry, retryLabel }: { message: string; onRetry?: () => void; retryLabel?: string }) {
  const { t } = useT();
  return (
    <EmptyState
      icon={<TriangleExclamationPoint className="size-5 text-danger" />}
      title={t('ui.errorState.title')}
      description={message}
      action={onRetry && <Button onClick={onRetry}>{retryLabel ?? t('ui.errorState.retry')}</Button>}
    />
  );
}

export function LoadingState({ label }: { label?: string }) {
  const { t } = useT();
  return (
    <div className="flex h-full min-h-40 items-center justify-center gap-2 text-[13px] text-muted">
      <Spinner /> {label ?? t('common.states.loading')}
    </div>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('rounded-lg border border-line bg-surface', className)}>{children}</div>;
}

export function CardHeader({ title, icon, action, subtitle }: { title: string; icon?: ReactNode; action?: ReactNode; subtitle?: string }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        {icon && <span className="text-muted">{icon}</span>}
        <div className="min-w-0">
          <h3 className="truncate text-[13.5px] font-semibold">{title}</h3>
          {subtitle && <p className="truncate text-[12px] text-muted">{subtitle}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-surface-2 px-1.5 py-px font-mono text-[10.5px] text-muted">{children}</kbd>;
}

/** `stackActions`: on phones the actions go on their own row below the heading, aligned right. */
/** `actionsBelow`: the actions get their own row under the title on every screen size. */
export function PageHeader({ title, description, icon, actions, stackActions, actionsBelow }: { title: string; description?: ReactNode; icon?: ReactNode; actions?: ReactNode; stackActions?: boolean; actionsBelow?: boolean }) {
  return (
    // Actions stay beside the title on phones too (the title and description shrink and wrap).
    <div className={cn('flex items-start justify-between gap-3 border-b border-line px-4 py-4 md:px-6', stackActions && 'max-sm:flex-col max-sm:items-stretch', actionsBelow && 'flex-col items-stretch')}>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {icon && <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-2 text-muted">{icon}</div>}
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
          {description && <p className="text-[13px] text-muted">{description}</p>}
        </div>
      </div>
      {actions && <div className={cn('flex shrink-0 flex-wrap items-center gap-2', actionsBelow ? 'justify-start' : 'justify-end', stackActions && 'max-sm:shrink max-sm:self-stretch')}>{actions}</div>}
    </div>
  );
}
