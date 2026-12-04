import { useEffect, type ReactNode } from 'react';
import { useSettings } from '../stores/settingsStore';
import { useAuth } from '../stores/authStore';

/** App-wide initialisation: loads persisted settings (theme, locale) and the session. */
export function Providers({ children }: { children: ReactNode }) {
  const load = useSettings((s) => s.load);
  const check = useAuth((s) => s.check);
  useEffect(() => {
    void load();
    void check();
  }, [load, check]);
  return <>{children}</>;
}
