/** Lets non-React modules (file actions) trigger router navigation. */
type Nav = (to: string) => void;
let nav: Nav | null = null;

export function setNavigator(fn: Nav) {
  nav = fn;
}

/** Route of the main file browser showing a folder (null = Home). Ids are opaque, so they are encoded. */
export function filesPath(folderId: string | null): string {
  return folderId === null ? '/files' : `/files?folder=${encodeURIComponent(folderId)}`;
}

/**
 * Navigate to `path`. By default only the route path is compared, so `goTo('/files')`
 * keeps the current folder; `exact` also compares the query string.
 */
export function goTo(path: string, exact = false) {
  const current = window.location.hash.replace(/^#/, '');
  const same = exact ? current === path : current.split('?')[0] === path.split('?')[0];
  if (nav && !same) nav(path);
}
