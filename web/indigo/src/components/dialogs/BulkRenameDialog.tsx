import { useMemo, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button, Input } from '../common/ui';
import { FileIcon } from '../files/FileIcon';
import type { DialogRequest } from '../../stores/dialogStore';
import { planBulkRename, type BulkRenameMode } from '../../utils/bulkRename';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';

type R = Extract<DialogRequest, { type: 'bulkRename' }>;

const PREVIEW = 100;

/** Renames several items at once: a name template with a counter, or a prefix and suffix. */
export function BulkRenameDialog({ r }: { r: R }) {
  const { t } = useT();
  const [mode, setMode] = useState<BulkRenameMode>('template');
  const [template, setTemplate] = useState('{name} {n}');
  const [start, setStart] = useState(1);
  const [digits, setDigits] = useState(String(r.items.length).length);
  const [prefix, setPrefix] = useState('');
  const [suffix, setSuffix] = useState('');
  const plans = useMemo(() => planBulkRename(r.items, { mode, template, start, digits, prefix, suffix }), [r.items, mode, template, start, digits, prefix, suffix]);
  const errors = plans.filter((p) => p.error).length;
  const changes = plans.filter((p) => p.name !== p.item.name).length;
  const ok = !errors && changes > 0;
  const submit = () => ok && r.resolve(Object.fromEntries(plans.filter((p) => p.name !== p.item.name).map((p) => [p.item.id, p.name])));
  const field = 'mb-1 block text-[12.5px] font-medium text-muted';
  return (
    <Modal
      title={t('actions.bulkRename.title', { count: r.items.length })}
      onClose={() => r.resolve(null)}
      onSubmit={submit}
      submitDisabled={!ok}
      size="lg"
      footer={
        <>
          <Button onClick={() => r.resolve(null)}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!ok}>{t('actions.bulkRename.confirm', { count: changes })}</Button>
        </>
      }
    >
      <div className="mb-3 grid grid-cols-2 gap-1 rounded-md border border-line p-0.5 text-[12.5px]" role="radiogroup" aria-label={t('actions.bulkRename.mode')}>
        {(['template', 'affix'] as const).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cn('h-8 rounded px-2 font-medium', mode === m ? 'bg-accent-soft text-accent' : 'text-muted hover:text-fg')}>
            {t(`actions.bulkRename.modes.${m}`)}
          </button>
        ))}
      </div>
      {mode === 'template' ? (
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_6rem_6rem]">
          <div className="min-w-0">
            <label htmlFor="br-template" className={field}>{t('actions.bulkRename.template')}</label>
            <Input id="br-template" value={template} onChange={(e) => setTemplate(e.target.value)} autoFocus className="w-full" />
          </div>
          <div>
            <label htmlFor="br-start" className={field}>{t('actions.bulkRename.start')}</label>
            <Input id="br-start" type="number" min={0} value={start} onChange={(e) => setStart(Math.max(0, Number(e.target.value) || 0))} className="w-full" />
          </div>
          <div>
            <label htmlFor="br-digits" className={field}>{t('actions.bulkRename.digits')}</label>
            <Input id="br-digits" type="number" min={1} max={9} value={digits} onChange={(e) => setDigits(Math.min(9, Math.max(1, Number(e.target.value) || 1)))} className="w-full" />
          </div>
          <p className="text-[12px] text-muted sm:col-span-3">{t('actions.bulkRename.templateHint')}</p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor="br-prefix" className={field}>{t('actions.bulkRename.prefix')}</label>
            <Input id="br-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} autoFocus className="w-full" />
          </div>
          <div className="min-w-0">
            <label htmlFor="br-suffix" className={field}>{t('actions.bulkRename.suffix')}</label>
            <Input id="br-suffix" value={suffix} onChange={(e) => setSuffix(e.target.value)} className="w-full" />
          </div>
          <p className="text-[12px] text-muted sm:col-span-2">{t('actions.bulkRename.affixHint')}</p>
        </div>
      )}
      <p className="mt-4 mb-1.5 text-[12.5px] font-medium text-muted">{t('actions.bulkRename.preview')}</p>
      <ul className="max-h-64 divide-y divide-line overflow-auto rounded-md border border-line" aria-label={t('actions.bulkRename.preview')}>
        {plans.slice(0, PREVIEW).map((p) => (
          <li key={p.item.id} className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-[12.5px]">
            <FileIcon item={p.item} className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-muted" title={p.item.name}>{p.item.name}</span>
            <ArrowRight className="size-3.5 shrink-0 text-faint" />
            <span className={cn('min-w-0 flex-1 truncate', p.error ? 'text-danger' : p.name === p.item.name ? 'text-faint' : 'font-medium')} title={p.error === 'invalid' ? (p.message ?? undefined) : p.error ? t('actions.bulkRename.duplicate') : p.name}>
              {p.name || '—'}
            </span>
          </li>
        ))}
      </ul>
      {plans.length > PREVIEW && <p className="mt-1 text-[12px] text-faint">{t('actions.bulkRename.more', { count: plans.length - PREVIEW })}</p>}
      {errors > 0 && <p className="mt-2 text-[12px] text-danger">{plans.some((p) => p.error === 'duplicate') ? t('actions.bulkRename.duplicate') : (plans.find((p) => p.error)?.message ?? '')}</p>}
    </Modal>
  );
}
