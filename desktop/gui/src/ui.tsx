import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { LoaderCircle, TriangleAlert } from 'lucide-react';

/** Small subset of the web interface's UI primitives (web/indigo/src/components/common/ui.tsx). */
export const cn = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-fg hover:brightness-110 shadow-sm',
  secondary: 'bg-surface-2 text-fg border border-line hover:bg-hover',
  danger: 'bg-danger text-white hover:brightness-110 shadow-sm',
  ghost: 'text-muted hover:text-fg hover:bg-hover',
};

export function Button({ variant = 'secondary', icon, loading, className, children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; icon?: ReactNode; loading?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={cn('inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-colors select-none disabled:pointer-events-none disabled:opacity-50', variants[variant], className)}
      {...rest}
    >
      {loading ? <LoaderCircle className="size-3.5 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function Card({ title, description, actions, children, className }: { title?: string; description?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('min-w-0 rounded-lg border border-line bg-surface', className)}>
      {title && (
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <h2 className="text-[13.5px] font-semibold">{title}</h2>
            {description && <p className="mt-0.5 text-[12.5px] text-muted">{description}</p>}
          </div>
          {actions}
        </header>
      )}
      <div className="min-w-0 p-4">{children}</div>
    </section>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn('h-8 w-full min-w-0 rounded-md border border-line bg-surface-2 px-2.5 text-[13px] outline-none focus:border-accent', props.className)} />;
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-3', disabled && 'pointer-events-none opacity-50')}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cn('mt-0.5 inline-flex h-[18px] w-8 shrink-0 items-center rounded-full p-0.5 transition-colors', checked ? 'bg-accent' : 'bg-line-strong')}
      >
        <span className={cn('size-3.5 rounded-full bg-white shadow transition-transform', checked && 'translate-x-3.5')} />
      </button>
      <span>
        <span className="block text-[13px] font-medium">{label}</span>
        {hint && <span className="block text-[12px] text-muted">{hint}</span>}
      </span>
    </label>
  );
}

export function Badge({ tone, children }: { tone: 'success' | 'warning' | 'danger' | 'muted' | 'accent'; children: ReactNode }) {
  const tones = {
    success: 'bg-success/12 text-success',
    warning: 'bg-warning/12 text-warning',
    danger: 'bg-danger-soft text-danger',
    muted: 'bg-surface-2 text-muted',
    accent: 'bg-accent-soft text-accent',
  };
  return <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium', tones[tone])}>{children}</span>;
}

export function Alert({ children, tone = 'danger', className }: { children: ReactNode; tone?: 'danger' | 'warning' | 'success'; className?: string }) {
  const tones = { danger: 'bg-danger-soft text-danger', warning: 'bg-warning/12 text-warning', success: 'bg-success/12 text-success' };
  return (
    <div className={cn('flex items-start gap-2 rounded-md px-3 py-2 text-[12.5px]', tones[tone], className)}>
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <label className={cn('grid gap-1.5', className)}>
      <span className="text-[12.5px] font-medium">{label}</span>
      {children}
      {error ? <span className="text-[12px] text-danger">{error}</span> : hint && <span className="text-[12px] text-muted">{hint}</span>}
    </label>
  );
}

export function Checkbox({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-2 text-[13px]', disabled && 'pointer-events-none opacity-60')}>
      <input type="checkbox" className="mt-0.5 accent-[var(--c-accent)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        {hint && <span className="block text-[12px] text-muted">{hint}</span>}
      </span>
    </label>
  );
}

/** Modal dialog rendered as a form: Enter submits (never during IME composition), Escape closes. */
export function Dialog({ title, onClose, onSubmit, footer, children, wide }: { title: string; onClose: () => void; onSubmit?: () => void; footer: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn('flex max-h-full w-full flex-col rounded-lg border border-line bg-surface shadow-xl', wide ? 'max-w-2xl' : 'max-w-md')}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit?.();
        }}
      >
        <header className="border-b border-line px-4 py-3">
          <h2 className="text-[13.5px] font-semibold">{title}</h2>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-4">{children}</div>
        <footer className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">{footer}</footer>
      </form>
    </div>
  );
}

/** Confirmation dialog for destructive actions. */
export function Confirm({ title, message, confirmLabel, cancelLabel, onConfirm, onClose, busy }: { title: string; message: ReactNode; confirmLabel: string; cancelLabel: string; onConfirm: () => void; onClose: () => void; busy?: boolean }) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      onSubmit={onConfirm}
      footer={
        <>
          <Button onClick={onClose}>{cancelLabel}</Button>
          <Button type="submit" variant="danger" loading={busy} autoFocus>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-[13px]">{message}</div>
    </Dialog>
  );
}

/** Locale-aware byte size (unit names come from Intl, so nothing to translate). */
export function formatBytes(n: number, locale: string): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'petabyte'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return new Intl.NumberFormat(locale, { style: 'unit', unit: units[i], unitDisplay: 'short', maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 }).format(v);
}
