import { TriangleExclamationPoint, CircleCheck, Info, X, CircleX } from 'lucide-react';
import { useToasts } from '../../stores/toastStore';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';

const icons = {
  success: <CircleCheck className="size-4 text-success" />,
  error: <CircleX className="size-4 text-danger" />,
  info: <Info className="size-4 text-accent" />,
  warning: <TriangleExclamationPoint className="size-4 text-warning" />,
};

export function Toaster() {
  const { toasts, dismiss } = useToasts();
  const { t: tr } = useT();
  return (
    <div className="pointer-events-none fixed right-3 bottom-3 left-3 z-[90] flex flex-col items-end gap-2 sm:left-auto" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cn('pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-lg border border-line bg-elevated px-3.5 py-3 shadow-lg shadow-black/20 animate-slide-up')}>
          <div className="mt-0.5">{icons[t.kind]}</div>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium">{t.title}</p>
            {t.description && <p className="mt-0.5 text-[12.5px] break-words text-muted">{t.description}</p>}
          </div>
          {t.action && (
            <button
              className="rounded px-1.5 py-0.5 text-[12.5px] font-medium text-accent hover:bg-accent-soft"
              onClick={() => {
                t.action!.onClick();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="text-faint hover:text-fg" aria-label={tr('ui.dismiss')} onClick={() => dismiss(t.id)}>
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
