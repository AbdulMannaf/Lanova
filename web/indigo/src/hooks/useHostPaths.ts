import { useEffect, useMemo, useState } from "react";
import { fileService } from "../services";

/**
 * Real host paths (C:\Users\me\Photos, /home/me/Photos) for folder ids, to show instead of the
 * display location with the volume's name. Ids encode the path, so an answer never goes stale and
 * is kept for the page load. Ids the host cannot resolve (root, trash ids, folders that are gone)
 * map to null; callers then show the display location.
 */
const known = new Map<string, string | null>();
const BATCH = 1000;

async function resolve(ids: string[]) {
  for (let i = 0; i < ids.length; i += BATCH) {
    const part = ids.slice(i, i + BATCH);
    try {
      const paths = await fileService.getHostPaths(part);
      part.forEach((id, n) => known.set(id, paths[n] ?? null));
    } catch {
      // One bad id fails the whole request: ask for the rest one by one.
      await Promise.all(
        part.map((id) =>
          fileService.getHostPaths([id]).then(
            (p) => known.set(id, p[0] ?? null),
            () => known.set(id, null),
          ),
        ),
      );
    }
  }
}

export function useHostPaths(
  ids: (string | null | undefined)[],
): Map<string, string | null> {
  const wanted = useMemo(
    () =>
      [
        ...new Set(ids.filter((id): id is string => !!id && id !== "root")),
      ].sort(),
    [ids],
  );
  const key = wanted.join("\n");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const missing = wanted.filter((id) => !known.has(id));
    if (!missing.length) return;
    let alive = true;
    void resolve(missing).then(() => alive && setVersion((v) => v + 1));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(
    () => new Map(wanted.map((id) => [id, known.get(id) ?? null])),
    [key, version],
  );
}

/** The items with `location` replaced by the real host path of their folder, where there is one. */
export function useWithHostLocations<
  T extends { parentId: string | null; location?: string },
>(items: T[]): T[] {
  const paths = useHostPaths(
    useMemo(() => items.map((i) => i.parentId), [items]),
  );
  return useMemo(
    () =>
      items.map((i) => {
        const p = i.parentId ? paths.get(i.parentId) : null;
        return p ? { ...i, location: p } : i;
      }),
    [items, paths],
  );
}
