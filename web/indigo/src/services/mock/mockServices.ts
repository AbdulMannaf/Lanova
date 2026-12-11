import type { Activity, AccessLevel, AppSettings, AuthSession, Share, SharePermission, ShutdownState, StorageInfo } from '../../types';
import type { UndoUnavailableReason, UserActivity, UserActivityType, ActivityService, AuthService, DeviceService, ShareService, StorageService } from '../types';
import { LocalSettingsService } from '../localSettings';
import { READ_PERMISSIONS, WRITE_PERMISSIONS } from '../../utils/permissions';
import { ServiceError } from '../errors';
import { emitChange } from '../events';
import { db, delay } from './db';
import { makeId } from '../../utils/files';
import { t as tr } from '../../i18n';

const AUTH_KEY = 'lanova.mockAuth';

export class MockDeviceService implements DeviceService {
  async getDevices() {
    await delay();
    return db.devices.map((d) => ({ ...d }));
  }
  async getDevice(id: string) {
    await delay(60);
    const d = db.devices.find((x) => x.id === id);
    if (!d) throw new ServiceError('NOT_FOUND', tr('service.notFound.device'));
    return { ...d };
  }
  private mutate(id: string, fn: (d: (typeof db.devices)[number]) => void) {
    const d = db.devices.find((x) => x.id === id);
    if (!d) throw new ServiceError('NOT_FOUND', tr('service.notFound.device'));
    if (d.isCurrent || d.isHost) throw new ServiceError('FORBIDDEN', tr('service.device.protected'));
    fn(d);
    db.persist();
    emitChange('devices');
  }
  async disconnectDevice(id: string) {
    await delay();
    this.mutate(id, (d) => {
      if (d.status === 'blocked') throw new ServiceError('INVALID', tr('service.device.blocked'));
      d.status = 'offline';
    });
  }
  async blockDevice(id: string) {
    await delay();
    this.mutate(id, (d) => {
      d.status = 'blocked';
      d.accessLevel = 'none';
    });
  }
  async unblockDevice(id: string) {
    await delay();
    this.mutate(id, (d) => {
      d.status = 'offline';
      d.accessLevel = 'read-only';
    });
  }
  async setDeviceAccess(id: string, level: AccessLevel) {
    await delay();
    this.mutate(id, (d) => (d.accessLevel = level));
  }
}

export class MockStorageService implements StorageService {
  async getStorageInfo(): Promise<StorageInfo> {
    await delay(100);
    const delta = db.currentBytes() - db.initialBytes;
    const used = Math.max(0, db.storage.usedBytes + delta);
    let files = 0;
    let folders = 0;
    for (const i of db.items.values()) {
      if (i.isTrashed) continue;
      if (i.type === 'file') files++;
      else folders++;
    }
    return {
      totalBytes: db.storage.totalBytes,
      usedBytes: used,
      freeBytes: db.storage.totalBytes - used,
      rootLabel: db.storage.rootLabel,
      breakdown: db.storage.breakdown.map((b, i) => ({ kind: b.kind as StorageInfo['breakdown'][number]['kind'], bytes: i === db.storage.breakdown.length - 1 ? Math.max(0, b.bytes + delta) : b.bytes })),
      volumes: db.storage.volumes.map((v) => ({ ...v, kind: v.kind as StorageInfo['volumes'][number]['kind'], access: v.access as AccessLevel })),
      fileCount: files,
      folderCount: folders,
    };
  }
  async getServerInfo() {
    await delay(60);
    const s = db.server;
    return {
      ...s,
      platform: s.platform as 'windows',
      status: s.status as 'online',
      addresses: s.addresses.map((a) => ({ ...a, kind: a.kind as 'ipv4' | 'localhost' })),
      currentUser: { ...s.currentUser, accessLevel: db.accessLevel as AccessLevel },
      webThemes: { available: ['aurora', 'indigo', 'meridian', 'neon'], default: 'aurora' },
      // Demo: a browser opened at localhost counts as running on the (pretend) host.
      client: (() => {
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
        return { ip: local ? '127.0.0.1' : '192.168.1.23', isHost: local, canReveal: local };
      })(),
      shutdown: { available: true, pending: this.shutdown ? { ...this.shutdown } : null },
    };
  }

  /** Demo shutdown: only the state is kept, nothing is switched off. */
  private shutdown: ShutdownState | null = null;
  async getShutdown() {
    await delay(40);
    return this.shutdown ? { ...this.shutdown } : null;
  }
  async scheduleShutdown(afterTasks: boolean) {
    await delay(80);
    if (this.shutdown) throw new ServiceError('CONFLICT', tr('service.api.already_scheduled'), undefined, { apiCode: 'already_scheduled', status: 409 });
    const now = Date.now();
    this.shutdown = { afterTasks, requestedBy: db.server.currentUser.name, requestedAt: new Date(now).toISOString(), startsAt: afterTasks ? null : new Date(now + 60_000).toISOString() };
    return { ...this.shutdown };
  }
  async cancelShutdown() {
    await delay(60);
    if (!this.shutdown) throw new ServiceError('NOT_FOUND', tr('service.notFound.item'));
    this.shutdown = null;
  }
}

