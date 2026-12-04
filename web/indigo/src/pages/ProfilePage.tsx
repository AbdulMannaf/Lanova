import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Check, Eye, EyeOff, KeyRound, Lock, Save, ShieldCheck, UserRound } from 'lucide-react';
import { Badge, Button, Card, Input, PageHeader } from '../components/common/ui';
import { useAuth, currentAccessLevel, useCan } from '../stores/authStore';
import { toast } from '../stores/toastStore';
import { ServiceError, errorMessage } from '../services/errors';
import { READ_PERMISSIONS, WRITE_PERMISSIONS } from '../utils/permissions';
import { t as tr, useT } from '../i18n';

const KNOWN_PERMISSIONS = [...READ_PERMISSIONS, ...WRITE_PERMISSIONS, 'devices.manage', 'activity.viewAll'];

/** Readable name for a permission id (`files.rename` → `profile.permissions.names.files_rename`); unknown ids are shown as they are. */
const permissionName = (id: string) => (KNOWN_PERMISSIONS.includes(id) ? tr(`profile.permissions.names.${id.replace('.', '_')}`) : id);

const lockedMinutes = (e: ServiceError) => Math.max(1, Math.ceil((e.retryAfterSeconds ?? 60) / 60));

/** Enter inside an IME composition confirms the composition; it must not submit the form. */
function ignoreImeEnter(e: KeyboardEvent<HTMLFormElement>) {
  if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 border-b border-line px-4 py-3.5 last:border-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <p className="text-[13px] font-medium">{label}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-muted sm:justify-end">{children}</div>
    </div>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-md bg-danger-soft px-2.5 py-1.5 text-[12.5px] text-danger">
      {children}
    </p>
  );
}

function DisplayNameForm({ current }: { current: string }) {
  const { t } = useT();
  const updateProfile = useAuth((s) => s.updateProfile);
  const [name, setName] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => setName(current), [current]);
  const dirty = name.trim() !== current;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const value = name.trim();
    if (!value) return setError(t('profile.account.displayNameRequired'));
    if (!dirty) return;
    setError(null);
    setSaving(true);
    try {
      await updateProfile(value);
      toast.success(tr('profile.account.saved'));
    } catch (e) {
      setError(e instanceof ServiceError && e.apiCode === 'invalid_displayName' ? t('profile.account.invalidDisplayName') : errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={onSubmit} onKeyDown={ignoreImeEnter} className="grid gap-2 border-b border-line px-4 py-3.5" noValidate>
      <label htmlFor="profile-display-name" className="text-[13px] font-medium">
        {t('profile.account.displayName')}
      </label>
      <p className="-mt-1 text-[12px] text-muted">{t('profile.account.displayNameHint')}</p>
      <div className="flex flex-wrap gap-2">
        <Input id="profile-display-name" className="min-w-0 flex-1" value={name} maxLength={64} autoComplete="name" onChange={(e) => setName(e.target.value)} aria-invalid={!!error} />
        <Button type="submit" variant="primary" loading={saving} disabled={!dirty} icon={<Save className="size-3.5" />}>
          {t('profile.account.save')}
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
    </form>
  );
}

