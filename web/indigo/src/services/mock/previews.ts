import type { FileItem, FilePreviewData } from '../../types';
import { getFileKind, splitName } from '../../utils/files';
import { mockAudioUrl, mockImageUrl, mockVideoUrl } from '../../utils/mockMedia';

const CODE: Record<string, (name: string) => string> = {
  ts: (n) => `// ${n}
import type { FileItem } from '../types';

export interface ListOptions {
  folderId: string | null;
  sort?: 'name' | 'size' | 'modifiedAt';
}

const BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api';

/** Fetch the contents of a folder from the Lanova server. */
export async function listFolder({ folderId, sort = 'name' }: ListOptions): Promise<FileItem[]> {
  const params = new URLSearchParams({ sort });
  if (folderId) params.set('parent', folderId);
  const res = await fetch(\`\${BASE_URL}/files?\${params}\`);
  if (!res.ok) throw new Error(\`Request failed: \${res.status}\`);
  return (await res.json()) as FileItem[];
}

export const isFolder = (item: FileItem): boolean => item.type === 'folder';
`,
  tsx: (n) => `// ${n}
import { useState } from 'react';
import { Folder } from 'lucide-react';

interface Props {
  name: string;
  count: number;
  onOpen: () => void;
}

export function ${splitName(n)[0].replace(/[^A-Za-z0-9]/g, '') || 'Component'}({ name, count, onOpen }: Props) {
  const [hover, setHover] = useState(false);
  return (
    <button
      className="flex items-center gap-2 rounded-md px-3 py-2"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onDoubleClick={onOpen}
    >
      <Folder size={16} />
      <span>{name}</span>
      {hover && <small>{count} items</small>}
    </button>
  );
}
`,
  js: (n) => `// ${n}
const menu = document.querySelector('#menu');
const toggle = document.querySelector('.menu-toggle');

toggle.addEventListener('click', () => {
  const open = menu.classList.toggle('open');
  toggle.setAttribute('aria-expanded', String(open));
});

function debounce(fn, wait = 200) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

window.addEventListener('resize', debounce(() => console.log('resized')));
`,
  json: (n) =>
    n === 'package.json'
      ? `{
  "name": "lanova",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build"
  },
  "dependencies": {
    "react": "^18.3.1",
    "zustand": "^5.0.0"
  }
}
`
      : `{
  "version": 1,
  "generatedAt": "2026-11-27T21:04:00Z",
  "entries": [
    { "id": "dev_001", "name": "NOVA-DESKTOP", "trusted": true },
    { "id": "dev_002", "name": "Pixel 8 Pro", "trusted": true },
    { "id": "dev_007", "name": "Unknown device", "trusted": false }
  ]
}
`,
  go: (n) => `// ${n}
package main

import (
	"log"
	"net/http"
	"time"
)

type FileItem struct {
	ID         string    \`json:"id"\`
	Name       string    \`json:"name"\`
	Type       string    \`json:"type"\`
	Size       int64     \`json:"size"\`
	ParentID   *string   \`json:"parentId"\`
	ModifiedAt time.Time \`json:"modifiedAt"\`
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/files", listFiles)
	mux.Handle("/", http.FileServer(http.Dir("./dist")))

	log.Println("Lanova listening on :8080")
	if err := http.ListenAndServe(":8080", mux); err != nil {
		log.Fatal(err)
	}
}
`,
  kt: (n) => `// ${n}
package app.lanova.server

import io.ktor.server.application.*
import io.ktor.server.engine.*
import io.ktor.server.netty.*
import io.ktor.server.response.*
import io.ktor.server.routing.*

fun main() {
    embeddedServer(Netty, port = 8080, host = "0.0.0.0") {
        routing {
            get("/api/health") {
                call.respond(mapOf("status" to "ok"))
            }
            get("/api/files") {
                val parent = call.request.queryParameters["parent"]
                call.respond(FileRepository.list(parent))
            }
        }
    }.start(wait = true)
}
`,
  py: (n) => `# ${n}
import pandas as pd

def load_sales(path: str) -> pd.DataFrame:
    """Load and normalise the monthly sales export."""
    df = pd.read_csv(path, parse_dates=["date"])
    df["region"] = df["region"].str.strip().str.title()
    return df.dropna(subset=["amount"])

if __name__ == "__main__":
    sales = load_sales("sales_2026.csv")
    summary = sales.groupby("region")["amount"].agg(["sum", "mean", "count"])
    print(summary.sort_values("sum", ascending=False))
`,
  css: (n) => `/* ${n} */
:root {
  --accent: #6366f1;
  --radius: 8px;
}

body {
  margin: 0;
  font-family: Inter, system-ui, sans-serif;
  color: #0f172a;
}

.hero {
  display: grid;
  place-items: center;
  min-height: 60vh;
  border-radius: var(--radius);
}
`,
  html: (n) => `<!-- ${n} -->
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Portfolio</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <main class="hero">
      <h1>Hi, I'm Alex.</h1>
      <p>I design and build tools for small teams.</p>
    </main>
    <script src="script.js"></script>
  </body>
</html>
`,
  sh: (n) => `#!/usr/bin/env bash
# ${n}
set -euo pipefail

echo "Building site..."
npm run build
rsync -avz --delete dist/ deploy@192.168.1.5:/srv/www/portfolio
echo "Done."
`,
  yml: (n) => `# ${n}
server:
  host: 0.0.0.0
  port: 8080
  root: "C:/Users/Alex/Lanova"
security:
  require_approval: true
  session_timeout: 60m
indexing:
  enabled: true
  exclude:
    - node_modules
    - .git
`,
  sql: (n) => `-- ${n}
SELECT region,
       DATE_TRUNC('month', sold_at) AS month,
       SUM(amount)                  AS revenue
FROM sales
WHERE sold_at >= DATE '2026-01-01'
  AND amount IS NOT NULL
GROUP BY region, month
ORDER BY month, revenue DESC;
`,
};
CODE.jsx = CODE.tsx;
CODE.yaml = CODE.yml;

