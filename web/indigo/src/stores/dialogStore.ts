import { create } from 'zustand';
import type { ArchiveFormat, CompressLevel, DuplicateMode, FileItem, MoveConflict } from '../types';

/** What a name clash is about: a move, a copy, or an archive being extracted into a new folder. */
export type ConflictMode = 'move' | 'copy' | 'extract';
/** The user's answer: replace, or place the items under the names in `names` (item id → name). */
export type ConflictChoice = { resolution: 'replace' } | { resolution: 'rename'; names: Record<string, string> };

/** A name clash while uploading: a file, a folder, or a file that is an exact copy of the one there. */
export type UploadClashKind = 'file' | 'folder' | 'same';
/** The answer; `all` applies it to the remaining clashes of the same kind in this upload. */
export interface UploadClashChoice {
  action: 'replace' | 'rename' | 'skip' | 'merge' | 'upload' | 'trashSource';
  name?: string;
  all: boolean;
}
export interface UploadClash {
  kind: UploadClashKind;
  name: string;
  /** Where it clashes: the folder's name. */
  folder: string;
  /** The item already there. */
  existing: FileItem;
  /** Clashes of this kind still to come after this one. */
  remaining: number;
  suggestion: string;
  /** Names already used in that folder, for checking a typed name. */
  taken: string[];
  canReplace: boolean;
  canMerge: boolean;
  /** Size of the file being uploaded, moved or copied (files only). */
  incomingSize?: number;
  /** What brings the item: an upload (default), a move or a copy. */
  op?: 'upload' | 'move' | 'copy';
}

/** A compress dialog's answer; `asIs` only when an upload is sent as it is, not packed into one archive. */
export interface CompressChoice {
  name: string;
  format: ArchiveFormat;
  level: CompressLevel;
  asIs?: boolean;
}

export type DialogRequest =
  | { type: 'confirm'; title: string; message: string; confirmLabel?: string; danger?: boolean; detail?: string[]; resolve: (ok: boolean) => void }
  | { type: 'alert'; title: string; message: string; detail?: string[]; resolve: (ok: boolean) => void }
  | { type: 'prompt'; title: string; label: string; initial: string; confirmLabel?: string; selectBaseName?: boolean; validate?: (v: string) => string | null; resolve: (v: string | null) => void }
  | { type: 'compress'; title: string; base: string; upload?: boolean; resolve: (v: CompressChoice | null) => void }
  | { type: 'conflict'; conflicts: MoveConflict[]; destinationName: string; mode: ConflictMode; suggestions: Record<string, string>; resolve: (r: ConflictChoice | null) => void }
  | { type: 'folderPicker'; title: string; confirmLabel: string; excludeIds: string[]; initialFolderId: string | null; resolve: (id: string | null | undefined) => void }
  | { type: 'share'; item: FileItem; resolve: (ok: boolean) => void }
  | { type: 'info'; item: FileItem; resolve: (ok: boolean) => void }
  | { type: 'infoMany'; items: FileItem[]; resolve: (ok: boolean) => void }
  | { type: 'duplicates'; name: string; resolve: (mode: DuplicateMode | null) => void }
  | { type: 'largeScan'; name: string; resolve: (minSize: number | null) => void }
  | { type: 'bulkRename'; items: FileItem[]; resolve: (names: Record<string, string> | null) => void }
  | ({ type: 'uploadClash'; resolve: (r: UploadClashChoice | null) => void } & UploadClash)
  | { type: 'shortcuts'; resolve: (ok: boolean) => void };

type Req = DialogRequest;
type Without<T> = T extends unknown ? Omit<T, 'resolve'> : never;

interface DialogStore {
  stack: Req[];
  open: <T>(r: Without<Req>) => Promise<T>;
  close: () => void;
}

export const useDialogs = create<DialogStore>((set, get) => ({
  stack: [],
  open: <T,>(r: Without<Req>) =>
    new Promise<T>((resolve) => {
      const req = {
        ...r,
        resolve: (v: unknown) => {
          set({ stack: get().stack.filter((x) => x !== req) });
          resolve(v as T);
        },
      } as Req;
      set({ stack: [...get().stack, req] });
    }),
  close: () => {
    const top = get().stack[get().stack.length - 1];
    if (!top) return;
    (top.resolve as (v: unknown) => void)(top.type === 'prompt' || top.type === 'compress' || top.type === 'conflict' || top.type === 'duplicates' || top.type === 'bulkRename' || top.type === 'uploadClash' || top.type === 'largeScan' ? null : top.type === 'folderPicker' ? undefined : false);
  },
}));

const open = <T,>(r: Without<Req>) => useDialogs.getState().open<T>(r);

export const dialogs = {
  confirm: (o: { title: string; message: string; confirmLabel?: string; danger?: boolean; detail?: string[] }) => open<boolean>({ type: 'confirm', ...o }),
  alert: (o: { title: string; message: string; detail?: string[] }) => open<boolean>({ type: 'alert', ...o }),
  prompt: (o: { title: string; label: string; initial?: string; confirmLabel?: string; selectBaseName?: boolean; validate?: (v: string) => string | null }) =>
    open<string | null>({ type: 'prompt', initial: '', ...o }),
  compress: (o: { title: string; base: string }) => open<CompressChoice | null>({ type: 'compress', ...o }),
  /** Before uploading a folder or several files: send them as they are, or as one archive (built on the host). */
  uploadChoice: (o: { title: string; base: string }) => open<CompressChoice | null>({ type: 'compress', upload: true, ...o }),
  conflict: (o: { conflicts: MoveConflict[]; destinationName: string; mode: ConflictMode; suggestions: Record<string, string> }) => open<ConflictChoice | null>({ type: 'conflict', ...o }),
  pickFolder: (o: { title: string; confirmLabel: string; excludeIds: string[]; initialFolderId: string | null }) => open<string | null | undefined>({ type: 'folderPicker', ...o }),
  share: (item: FileItem) => open<boolean>({ type: 'share', item }),
  info: (item: FileItem) => open<boolean>({ type: 'info', item }),
  infoMany: (items: FileItem[]) => open<boolean>({ type: 'infoMany', items }),
  findDuplicates: (name: string) => open<DuplicateMode | null>({ type: 'duplicates', name }),
  /** Item id → new name for the items whose name changes, or null when cancelled. */
  /** Minimum size in bytes for a large files scan, or null when cancelled. */
  largeScan: (name: string) => open<number | null>({ type: 'largeScan', name }),
  bulkRename: (items: FileItem[]) => open<Record<string, string> | null>({ type: 'bulkRename', items }),
  uploadClash: (c: UploadClash) => open<UploadClashChoice | null>({ type: 'uploadClash', ...c }),
  shortcuts: () => open<boolean>({ type: 'shortcuts' }),
};
