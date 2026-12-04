/**
 * QR code for a server address, so a phone on the same network can open it by scanning
 * (same behaviour as the Android host's QR dialog). Rendered as SVG from `qrcode-generator`
 * (bundled, works offline). Always dark modules on a white quiet zone, in light and dark
 * themes, because scanners need that contrast.
 */
import { useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Copy, QrCode as QrIcon } from 'lucide-react';
import { Modal } from './Modal';
import { Button, IconButton } from './ui';
import { copyText } from '../../utils/format';
import { toast } from '../../stores/toastStore';
import { t as tr, useT } from '../../i18n';

export function QrCode({ value, size = 224, label }: { value: string; size?: number; label: string }) {
  const { path, count } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { path: d, count: n + 8 };
  }, [value]);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${count} ${count}`} width={size} height={size} shapeRendering="crispEdges" className="rounded-md">
      <rect width={count} height={count} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

async function copyUrl(url: string) {
  (await copyText(url)) ? toast.success(tr('common.actions.copied'), url) : toast.error(tr('layout.topbar.copyFailed'), tr('layout.topbar.clipboardBlocked'));
}

export function QrDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const { t } = useT();
  return (
    <Modal
      title={t('ui.qr.title')}
      description={t('ui.qr.hint')}
      size="sm"
      onClose={onClose}
      footer={
        <>
          <Button icon={<Copy className="size-3.5" />} onClick={() => void copyUrl(url)}>
            {t('common.actions.copy')}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t('common.actions.close')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-3 py-2">
        <QrCode value={url} label={t('ui.qr.aria', { url })} />
        <p className="font-mono text-[13px] break-all text-center">{url}</p>
      </div>
    </Modal>
  );
}

/** Icon button that opens the QR dialog for an address. */
export function QrButton({ url, size = 'sm', className }: { url: string; size?: 'sm' | 'md'; className?: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton size={size} label={t('ui.qr.show', { url })} onClick={() => setOpen(true)} className={className}>
        <QrIcon className="size-3.5" />
      </IconButton>
      {open && <QrDialog url={url} onClose={() => setOpen(false)} />}
    </>
  );
}
