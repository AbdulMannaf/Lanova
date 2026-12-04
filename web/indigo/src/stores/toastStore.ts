import { create } from 'zustand';

export type ToastKind = 'success' | 'error' | 'info' | 'warning';

export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
}

interface ToastStore {
  toasts: Toast[];
  push: (t: Omit<Toast, 'id'>, ms?: number) => number;
  dismiss: (id: number) => void;
}

let seq = 0;

export const useToasts = create<ToastStore>((set, get) => ({
  toasts: [],
  push: (t, ms = 4200) => {
    const id = ++seq;
    set({ toasts: [...get().toasts.slice(-4), { ...t, id }] });
    window.setTimeout(() => get().dismiss(id), ms);
    return id;
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const toast = {
  success: (title: string, description?: string, action?: Toast['action']) => useToasts.getState().push({ kind: 'success', title, description, action }),
  error: (title: string, description?: string) => useToasts.getState().push({ kind: 'error', title, description }, 6500),
  info: (title: string, description?: string, action?: Toast['action']) => useToasts.getState().push({ kind: 'info', title, description, action }),
  warning: (title: string, description?: string) => useToasts.getState().push({ kind: 'warning', title, description }, 6000),
};
