import { useMemo, useState } from 'react';
import { ChevronRight, File as FileGlyph, Folder, FolderOpen } from 'lucide-react';
import { fileService } from '../../services';
import { useServiceQuery } from '../../hooks/useServiceQuery';
import { Button, ErrorState, LoadingState } from '../common/ui';
import type { ArchiveEntry, FileItem } from '../../types';
import { formatBytes } from '../../utils/files';
import { cn, formatDate } from '../../utils/format';
import { useT } from '../../i18n';

/** Archives the hosts can list without extracting (docs/API.md "Archive contents"). */
export const isListableArchive = (item: FileItem) => item.type === 'file' && /\.(zip|tar|tgz|gz)$/i.test(item.name);

interface Node {
  name: string;
  path: string;
  entry?: ArchiveEntry;
  folder: boolean;
  children: Map<string, Node>;
}

/** Builds a folder tree from flat paths; folders that only appear as parents are added. */
function buildTree(entries: ArchiveEntry[]): Node {
  const root: Node = { name: '', path: '', folder: true, children: new Map() };
  for (const e of entries) {
    const parts = e.path.split('/').filter(Boolean);
    let n = root;
    parts.forEach((p, i) => {
      const last = i === parts.length - 1;
      let c = n.children.get(p);
      if (!c) {
        c = { name: p, path: parts.slice(0, i + 1).join('/'), folder: !last || e.type === 'folder', children: new Map() };
        n.children.set(p, c);
      }
      if (last) {
        c.entry = e;
        c.folder ||= e.type === 'folder';
      }
      n = c;
    });
  }
  return root;
}

const sorted = (n: Node) => [...n.children.values()].sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, undefined, { numeric: true }));

function Rows({ node, depth, open, toggle }: { node: Node; depth: number; open: Set<string>; toggle: (p: string) => void }) {
  return (
    <>
      {sorted(node).map((c) => {
        const expanded = open.has(c.path);
        return (
          <li key={c.path} role="treeitem" aria-expanded={c.folder ? expanded : undefined} aria-level={depth + 1}>
            <div
              className={cn('flex items-center gap-1.5 rounded px-1.5 py-1 text-[12.5px]', c.folder && 'cursor-pointer hover:bg-hover')}
              style={{ paddingLeft: 6 + depth * 16 }}
              onClick={c.folder ? () => toggle(c.path) : undefined}
            >
              {c.folder ? <ChevronRight className={cn('size-3.5 shrink-0 text-muted transition-transform', expanded && 'rotate-90')} /> : <span className="w-3.5 shrink-0" />}
              {c.folder ? (expanded ? <FolderOpen className="size-4 shrink-0 text-accent" /> : <Folder className="size-4 shrink-0 text-accent" />) : <FileGlyph className="size-4 shrink-0 text-muted" />}
              <span className="min-w-0 flex-1 truncate" title={c.path}>{c.name}</span>
              {!c.folder && <span className="shrink-0 text-muted tabular-nums">{formatBytes(c.entry?.size ?? 0)}</span>}
              {c.entry?.modifiedAt && <span className="w-36 shrink-0 text-right text-faint max-sm:hidden">{formatDate(c.entry.modifiedAt, true)}</span>}
            </div>
            {c.folder && expanded && c.children.size > 0 && (
              <ul role="group">
                <Rows node={c} depth={depth + 1} open={open} toggle={toggle} />
              </ul>
            )}
          </li>
        );
      })}
    </>
  );
}

/** Read-only tree of an archive's files and folders, loaded from the host without extracting. */
export function ArchiveContents({ item }: { item: FileItem }) {
  const { t } = useT();
  const q = useServiceQuery(() => fileService.getArchiveContents(item.id), [item.id]);
  const tree = useMemo(() => (q.data ? buildTree(q.data.entries) : null), [q.data]);
  const allFolders = useMemo(() => {
    const out: string[] = [];
    const walk = (n: Node) => n.children.forEach((c) => c.folder && (out.push(c.path), walk(c)));
    if (tree) walk(tree);
    return out;
  }, [tree]);
  // Top-level folders start open, so a single wrapping folder shows its contents at once.
  const [open, setOpen] = useState<Set<string> | null>(null);
  const shown = open ?? new Set(tree ? sorted(tree).filter((c) => c.folder).map((c) => c.path) : []);
  const toggle = (p: string) => {
    const next = new Set(shown);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    setOpen(next);
  };

  if (q.error) return <ErrorState message={q.error} onRetry={q.refetch} />;
  if (q.loading || !q.data || !tree) return <LoadingState label={t('files.archive.loading')} />;
  const l = q.data;
  return (
    <div className="flex min-h-0 flex-col">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-[12.5px] text-muted">
          {t('files.archive.summary', { files: l.files, folders: Math.max(l.folders, allFolders.length), size: formatBytes(l.size) })}
        </p>
        {allFolders.length > 0 && (
          <Button size="sm" onClick={() => setOpen(shown.size >= allFolders.length ? new Set() : new Set(allFolders))}>
            {shown.size >= allFolders.length ? t('files.archive.collapseAll') : t('files.archive.expandAll')}
          </Button>
        )}
      </div>
      {l.truncated && <p className="mb-2 rounded-md bg-surface-2 px-2 py-1.5 text-[12px] text-warning">{t('files.archive.truncated', { count: l.entries.length })}</p>}
      {l.entries.length === 0 ? (
        <p className="py-6 text-center text-[12.5px] text-muted">{t('files.archive.empty')}</p>
      ) : (
        <ul role="tree" aria-label={t('files.archive.title')} className="min-h-0 overflow-auto rounded-lg border border-line p-1">
          <Rows node={tree} depth={0} open={shown} toggle={toggle} />
        </ul>
      )}
    </div>
  );
}
