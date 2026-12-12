/**
 * Before a move or copy: asks about every name that is taken in the destination, as uploads do.
 * Folders: merge, rename or skip (a merge also asks about clashing files inside). Files: replace (the
 * old one goes to Trash), keep both under a new name, or skip. A file kept next to one of the same
 * size is compared by SHA-256 on the host; an exact copy can be skipped, done anyway, or (for a move)
 * left where it is while the moved one goes to Trash.
 */
import { fileService } from '../services';
import { can } from '../stores/authStore';
import { dialogs, type UploadClashChoice } from '../stores/dialogStore';
import { toast } from '../stores/toastStore';
import type { FileItem, ItemChoice, MoveConflict } from '../types';
import { uniqueName } from '../utils/files';
import { t } from '../i18n';

export interface TransferPlan {
  /** Items to send (skipped ones left out). */
  itemIds: string[];
  /** Per-item choices for the clashing items that are sent. */
  items: Record<string, ItemChoice>;
  /** Sources that are exact copies of a file already there: moved to Trash instead (moves only). */
  trashAfter: FileItem[];
}

interface FileClash {
  /** The file being moved or copied, and the one already there. */
  src: FileItem;
  existing: FileItem;
  folder: string;
  taken: Set<string>;
  /** Records the answer: a top-level item's choice, or a file's answer inside a merge. */
  answer: (a: { action: 'replace' | 'rename' | 'skip'; name?: string }) => void;
}

const lower = (s: string) => s.toLowerCase();

export async function planTransfer(ids: string[], conflicts: MoveConflict[], destName: string, mode: 'move' | 'copy'): Promise<TransferPlan | null> {
  const lists = new Map<string, Promise<FileItem[]>>();
  const list = (id: string) => {
    if (!lists.has(id)) lists.set(id, fileService.getFiles(id).catch(() => []));
    return lists.get(id)!;
  };
  const get = (id: string) => fileService.getFileById(id).catch(() => null);
  const skip = new Set<string>();
  const items: Record<string, ItemChoice> = {};
  const trashAfter: FileItem[] = [];
  const canTrash = can('files.trash');
  // Names in the destination as conflicts reveal them, for suggesting free ones.
  const destTaken = new Set(conflicts.map((c) => c.name));

  const pairs: { c: MoveConflict; src: FileItem; existing: FileItem }[] = [];
  for (const c of conflicts) {
    const [src, existing] = await Promise.all([get(c.itemId), get(c.existingId)]);
    if (src && existing) pairs.push({ c, src, existing });
  }
  const files: FileClash[] = [];
  let folderAll: UploadClashChoice | null = null;
  const folders = pairs.filter((p) => p.src.type === 'folder' && !p.c.self);
  let left = folders.length;
  for (const { c, src, existing } of folders) {
    left--;
    const canMerge = existing.type === 'folder';
    let ch: UploadClashChoice | null =
      folderAll ?? (await dialogs.uploadClash({ kind: 'folder', op: mode, name: src.name, folder: destName, existing, remaining: left, suggestion: uniqueName(src.name, destTaken), taken: [...destTaken], canReplace: false, canMerge }));
    if (!ch) return null;
    if (ch.all) folderAll = ch;
    if (ch.action === 'merge' && !canMerge) ch = { ...ch, action: 'rename', name: undefined };
    if (ch.action === 'skip') {
      skip.add(c.itemId);
      continue;
    }
    if (ch.action === 'rename') {
      const to = ch.name ?? uniqueName(src.name, destTaken);
      destTaken.add(to);
      items[c.itemId] = { action: 'rename', name: to };
      continue;
    }
    // Merge: walk both trees where folders meet and collect the clashing files.
    const choice: ItemChoice = { action: 'merge', files: {} };
    items[c.itemId] = choice;
    const walk = async (from: FileItem, into: FileItem, rel: string) => {
      const [mine, theirs] = await Promise.all([list(from.id), list(into.id)]);
      const taken = new Set(theirs.map((i) => i.name));
      for (const m of mine) {
        const ex = theirs.find((x) => lower(x.name) === lower(m.name));
        if (!ex) continue;
        const r = rel ? `${rel}/${m.name}` : m.name;
        if (m.type === 'folder' && ex.type === 'folder') await walk(m, ex, r);
        else files.push({ src: m, existing: ex, folder: into.name, taken, answer: (a) => (choice.files![r] = a) });
      }
    };
    await walk(src, existing, '');
  }
  // Files at the top (and a folder copied into its own folder, which can only be kept twice or skipped).
  for (const { c, src, existing } of pairs) {
    if (src.type === 'folder' && !c.self) continue;
    files.push({
      src,
      existing,
      folder: destName,
      taken: destTaken,
      answer: (a) => {
        if (a.action === 'skip') skip.add(c.itemId);
        else items[c.itemId] = a.action === 'replace' ? { action: 'replace' } : { action: 'rename', name: a.name };
      },
    });
  }

  const keptBoth: FileClash[] = [];
  let fileAll: UploadClashChoice | null = null;
  left = files.length;
  for (const f of files) {
    left--;
    const self = f.src.id === f.existing.id;
    const canReplace = canTrash && !self && f.existing.type === 'file';
    const ch: UploadClashChoice | null =
      fileAll ?? (await dialogs.uploadClash({ kind: 'file', op: mode, name: f.src.name, folder: f.folder, existing: f.existing, remaining: left, suggestion: uniqueName(f.src.name, f.taken), taken: [...f.taken], canReplace, canMerge: false, incomingSize: f.src.type === 'file' ? f.src.size : undefined }));
    if (!ch) return null;
    if (ch.all) fileAll = ch;
    const action = ch.action === 'replace' && !canReplace ? 'rename' : ch.action;
    if (action === 'skip') f.answer({ action: 'skip' });
    else if (action === 'replace') f.answer({ action: 'replace' });
    else {
      const to = ch.all || !ch.name ? uniqueName(f.src.name, f.taken) : ch.name;
      f.taken.add(to);
      f.answer({ action: 'rename', name: to });
      if (!self && f.src.type === 'file' && f.existing.type === 'file' && f.src.size === f.existing.size) keptBoth.push(f);
    }
  }

  // Exact copies: both files are on the host, which hashes them.
  if (keptBoth.length) {
    toast.info(t('actions.upload.checkingCopies', { count: keptBoth.length }));
    const same: FileClash[] = [];
    for (const f of keptBoth) {
      try {
        const [a, b] = await Promise.all([fileService.getFileHash(f.src.id), fileService.getFileHash(f.existing.id)]);
        if (a.sha256 === b.sha256) same.push(f);
      } catch {
        /* unreadable: treated as different */
      }
    }
    let sameAll: UploadClashChoice | null = null;
    left = same.length;
    for (const f of same) {
      left--;
      const ch: UploadClashChoice | null =
        sameAll ?? (await dialogs.uploadClash({ kind: 'same', op: mode, name: f.existing.name, folder: f.folder, existing: f.existing, remaining: left, suggestion: '', taken: [], canReplace: false, canMerge: false, incomingSize: f.src.size }));
      if (!ch) return null;
      if (ch.all) sameAll = ch;
      if (ch.action === 'skip') f.answer({ action: 'skip' });
      else if (ch.action === 'trashSource' && mode === 'move' && canTrash) {
        f.answer({ action: 'skip' });
        trashAfter.push(f.src);
      }
    }
  }
  return { itemIds: ids.filter((id) => !skip.has(id)), items, trashAfter };
}