function textFor(item: FileItem): string {
  const ext = item.extension ?? '';
  const [base] = splitName(item.name);
  if (item.name === 'README.md')
    return `# Lanova

A LAN file manager that lets any device on your network browse and manage files on a host computer or phone.

## Features

- Browse, upload and download files
- Drop Zone for moving files between two folders
- Connected device management

## Getting started

\`\`\`bash
npm install
npm run dev
\`\`\`

> Backends: Go (Windows/Linux) and Kotlin/Ktor (Android).
`;
  if (ext === 'md')
    return `# ${base}

## Summary

Notes captured on ${new Date(item.modifiedAt).toDateString()}.

- Review open items from the previous session
- Agree on owners and deadlines
- Share the updated plan with the team

## Action items

1. **Alex** – finalise the storage dashboard
2. **Sam** – test drag-and-drop on tablets
3. **Riya** – document the API contract

_This is mock preview content generated by Lanova._
`;
  if (ext === 'log') {
    const lines: string[] = [];
    const levels = ['INFO', 'INFO', 'INFO', 'WARN', 'DEBUG', 'ERROR'];
    const msgs = ['GET /api/files?parent=d_0001 200 12ms', 'device 192.168.1.23 connected', 'indexer: scanned 713 files', 'PUT /api/files/move 200 31ms', 'session expired for 192.168.1.52', 'upload rejected: exceeds max size', 'thumbnail cache warmed'];
    const now = Date.parse(item.modifiedAt);
    for (let i = 0; i < 40; i++) lines.push(`${new Date(now - (40 - i) * 61000).toISOString()} [${levels[i % levels.length]}] ${msgs[(i * 3) % msgs.length]}`);
    return lines.join('\n');
  }
  if (ext === 'm3u') return '#EXTM3U\n#EXTINF:241,Night Drive - Neon Skyline\nAlbums/Night Drive/01 - Neon Skyline.flac\n#EXTINF:198,Acoustic Sessions - Harbor\nAlbums/Acoustic Sessions/04 - Harbor.mp3\n';
  return `${base}
${'='.repeat(Math.min(40, base.length))}

This is a plain text file stored on the Lanova host.

- Created:  ${new Date(item.createdAt).toLocaleString()}
- Modified: ${new Date(item.modifiedAt).toLocaleString()}

Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer posuere erat a ante
venenatis dapibus posuere velit aliquet. Maecenas faucibus mollis interdum.

(Mock preview content – no file was read from disk.)
`;
}

function docPages(item: FileItem, count: number): string[] {
  const [base] = splitName(item.name);
  const paras = [
    'This document provides an overview of the current state, key findings and recommended next steps. It is intended for internal circulation only.',
    'Over the reporting period, usage grew steadily across all regions. Network transfers peaked mid-month, driven largely by media uploads from mobile devices.',
    'We recommend prioritising reliability improvements to the upload pipeline, followed by broader platform support for removable storage on Android.',
    'Appendix A lists the methodology and raw figures used to produce the charts in this document.',
  ];
  return Array.from({ length: count }, (_, i) =>
    i === 0 ? `# ${base}\n\n${paras[0]}\n\n## Highlights\n\n${paras[1]}` : `## Section ${i + 1}\n\n${paras[(i + 1) % paras.length]}\n\n${paras[(i + 2) % paras.length]}`,
  );
}

function sheetRows(item: FileItem): string[][] {
  const head = ['Month', 'Region', 'Revenue', 'Units', 'Growth'];
  const regions = ['North', 'South', 'East', 'West'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'];
  let seed = item.id.split('').reduce((s, c) => s + c.charCodeAt(0), 0);
  const r = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const rows = [head];
  months.forEach((m) => regions.forEach((g) => rows.push([m, g, `$${(8000 + r() * 22000).toFixed(0)}`, String(Math.floor(40 + r() * 300)), `${(r() * 18 - 4).toFixed(1)}%`])));
  return rows.slice(0, 30);
}

export async function buildPreview(item: FileItem, blob?: File): Promise<FilePreviewData> {
  const kind = getFileKind(item);
  if (blob) {
    if (['image', 'video', 'audio', 'pdf'].includes(kind)) return { kind, url: URL.createObjectURL(blob), simulated: false };
    if (kind === 'text' || kind === 'code') return { kind, text: (await blob.text()).slice(0, 200_000), simulated: false };
  }
  switch (kind) {
    case 'image':
      return { kind, url: mockImageUrl(item.id, 1600, 1050), simulated: true };
    case 'audio':
      return { kind, url: mockAudioUrl(item.id), simulated: true };
    case 'video':
      return { kind, url: await mockVideoUrl(item.id, item.name), simulated: true };
    case 'pdf':
      return { kind, pages: docPages(item, 4), simulated: true };
    case 'document':
    case 'presentation':
      return { kind, pages: docPages(item, 2), simulated: true };
    case 'spreadsheet':
      if (item.extension === 'csv') return { kind, rows: sheetRows(item), text: sheetRows(item).map((r) => r.join(',')).join('\n'), simulated: true };
      return { kind, rows: sheetRows(item), simulated: true };
    case 'code':
      return { kind, text: (CODE[item.extension ?? ''] ?? CODE.ts)(item.name), simulated: true };
    case 'text':
      return { kind, text: textFor(item), simulated: true };
    default:
      return { kind, simulated: true };
  }
}
