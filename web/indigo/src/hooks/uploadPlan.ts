/**
 * Before an upload is sent: finds names already taken in the destination and asks what to do.
 * Folders: merge, rename or skip. Files: replace (old file to Trash), keep both under a new name,
 * or skip. A kept file of the same size as the one there is hashed in the browser and compared with
 * the host's hash, so an exact copy can be skipped before any byte is sent.
 */
import { fileService } from '../services';
import { can } from '../stores/authStore';
import { dialogs, type UploadClashChoice } from '../stores/dialogStore';
import { toast } from '../stores/toastStore';
import type { FileItem, UploadDescriptor } from '../types';
import { uniqueName } from '../utils/files';
import { hashFile } from '../utils/hashFile';
import { t } from '../i18n';

const lower = (s: string) => s.toLowerCase();
const segsOf = (d: UploadDescriptor) => (d.relativePath ?? d.name).split('/').filter(Boolean);
const find = (list: FileItem[], name: string) => list.find((i) => lower(i.name) === lower(name));

/** Sets the last part of a descriptor's path (the file's own name). */
function renameFile(d: UploadDescriptor, name: string) {
  if (d.relativePath) d.relativePath = [...segsOf(d).slice(0, -1), name].join('/');
  d.name = name;
}

interface FileCheck {
  d: UploadDescriptor;
  existing: FileItem;
  /** Names in the target folder, kept up to date as names are given out. */
  taken: Set<string>;
  folder: string;
}

/**
 * Returns the descriptors to send (renamed or marked `replace` where chosen; skipped ones left out),
 * or null when the user cancels the upload.
 */
export async function planUpload(files: UploadDescriptor[], parentId: string | null, parentName: string): Promise<UploadDescriptor[] | null> {
  const lists = new Map<string | null, Promise<FileItem[]>>();
  const list = (id: string | null) => {
    if (!lists.has(id)) lists.set(id, fileService.getFiles(id).catch(() => []));
    return lists.get(id)!;
  };
  const top = await list(parentId);
  if (!top.length) return files;
  const topTaken = new Set(top.map((i) => i.name));
  const skip = new Set<UploadDescriptor>();
  const sets = new Map<string, Set<string>>();
  const canTrash = can('files.trash');

  // Top-level folders of a folder upload, in the order they come.
  const groups = new Map<string, UploadDescriptor[]>();
  for (const d of files) {
    const s = segsOf(d);
    if (s.length > 1) groups.set(lower(s[0]), [...(groups.get(lower(s[0])) ?? []), d]);
  }
  const folderClashes = [...groups.values()].filter((g) => find(top, segsOf(g[0])[0]));
  const checks: FileCheck[] = [];
  let folderAll: UploadClashChoice | null = null;
  let left = folderClashes.length;
  for (const g of folderClashes) {
    left--;
    const name = segsOf(g[0])[0];
    const existing = find(top, name)!;
    const canMerge = existing.type === 'folder';
    const ask = (): Promise<UploadClashChoice | null> =>
      dialogs.uploadClash({ kind: 'folder', name, folder: parentName, existing, remaining: left, suggestion: uniqueName(name, topTaken), taken: [...topTaken], canReplace: false, canMerge });
    let c: UploadClashChoice | null = folderAll ?? (await ask());
    if (!c) return null;
    if (c.all) folderAll = c;
    // "Merge all" cannot merge into a file of that name: that one is renamed.
    if (c.action === 'merge' && !canMerge) c = { ...c, action: 'rename', name: undefined };
    if (c.action === 'skip') {
      g.forEach((d) => skip.add(d));
      continue;
    }
    if (c.action === 'rename') {
      const to = c.name ?? uniqueName(name, topTaken);
      topTaken.add(to);
      for (const d of g) d.relativePath = [to, ...segsOf(d).slice(1)].join('/');
      continue;
    }
    // Merge: every file whose folders exist is checked against the folder it lands in.
    for (const d of g) {
      const s = segsOf(d);
      let cur: FileItem | undefined = existing;
      for (const seg of s.slice(1, -1)) {
        const next = find(await list(cur.id), seg);
        cur = next?.type === 'folder' ? next : undefined;
        if (!cur) break;
      }
      if (!cur) continue;
      const siblings = await list(cur.id);
      const ex = find(siblings, s[s.length - 1]);
      if (ex) checks.push({ d, existing: ex, taken: takenFor(cur.id, siblings), folder: cur.name });
    }
  }
  // Files at the top of the upload.
  for (const d of files) {
    const s = segsOf(d);
    if (s.length !== 1) continue;
    const ex = find(top, s[0]);
    if (ex) checks.push({ d, existing: ex, taken: topTaken, folder: parentName });
  }

  // One set of names per folder, shared by its checks.
  function takenFor(id: string, siblings: FileItem[]) {
    if (!sets.has(id)) sets.set(id, new Set(siblings.map((i) => i.name)));
    return sets.get(id)!;
  }

  const keptBoth: FileCheck[] = [];
  let fileAll: UploadClashChoice | null = null;
  left = checks.length;
  for (const ch of checks) {
    left--;
    const name = segsOf(ch.d).slice(-1)[0];
    const canReplace = canTrash && ch.existing.type === 'file';
    const c: UploadClashChoice | null = fileAll ?? (await dialogs.uploadClash({ kind: 'file', name, folder: ch.folder, existing: ch.existing, remaining: left, suggestion: uniqueName(name, ch.taken), taken: [...ch.taken], canReplace, canMerge: false, incomingSize: ch.d.size }));
    if (!c) return null;
    if (c.all) fileAll = c;
    const action = c.action === 'replace' && !canReplace ? 'rename' : c.action;
    if (action === 'skip') skip.add(ch.d);
    else if (action === 'replace') ch.d.replace = true;
    else {
      const to = c.all || !c.name ? uniqueName(name, ch.taken) : c.name;
      ch.taken.add(to);
      renameFile(ch.d, to);
      if (ch.existing.type === 'file' && ch.existing.size === ch.d.size && ch.d.file) keptBoth.push(ch);
    }
  }

  // Exact copies: only files kept next to one of the same size can be one.
  if (keptBoth.length) {
    toast.info(t('actions.upload.checkingCopies', { count: keptBoth.length }));
    const same: FileCheck[] = [];
    for (const ch of keptBoth) {
      try {
        const [mine, theirs] = await Promise.all([hashFile(ch.d.file!), fileService.getFileHash(ch.existing.id)]);
        if (mine === theirs.sha256) same.push(ch);
      } catch {
        /* unreadable on either side: treated as different */
      }
    }
    let sameAll: UploadClashChoice | null = null;
    left = same.length;
    for (const ch of same) {
      left--;
      const c: UploadClashChoice | null = sameAll ?? (await dialogs.uploadClash({ kind: 'same', name: ch.existing.name, folder: ch.folder, existing: ch.existing, remaining: left, suggestion: '', taken: [], canReplace: false, canMerge: false, incomingSize: ch.d.size }));
      if (!c) return null;
      if (c.all) sameAll = c;
      if (c.action === 'skip') skip.add(ch.d);
    }
  }
  return files.filter((d) => !skip.has(d));
}
