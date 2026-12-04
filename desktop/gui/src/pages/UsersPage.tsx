import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_PASSWORD } from './ServerPage';
import { FolderPlus, HardDrive, KeyRound, Pencil, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import { bridge, errorText, type RoleDTO, type Scope, type UserDTO, type Volume } from '../bridge';
import { Alert, Badge, Button, Card, Checkbox, Confirm, Dialog, Field, Input, Toggle, formatBytes } from '../ui';
import { useT } from '../i18n';

const sameScopes = (s: Scope[] | null) => s ?? [];
const hasAll = (s: Scope[]) => s.some((x) => x.kind === 'all');
const paths = (s: Scope[]) => s.filter((x) => x.kind === 'path' && x.path).map((x) => x.path!);

export default function UsersPage() {
  const { t } = useT();
  const [users, setUsers] = useState<UserDTO[] | null>(null);
  const [roles, setRoles] = useState<RoleDTO[]>([]);
  const [defaultPw, setDefaultPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserDTO | 'new' | null>(null);
  const [deleting, setDeleting] = useState<UserDTO | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [u, r, d] = await Promise.all([bridge.Users(), bridge.Roles(), bridge.UsesDefaultPassword()]);
      setUsers(u ?? []);
      setRoles(r ?? []);
      setDefaultPw(d);
    } catch (e) {
      setError(errorText(e));
      setUsers((u) => u ?? []);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const toggleEnabled = async (u: UserDTO) => {
    setError(null);
    try {
      await bridge.SaveUser(u.id, {
        username: u.username,
        displayName: u.displayName,
        password: '',
        enabled: !u.enabled,
        allPermissions: u.allPermissions,
        roleIds: u.roleIds ?? [],
        scopes: sameScopes(u.scopes),
      });
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.DeleteUser(deleting.id);
      setDeleting(null);
      await load();
    } catch (e) {
      setError(errorText(e));
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  };

  if (!users) return <p className="text-muted">{t('common.states.loading')}</p>;
  const root = users.find((u) => u.isRoot);

  const locationSummary = (u: UserDTO) => {
    const s = sameScopes(u.scopes);
    if (u.isRoot || hasAll(s)) return t('desktop.users.locations.all');
    const p = paths(s);
    if (p.length === 0) return t('desktop.users.locations.none');
    if (p.length <= 2) return p.join(', ');
    return t('desktop.users.locations.summary', { first: p.slice(0, 2).join(', '), count: p.length - 2 });
  };
  const roleSummary = (u: UserDTO) => {
    if (u.allPermissions) return t('desktop.users.allPermissions');
    const names = (u.roleIds ?? []).map((id) => roles.find((r) => r.id === id)?.name).filter(Boolean);
    return names.length ? names.join(', ') : t('desktop.users.noRoles');
  };

  return (
    <div className="grid gap-4">
      {defaultPw && root && (
        <div className="flex items-center gap-3 rounded-lg border border-warning/40 bg-warning/12 px-4 py-3 text-warning">
          <KeyRound className="size-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold">{t('desktop.users.defaultPassword.title')}</p>
            <p className="text-[12.5px]">{t('desktop.users.defaultPassword.body', { username: root.username })}</p>
            <p className="font-mono text-[12.5px]">{t('desktop.users.defaultPassword.credentials', { username: root.username, password: DEFAULT_PASSWORD })}</p>
          </div>
          <Button variant="primary" onClick={() => setEditing(root)}>
            {t('desktop.users.defaultPassword.action')}
          </Button>
        </div>
      )}
      <Card
        title={t('desktop.users.title')}
        description={t('desktop.users.description')}
        actions={
          <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setEditing('new')}>
            {t('desktop.users.add')}
          </Button>
        }
      >
        {error && <Alert className="mb-3">{error}</Alert>}
        {users.length === 0 ? (
          <p className="text-[12.5px] text-muted">{t('desktop.users.empty')}</p>
        ) : (
          <ul className="grid gap-1.5">
            {users.map((u) => (
              <li key={u.id} className="flex items-center gap-3 rounded-md border border-line bg-surface-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium">{u.displayName || u.username}</span>
                    <span className="text-[12px] text-muted">{u.username}</span>
                    {u.isRoot && (
                      <Badge tone="accent">
                        <ShieldCheck className="size-3" />
                        {t('desktop.users.builtinAdmin')}
                      </Badge>
                    )}
                    <Badge tone={u.enabled ? 'success' : 'muted'}>{u.enabled ? t('desktop.users.enabled') : t('desktop.users.disabled')}</Badge>
                  </div>
                  <div className="mt-0.5 truncate text-[12px] text-muted">
                    {roleSummary(u)} · {locationSummary(u)}
                  </div>
                </div>
                {!u.isRoot && (
                  <Button variant="ghost" onClick={() => toggleEnabled(u)}>
                    {u.enabled ? t('desktop.users.disable') : t('desktop.users.enable')}
                  </Button>
                )}
                <button type="button" title={t('desktop.users.edit')} onClick={() => setEditing(u)} className="inline-flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg">
                  <Pencil className="size-3.5" />
                </button>
                {!u.isRoot && (
                  <button type="button" title={t('common.actions.delete')} onClick={() => setDeleting(u)} className="inline-flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-danger">
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editing && (
        <UserEditor
          user={editing === 'new' ? null : editing}
          roles={roles}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
      {deleting && (
        <Confirm
          title={t('desktop.users.deleteConfirm.title')}
          message={t('desktop.users.deleteConfirm.body', { name: deleting.displayName || deleting.username })}
          confirmLabel={t('common.actions.delete')}
          cancelLabel={t('common.actions.cancel')}
          busy={busy}
          onConfirm={remove}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

function UserEditor({ user, roles, onClose, onSaved }: { user: UserDTO | null; roles: RoleDTO[]; onClose: () => void; onSaved: () => void }) {
  const { t, i18n } = useT();
  const isNew = !user;
  const isRoot = !!user?.isRoot;
  const [username, setUsername] = useState(user?.username ?? '');
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [enabled, setEnabled] = useState(user?.enabled ?? true);
  const [allPerms, setAllPerms] = useState(user ? user.allPermissions : true);
  const [roleIds, setRoleIds] = useState<number[]>(user?.roleIds ?? []);
  const initial = sameScopes(user?.scopes ?? null);
  const [all, setAll] = useState(isRoot || hasAll(initial));
  const [selected, setSelected] = useState<string[]>(paths(initial));
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    bridge
      .Volumes()
      .then((v) => setVolumes(v ?? []))
      .catch(() => setVolumes([]));
  }, []);

  const volumePaths = new Set(volumes.map((v) => v.mountPath));
  const folders = selected.filter((p) => !volumePaths.has(p));
  const togglePath = (p: string, on: boolean) => setSelected((s) => (on ? (s.includes(p) ? s : [...s, p]) : s.filter((x) => x !== p)));
  const noLocations = !all && selected.length === 0;

  const addFolder = async () => {
    try {
      const p = await bridge.PickFolder(t('desktop.users.locations.pickTitle'));
      if (p) togglePath(p, true);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const submit = async () => {
    const errs: Record<string, string> = {};
    if (!username.trim()) errs.username = t('desktop.users.form.usernameRequired');
    else if (/[\s/\\:*?"<>|]/.test(username.trim())) errs.username = t('desktop.errors.auth.invalid.username');
    if (isNew && !password) errs.password = t('desktop.users.form.passwordRequired');
    if (password && password !== confirm) errs.confirm = t('desktop.users.form.passwordMismatch');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    setError(null);
    const scopes: Scope[] = isRoot ? [{ kind: 'all' }] : [...(all ? [{ kind: 'all' as const }] : []), ...selected.map((path) => ({ kind: 'path' as const, path }))];
    try {
      await bridge.SaveUser(user?.id ?? 0, {
        username: username.trim(),
        displayName: displayName.trim(),
        password,
        enabled: isRoot ? true : enabled,
        allPermissions: allPerms,
        roleIds,
        scopes,
      });
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      wide
      title={isNew ? t('desktop.users.form.createTitle') : t('desktop.users.form.editTitle', { name: user!.displayName || user!.username })}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={onClose}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy}>
            {isNew ? t('desktop.users.form.create') : t('common.actions.save')}
          </Button>
        </>
      }
    >
      <div className="grid gap-5">
        {error && <Alert>{error}</Alert>}
        {isRoot && <Alert tone="warning">{t('desktop.users.form.rootNote')}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('desktop.users.form.username')} error={errors.username}>
            <Input autoFocus value={username} maxLength={64} autoComplete="off" onChange={(e) => setUsername(e.target.value)} />
          </Field>
          <Field label={t('desktop.users.form.displayName')} hint={t('desktop.users.form.displayNameHint')}>
            <Input value={displayName} maxLength={80} onChange={(e) => setDisplayName(e.target.value)} />
          </Field>
          <Field label={t('desktop.users.form.password')} error={errors.password} hint={isNew ? undefined : t('desktop.users.form.passwordKeep')}>
            <Input type="password" value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label={t('desktop.users.form.confirm')} error={errors.confirm}>
            <Input type="password" value={confirm} autoComplete="new-password" onChange={(e) => setConfirm(e.target.value)} />
          </Field>
        </div>

        {!isRoot && <Toggle checked={enabled} onChange={setEnabled} label={t('desktop.users.form.enabled')} hint={t('desktop.users.form.enabledHint')} />}

        <div className="grid gap-2">
          <span className="text-[12.5px] font-medium">{t('desktop.users.form.permissions')}</span>
          <Checkbox checked={allPerms || isRoot} disabled={isRoot} onChange={setAllPerms} label={t('desktop.users.form.allPermissions')} hint={t('desktop.users.form.allPermissionsHint')} />
          {!isRoot && (
            <div className="grid gap-1.5 rounded-md border border-line bg-surface-2 p-3">
              <span className="text-[12px] font-medium text-muted">{t('desktop.users.form.roles')}</span>
              {allPerms && <span className="text-[12px] text-muted">{t('desktop.users.form.rolesRedundant')}</span>}
              {roles.length === 0 && <span className="text-[12px] text-muted">{t('desktop.roles.empty')}</span>}
              {roles.map((r) => (
                <Checkbox
                  key={r.id}
                  checked={roleIds.includes(r.id)}
                  onChange={(on) => setRoleIds((ids) => (on ? [...ids, r.id] : ids.filter((x) => x !== r.id)))}
                  label={r.name}
                  hint={r.description || undefined}
                />
              ))}
            </div>
          )}
        </div>

        <div className="grid gap-2">
          <span className="text-[12.5px] font-medium">{t('desktop.users.locations.title')}</span>
          <span className="-mt-1 text-[12px] text-muted">{t('desktop.users.locations.hint')}</span>
          <Checkbox checked={all} disabled={isRoot} onChange={setAll} label={t('desktop.users.locations.all')} hint={t('desktop.users.locations.allHint')} />
          {isRoot && <span className="text-[12px] text-muted">{t('desktop.users.locations.rootFixed')}</span>}
          {!isRoot && (
            <>
              <div className="grid gap-1.5 rounded-md border border-line bg-surface-2 p-3">
                <span className="text-[12px] font-medium text-muted">{t('desktop.users.locations.volumes')}</span>
                {volumes.length === 0 && <span className="text-[12px] text-muted">{t('desktop.users.locations.noVolumes')}</span>}
                {volumes.map((v) => (
                  <Checkbox
                    key={v.mountPath}
                    checked={selected.includes(v.mountPath)}
                    onChange={(on) => togglePath(v.mountPath, on)}
                    label={
                      <span className="flex flex-wrap items-center gap-1.5">
                        <HardDrive className="size-3.5 text-muted" />
                        <span className="font-medium">{v.label || v.mountPath}</span>
                        <span className="font-mono text-[12px] text-muted">{v.mountPath}</span>
                        <Badge tone="muted">{t(`desktop.users.locations.kind.${v.kind}`)}</Badge>
                        {v.readOnly && <Badge tone="warning">{t('desktop.users.locations.readOnly')}</Badge>}
                      </span>
                    }
                    hint={v.totalBytes > 0 ? t('desktop.users.locations.space', { free: formatBytes(v.freeBytes, i18n.meta.intl), total: formatBytes(v.totalBytes, i18n.meta.intl) }) : undefined}
                  />
                ))}
              </div>
              <div className="grid gap-1.5 rounded-md border border-line bg-surface-2 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-muted">{t('desktop.users.locations.folders')}</span>
                  <Button variant="ghost" icon={<FolderPlus className="size-3.5" />} onClick={addFolder}>
                    {t('desktop.users.locations.addFolder')}
                  </Button>
                </div>
                {folders.length === 0 && <span className="text-[12px] text-muted">{t('desktop.users.locations.noFolders')}</span>}
                {folders.map((p) => (
                  <div key={p} className="flex items-center gap-2 rounded border border-line bg-surface px-2 py-1">
                    <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{p}</span>
                    <button type="button" title={t('common.actions.remove')} onClick={() => togglePath(p, false)} className="inline-flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-danger">
                      <X className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              {noLocations && <Alert tone="warning">{t('desktop.users.locations.noneWarning')}</Alert>}
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
