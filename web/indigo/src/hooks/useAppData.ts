import { useServerEvents } from '../services/serverEvents';
import type { ServerAddress } from '../types';
import { useT } from '../i18n';
import { addressLabel as connectionAddressLabel, type ConnectionInfo } from '../utils/connection';
import { activityService, deviceService, shareService, storageService } from '../services';
import { setHostClient } from '../utils/hostClient';
import { useServiceQuery } from './useServiceQuery';

export const useServerInfo = () => {
  const q = useServiceQuery(() => storageService.getServerInfo(), [], ['settings']);
  if (q.data) setHostClient(q.data.client);
  return q;
};
export const useStorageInfo = () => useServiceQuery(() => storageService.getStorageInfo(), [], ['storage']);
export const useDevices = () => useServiceQuery(() => deviceService.getDevices(), [], ['devices']);
export const useActivities = (limit = 20) => useServiceQuery(() => activityService.getActivities(limit), [limit], ['activity']);
export const useShares = () => useServiceQuery(() => shareService.getShares(), [], ['shares', 'files']);

/** Server reachable right now: live event stream connected and the server reports online. */
export function useServerOnline(): boolean {
  const connected = useServerEvents((s) => s.connected);
  const server = useServerInfo().data;
  return connected && server?.status === 'online';
}

/** Translated label for a server address, depending on how this browser is connected (utils/connection.ts). */
export const addressLabel = (a: ServerAddress, info?: ConnectionInfo) => connectionAddressLabel(a, info);

/** Name shown for the app: set in the desktop app (ServerInfo.appName), else the product name. */
export function useAppName(): string {
  const { t: tt } = useT();
  const server = useServerInfo().data;
  return server?.appName?.trim() || tt('common.appName');
}

/** Browser tab title: "Lanova - NOVA-DESKTOP", so tabs of several hosts can be told apart. */
export function useWindowTitle(): string {
  const { t: tt } = useT();
  const app = useAppName();
  const device = useServerInfo().data?.hostName?.trim();
  return device ? tt('common.windowTitle', { app, device }) : app;
}
