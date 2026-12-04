/**
 * Mock backend entry point. Loaded only through dynamic import() from services/index.ts
 * when VITE_USE_MOCK_API === 'true' in a dev build, so none of it ships in production.
 */
import { MockDuplicateService } from './MockDuplicateService';
import { MockFileService } from './MockFileService';
import { MockTaskService } from './MockTaskService';
import { MockActivityService, MockAuthService, MockDeviceService, MockSettingsService, MockShareService, MockStorageService, resetMockData } from './mockServices';

export function createMockServices() {
  const fileService = new MockFileService();
  return {
    fileService,
    taskService: new MockTaskService(fileService),
    deviceService: new MockDeviceService(),
    duplicateService: new MockDuplicateService(),
    storageService: new MockStorageService(),
    activityService: new MockActivityService(),
    shareService: new MockShareService(),
    settingsService: new MockSettingsService(),
    authService: new MockAuthService(),
    resetMockData,
  };
}
