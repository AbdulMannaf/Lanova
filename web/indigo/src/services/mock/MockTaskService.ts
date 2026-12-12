/**
 * Mock background tasks: the change is made by the mock file service when the simulated progress
 * reaches 100 %, so the task list behaves like with a real host.
 */
import type { HostTask, TaskRequest } from '../../types';
import type { TaskService } from '../types';
import { ConflictError, ServiceError } from '../errors';
import { checkRenames, type MockFileService } from './MockFileService';
import { db, delay } from './db';
import { makeId } from '../../utils/files';
import { t as tr } from '../../i18n';

export class MockTaskService implements TaskService {
  private tasks: HostTask[] = [];
  constructor(private files: MockFileService) {}

  async startTask(req: TaskRequest): Promise<HostTask> {
    await delay(60);
    // Like the hosts: name clashes are refused before the task starts (409 with the conflicts).
    if (req.type === 'move' || req.type === 'copy') {
      const v = await this.files.validateMove(req.itemIds, req.destinationFolderId, req.type);
      // Per-item choices answer their own clash; the rest still needs a resolution.
      const open = v.conflicts.filter((c) => !req.items?.[c.itemId]);
      if (open.length && !req.resolution) throw new ConflictError(open);
      if (req.resolution === 'rename') checkRenames(v.conflicts, req.destinationFolderId, req.names ?? {});
    }
    const ids: string[] = 'itemIds' in req ? req.itemIds : 'itemId' in req ? [req.itemId] : 'ids' in req ? req.ids : [];
    const items = ids.map((id) => db.items.get(id)).filter((i) => !!i);
    const bytes = items.reduce((n, i) => n + (i.size || 1_000_000), 0) || 1_000_000;
    const unit = req.type === 'move' || req.type === 'copy' || req.type === 'extract' || req.type === 'compress' ? 'bytes' : 'items';
    const total = unit === 'bytes' ? bytes : Math.max(1, items.length || [...db.items.values()].filter((i) => i.isTrashed).length);
    const task: HostTask = {
      id: makeId('task'), type: req.type, status: 'running', name: items.length === 1 ? items[0].name : req.type === 'emptyTrash' ? 'Trash' : `${items.length} items`,
      processed: 0, total, unit, startedAt: new Date().toISOString(), finishedAt: null, error: null, errorCode: null, resultIds: [],
    };
    this.tasks.unshift(task);
    const step = total / 12;
    const timer = window.setInterval(async () => {
      if (task.status !== 'running') return window.clearInterval(timer);
      task.processed = Math.min(total, task.processed + step);
      if (task.processed < total) return;
      window.clearInterval(timer);
      try {
        await this.perform(req, task);
        task.status = 'done';
      } catch (e) {
        task.status = 'error';
        task.error = e instanceof Error ? e.message : String(e);
        task.errorCode = 'internal';
      }
      task.finishedAt = new Date().toISOString();
    }, 250);
    return { ...task };
  }

  private async perform(req: TaskRequest, task: HostTask) {
    switch (req.type) {
      case 'move':
      case 'copy': {
        // Per-item choices: merges run on their own, replaced items leave first, the rest is one move/copy.
        let ids = req.itemIds;
        let resolution = req.resolution;
        let names = req.names;
        if (req.items && Object.keys(req.items).length) {
          const r = this.files.applyChoices(req.itemIds, req.destinationFolderId, req.type, req.items);
          ids = r.rest;
          names = { ...(names ?? {}), ...r.names };
          resolution = Object.keys(r.names).length ? 'rename' : resolution ?? 'keepBoth';
          if (!ids.length) return;
        }
        if (req.type === 'move') return this.files.moveItems(ids, req.destinationFolderId, resolution, names);
        task.resultIds = (await this.files.copyItems(ids, req.destinationFolderId, resolution, names)).map((i) => i.id);
        return;
      }
      case 'trash':
        return this.files.deleteItems(req.ids);
      case 'delete':
        return this.files.deleteItems(req.ids, { permanent: true });
      case 'emptyTrash':
        await this.files.emptyTrash();
        return;
      case 'extract':
      case 'compress':
        throw new Error(tr('tasks.mockArchive'));
    }
  }

  async getTasks() {
    await delay(30);
    return this.tasks.map((x) => ({ ...x }));
  }
  async getTask(id: string) {
    const x = this.tasks.find((t) => t.id === id);
    if (!x) throw new ServiceError('NOT_FOUND', tr('tasks.lost'));
    return { ...x };
  }
  async cancelTask(id: string) {
    const x = this.tasks.find((t) => t.id === id);
    if (!x) throw new ServiceError('NOT_FOUND', tr('tasks.lost'));
    if (x.status === 'running') Object.assign(x, { status: 'cancelled', finishedAt: new Date().toISOString() });
    return { ...x };
  }
  async deleteTask(id: string) {
    await delay(30);
    this.tasks = this.tasks.filter((t) => t.id !== id);
  }
}
