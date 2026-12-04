import type { AppSettings } from '../types';
import { i18n, t } from '../i18n';

type DateOpts = Pick<AppSettings, 'dateFormat' | 'timeFormat'>;

// Locale comes from the active UI language (i18n meta "intl"), formats from the user's settings.
let current: DateOpts = { dateFormat: 'medium', timeFormat: '24h' };
export function setDateOptions(o: DateOpts) {
  current = { dateFormat: o.dateFormat, timeFormat: o.timeFormat };
}

export function relativeTime(iso: string, now = Date.now()): string {
  const diff = (now - Date.parse(iso)) / 1000;
  const rtf = new Intl.RelativeTimeFormat(i18n.meta.intl, { numeric: 'auto' });
  const abs = Math.abs(diff);
  if (abs < 45) return rtf.format(0, 'second');
  if (abs < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(-Math.round(diff / 86400), 'day');
  if (abs < 86400 * 365) return rtf.format(-Math.round(diff / (86400 * 30)), 'month');
  return rtf.format(-Math.round(diff / (86400 * 365)), 'year');
}

export function formatDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const { dateFormat, timeFormat } = current;
  const language = i18n.meta.intl;
  if (dateFormat === 'relative') return relativeTime(iso);
  const time = withTime ? { hour: '2-digit', minute: '2-digit', hour12: timeFormat === '12h' } as const : {};
  if (dateFormat === 'iso') {
    const p = (n: number) => String(n).padStart(2, '0');
    const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return withTime ? `${base} ${new Intl.DateTimeFormat(language, time).format(d)}` : base;
  }
  const style = { short: { dateStyle: 'short' }, medium: { dateStyle: 'medium' }, long: { dateStyle: 'long' } }[dateFormat] as Intl.DateTimeFormatOptions;
  if (!withTime) return new Intl.DateTimeFormat(language, style).format(d);
  return `${new Intl.DateTimeFormat(language, style).format(d)}, ${new Intl.DateTimeFormat(language, time).format(d)}`;
}

export function formatDuration(fromIso: string, to = Date.now()): string {
  let s = Math.max(0, Math.floor((to - Date.parse(fromIso)) / 1000));
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return t('common.units.duration.dh', { d, h });
  if (h) return t('common.units.duration.hm', { h, m });
  return t('common.units.duration.m', { m });
}

export async function copyText(text: string): Promise<boolean> {
  // navigator.clipboard requires a secure context; LAN http:// URLs are not secure, so fall back.
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function cn(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(' ');
}
