import type { FileItem } from '../types';
import { splitName, validateName } from './files';

export type BulkRenameMode = 'template' | 'affix';

export interface BulkRenameOptions {
  mode: BulkRenameMode;
  /** Template mode: `{name}` = the current name without extension, `{n}` = the counter. */
  template: string;
  start: number;
  digits: number;
  prefix: string;
  suffix: string;
}

export interface BulkRenamePlan {
  item: FileItem;
  name: string;
  /** Translation key of the problem with this name, or null. */
  error: 'invalid' | 'duplicate' | null;
  message?: string | null;
}

/**
 * New names for several items. A file keeps its extension (prefix, suffix and template change the
 * part before it); folders have none. Two results with the same name in one folder are flagged.
 */
export function planBulkRename(items: FileItem[], o: BulkRenameOptions): BulkRenamePlan[] {
  const plans = items.map((item, i) => {
    const [base, ext] = item.type === 'file' ? splitName(item.name) : [item.name, ''];
    const n = String(o.start + i).padStart(Math.max(1, o.digits), '0');
    const stem = o.mode === 'template' ? o.template.replace(/\{name\}/gi, base).replace(/\{n\}/gi, n) : o.prefix + base + o.suffix;
    const name = (stem + ext).trim();
    return { item, name, message: validateName(name), error: null as BulkRenamePlan['error'] };
  });
  const seen = new Map<string, number>();
  for (const p of plans) seen.set(key(p.item.parentId, p.name), (seen.get(key(p.item.parentId, p.name)) ?? 0) + 1);
  for (const p of plans) p.error = p.message ? 'invalid' : (seen.get(key(p.item.parentId, p.name)) ?? 0) > 1 ? 'duplicate' : null;
  return plans;
}

const key = (parent: string | null, name: string) => `${parent ?? ''}/${name.toLowerCase()}`;

/** Natural order by name, so numbering follows what people expect ("2" before "10"). */
export const byName = (a: FileItem, b: FileItem) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
