import { create } from 'zustand';
import type { ArchiveFormat, DuplicateMode, ConflictResolution, FileItem, MoveConflict } from '../types';

export type DialogRequest =
  | { type: 'confirm'; title: string; message: string; confirmLabel?: string; danger?: boolean; detail?: string[]; resolve: (ok: boolean) => void }
  | { type: 'alert'; title: string; message: string; detail?: string[]; resolve: (ok: boolean) => void }
  | { type: 'prompt'; title: string; label: string; initial: string; confirmLabel?: string; selectBaseName?: boolean; validate?: (v: string) => string | null; resolve: (v: string | null) => void }
  | { type: 'compress'; title: string; base: string; resolve: (v: { name: string; format: ArchiveFormat } | null) => void }
  | { type: 'conflict'; conflicts: MoveConflict[]; destinationName: string; mode: 'move' | 'copy'; resolve: (r: ConflictResolution | null) => void }
  | { type: 'folderPicker'; title: string; confirmLabel: string; excludeIds: string[]; initialFolderId: string | null; resolve: (id: string | null | undefined) => void }
  | { type: 'share'; item: FileItem; resolve: (ok: boolean) => void }
  | { type: 'info'; item: FileItem; resolve: (ok: boolean) => void }
  | { type: 'duplicates'; name: string; resolve: (mode: DuplicateMode | null) => void }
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
    (top.resolve as (v: unknown) => void)(top.type === 'prompt' || top.type === 'compress' || top.type === 'conflict' || top.type === 'duplicates' ? null : top.type === 'folderPicker' ? undefined : false);
  },
}));

const open = <T,>(r: Without<Req>) => useDialogs.getState().open<T>(r);

export const dialogs = {
  confirm: (o: { title: string; message: string; confirmLabel?: string; danger?: boolean; detail?: string[] }) => open<boolean>({ type: 'confirm', ...o }),
  alert: (o: { title: string; message: string; detail?: string[] }) => open<boolean>({ type: 'alert', ...o }),
  prompt: (o: { title: string; label: string; initial?: string; confirmLabel?: string; selectBaseName?: boolean; validate?: (v: string) => string | null }) =>
    open<string | null>({ type: 'prompt', initial: '', ...o }),
  compress: (o: { title: string; base: string }) => open<{ name: string; format: ArchiveFormat } | null>({ type: 'compress', ...o }),
  conflict: (o: { conflicts: MoveConflict[]; destinationName: string; mode: 'move' | 'copy' }) => open<ConflictResolution | null>({ type: 'conflict', ...o }),
  pickFolder: (o: { title: string; confirmLabel: string; excludeIds: string[]; initialFolderId: string | null }) => open<string | null | undefined>({ type: 'folderPicker', ...o }),
  share: (item: FileItem) => open<boolean>({ type: 'share', item }),
  info: (item: FileItem) => open<boolean>({ type: 'info', item }),
  findDuplicates: (name: string) => open<DuplicateMode | null>({ type: 'duplicates', name }),
  shortcuts: () => open<boolean>({ type: 'shortcuts' }),
};
