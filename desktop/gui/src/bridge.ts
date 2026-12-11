import { i18n, t } from './i18n';

/**
 * Typed access to the Go Bridge (internal/gui/gui.go) exposed by Wails as
 * window.go.gui.Bridge, and to Wails runtime events.
 */
export type ServerState = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

export interface Address {
  label: string;
  url: string;
  kind: 'localhost' | 'ipv4';
  ip: string;
  port: number;
  interface?: string;
}

export interface ServerStatus {
  state: ServerState;
  port: number;
  bind: string[] | null;
  startedAt?: string;
  error?: string;
  addresses: Address[] | null;
  webUI: boolean;
}

export interface ServerSettings {
  port: number;
  bindAddresses: string[] | null;
  autoOpenBrowser: boolean;
  autoStart: boolean;
  /** Start Lanova (minimised) when the user signs in to the computer. */
  startOnBoot: boolean;
}

export interface NetInterface {
  name: string;
  ip: string;
  loopback: boolean;
  linkLocal: boolean;
}

export interface About {
  version: string;
  hostName: string;
  platformLabel: string;
  configFile: string;
  dataDir: string;
  database: string;
  logDir: string;
  cacheDir: string;
}

export type ThemePref = 'system' | 'light' | 'dark';

export interface Preferences {
  language: string;
  theme: ThemePref;
  /** Display name for the desktop window and the web interface ("" = product name). */
  appName: string;
  /** Web interface theme the server serves (web/<theme>/); applies when browsers reload. */
  webTheme: string;
}

export interface ActivityEntry {
  id: number;
  at: string;
  type: string;
  actor: string;
  message: string;
  details?: Record<string, unknown>;
}

interface BridgeApi {
  Status(): Promise<ServerStatus>;
  Start(): Promise<ServerStatus>;
  Stop(): Promise<ServerStatus>;
  Restart(): Promise<ServerStatus>;
  ServerSettings(): Promise<ServerSettings>;
  SaveServerSettings(s: ServerSettings): Promise<ServerSettings>;
  Interfaces(): Promise<NetInterface[] | null>;
  About(): Promise<About>;
  Activity(limit: number): Promise<ActivityEntry[] | null>;
  CopyText(s: string): Promise<void>;
  OpenURL(u: string): Promise<void>;
  OpenFolder(which: 'config' | 'data' | 'logs' | 'cache'): Promise<void>;
  Preferences(): Promise<Preferences>;
  SavePreferences(p: Preferences): Promise<Preferences>;
  WebThemes(): Promise<string[] | null>;
  /** "Allow shutting down this device from the browser" (lanova.json server.allowRemoteShutdown). */
  RemoteShutdown(): Promise<boolean>;
  SetRemoteShutdown(on: boolean): Promise<boolean>;
  Users(): Promise<UserDTO[] | null>;
  SaveUser(id: number, input: UserInput): Promise<UserDTO>;
  DeleteUser(id: number): Promise<void>;
  UsesDefaultPassword(): Promise<boolean>;
  Roles(): Promise<RoleDTO[] | null>;
  SaveRole(id: number, input: RoleInput): Promise<number>;
  DeleteRole(id: number): Promise<void>;
  Permissions(): Promise<PermissionInfo[] | null>;
  SetPermissionLabel(id: string, name: string): Promise<void>;
  Volumes(): Promise<Volume[] | null>;
  PickFolder(title: string): Promise<string>;
  DatabaseInfo(): Promise<DatabaseInfo>;
  TestDatabase(t: DBTarget): Promise<void>;
  MigrateDatabase(t: DBTarget, clearTarget: boolean): Promise<MigrateResult>;
  BackupDatabase(): Promise<string>;
  RestoreDatabase(): Promise<string>;
}

export interface Scope {
  kind: 'all' | 'path';
  path?: string;
}

export interface UserDTO {
  id: number;
  username: string;
  displayName: string;
  enabled: boolean;
  isRoot: boolean;
  allPermissions: boolean;
  roleIds: number[] | null;
  scopes: Scope[] | null;
  createdAt: string;
}

export interface UserInput {
  username: string;
  displayName: string;
  /** Required for new users; '' keeps the current password when editing. */
  password: string;
  enabled: boolean;
  allPermissions: boolean;
  roleIds: number[];
  scopes: Scope[];
}

export interface RoleDTO {
  id: number;
  /** Stable id, never shown. */
  slug: string;
  name: string;
  description: string;
  builtin: boolean;
  permissions: string[] | null;
  userCount: number;
}

export interface RoleInput {
  name: string;
  description: string;
  permissions: string[];
}

export interface PermissionInfo {
  id: string;
  /** Administrator-defined display name ('' = translated built-in name). */
  name: string;
}

export interface Volume {
  mountPath: string;
  label: string;
  kind: 'internal' | 'removable' | 'system' | 'network';
  fileSystem: string;
  totalBytes: number;
  freeBytes: number;
  readOnly: boolean;
}

export interface DBTarget {
  driver: string;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  params: string;
  path: string;
}

export interface DBDriver {
  id: string;
  name: string;
  defaultPort: number;
  needsServer: boolean;
}

export interface DatabaseInfo {
  driver: string;
  location: string;
  schemaVersion: number;
  latestVersion: number;
  drivers: DBDriver[] | null;
  target: DBTarget;
}

export interface MigrateResult {
  tables: { name: string; rows: number }[] | null;
  durationMs: number;
  restartRequired: boolean;
}

/** Payload of the db:migrate runtime event. */
export interface MigrateProgress {
  table: string;
  done: number;
  total: number;
}

declare global {
  interface Window {
    go?: { gui?: { Bridge?: BridgeApi } };
    runtime?: { EventsOn(name: string, cb: (...data: unknown[]) => void): () => void };
  }
}

export const bridge = new Proxy({} as BridgeApi, {
  get: (_t, method: keyof BridgeApi) => (...args: unknown[]) => {
    const b = window.go?.gui?.Bridge;
    if (!b) return Promise.reject(new Error(t('desktop.errors.bridgeUnavailable')));
    return (b[method] as (...a: unknown[]) => Promise<unknown>)(...args);
  },
});

export function onEvent<T>(name: string, cb: (data: T) => void): () => void {
  return window.runtime?.EventsOn(name, (d) => cb(d as T)) ?? (() => {});
}

interface UiError {
  key: string;
  params?: Record<string, string | number>;
  message: string;
  problems?: { key: string; params?: Record<string, string | number>; message: string }[];
}

const translate = (key: string, message: string, params?: Record<string, string | number>) =>
  i18n.exists(key) ? t(key, params) : message;

/**
 * Turns a Bridge error into translated text. Go returns JSON {key, params, message, problems}
 * (internal/uierr); known keys come from desktop.json "errors", unknown ones fall back to the
 * English message from Go.
 */
export function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  let u: UiError;
  try {
    u = JSON.parse(raw) as UiError;
    if (!u || typeof u.key !== 'string') return raw;
  } catch {
    return raw;
  }
  if (u.problems?.length) return u.problems.map((p) => translate(`desktop.errors.config.${p.key}`, p.message, p.params)).join(' ');
  return translate(`desktop.errors.${u.key}`, u.message, u.params);
}
