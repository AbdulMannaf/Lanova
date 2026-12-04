import { create } from 'zustand';
import type { AccessLevel, AuthSession, AuthUser } from '../types';
import { authService, http, USE_MOCK_API } from '../services';
import { useSettings } from './settingsStore';
import { READ_PERMISSIONS, WRITE_PERMISSIONS, type Permission } from '../utils/permissions';

export type AuthStatus = 'unknown' | 'authenticated' | 'unauthenticated';

interface AuthStore {
  status: AuthStatus;
  user: AuthUser | null;
  csrfToken: string | null;
  /** Hash path to return to after signing in (set when a session expires). */
  returnTo: string | null;
  /** Calls GET /auth/me once on start. */
  check: () => Promise<void>;
  login: (username: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  /** PATCH /auth/me; the store takes the returned user and CSRF token. */
  updateProfile: (displayName: string) => Promise<AuthUser>;
  /** POST /auth/password; this session stays signed in. */
  changePassword: (current: string, next: string) => Promise<void>;
  /** Session ended server-side: forget the user and go to the sign-in page. */
  expire: () => void;
}

let checking: Promise<void> | null = null;

const currentHashPath = () => window.location.hash.replace(/^#/, '') || '/';

function goToLogin() {
  if (!currentHashPath().startsWith('/login')) window.location.hash = '#/login';
}

export const useAuth = create<AuthStore>((set, get) => ({
  status: 'unknown',
  user: null,
  csrfToken: null,
  returnTo: null,
  check: () =>
    (checking ??= (async () => {
      try {
        apply(await authService.me());
      } catch {
        // Network or server error: treat as signed out; the sign-in page reports errors on submit.
        apply(null);
      }
    })()),
  login: async (username, password) => {
    const s = await authService.login(username, password);
    apply(s);
    return s.user;
  },
  updateProfile: async (displayName) => {
    const s = await authService.updateProfile(displayName);
    apply(s);
    return s.user;
  },
  changePassword: async (current, next) => {
    await authService.changePassword(current, next);
    // Refresh the session (the server may rotate the CSRF token); keep it when that fails.
    try {
      const s = await authService.me();
      if (s) apply(s);
    } catch {
      /* keep the current session state */
    }
  },
  logout: async () => {
    try {
      await authService.logout();
    } finally {
      set({ status: 'unauthenticated', user: null, csrfToken: null, returnTo: null });
      goToLogin();
    }
  },
  expire: () => {
    if (get().status === 'unauthenticated' && !get().user) return;
    const path = currentHashPath();
    set({ status: 'unauthenticated', user: null, csrfToken: null, returnTo: path.startsWith('/login') ? get().returnTo : path });
    goToLogin();
  },
}));

function apply(s: AuthSession | null) {
  useAuth.setState(s ? { status: 'authenticated', user: s.user, csrfToken: s.csrfToken } : { status: 'unauthenticated', user: null, csrfToken: null });
}

http.configure({
  csrfToken: () => useAuth.getState().csrfToken,
  onUnauthenticated: () => useAuth.getState().expire(),
});

/**
 * Central permission check for the UI (the server enforces permissions anyway).
 * Mock mode follows the simulated access level from Settings.
 */
export function can(p: Permission): boolean {
  if (USE_MOCK_API) return READ_PERMISSIONS.includes(p) || useSettings.getState().settings.simulatedAccessLevel !== 'read-only';
  const u = useAuth.getState().user;
  if (!u) return false;
  return u.isRoot || u.permissions.includes(p);
}

/** Re-renders when the user or the simulated access level changes. Returns `can`. */
export function useCan() {
  useAuth((s) => s.user);
  useSettings((s) => s.settings.simulatedAccessLevel);
  return can;
}

/** Access level shown in the UI: the session's, or the simulated one in mock mode. */
export function currentAccessLevel(): AccessLevel {
  if (USE_MOCK_API) return useSettings.getState().settings.simulatedAccessLevel === 'read-only' ? 'read-only' : 'read-write';
  const u = useAuth.getState().user;
  if (!u) return 'none';
  return u.isRoot ? 'read-write' : u.accessLevel;
}

/** True when the user has no write permission at all (shown as "read-only"). */
export function isReadOnlyUser(): boolean {
  return !WRITE_PERMISSIONS.some((p) => can(p as Permission));
}
