import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '../../utils/format';
import { IconButton } from './ui';
import { useT } from '../../i18n';

interface ModalProps {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  /**
   * Primary action. When set, the dialog is a real `<form>`: Enter (outside textareas and
   * IME composition) and the footer's `type="submit"` button both call it.
   */
  onSubmit?: () => void;
  /** Primary action unavailable (disabled / invalid): Enter does nothing. */
  submitDisabled?: boolean;
}

/** Enter in a field submits the form; buttons, links and textareas keep their own Enter. */
function submitOnEnter(e: ReactKeyboardEvent<HTMLFormElement>) {
  if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.nativeEvent.isComposing || e.keyCode === 229) return; // IME composition (e.g. Hindi input methods)
  const target = e.target as HTMLElement;
  if (target.closest('textarea, button, a[href], summary, [role=button], [role=menuitem], [role=option], [contenteditable=true]')) return;
  if (target instanceof HTMLInputElement && ['checkbox', 'radio', 'file', 'button', 'submit', 'reset'].includes(target.type)) return;
  e.preventDefault();
  e.currentTarget.requestSubmit();
}

const sizes = { sm: 'max-w-sm', md: 'max-w-md', lg: 'max-w-xl', xl: 'max-w-3xl' };

export function Modal({ title, description, icon, onClose, children, footer, size = 'md', className, onSubmit, submitDisabled }: ModalProps) {
  const { t } = useT();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      }
      if (e.key === 'Tab' && el) {
        const f = [...el.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => !x.hasAttribute('disabled'));
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) {
          e.preventDefault();
          f[f.length - 1].focus();
        } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
          e.preventDefault();
          f[0].focus();
        }
      }
    };
    el?.addEventListener('keydown', onKey);
    return () => {
      el?.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, []);

  const submitRef = useRef({ onSubmit, submitDisabled });
  submitRef.current = { onSubmit, submitDisabled };

  const body = (
    <>
      {title && (
        <div className="flex items-start gap-3 px-5 pt-4 pb-3">
          {icon && <div className="mt-0.5 shrink-0">{icon}</div>}
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold">{title}</h2>
            {description && <div className="mt-1 text-[13px] text-muted">{description}</div>}
          </div>
          <IconButton label={t('common.actions.close')} size="sm" data-close onClick={onClose} className="-mr-1.5 -mt-0.5">
            <X className="size-4" />
          </IconButton>
        </div>
      )}
      {children && <div className="min-h-0 flex-1 overflow-auto px-5 pb-4">{children}</div>}
      {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
    </>
  );

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 p-0 backdrop-blur-[2px] animate-fade sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        className={cn('flex max-h-[92vh] w-full flex-col rounded-t-xl border border-line bg-elevated shadow-2xl animate-slide-up sm:rounded-xl', sizes[size], className)}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {onSubmit ? (
          <form
            noValidate
            className="contents"
            onKeyDown={submitOnEnter}
            onSubmit={(e) => {
              e.preventDefault();
              // Only the explicit submit button or Enter (no submitter) submits; other buttons are type="button".
              const submitter = (e.nativeEvent as SubmitEvent).submitter;
              if (submitter && submitter.getAttribute('type') !== 'submit') return;
              const cur = submitRef.current;
              if (!cur.submitDisabled) cur.onSubmit?.();
            }}
          >
            {body}
          </form>
        ) : (
          body
        )}
      </div>
    </div>,
    document.body,
  );
}
