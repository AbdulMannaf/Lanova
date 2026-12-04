import type { ServerAddress, ServerInfo } from '../types';
import { t } from '../i18n';

/**
 * Whether this browser runs on the host device itself, which decides how addresses are labelled.
 *
 * The server decides (`ServerInfo.client.isHost`, docs/API.md): only it knows the real TCP peer
 * address and every address of every network interface (IPv4 and IPv6, several adapters).
 * The browser cannot tell on its own: a phone opening http://192.168.1.5:7468 and the host
 * opening the same URL look identical from the page.
 *
 * Fallback (older servers without `client`): a loopback hostname means the host; anything else
 * is treated as another device.
 */
export type AccessMode = 'local' | 'remote';

/** What the helpers need from ServerInfo (pass `useServerInfo().data`). */
export type ConnectionInfo = Pick<ServerInfo, 'addresses' | 'client'> | null | undefined;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const isLoopback = (hostname: string) => LOOPBACK.has(hostname) || hostname.endsWith('.localhost') || /^127\./.test(hostname);

/** Host and port of a URL with an explicit default port, so `http://h` and `http://h:80` compare equal. */
function hostPort(url: string | URL): { hostname: string; port: string } | null {
  try {
    const u = typeof url === 'string' ? new URL(url) : url;
    return { hostname: u.hostname.toLowerCase(), port: u.port || (u.protocol === 'https:' ? '443' : '80') };
  } catch {
    return null;
  }
}

export function accessMode(info?: ConnectionInfo, location: Location = window.location): AccessMode {
  if (typeof info?.client?.isHost === 'boolean') return info.client.isHost ? 'local' : 'remote';
  return isLoopback(location.hostname.toLowerCase()) ? 'local' : 'remote';
}

/** True when this address is the one the page is opened through (loopback names count as one). */
export function isCurrentConnection(a: ServerAddress, location: Location = window.location): boolean {
  const target = hostPort(a.url);
  const here = hostPort(location.href);
  if (!target || !here || target.port !== here.port) return false;
  return target.hostname === here.hostname || (isLoopback(target.hostname) && isLoopback(here.hostname));
}

export interface AddressDescription {
  /** "This Device", "Host Device" or "Network". */
  label: string;
  /** "(only on the host)" for localhost addresses seen from another device. */
  hint?: string;
  /** The page is opened through this address. */
  current: boolean;
}

/** Translated description of a server address; call at render time. */
export function describeAddress(a: ServerAddress, info?: ConnectionInfo, location: Location = window.location): AddressDescription {
  const current = isCurrentConnection(a, location);
  if (a.kind !== 'localhost') return { label: t('connection.network'), current };
  return accessMode(info, location) === 'local'
    ? { label: t('connection.thisDevice'), current }
    : { label: t('connection.hostDevice'), hint: t('connection.onlyOnHost'), current };
}

/** One-line label: "Host Device (only on the host) · Current connection". */
export function addressLabel(a: ServerAddress, info?: ConnectionInfo, location: Location = window.location): string {
  const d = describeAddress(a, info, location);
  return [d.hint ? `${d.label} ${d.hint}` : d.label, d.current ? t('connection.current') : ''].filter(Boolean).join(' · ');
}

/** Name for the host device: "This Device" when the page runs on the host, else "Host Device". */
export const hostDeviceLabel = (info?: ConnectionInfo, location: Location = window.location) =>
  accessMode(info, location) === 'local' ? t('connection.thisDevice') : t('connection.hostDevice');
