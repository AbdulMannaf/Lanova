import { useEffect, useState, type FormEvent } from 'react';
import { Languages, Lock, LogIn, User } from 'lucide-react';
import { Button, Card, Input } from '../components/common/ui';
import { Logo } from '../components/layout/Topbar';
import { Toaster } from '../components/common/Toaster';
import { useSettings } from '../stores/settingsStore';
import { useAuth } from '../stores/authStore';
import { ServiceError, errorMessage } from '../services/errors';
import { useT } from '../i18n';

/**
 * Standalone sign-in screen (rendered outside AppLayout). On success the auth store holds the
 * session and the router's GuestOnly guard redirects to the page the user came from.
 */
export default function LoginPage() {
  const { t, lang, i18n } = useT();
  const login = useAuth((s) => s.login);
  const update = useSettings((s) => s.update);
  const appName = t('common.appName'); // no session yet: /api/server is not readable here
  useEffect(() => {
    document.title = appName;
  }, [appName]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError(t('auth.login.missingCredentials'));
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await login(username.trim(), password);
    } catch (e) {
      if (e instanceof ServiceError && e.apiCode === 'invalid_credentials') setError(t('auth.login.invalidCredentials'));
      else if (e instanceof ServiceError && e.apiCode === 'locked') setError(t('auth.login.locked', { count: Math.max(1, Math.ceil((e.retryAfterSeconds ?? 60) / 60)) }));
      else setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg px-4 py-10 text-fg">
      <div className="w-full max-w-sm animate-slide-up sm:max-w-md">
        <div className="mb-3 flex justify-end">
          <label className="flex items-center gap-1.5 text-[12.5px] text-muted">
            <Languages className="size-3.5" aria-hidden />
            <select
              value={lang}
              onChange={(e) => update({ language: e.target.value })}
              aria-label={t('common.language.label')}
              className="rounded-md border border-line bg-surface px-1.5 py-1 text-[12.5px] text-fg outline-none hover:border-accent/50 focus:border-accent"
            >
              {i18n.languages().map((l) => (
                <option key={l.code} value={l.code}>
                  {l.nativeName}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="mb-6 flex justify-center">
          <Logo name={appName} />
        </div>
        <Card className="p-5 shadow-sm sm:p-7">
          <h1 className="text-lg font-semibold tracking-tight">{t('auth.login.title')}</h1>
          <p className="mt-0.5 mb-5 text-[13px] text-muted">{t('auth.login.subtitle')}</p>
          <form onSubmit={onSubmit} className="grid gap-4" noValidate>
            <label className="grid gap-1.5">
              <span className="text-[12.5px] font-medium">{t('auth.login.username')}</span>
              <Input
                icon={<User className="size-3.5" />}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoFocus
                placeholder={t('auth.login.username')}
                aria-invalid={!!error && !username.trim()}
              />
            </label>
            <label className="grid gap-1.5">
              <span className="text-[12.5px] font-medium">{t('auth.login.password')}</span>
              <Input
                icon={<Lock className="size-3.5" />}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder={t('auth.login.password')}
                aria-invalid={!!error && !password}
              />
            </label>
            {error && (
              <p role="alert" className="rounded-md bg-danger-soft px-2.5 py-1.5 text-[12.5px] text-danger">
                {error}
              </p>
            )}
            <Button type="submit" variant="primary" loading={loading} icon={<LogIn className="size-3.5" />} className="mt-1 h-9 w-full">
              {t('auth.login.submit')}
            </Button>
          </form>
          <p className="mt-4 border-t border-line pt-3 text-center text-[12px] text-muted">{t('auth.login.firstTime')}</p>
        </Card>
      </div>
      <Toaster />
    </div>
  );
}
