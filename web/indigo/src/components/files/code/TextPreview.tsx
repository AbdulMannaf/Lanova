/**
 * Preview of text-like files (lazy chunk): syntax-highlighted code, rendered Markdown with a
 * Source tab, and plain text with line numbers and optional wrapping. Read-only; editing is
 * the FileEditor.
 */
import { Suspense, lazy, useMemo, useState } from 'react';
import { WrapText } from 'lucide-react';
import { renderMarkdown } from './markdown';
import { LoadingState } from '../../common/ui';
import { cn } from '../../../utils/format';
import { useT } from '../../../i18n';

const CodeMirror = lazy(() => import('./CodeMirror'));

export const isMarkdown = (ext: string) => ['md', 'markdown', 'mdx'].includes(ext.toLowerCase());

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick} className={cn('rounded px-2.5 py-1 text-[12.5px] font-medium', active ? 'bg-white/15 text-white' : 'text-white/60 hover:text-white')}>
      {children}
    </button>
  );
}

export default function TextPreview({ name, ext, text, kind }: { name: string; ext: string; text: string; kind: 'code' | 'text' }) {
  const { t } = useT();
  const md = isMarkdown(ext);
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered');
  const [wrap, setWrap] = useState(kind === 'text');
  const html = useMemo(() => (md ? renderMarkdown(text) : ''), [md, text]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 py-1.5" role="tablist">
        {md && (
          <>
            <Tab active={mode === 'rendered'} onClick={() => setMode('rendered')}>{t('files.preview.rendered')}</Tab>
            <Tab active={mode === 'source'} onClick={() => setMode('source')}>{t('files.preview.source')}</Tab>
          </>
        )}
        {(!md || mode === 'source') && (
          <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)} className={cn('ml-auto inline-flex items-center gap-1.5 rounded px-2 py-1 text-[12px]', wrap ? 'bg-white/15 text-white' : 'text-white/60 hover:text-white')}>
            <WrapText className="size-3.5" /> {t('files.editor.wrap')}
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 px-3 pb-3">
        {md && mode === 'rendered' ? (
          <div className="h-full overflow-auto">
            <article className="prose-md mx-auto max-w-3xl rounded-lg bg-surface p-6 text-[14px] text-fg shadow-2xl md:p-8" dangerouslySetInnerHTML={{ __html: html }} />
          </div>
        ) : (
          <div className="mx-auto h-full max-w-5xl overflow-hidden rounded-lg border border-line shadow-2xl">
            <Suspense fallback={<div className="h-full bg-surface"><LoadingState /></div>}>
              <CodeMirror value={text} ext={ext} readOnly wrap={wrap} label={t('files.preview.contentOf', { name })} />
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}
