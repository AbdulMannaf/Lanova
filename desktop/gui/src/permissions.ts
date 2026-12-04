import { t } from './i18n';
import type { PermissionInfo } from './bridge';

/** Permission groups shown in the role editor. Ids are never displayed. */
export const permissionGroups: { id: 'files' | 'admin'; perms: string[] }[] = [
  {
    id: 'files',
    perms: [
      'files.browse',
      'files.read',
      'files.download',
      'files.upload',
      'files.create',
      'files.rename',
      'files.copy',
      'files.move',
      'files.trash',
      'files.deletePermanent',
      'files.restore',
      'files.archive',
      'files.extract',
      'files.star',
    ],
  },
  { id: 'admin', perms: ['devices.manage', 'activity.viewAll'] },
];

export const allPermissionIds = permissionGroups.flatMap((g) => g.perms);

export const builtinPermName = (id: string) => t(`desktop.permissions.${id}.name`);
export const permDescription = (id: string) => t(`desktop.permissions.${id}.description`);

/** Custom display name if set, else the translated built-in name. */
export const permName = (id: string, labels: PermissionInfo[]) => labels.find((p) => p.id === id)?.name.trim() || builtinPermName(id);

/** The built-in Administrator role always has every permission. */
export const isAdminRole = (r: { slug: string; builtin: boolean }) => r.builtin && r.slug === 'administrator';
