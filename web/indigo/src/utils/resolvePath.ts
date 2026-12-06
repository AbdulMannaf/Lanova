import { fileService } from '../services';
import type { FileItem } from '../types';

/** Result of a typed path: a folder to open, or a file to open in its folder. */
export type ResolvedPath = { folder: FileItem | null; file?: FileItem };

const split = (text: string) => text.replace(/\\/g, '/').split('/').map((s) => s.trim()).filter((s) => s && s !== '.');

/** Exact name first, then ignoring case; at the top level also a drive letter ("C:" in "Local Disk (C:)"). */
function pick(items: FileItem[], seg: string, top: boolean): FileItem | undefined {
  const lower = seg.toLowerCase();
  return (
    items.find((i) => i.name === seg) ??
    items.find((i) => i.name.toLowerCase() === lower) ??
    (top ? items.find((i) => i.type === 'folder' && i.name.toLowerCase().includes(`(${lower.replace(/:$/, '')}:)`)) : undefined)
  );
}

async function walk(start: FileItem | null, segs: string[]): Promise<ResolvedPath | null> {
  let folder = start;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg === '..') {
      if (folder) {
        const chain = await fileService.getFolderPath(folder.id);
        folder = chain.length > 1 ? chain[chain.length - 2] : null;
      }
      continue;
    }
    const hit = pick(await fileService.getFiles(folder?.id ?? null), seg, !folder);
    if (!hit) return null;
    if (hit.type === 'file') return i === segs.length - 1 ? { folder, file: hit } : null;
    folder = hit;
  }
  return { folder };
}

/**
 * Resolves a typed path ("Documents/Reports", "/Internal storage/DCIM", "C:\Users\me") to an
 * item by walking folder names from the top level, or else from the current folder. Ids stay
 * opaque: the path is only matched against listings. Returns null when nothing matches.
 */
export async function resolvePath(text: string, currentId: string | null): Promise<ResolvedPath | null> {
  const segs = split(text);
  if (!segs.length) return { folder: null };
  const absolute = await walk(null, segs);
  if (absolute || !currentId || /^[\\/]/.test(text.trim())) return absolute;
  return walk(await fileService.getFileById(currentId), segs);
}
