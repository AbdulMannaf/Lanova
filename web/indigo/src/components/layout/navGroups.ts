import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ArrowDownWideNarrow, CopyCheck, FolderX, LayoutDashboard, Wrench } from 'lucide-react';

/** The "Tools" group of the navigation: pages that scan and clean up rather than browse. */
export const TOOLS = {
  labelKey: 'layout.nav.tools',
  icon: Wrench,
  items: [
    { to: '/duplicates', labelKey: 'layout.nav.duplicates', icon: CopyCheck },
    { to: '/empty', labelKey: 'layout.nav.empty', icon: FolderX },
    { to: '/large', labelKey: 'layout.nav.large', icon: ArrowDownWideNarrow },
    { to: '/sizes', labelKey: 'layout.nav.sizes', icon: LayoutDashboard },
  ],
};

const KEY = 'lanova_nav_tools';

/** Whether a tool page is open, and the group's expanded state (opens itself on a tool page, remembered per browser). */
export function useToolsGroup() {
  const { pathname } = useLocation();
  const inside = TOOLS.items.some((i) => pathname === i.to);
  const [open, setOpen] = useState(() => inside || localStorage.getItem(KEY) === '1');
  useEffect(() => {
    if (inside) setOpen(true);
  }, [inside]);
  const toggle = () =>
    setOpen((v) => {
      localStorage.setItem(KEY, v ? '0' : '1');
      return !v;
    });
  return { inside, open, toggle };
}
