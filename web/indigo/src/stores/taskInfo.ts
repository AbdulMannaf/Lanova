/**
 * Details of a task (where it reads from and writes to) for the task list: real paths on the host
 * where it reports them, otherwise the names known when the task started.
 */
import { fileService } from '../services';
import { t } from '../i18n';
import { useUi, type TaskInfo } from './uiStore';

/** Paths listed per line; the rest is counted ("and 12 more"). */
const MAX = 100;

/** A file or folder in the details: its id (null = Home) and the name shown when no path is known. */
export interface InfoRef {
  id: string | null;
  name: string;
}
export type InfoPart = { label: TaskInfo['label']; refs: InfoRef[] } | { label: TaskInfo['label']; values: string[] };

const line = (label: TaskInfo['label'], values: string[]): TaskInfo => ({ label, values: values.slice(0, MAX), more: values.length > MAX ? values.length - MAX : undefined });
const nameOf = (r: InfoRef) => (r.id === null || r.id === 'root' ? t('actions.home') : r.name || '—');

/**
 * Turns the parts into details with host paths. Read before a task starts: a move, rename or
 * delete changes or removes the paths.
 */
export async function resolveInfo(parts: InfoPart[]): Promise<TaskInfo[]> {
  const ids = [...new Set(parts.flatMap((p) => ('refs' in p ? p.refs.slice(0, MAX).map((r) => r.id) : [])).filter((x): x is string => !!x && x !== 'root'))];
  let path = new Map<string, string>();
  if (ids.length)
    try {
      const paths = await fileService.getHostPaths(ids);
      path = new Map(ids.map((x, i) => [x, paths[i]]));
    } catch {
      /* an item is gone or the host is older: names stay */
    }
  return parts.map((p) => line(p.label, 'refs' in p ? p.refs.map((r) => (r.id && path.get(r.id)) || nameOf(r)) : p.values));
}

/** Sets the details of a browser upload or download already in the task list. */
export function describeTransfer(id: string, parts: InfoPart[]) {
  void resolveInfo(parts).then((info) => useUi.getState().setTransferInfo(id, info));
}
