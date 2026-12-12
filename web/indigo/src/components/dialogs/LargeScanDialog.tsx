import { useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/ui';
import { MinSizeInput, saveMinSize, savedMinSize } from '../files/MinSizeInput';
import type { DialogRequest } from '../../stores/dialogStore';
import { useT } from '../../i18n';

type R = Extract<DialogRequest, { type: 'largeScan' }>;

/** Minimum size for a large files scan started from a menu. */
export function LargeScanDialog({ r }: { r: R }) {
  const { t } = useT();
  const [initial] = useState(savedMinSize);
  const [bytes, setBytes] = useState<number | null>(initial);
  const submit = () => {
    if (!bytes) return;
    saveMinSize(bytes);
    r.resolve(bytes);
  };
  return (
    <Modal
      title={t('duplicates.largeItems.find')}
      description={t('duplicates.largeItems.dialogHint', { name: r.name })}
      onClose={() => r.resolve(null)}
      onSubmit={submit}
      submitDisabled={!bytes}
      size="sm"
      footer={
        <>
          <Button onClick={() => r.resolve(null)}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!bytes}>{t('duplicates.dialog.start')}</Button>
        </>
      }
    >
      <label htmlFor="large-min" className="mb-1.5 block text-[12.5px] font-medium text-muted">{t('duplicates.largeItems.minSize')}</label>
      <MinSizeInput id="large-min" initial={initial} onChange={setBytes} />
      {!bytes && <p className="mt-1.5 text-[12px] text-danger">{t('duplicates.largeItems.minSizeRange')}</p>}
    </Modal>
  );
}
