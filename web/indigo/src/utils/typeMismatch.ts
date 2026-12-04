/**
 * Files whose extension/content mismatch warning the user chose not to see again
 * (per browser, like other preferences). Ids encode the path (ADR-11), so a rename or move
 * shows the warning again for the new name, which is intended.
 */
const KEY = 'lanova.typeMismatchIgnored';
const MAX = 500;

function read(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const isMismatchIgnored = (id: string) => read().includes(id);

export function ignoreMismatch(id: string) {
  const ids = [id, ...read().filter((x) => x !== id)].slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(ids));
  } catch {
    /* storage full or blocked: the warning just shows again next time */
  }
}