function PasswordForm({ username }: { username: string }) {
  const { t } = useT();
  const changePassword = useAuth((s) => s.changePassword);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const mismatch = !!confirm && next !== confirm;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!current || !next || !confirm) return setError(t('profile.password.missing'));
    if (next !== confirm) return setError(t('profile.password.mismatch'));
    setError(null);
    setSaving(true);
    try {
      await changePassword(current, next);
      setCurrent('');
      setNext('');
      setConfirm('');
      toast.success(tr('profile.password.changed'), tr('profile.password.otherDevicesSignedOut'));
    } catch (e) {
      if (e instanceof ServiceError && e.apiCode === 'wrong_password') setError(t('profile.password.wrongPassword'));
      else if (e instanceof ServiceError && e.apiCode === 'weak_password') setError(t('profile.password.weakPassword'));
      else if (e instanceof ServiceError && e.apiCode === 'locked') setError(t('profile.password.locked', { count: lockedMinutes(e) }));
      else setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const type = show ? 'text' : 'password';
  return (
    <form onSubmit={onSubmit} onKeyDown={ignoreImeEnter} className="grid gap-4 p-4" noValidate>
      {/* Lets password managers attach the new password to this account. */}
      <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
      <label className="grid gap-1.5">
        <span className="text-[12.5px] font-medium">{t('profile.password.current')}</span>
        <Input icon={<Lock className="size-3.5" />} type={type} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" aria-invalid={!!error && !current} />
      </label>
      <label className="grid gap-1.5">
        <span className="text-[12.5px] font-medium">{t('profile.password.new')}</span>
        <Input icon={<KeyRound className="size-3.5" />} type={type} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" aria-invalid={!!error && !next} />
      </label>
      <label className="grid gap-1.5">
        <span className="text-[12.5px] font-medium">{t('profile.password.confirm')}</span>
        <Input icon={<KeyRound className="size-3.5" />} type={type} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" aria-invalid={mismatch} aria-describedby={mismatch ? 'profile-password-mismatch' : undefined} />
        {mismatch && (
          <span id="profile-password-mismatch" className="text-[12px] text-danger">
            {t('profile.password.mismatch')}
          </span>
        )}
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={() => setShow((v) => !v)} aria-pressed={show} icon={show ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}>
          {show ? t('profile.password.hide') : t('profile.password.show')}
        </Button>
        <Button type="submit" variant="primary" loading={saving} icon={<Check className="size-3.5" />}>
          {t('profile.password.submit')}
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
      <p className="text-[12px] text-muted">{t('profile.password.note')}</p>
    </form>
  );
}

/** Own account only: display name, read-only roles/permissions, password. User and role administration is desktop-only. */
export default function ProfilePage() {
  const { t } = useT();
  const user = useAuth((s) => s.user);
  useCan(); // re-render when the user or the simulated access level changes
  const access = currentAccessLevel();
  if (!user) return null;

  return (
    <div className="pb-10">
      <PageHeader icon={<UserRound className="size-4" />} title={t('profile.title')} description={t('profile.description')} />
      <div className="mx-auto grid max-w-3xl gap-8 p-4 md:p-6">
        <section>
          <h2 className="text-[15px] font-semibold">{t('profile.account.title')}</h2>
          <p className="mt-0.5 mb-3 text-[12.5px] text-muted">{t('profile.account.description')}</p>
          <Card>
            <DisplayNameForm current={user.displayName} />
            <Row label={t('profile.account.username')}>
              <code className="font-mono text-[12.5px]">{user.username}</code>
            </Row>
            <Row label={t('profile.account.roles')}>
              {user.roles.length ? user.roles.map((r) => <Badge key={r.id}>{r.name}</Badge>) : <span>{user.isRoot ? t('layout.topbar.rootRole') : t('layout.topbar.noRole')}</span>}
            </Row>
            <Row label={t('profile.account.accessLevel')}>
              <Badge tone={access === 'read-write' ? 'success' : access === 'read-only' ? 'warning' : 'danger'}>
                {access === 'read-write' ? <ShieldCheck className="size-3" /> : access === 'read-only' ? <Eye className="size-3" /> : null} {t(`common.access.${access}`)}
              </Badge>
            </Row>
            <div className="grid gap-2 px-4 py-3.5">
              <p className="text-[13px] font-medium">{t('profile.permissions.title')}</p>
              {user.isRoot ? (
                <p className="text-[12.5px] text-muted">{t('profile.permissions.all')}</p>
              ) : user.permissions.length ? (
                <ul className="flex flex-wrap gap-1.5" aria-label={t('profile.permissions.title')}>
                  {user.permissions.map((p) => (
                    <li key={p}>
                      <Badge tone={WRITE_PERMISSIONS.includes(p) ? 'accent' : 'neutral'} title={p}>
                        {permissionName(p)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12.5px] text-muted">{t('profile.permissions.none')}</p>
              )}
              <p className="text-[12px] text-faint">{t('profile.permissions.managedOnHost')}</p>
            </div>
          </Card>
        </section>
        <section>
          <h2 className="text-[15px] font-semibold">{t('profile.password.title')}</h2>
          <p className="mt-0.5 mb-3 text-[12.5px] text-muted">{t('profile.password.description')}</p>
          <Card>
            <PasswordForm username={user.username} />
          </Card>
        </section>
      </div>
    </div>
  );
}
