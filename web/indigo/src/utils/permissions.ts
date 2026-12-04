import type { FileItem } from '../types';
import { t } from '../i18n';

/** Permission ids from docs/API.md ("Authentication and access control"). */
export const READ_PERMISSIONS = ['files.browse', 'files.read', 'files.download'];
export const WRITE_PERMISSIONS = [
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
];
export type Permission =
  | 'files.browse'
  | 'files.read'
  | 'files.download'
  | 'files.upload'
  | 'files.create'
  | 'files.rename'
  | 'files.copy'
  | 'files.move'
  | 'files.trash'
  | 'files.deletePermanent'
  | 'files.restore'
  | 'files.archive'
  | 'files.extract'
  | 'files.star'
  | 'devices.manage'
  | 'activity.viewAll';

type Lockable = Pick<FileItem, 'readOnly' | 'protected'> | null | undefined;

/** The item itself can't be renamed, moved, cut, trashed or deleted (read-only or protected). */
export const isItemLocked = (i: Lockable) => !!i && (!!i.readOnly || !!i.protected);

/** Nothing can be added to or changed inside this folder (upload, new folder, paste, drop). */
export const isTreeLocked = (i: Lockable) => !!i && (!!i.readOnly || i.protected === 'tree');

/** Translated tooltip when any of the items is a protected system location. */
export const protectedHint = (items: Lockable[]) => (items.some((i) => !!i?.protected) ? t('files.protected.tooltip') : undefined);
