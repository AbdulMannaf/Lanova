/**
 * Service registry. Components import services from here and never touch JSON or fetch directly.
 *
 * - Production builds always use the REST services.
 * - Dev uses REST too (Vite proxies /api to the local backend), unless VITE_USE_MOCK_API === 'true'
 *   (`npm run dev:mock`). The mock backend is loaded with a dynamic import() behind that flag, so
 *   neither the mock services nor the mock JSON are bundled into production builds.
 *
 * `initServices()` must resolve before the app renders (see main.tsx).
 */
import type { ActivityService, AuthService, DeviceService, DuplicateService, TaskService, FileService, SettingsService, ShareService, StorageService } from './types';
import { ApiActivityService, ApiAuthService, ApiDeviceService, ApiDuplicateService, ApiFileService, ApiTaskService, ApiSettingsService, ApiShareService, ApiStorageService } from './api/ApiServices';
import { HttpClient } from './api/http';

export const USE_MOCK_API: boolean = !import.meta.env.PROD && import.meta.env.VITE_USE_MOCK_API === 'true';
export const API_BASE = (import.meta.env.VITE_API_BASE_URL || `${window.location.origin}/api`).replace(/\/+$/, '');

export const http = new HttpClient(API_BASE);

export let fileService: FileService;
export let deviceService: DeviceService;
export let duplicateService: DuplicateService;
export let taskService: TaskService;
export let storageService: StorageService;
export let activityService: ActivityService;
export let shareService: ShareService;
export let settingsService: SettingsService;
export let authService: AuthService;
/** Mock mode only: restores the original mock data. */
export let resetMockData: (() => void) | null = null;

let ready: Promise<void> | null = null;

export function initServices(): Promise<void> {
  return (ready ??= (async () => {
    if (USE_MOCK_API) {
      const m = (await import('./mock')).createMockServices();
      ({ fileService, deviceService, duplicateService, taskService, storageService, activityService, shareService, settingsService, authService } = m);
      resetMockData = m.resetMockData;
      return;
    }
    fileService = new ApiFileService(http);
    deviceService = new ApiDeviceService(http);
    duplicateService = new ApiDuplicateService(http);
    taskService = new ApiTaskService(http);
    storageService = new ApiStorageService(http);
    activityService = new ApiActivityService(http);
    shareService = new ApiShareService(http, API_BASE);
    settingsService = new ApiSettingsService();
    authService = new ApiAuthService(http);
  })());
}

export type { FileService, DeviceService, DuplicateService, TaskService, StorageService, ActivityService, ShareService, SettingsService, AuthService };
