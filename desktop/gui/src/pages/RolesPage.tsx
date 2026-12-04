import { useCallback, useEffect, useState } from 'react';
import { Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { bridge, errorText, type PermissionInfo, type RoleDTO } from '../bridge';
import { Alert, Badge, Button, Card, Checkbox, Confirm, Dialog, Field, Input } from '../ui';
import { useT } from '../i18n';
import { allPermissionIds, builtinPermName, isAdminRole, permDescription, permName, permissionGroups } from '../permissions';

export default function RolesPage() {
  const { t } = useT();
  const [roles, setRoles] = useState<RoleDTO[] | null>(null);
  const [labels, setLabels] = useState<PermissionInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RoleDTO | 'new' | null>(null);
  const [deleting, setDeleting] = useState<RoleDTO | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, p] = await Promise.all([bridge.Roles(), bridge.Permissions()]);
      setRoles(r ?? []);
      setLabels(p ?? []);
    } catch (e) {
      setError(errorText(e));
      setRoles((r) => r ?? []);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.DeleteRole(deleting.id);
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDeleting(null);
      setBusy(false);
    }
  };

  if (!roles) return <p className="text-muted">{t('common.states.loading')}</p>;

  return (
    <div className="grid gap-4">
      <Card
        title={t('desktop.roles.title')}
        description={t('desktop.roles.description')}
        actions={
          <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setEditing('new')}>
            {t('desktop.roles.add')}
          </Button>
        }
      >
        {error && <Alert className="mb-3">{error}</Alert>}
        {roles.length === 0 ? (
          <p className="text-[12.5px] text-muted">{t('desktop.roles.empty')}</p>
        ) : (
          <ul className="grid gap-1.5">
            {roles.map((r) => {
              const admin = isAdminRole(r);
              const count = admin ? allPermissionIds.length : (r.permissions ?? []).length;
              return (
                <li key={r.id} className="flex items-center gap-3 rounded-md border border-line bg-surface-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium">{r.name}</span>
                      {r.builtin && <Badge tone="muted">{t('desktop.roles.builtin')}</Badge>}
                    </div>
                    {r.description && <p className="truncate text-[12px] text-muted">{r.description}</p>}
                    <p className="text-[12px] text-muted">
                      {admin ? t('desktop.roles.allPermissions') : t('desktop.roles.permissionCount', { count })} · {t('desktop.roles.userCount', { count: r.userCount })}
                    </p>
                  </div>
                  <button type="button" title={t('desktop.roles.edit')} onClick={() => setEditing(r)} className="inline-flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg">
                    <Pencil className="size-3.5" />
                  </button>
                  {!r.builtin && (
                    <button type="button" title={t('common.actions.delete')} onClick={() => setDeleting(r)} className="inline-flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-danger">
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <PermissionNames labels={labels} onChange={load} />

      {editing && (
        <RoleEditor
          role={editing === 'new' ? null : editing}
          labels={labels}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
      {deleting && (
        <Confirm
          title={t('desktop.roles.deleteConfirm.title')}
          message={deleting.userCount > 0 ? t('desktop.roles.deleteConfirm.bodyUsers', { name: deleting.name, count: deleting.userCount }) : t('desktop.roles.deleteConfirm.body', { name: deleting.name })}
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

function RoleEditor({ role, labels, onClose, onSaved }: { role: RoleDTO | null; labels: PermissionInfo[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useT();
  const locked = !!role && isAdminRole(role);
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [perms, setPerms] = useState<string[]>(locked ? allPermissionIds : (role?.permissions ?? []));
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim()) {
      setNameError(t('desktop.roles.form.nameRequired'));
      return;
    }
    setNameError(null);
    setBusy(true);
    setError(null);
    try {
      await bridge.SaveRole(role?.id ?? 0, { name: name.trim(), description: description.trim(), permissions: perms });
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const set = (ids: string[], on: boolean) => setPerms((p) => (on ? [...new Set([...p, ...ids])] : p.filter((x) => !ids.includes(x))));

  return (
    <Dialog
      wide
      title={role ? t('desktop.roles.form.editTitle', { name: role.name }) : t('desktop.roles.form.createTitle')}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={onClose}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy}>
            {role ? t('common.actions.save') : t('desktop.roles.form.create')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('desktop.roles.form.name')} error={nameError}>
            <Input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('desktop.roles.form.description')}>
            <Input value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </div>
        {locked && (
          <div className="flex items-center gap-2 rounded-md bg-accent-soft px-3 py-2 text-[12.5px] text-accent">
            <Lock className="size-3.5 shrink-0" />
            {t('desktop.roles.form.adminLocked')}
          </div>
        )}
        <div className="flex items-center gap-2">
          <span className="text-[12.5px] font-medium">{t('desktop.roles.form.permissions')}</span>
          <span className="text-[12px] text-muted">{t('desktop.roles.permissionCount', { count: perms.length })}</span>
          {!locked && (
            <span className="ml-auto flex gap-1">
              <Button variant="ghost" onClick={() => set(allPermissionIds, true)}>
                {t('desktop.roles.form.selectAll')}
              </Button>
              <Button variant="ghost" onClick={() => setPerms([])}>
                {t('desktop.roles.form.selectNone')}
              </Button>
            </span>
          )}
        </div>
        {permissionGroups.map((g) => {
          const allOn = g.perms.every((p) => perms.includes(p));
          return (
            <div key={g.id} className="grid gap-2 rounded-md border border-line bg-surface-2 p-3">
              <Checkbox checked={allOn} disabled={locked} onChange={(on) => set(g.perms, on)} label={<span className="font-medium">{t(`desktop.roles.groups.${g.id}`)}</span>} />
              <div className="grid gap-2 pl-5 sm:grid-cols-2">
                {g.perms.map((p) => (
                  <Checkbox key={p} checked={perms.includes(p)} disabled={locked} onChange={(on) => set([p], on)} label={permName(p, labels)} hint={permDescription(p)} />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}

function PermissionNames({ labels, onChange }: { labels: PermissionInfo[]; onChange: () => void }) {
  const { t } = useT();
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title={t('desktop.permissionNames.title')} description={t('desktop.permissionNames.description')}>
      {error && <Alert className="mb-3">{error}</Alert>}
      <div className="grid gap-4">
        {permissionGroups.map((g) => (
          <div key={g.id}>
            <div className="mb-1.5 text-[12px] font-medium tracking-wide text-muted uppercase">{t(`desktop.roles.groups.${g.id}`)}</div>
            <ul className="grid gap-1">
              {g.perms.map((p) => (
                <PermissionNameRow
                  key={p}
                  id={p}
                  saved={labels.find((l) => l.id === p)?.name ?? ''}
                  onSave={async (name) => {
                    setError(null);
                    try {
                      await bridge.SetPermissionLabel(p, name);
                      onChange();
                    } catch (e) {
                      setError(errorText(e));
                    }
                  }}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}

function PermissionNameRow({ id, saved, onSave }: { id: string; saved: string; onSave: (name: string) => Promise<void> }) {
  const { t } = useT();
  const [value, setValue] = useState(saved);
  useEffect(() => setValue(saved), [saved]);
  const commit = () => {
    if (value.trim() !== saved.trim()) onSave(value.trim());
  };
  return (
    <li className="flex items-center gap-3 rounded-md border border-line bg-surface-2 px-3 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px]">{builtinPermName(id)}</div>
        <div className="truncate text-[12px] text-muted">{permDescription(id)}</div>
      </div>
      <Input
        className="w-56"
        value={value}
        maxLength={60}
        placeholder={builtinPermName(id)}
        aria-label={t('desktop.permissionNames.customName', { name: builtinPermName(id) })}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            commit();
          }
        }}
      />
    </li>
  );
}
