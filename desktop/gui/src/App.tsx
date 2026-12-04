import { useState } from 'react';
import { Database, History, Info, Server, Settings, ShieldCheck, Users } from 'lucide-react';
import { cn } from './ui';
import { useT } from './i18n';
import { displayName, usePreferences } from './prefs';
import ServerPage from './pages/ServerPage';
import ActivityPage from './pages/ActivityPage';
import SettingsPage from './pages/SettingsPage';
import UsersPage from './pages/UsersPage';
import RolesPage from './pages/RolesPage';
import DatabasePage from './pages/DatabasePage';
import AboutPage from './pages/AboutPage';

// Pages are added here as later stages land (Tasks, Logs).
// Labels are translation keys, resolved in render so a language switch applies instantly.
const pages = [
  { id: 'server', label: 'desktop.nav.server', icon: Server, el: <ServerPage /> },
  { id: 'users', label: 'desktop.nav.users', icon: Users, el: <UsersPage /> },
  { id: 'roles', label: 'desktop.nav.roles', icon: ShieldCheck, el: <RolesPage /> },
  { id: 'database', label: 'desktop.nav.database', icon: Database, el: <DatabasePage /> },
  { id: 'activity', label: 'desktop.nav.activity', icon: History, el: <ActivityPage /> },
  { id: 'settings', label: 'desktop.nav.settings', icon: Settings, el: <SettingsPage /> },
  { id: 'about', label: 'desktop.nav.about', icon: Info, el: <AboutPage /> },
] as const;

type PageId = (typeof pages)[number]['id'];

export default function App() {
  const { t } = useT();
  usePreferences(); // re-render when the application name changes
  const [page, setPage] = useState<PageId>('server');
  const current = pages.find((p) => p.id === page)!;
  return (
    <div className="flex h-full">
      <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-surface px-2 py-3">
        <div className="mb-4 flex items-center gap-2 px-2">
          <img src="./favicon.svg" alt="" className="size-6" />
          <span className="truncate text-[15px] font-semibold tracking-tight">{displayName()}</span>
        </div>
        <nav className="grid gap-0.5">
          {pages.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPage(p.id)}
              className={cn(
                'flex h-8 items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors',
                page === p.id ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-hover hover:text-fg',
              )}
            >
              <p.icon className="size-4" />
              {t(p.label)}
            </button>
          ))}
        </nav>
        <p className="mt-auto px-2 text-[11.5px] text-faint">{t('desktop.nav.hint')}</p>
      </aside>
      <main className="min-w-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-3xl px-6 py-5">
          <h1 className="mb-4 text-lg font-semibold tracking-tight">{t(current.label)}</h1>
          {current.el}
        </div>
      </main>
    </div>
  );
}
