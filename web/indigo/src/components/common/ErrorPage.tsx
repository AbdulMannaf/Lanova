/**
 * Shown instead of React Router's developer error screen when a page crashes or a link leads
 * nowhere. Offers the usual ways out (reload, back, home), tells the user that their files are
 * unaffected, and keeps the technical details (for bug reports) folded away with a copy button.
 */
import { useState } from 'react';
import { isRouteErrorResponse, useRouteError } from 'react-router-dom';
import { ArrowLeft, Check, ChevronDown, Copy, House, RotateCw, SearchX, TriangleAlert } from 'lucide-react';
import { Button } from './ui';
import { copyText, cn } from '../../utils/format';
import { useT } from '../../i18n';

export function ErrorPage() {
  const { t } = useT();
  const error = useRouteError();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  const details = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? `${error.name}: ${error.message}${error.stack ? `\n\n${error.stack}` : ''}`
      : String(error);
  const report = `${details}\n\nURL: ${window.location.href}\nBrowser: ${navigator.userAgent}\nTime: ${new Date().toISOString()}`;
  const Icon = notFound ? SearchX : TriangleAlert;

  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg p-4 text-fg">
      <div className="w-full max-w-lg rounded-xl border border-line bg-surface p-6 shadow-xl sm:p-8" role="alert">
        <div className={cn('mb-4 flex size-12 items-center justify-center rounded-full', notFound ? 'bg-accent-soft text-accent' : 'bg-danger-soft text-danger')}>
          <Icon className="size-6" />
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{notFound ? t('ui.errorPage.notFoundTitle') : t('ui.errorPage.title')}</h1>
        <p className="mt-2 text-[14px] text-muted">{notFound ? t('ui.errorPage.notFoundText') : t('ui.errorPage.text')}</p>
        {!notFound && <p className="mt-2 text-[13px] text-muted">{t('ui.errorPage.filesSafe')}</p>}

        <div className="mt-6 flex flex-wrap gap-2">
          {!notFound && (
            <Button variant="primary" icon={<RotateCw className="size-3.5" />} onClick={() => window.location.reload()}>
              {t('ui.errorPage.reload')}
            </Button>
          )}
          <Button variant={notFound ? 'primary' : 'secondary'} icon={<House className="size-3.5" />} onClick={() => (window.location.hash = '#/')}>
            {t('ui.errorPage.home')}
          </Button>
          {window.history.length > 1 && (
            <Button variant="ghost" icon={<ArrowLeft className="size-3.5" />} onClick={() => window.history.back()}>
              {t('ui.errorPage.back')}
            </Button>
          )}
        </div>

        {!notFound && (
          <div className="mt-6 border-t border-line pt-4">
            <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1.5 text-[12.5px] font-medium text-muted hover:text-fg">
              <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} /> {t('ui.errorPage.details')}
            </button>
            {open && (
              <div className="mt-3">
                <pre className="max-h-52 overflow-auto rounded-md border border-line bg-surface-2 p-3 font-mono text-[11.5px] whitespace-pre-wrap text-muted">{details}</pre>
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-2"
                  icon={copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                  onClick={async () => {
                    if (await copyText(report)) {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    }
                  }}
                >
                  {copied ? t('common.actions.copied') : t('ui.errorPage.copy')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
