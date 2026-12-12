import { useState } from 'react';
import { Input, Select } from '../common/ui';
import { useT } from '../../i18n';

const UNITS = { MB: 1024 ** 2, GB: 1024 ** 3 } as const;
type Unit = keyof typeof UNITS;
const KEY = 'lanova_large_min';

/** Smallest and largest minimum the hosts accept (docs/API.md, mode `large`). */
export const MIN_SIZE = { min: 1024 ** 2, max: 1024 ** 4 };
/** The last minimum used in this browser, 500 MB by default. */
export const savedMinSize = () => {
  const v = Number(localStorage.getItem(KEY));
  return v >= MIN_SIZE.min && v <= MIN_SIZE.max ? v : 500 * UNITS.MB;
};
export const saveMinSize = (bytes: number) => localStorage.setItem(KEY, String(bytes));

/** Minimum file size: a number with MB or GB; reports the size in bytes, or null when invalid. */
export function MinSizeInput({ id, initial, onChange }: { id: string; initial: number; onChange: (bytes: number | null) => void }) {
  const { t } = useT();
  const startUnit: Unit = initial >= UNITS.GB && initial % UNITS.GB === 0 ? 'GB' : 'MB';
  const [value, setValue] = useState(String(initial / UNITS[startUnit]));
  const [unit, setUnit] = useState<Unit>(startUnit);
  const report = (v: string, u: Unit) => {
    const n = Number(v);
    const bytes = Math.round(n * UNITS[u]);
    onChange(v.trim() && Number.isFinite(n) && bytes >= MIN_SIZE.min && bytes <= MIN_SIZE.max ? bytes : null);
  };
  return (
    <div className="flex items-center gap-2">
      <Input id={id} type="number" inputMode="decimal" min={unit === 'MB' ? 1 : 0.001} step="any" value={value} onChange={(e) => (setValue(e.target.value), report(e.target.value, unit))} className="w-28" />
      <Select value={unit} onChange={(e) => (setUnit(e.target.value as Unit), report(value, e.target.value as Unit))} aria-label={t('duplicates.largeItems.unit')} className="w-20">
        {(Object.keys(UNITS) as Unit[]).map((u) => (
          <option key={u} value={u}>{t(`duplicates.largeItems.units.${u}`)}</option>
        ))}
      </Select>
    </div>
  );
}