export class MockActivityService implements ActivityService {
  async getActivities(limit = 50) {
    await delay(100);
    return db.activities.slice(0, limit).map((a) => ({ ...a }));
  }

  async getMyActivity(limit = 100): Promise<UserActivity[]> {
    await delay(120);
    const out: UserActivity[] = [];
    for (const a of db.activities) {
      const type = userType(a);
      if (!type) continue;
      const item = db.get(a.itemId);
      const reason = undoBlocker(a, type);
      out.push({
        id: a.id,
        type,
        itemName: item?.name ?? a.itemName,
        itemType: a.itemType,
        location: item ? db.location(item) : tr('service.home'),
        timestamp: a.timestamp,
        device: a.device,
        details: a.details,
        undo: reason ? { available: false, reason } : { available: true },
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  async undoActivity(id: string) {
    await delay();
    const a = db.activities.find((x) => x.id === id);
    const type = a && userType(a);
    if (!a || !type) throw new ServiceError('NOT_FOUND', tr('service.notFound.item'), undefined, { apiCode: 'undo_unavailable', status: 404 });
    if (undoBlocker(a, type)) throw new ServiceError('CONFLICT', tr('service.generic'), undefined, { apiCode: 'undo_unavailable', status: 409 });
    const it = db.get(a.itemId)!;
    const stamp = new Date().toISOString();
    switch (type) {
      case 'rename': {
        const prev = /Renamed from "(.+)"/.exec(a.details ?? '')?.[1];
        if (prev) {
          it.name = prev;
          it.extension = prev.includes('.') ? prev.split('.').pop()!.toLowerCase() : it.extension;
        }
        break;
      }
      case 'move':
        // Simulated: the mock keeps no original parent, so the item stays where it is.
        break;
      case 'trash':
        delete it.isTrashed;
        delete it.trashedAt;
        break;
      default: // upload, copy, create_folder → new item goes to the trash
        it.isTrashed = true;
        it.trashedAt = stamp;
    }
    it.modifiedAt = stamp;
    undone.add(id);
    saveUndone();
    db.persist();
    emitChange('files', 'activity', 'storage');
  }
}

// ---------- Simulated undo for the mock activity log ----------
const UNDO_KEY = 'lanova.mockUndo.v1';
const undone = new Set<string>(loadUndone());
function loadUndone(): string[] {
  try {
    return JSON.parse(localStorage.getItem(UNDO_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}
function saveUndone() {
  try {
    localStorage.setItem(UNDO_KEY, JSON.stringify([...undone]));
  } catch {
    /* ignore */
  }
}

/** Maps the legacy mock activity types onto the /activity/mine vocabulary (shares are not listed). */
function userType(a: Activity): UserActivityType | null {
  switch (a.type) {
    case 'delete':
      return /permanent/i.test(a.details ?? '') ? 'delete_permanent' : 'trash';
    case 'share':
      return null;
    default:
      return a.type;
  }
}

function undoBlocker(a: Activity, type: UserActivityType): UndoUnavailableReason | null {
  if (type === 'download' || type === 'delete_permanent' || type === 'restore') return 'irreversible';
  if (undone.has(a.id)) return 'already_undone';
  const it = db.get(a.itemId);
  if (!it) return 'missing';
  // Only the newest entry for an item can be undone; anything later means it changed since.
  const newest = db.activities.find((x) => x.itemId === a.itemId && userType(x) !== 'download' && x.type !== 'share');
  if (newest && newest.id !== a.id) return 'changed';
  if (type === 'trash' ? !it.isTrashed : it.isTrashed) return 'changed';
  if (type === 'create_folder' && db.children(it.id, true).length > 0) return 'changed';
  return null;
}

const genToken = () => Array.from({ length: 10 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)]).join('');

export class MockShareService implements ShareService {
  async getShares() {
    await delay();
    const n = Date.now();
    return db.shares
      .filter((s) => db.items.has(s.itemId))
      .map((s) => ({ ...s, status: s.status === 'active' && s.expiresAt && Date.parse(s.expiresAt) < n ? 'expired' : s.status, item: db.view(db.get(s.itemId)!, true) }) as Share);
  }
  async createShare(itemId: string, permission: SharePermission, expiresInDays: number | null) {
    await delay();
    const item = db.get(itemId);
    if (!item) throw new ServiceError('NOT_FOUND', tr('service.notFound.item'));
    if (db.accessLevel === 'read-only') throw new ServiceError('FORBIDDEN', tr('service.share.readOnly'));
    const t = Date.now();
    const share: Share = {
      id: makeId('s'),
      itemId,
      token: genToken(),
      permission,
      status: 'active',
      createdAt: new Date(t).toISOString(),
      expiresAt: expiresInDays ? new Date(t + expiresInDays * 86400000).toISOString() : null,
      sharedWith: tr('service.share.anyoneWithLink'),
      accessCount: 0,
    };
    db.shares.unshift(share);
    item.isShared = true;
    db.log('share', item, `Shared (${permission})`);
    db.persist();
    emitChange('shares', 'files', 'activity');
    return share;
  }
  async updateShare(id: string, patch: Partial<Pick<Share, 'permission' | 'status'>>) {
    await delay(80);
    const s = db.shares.find((x) => x.id === id);
    if (!s) throw new ServiceError('NOT_FOUND', tr('service.notFound.share'));
    Object.assign(s, patch);
    db.persist();
    emitChange('shares');
  }
  async removeShare(id: string) {
    await delay();
    const s = db.shares.find((x) => x.id === id);
    if (!s) throw new ServiceError('NOT_FOUND', tr('service.notFound.share'));
    db.shares = db.shares.filter((x) => x.id !== id);
    if (!db.shares.some((x) => x.itemId === s.itemId)) {
      const it = db.get(s.itemId);
      if (it) it.isShared = false;
    }
    db.persist();
    emitChange('shares', 'files');
  }
  getShareLink(share: Share) {
    // Deliberately a non-routable scheme: links are simulated in mock mode.
    return `lanova-sim://${db.server.addresses[1]?.url.replace(/^https?:\/\//, '') ?? 'host'}/s/${share.token}`;
  }
}

/** Per-browser settings plus the mock-only simulated access level. */
export class MockSettingsService extends LocalSettingsService {
  async getSettings(): Promise<AppSettings> {
    const s = await super.getSettings();
    db.accessLevel = s.simulatedAccessLevel ?? 'read-write';
    return s;
  }
  async saveSettings(s: AppSettings) {
    db.accessLevel = s.simulatedAccessLevel ?? 'read-write';
    await super.saveSettings(s);
    emitChange('storage', 'files');
  }
  async resetSettings() {
    db.accessLevel = 'read-write';
    return super.resetSettings();
  }
}

/** Mock mode accepts any non-empty credentials. Permissions follow the simulated access level. */
export class MockAuthService implements AuthService {
  private signedIn = (() => {
    try {
      return sessionStorage.getItem(AUTH_KEY) ?? null;
    } catch {
      return null;
    }
  })();
  private displayName = (() => {
    try {
      return sessionStorage.getItem(AUTH_KEY + '.displayName') ?? null;
    } catch {
      return null;
    }
  })();
  private session(username: string): AuthSession {
    const u = db.server.currentUser;
    const name = username || u.name;
    const display = this.displayName || (username ? username : u.name);
    const readOnly = db.accessLevel === 'read-only';
    return {
      csrfToken: 'mock-csrf',
      user: {
        id: 'mock-user',
        username: name,
        displayName: display,
        initials: this.displayName || username ? initialsOf(display) : u.initials,
        roles: [{ id: 'owner', name: u.role }],
        permissions: readOnly ? READ_PERMISSIONS : [...READ_PERMISSIONS, ...WRITE_PERMISSIONS],
        accessLevel: readOnly ? 'read-only' : 'read-write',
        isRoot: false,
      },
    };
  }
  async login(username: string, password: string) {
    await delay(250);
    if (!username.trim() || !password) throw new ServiceError('UNAUTHENTICATED', 'Invalid username or password', undefined, { apiCode: 'invalid_credentials', status: 401 });
    this.signedIn = username.trim();
    try {
      sessionStorage.setItem(AUTH_KEY, this.signedIn);
    } catch {
      /* ignore */
    }
    return this.session(this.signedIn);
  }
  async logout() {
    await delay(80);
    this.signedIn = null;
    this.displayName = null;
    try {
      sessionStorage.removeItem(AUTH_KEY);
      sessionStorage.removeItem(AUTH_KEY + '.displayName');
    } catch {
      /* ignore */
    }
  }
  async me() {
    await delay(60);
    return this.signedIn === null ? null : this.session(this.signedIn);
  }
  async updateProfile(displayName: string) {
    await delay(150);
    const name = displayName.trim();
    if (this.signedIn === null) throw new ServiceError('UNAUTHENTICATED', 'Not signed in', undefined, { apiCode: 'unauthenticated', status: 401 });
    if (!name || name.length > 64) throw new ServiceError('INVALID', 'Invalid display name', undefined, { apiCode: 'invalid_displayName', status: 400 });
    this.displayName = name;
    try {
      sessionStorage.setItem(AUTH_KEY + '.displayName', name);
    } catch {
      /* ignore */
    }
    return this.session(this.signedIn);
  }
  /** Mock mode accepts any current password; only the new one's length is checked. */
  async changePassword(_currentPassword: string, newPassword: string) {
    await delay(250);
    if (this.signedIn === null) throw new ServiceError('UNAUTHENTICATED', 'Not signed in', undefined, { apiCode: 'unauthenticated', status: 401 });
    if (!newPassword) // same rule as the server: only empty passwords are refused
       throw new ServiceError('INVALID', 'Password too weak', undefined, { apiCode: 'weak_password', status: 400 });
  }
}

const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase() || '??';

export function resetMockData() {
  db.reset();
  undone.clear();
  saveUndone();
  emitChange('files', 'devices', 'shares', 'activity', 'storage');
}
