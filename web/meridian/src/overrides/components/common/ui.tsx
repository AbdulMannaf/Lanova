/** Meridian override of web/indigo/src/components/common/ui.tsx: same exports and behaviour, Material styling. */
import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { TriangleExclamationPoint, Inbox, LoaderCircle } from 'lucide-react';
import { cn } from '@indigo/utils/format';
import { useT } from '@indigo/i18n';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
type Size = 'sm' | 'md';

const variants: Record<Variant, string> = {
  // Material: filled, tonal, outlined, text and error buttons.
  primary: 'bg-accent text-accent-fg hover:shadow-sm hover:brightness-105',
  secondary: 'bg-accent-soft text-fg hover:shadow-sm hover:brightness-[0.97] dark:hover:brightness-110',
  outline: 'border border-line-strong text-accent hover:bg-hover',
  ghost: 'text-accent hover:bg-hover',
  danger: 'bg-danger text-white dark:text-[#690005] hover:shadow-sm hover:brightness-105',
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
        'inline-flex items-center justify-center gap-2 !rounded-full font-medium tracking-[0.01em] whitespace-nowrap transition-colors duration-150 disabled:opacity-50 disabled:pointer-events-none select-none',
        size === 'sm' ? 'h-8 px-3.5 text-[12.5px]' : 'h-10 px-5 text-[13.5px]',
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
        'inline-flex shrink-0 items-center justify-center !rounded-full transition-colors duration-150 disabled:opacity-40 disabled:pointer-events-none',
        size === 'sm' ? 'size-8' : 'size-10',
        active ? 'bg-accent-soft text-fg' : 'text-muted hover:text-fg hover:bg-hover',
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
      {icon && <span className="pointer-events-none absolute left-3.5 flex items-center text-faint">{icon}</span>}
      <input
        ref={ref}
        className={cn(
          'h-10 w-full rounded-md border border-line-strong bg-transparent px-3.5 text-[13.5px] text-fg placeholder:text-faint outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent-soft',
          icon ? 'pl-10' : '',
        )}
        {...rest}
      />
    </div>
  );
});

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn('h-10 rounded-md border border-line-strong bg-surface px-3 text-[13.5px] text-fg outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft', className)}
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
      className={cn('relative h-7 w-12 shrink-0 rounded-full border-2 transition-colors duration-200 disabled:opacity-50', checked ? 'border-accent bg-accent' : 'border-faint bg-surface-2')}
    >
      <span className={cn('absolute top-1/2 -translate-y-1/2 rounded-full transition-all duration-200', checked ? 'left-[22px] size-5 bg-accent-fg' : 'left-1 size-4 bg-faint')} />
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
  return <span title={title} className={cn('inline-flex items-center gap-1 !rounded-lg px-2 py-0.5 text-[11.5px] font-medium border whitespace-nowrap', tones[tone], className)}>{children}</span>;
}

export function Progress({ value, className, tone = 'accent' }: { value: number; className?: string; tone?: 'accent' | 'warning' | 'danger' }) {
  const color = tone === 'danger' ? 'bg-danger' : tone === 'warning' ? 'bg-warning' : 'bg-accent';
  return (
    <div className={cn('h-1 w-full overflow-hidden rounded-full bg-accent-soft', className)} role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn('h-full rounded-full transition-[width] duration-300', color)} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 p-8 text-center animate-fade">
      <div className="mb-1 flex size-14 items-center justify-center rounded-full bg-accent-soft text-accent">{icon ?? <Inbox className="size-5" />}</div>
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
  return <div className={cn('rounded-lg bg-surface shadow-sm', className)}>{children}</div>;
}

export function CardHeader({ title, icon, action, subtitle }: { title: string; icon?: ReactNode; action?: ReactNode; subtitle?: string }) {
  return (
    <div className="flex items-center justify-between gap-2 px-5 pt-4 pb-2">
      <div className="flex min-w-0 items-center gap-2">
        {icon && <span className="text-muted">{icon}</span>}
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-medium">{title}</h3>
          {subtitle && <p className="truncate text-[12px] text-muted">{subtitle}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-md border border-line bg-surface-2 px-1.5 py-px font-mono text-[10.5px] text-muted">{children}</kbd>;
}

/** `stackActions`: on phones the actions go on their own row below the heading, aligned right. */
/** `actionsBelow`: the actions get their own row under the title on every screen size. */
export function PageHeader({ title, description, icon, actions, stackActions, actionsBelow }: { title: string; description?: ReactNode; icon?: ReactNode; actions?: ReactNode; stackActions?: boolean; actionsBelow?: boolean }) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-3 px-4 pt-6 pb-4 md:px-8', stackActions && 'max-sm:flex-col max-sm:items-stretch', actionsBelow && 'flex-col items-stretch')}>
      <div className="flex min-w-0 items-center gap-3">
        {icon && <div className="flex size-12 items-center justify-center rounded-lg bg-accent-soft text-accent">{icon}</div>}
        <div className="min-w-0">
          <h1 className="text-[22px] leading-7 font-normal">{title}</h1>
          {description && <p className="text-[13px] text-muted">{description}</p>}
        </div>
      </div>
      {actions && <div className={cn('flex flex-wrap items-center gap-2', stackActions && 'max-sm:shrink max-sm:self-stretch max-sm:justify-end')}>{actions}</div>}
    </div>
  );
}
