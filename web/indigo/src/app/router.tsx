import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { createHashRouter, Navigate, useLocation } from 'react-router-dom';
import { AppLayout } from '../components/layout/AppLayout';
import { LoadingState } from '../components/common/ui';
import { ErrorPage } from '../components/common/ErrorPage';
import { useAuth } from '../stores/authStore';
import OverviewPage from '../pages/OverviewPage';
import FilesPage from '../pages/FilesPage';

// Secondary pages are code-split.
const RecentPage = lazy(() => import('../pages/RecentPage'));
const RecentFoldersPage = lazy(() => import('../pages/RecentFoldersPage'));
const StarredPage = lazy(() => import('../pages/StarredPage'));
const SharedPage = lazy(() => import('../pages/SharedPage'));
const DevicesPage = lazy(() => import('../pages/DevicesPage'));
const TrashPage = lazy(() => import('../pages/TrashPage'));
const ActivityPage = lazy(() => import('../pages/ActivityPage'));
const SettingsPage = lazy(() => import('../pages/SettingsPage'));
const VolumesPage = lazy(() => import('../pages/VolumesPage'));
const DuplicatesPage = lazy(() => import('../pages/DuplicatesPage'));
const EmptyItemsPage = lazy(() => import('../pages/EmptyItemsPage'));
const LargeFilesPage = lazy(() => import('../pages/LargeFilesPage'));
const SizeMapPage = lazy(() => import('../pages/SizeMapPage'));
const ProfilePage = lazy(() => import('../pages/ProfilePage'));
const LoginPage = lazy(() => import('../pages/LoginPage'));

const s = (el: ReactNode) => <Suspense fallback={<LoadingState />}>{el}</Suspense>;

function FullScreenLoading() {
  return (
    <div className="flex h-dvh items-center justify-center bg-bg text-fg">
      <LoadingState />
    </div>
  );
}

/** Signed-in area: waits for GET /auth/me, then sends anonymous visitors to /login. */
function RequireAuth({ children }: { children: ReactNode }) {
  const status = useAuth((a) => a.status);
  const location = useLocation();
  useEffect(() => {
    // Back in the app after signing in: the stored return path has been used.
    if (status === 'authenticated' && useAuth.getState().returnTo) useAuth.setState({ returnTo: null });
  }, [status]);
  if (status === 'unknown') return <FullScreenLoading />;
  if (status === 'unauthenticated') {
    const from = location.pathname + location.search;
    if (from !== '/' && !useAuth.getState().returnTo) useAuth.setState({ returnTo: from });
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

/** Sign-in page: signed-in users go to the page they came from, or the app start page. */
function GuestOnly({ children }: { children: ReactNode }) {
  const status = useAuth((a) => a.status);
  const returnTo = useAuth((a) => a.returnTo);
  if (status === 'unknown') return <FullScreenLoading />;
  if (status === 'authenticated') return <Navigate to={returnTo && !returnTo.startsWith('/login') ? returnTo : '/'} replace />;
  return <>{children}</>;
}

/**
 * Hash routing keeps the static `dist/` portable: the Go / Ktor server only needs
 * to serve index.html and assets, no rewrite rules for deep links.
 */
export const router = createHashRouter([
  { path: '/login', element: <GuestOnly>{s(<LoginPage />)}</GuestOnly>, errorElement: <ErrorPage /> },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppLayout />
      </RequireAuth>
    ),
    errorElement: <ErrorPage />,
    children: [
      { index: true, element: <OverviewPage /> },
      { path: 'files', element: <FilesPage /> },
      { path: 'volumes', element: s(<VolumesPage />) },
      { path: 'recent', element: s(<RecentPage />) },
      { path: 'recent-folders', element: s(<RecentFoldersPage />) },
      { path: 'starred', element: s(<StarredPage />) },
      { path: 'shared', element: s(<SharedPage />) },
      { path: 'devices', element: s(<DevicesPage />) },
      { path: 'activity', element: s(<ActivityPage />) },
      { path: 'duplicates', element: s(<DuplicatesPage />) },
      { path: 'empty', element: s(<EmptyItemsPage />) },
      { path: 'large', element: s(<LargeFilesPage />) },
      { path: 'sizes', element: s(<SizeMapPage />) },
      { path: 'trash', element: s(<TrashPage />) },
      { path: 'settings', element: s(<SettingsPage />) },
      { path: 'profile', element: s(<ProfilePage />) },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);
