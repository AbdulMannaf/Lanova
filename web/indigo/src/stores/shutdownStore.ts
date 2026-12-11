/**
 * "Shut down the host when tasks finish" (docs/API.md "Shutting down the host"). The host waits
 * for its own tasks; this browser first waits for its own uploads and downloads, then sends the
 * request.
 */
import { create } from 'zustand';
import { storageService } from '../services';
import { emitChange } from '../services/events';
import { errorMessage } from '../services/errors';
import { toast } from './toastStore';
import { useUi } from './uiStore';
import { t } from '../i18n';

const localBusy = () => useUi.getState().transfers.some((x) => (x.kind === 'upload' || x.kind === 'download') && (x.status === 'running' || x.status === 'paused'));

export const useShutdown = create<{ waitingLocal: boolean }>(() => ({ waitingLocal: false }));

let unsubscribe: (() => void) | null = null;

async function send() {
  try {
    await storageService.scheduleShutdown(true);
    toast.info(t('layout.shutdown.scheduled'), t('layout.shutdown.scheduledHint'));
  } catch (e) {
    toast.error(t('layout.shutdown.failed'), errorMessage(e));
  } finally {
    emitChange('settings');
  }
}

export function scheduleShutdown() {
  if (!localBusy()) return void send();
  useShutdown.setState({ waitingLocal: true });
  unsubscribe?.();
  unsubscribe = useUi.subscribe(() => {
    if (localBusy()) return;
    stopWaiting();
    void send();
  });
}

function stopWaiting() {
  unsubscribe?.();
  unsubscribe = null;
  useShutdown.setState({ waitingLocal: false });
}

export async function cancelShutdown(pending: boolean) {
  stopWaiting();
  if (!pending) return;
  try {
    await storageService.cancelShutdown();
    toast.success(t('layout.shutdown.cancelled'));
  } catch (e) {
    toast.error(t('layout.shutdown.failed'), errorMessage(e));
  } finally {
    emitChange('settings');
  }
}
