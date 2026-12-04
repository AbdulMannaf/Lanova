import { CircleQuestionMark, Laptop, Monitor, Smartphone, Tablet } from 'lucide-react';
import type { Device, DeviceStatus } from '../../types';
import { cn } from '../../utils/format';
import { t } from '../../i18n';

export function DeviceIcon({ kind, className }: { kind: Device['kind']; className?: string }) {
  const I = kind === 'desktop' ? Monitor : kind === 'laptop' ? Laptop : kind === 'phone' ? Smartphone : kind === 'tablet' ? Tablet : CircleQuestionMark;
  return <I className={cn('shrink-0', className ?? 'size-4')} strokeWidth={1.75} />;
}

export const STATUS_META: Record<DeviceStatus, { label: string; dot: string; tone: 'success' | 'warning' | 'neutral' | 'danger' }> = {
  // `label` is a getter so it is translated at render time in the current language.
  online: { get label() { return t('ui.deviceStatus.online'); }, dot: 'bg-success', tone: 'success' },
  idle: { get label() { return t('ui.deviceStatus.idle'); }, dot: 'bg-warning', tone: 'warning' },
  offline: { get label() { return t('ui.deviceStatus.offline'); }, dot: 'bg-faint', tone: 'neutral' },
  blocked: { get label() { return t('ui.deviceStatus.blocked'); }, dot: 'bg-danger', tone: 'danger' },
};

export function StatusDot({ status, pulse }: { status: DeviceStatus | 'online'; pulse?: boolean }) {
  return (
    <span className="relative flex size-2 shrink-0">
      {pulse && status === 'online' && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-50" />}
      <span className={cn('relative inline-flex size-2 rounded-full', STATUS_META[status].dot)} />
    </span>
  );
}
