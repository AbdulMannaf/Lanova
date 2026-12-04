// Generates the deterministic mock filesystem JSON used by Lanova's mock API.
// Run: node scripts/generate-mocks.mjs   (output: src/mocks/*.json)
import { writeFileSync } from 'node:fs';

let seed = 1337;
const rand = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = (a) => a[Math.floor(rand() * a.length)];
const between = (a, b) => a + Math.floor(rand() * (b - a));

// All timestamps are relative to this date; the mock repository rebases them to "now" at runtime.
const REF = Date.parse('2026-11-28T09:00:00Z');
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString();
const ago = (minDays, maxDays) => REF - Math.floor((minDays + rand() * (maxDays - minDays)) * DAY);

const MIME = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', heic: 'image/heic',
  mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm',
  mp3: 'audio/mpeg', flac: 'audio/flac', wav: 'audio/wav', m4a: 'audio/mp4', m3u: 'audio/x-mpegurl',
  txt: 'text/plain', md: 'text/markdown', log: 'text/plain', csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword', odt: 'application/vnd.oasis.opendocument.text', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', gz: 'application/gzip', tar: 'application/x-tar',
  ts: 'text/typescript', tsx: 'text/typescript', js: 'text/javascript', json: 'application/json', css: 'text/css', html: 'text/html', py: 'text/x-python', go: 'text/x-go', kt: 'text/x-kotlin', sh: 'text/x-shellscript', yml: 'text/yaml', sql: 'application/sql', example: 'text/plain',
  iso: 'application/x-iso9660-image', exe: 'application/vnd.microsoft.portable-executable', msi: 'application/x-msi', apk: 'application/vnd.android.package-archive', bin: 'application/octet-stream', dat: 'application/octet-stream', img: 'application/octet-stream',
};
const SIZE = {
  pdf: [80e3, 9e6], jpg: [1.2e6, 6.5e6], jpeg: [1e6, 5e6], png: [150e3, 4e6], webp: [90e3, 900e3], gif: [200e3, 3e6], svg: [2e3, 60e3], heic: [1.5e6, 4e6],
  mp4: [25e6, 1.8e9], mov: [80e6, 2.4e9], mkv: [700e6, 4e9], webm: [5e6, 200e6],
  mp3: [3e6, 12e6], flac: [20e6, 60e6], wav: [5e6, 80e6], m4a: [1e6, 30e6], m3u: [200, 4e3],
  txt: [200, 40e3], md: [500, 30e3], log: [5e3, 4e6], csv: [4e3, 8e6],
  docx: [20e3, 3e6], doc: [30e3, 2e6], odt: [15e3, 1e6], pptx: [500e3, 30e6], xlsx: [12e3, 4e6], ods: [10e3, 1e6],
  zip: [1e6, 900e6], rar: [2e6, 500e6], '7z': [1e6, 700e6], gz: [100e3, 300e6], tar: [1e6, 400e6],
  ts: [400, 18e3], tsx: [600, 22e3], js: [300, 40e3], json: [100, 60e3], css: [200, 25e3], html: [400, 30e3], py: [300, 20e3], go: [500, 25e3], kt: [500, 20e3], sh: [100, 5e3], yml: [100, 6e3], sql: [500, 90e3], example: [100, 900],
  iso: [600e6, 4.5e9], exe: [2e6, 180e6], msi: [20e6, 60e6], apk: [8e6, 120e6], bin: [1e3, 50e6], dat: [1e3, 20e6], img: [1e9, 8e9],
};

const folders = [];
const files = [];
let fid = 0;
let did = 0;

function folder(name, parentId, opts = {}) {
  const created = opts.created ?? ago(60, 700);
  const f = {
    id: `d_${(++did).toString(36).padStart(4, '0')}`,
    name, type: 'folder', size: 0, parentId,
    createdAt: iso(created), modifiedAt: iso(Math.min(REF, created + rand() * 120 * DAY)),
    isStarred: !!opts.starred, isShared: !!opts.shared,
  };
  if (opts.readOnly) f.readOnly = true;
  folders.push(f);
  return f.id;
}

function file(name, parentId, opts = {}) {
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  const [lo, hi] = SIZE[ext] ?? [1e3, 5e6];
  const created = opts.created ?? ago(opts.minDays ?? 1, opts.maxDays ?? 500);
  const modified = Math.min(REF - 60000, created + rand() * 30 * DAY);
  const f = {
    id: `f_${(++fid).toString(36).padStart(4, '0')}`,
    name, type: 'file', mimeType: MIME[ext] ?? 'application/octet-stream', extension: ext || undefined,
    size: Math.floor(lo + Math.pow(rand(), 2) * (hi - lo)), parentId,
    createdAt: iso(created), modifiedAt: iso(modified),
    accessedAt: iso(Math.min(REF - 30000, modified + rand() * 10 * DAY)),
    isStarred: !!opts.starred, isShared: !!opts.shared,
  };
  if (opts.trashed) { f.isTrashed = true; f.trashedAt = iso(ago(0.2, 20)); }
  files.push(f);
  return f.id;
}
const many = (parent, names, opts) => names.map((n) => file(n, parent, opts));

// ---------- Tree ----------
const documents = folder('Documents', null, { starred: true });
const work = folder('Work', documents);
const reports = folder('Reports', work);
many(reports, ['Q1 2026 Financial Report.pdf', 'Q2 2026 Financial Report.pdf', 'Q3 2026 Financial Report.pdf', 'Annual Review 2025.pdf', 'Market Analysis.docx', 'KPI Dashboard Export.xlsx', 'Team Velocity.csv']);
const pres = folder('Presentations', work, { shared: true });
many(pres, ['Product Roadmap 2027.pptx', 'Investor Pitch Deck.pptx', 'All Hands November.pptx', 'Design System Overview.pdf']);
const notes = folder('Meeting Notes', work);
many(notes, ['2026-11-03 Standup.md', '2026-11-10 Planning.md', '2026-11-17 Retro.md', '2026-11-24 Sync with Design.md', 'Action Items.txt'], { maxDays: 30 });
many(work, ['Employee Handbook.pdf', 'Project Charter.docx', 'Budget 2027 Draft.xlsx', 'Org Chart.png']);
const personal = folder('Personal', documents);
many(personal, ['Passport Scan.pdf', 'Tax Return 2025.pdf', 'Apartment Lease.pdf', 'Recipes.md', 'Reading List.txt', 'Workout Plan.xlsx', 'Wedding Guest List.xlsx', 'Travel Checklist.docx']);
const invoices = folder('Invoices 2026', documents);
for (let m = 1; m <= 11; m++) file(`Invoice-2026-${String(m).padStart(2, '0')}-0${between(10, 99)}.pdf`, invoices, { created: REF - (335 - m * 30) * DAY });
const contracts = folder('Contracts', documents);
many(contracts, ['Freelance Agreement - Acme Corp.pdf', 'NDA - Nimbus Labs.pdf', 'Service Contract 2026.docx', 'Vendor Terms.pdf']);
const resumes = folder('Resumes', documents);
many(resumes, ['Resume 2026.pdf', 'Resume 2026.docx', 'Cover Letter - Template.docx', 'Portfolio Links.txt']);
many(documents, ['Notes.txt', 'Shopping List.txt', 'Household Budget.xlsx', 'Insurance Policy.pdf', 'Car Maintenance Log.ods', 'Ideas.md']);
file('Old Budget 2024.xlsx', documents, { trashed: true });
file('Draft Letter.docx', documents, { trashed: true });

const pictures = folder('Pictures', null);
const camera = folder('Camera', pictures);
{
  let t = REF - 420 * DAY;
  for (let i = 0; i < 420; i++) {
    t += between(2, 30) * 3600000 * rand() + 1800000;
    const d = new Date(Math.min(t, REF - 3600000));
    const stamp = d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const isVid = rand() < 0.06;
    const ext = isVid ? 'mp4' : pick(['jpg', 'jpg', 'jpg', 'heic']);
    file(`${isVid ? 'VID' : 'IMG'}_${stamp.slice(0, 8)}_${stamp.slice(8)}.${ext}`, camera, { created: d.getTime(), starred: rand() < 0.02 });
  }
}
const screenshots = folder('Screenshots', pictures);
for (let i = 0; i < 36; i++) {
  const day = new Date(ago(0.1, 200)).toISOString().slice(0, 10);
  file(`Screenshot ${day} at ${between(8, 23)}.${String(between(0, 59)).padStart(2, '0')}.${between(10, 59)}.png`, screenshots);
}
const wallpapers = folder('Wallpapers', pictures);
many(wallpapers, ['Aurora Borealis.jpg', 'Mountain Lake.jpg', 'Desert Dunes.jpg', 'City at Night.jpg', 'Abstract Waves.png', 'Forest Mist.jpg', 'Minimal Gradient.webp', 'Ocean Sunset.jpg']);
const lisbon = folder('Vacation 2026 - Lisbon', pictures, { starred: true, shared: true });
for (let i = 1; i <= 48; i++) file(`Lisbon_${String(i).padStart(3, '0')}.jpg`, lisbon, { created: REF - 140 * DAY + i * 7200000 });
many(pictures, ['Profile Photo.jpg', 'Family Portrait 2025.jpg', 'Logo Sketch.png', 'Animated Banner.gif', 'Icon Set.svg']);

const music = folder('Music', null);
const albums = folder('Albums', music);
const nightDrive = folder('Night Drive', albums);
['Neon Skyline', 'Midnight Highway', 'Afterglow', 'Static Hearts', 'Coastline', 'Rearview', 'Low Lights', 'Last Exit'].forEach((n, i) => file(`${String(i + 1).padStart(2, '0')} - ${n}.flac`, nightDrive));
const acoustic = folder('Acoustic Sessions', albums);
['Morning Light', 'Paper Boats', 'Quiet Rooms', 'Harbor', 'Long Way Home'].forEach((n, i) => file(`${String(i + 1).padStart(2, '0')} - ${n}.mp3`, acoustic));
const podcasts = folder('Podcasts', music);
for (let i = 140; i < 152; i++) file(`Tech Weekly Ep ${i}.mp3`, podcasts);
const memos = folder('Voice Memos', music);
many(memos, ['Idea - chorus melody.m4a', 'Interview Notes.m4a', 'Grocery Reminder.m4a', 'Guitar Riff.wav']);
many(music, ['Favorites Playlist.m3u', 'Lo-fi Beats Mix.mp3']);

const videos = folder('Videos', null);
const family = folder('Family', videos);
many(family, ['Birthday Party 2025.mp4', 'Beach Day.mov', 'First Steps.mp4', 'Holiday Dinner.mp4']);
const tutorials = folder('Tutorials', videos, { shared: true });
many(tutorials, ['React Hooks Deep Dive.mp4', 'Go Concurrency Patterns.mkv', 'Ktor Server Basics.mp4', 'Tailwind Tips.webm']);
const recordings = folder('Screen Recordings', videos);
for (let i = 1; i <= 10; i++) file(`Screen Recording ${String(i).padStart(2, '0')}.webm`, recordings, { maxDays: 90 });
many(videos, ['Drone Footage - Coast.mov', 'Timelapse Sunset.mp4']);

const downloads = folder('Downloads', null);
many(downloads, ['ubuntu-24.04.1-desktop-amd64.iso', 'VSCodeUserSetup-x64.exe', 'node-v22.11.0-x64.msi', 'Statement_Oct_2026.pdf', 'boarding-pass.pdf', 'dataset-sample.csv', 'fonts-inter.zip', 'wallpaper-pack.7z', 'app-release.apk', 'meeting-recording.mp4', 'brochure.pdf', 'firmware.bin', 'invoice_8812.pdf', 'archive.tar', 'readme.txt', 'unknown_attachment.dat'], { maxDays: 45 });
file('setup-old-version.exe', downloads, { trashed: true });
file('temp-export.csv', downloads, { trashed: true });

const projects = folder('Projects', null, { starred: true });
const lanova = folder('Lanova', projects, { starred: true });
const src = folder('src', lanova);
const comps = folder('components', src);
many(comps, ['FileGrid.tsx', 'FileList.tsx', 'FileCard.tsx', 'Sidebar.tsx', 'Topbar.tsx', 'DropZonePanel.tsx', 'Breadcrumbs.tsx'], { maxDays: 20 });
const svc = folder('services', src);
many(svc, ['fileService.ts', 'deviceService.ts', 'storageService.ts', 'http.ts'], { maxDays: 20 });
const hooksF = folder('hooks', src);
many(hooksF, ['useSelection.ts', 'useDragDrop.ts', 'useKeyboard.ts'], { maxDays: 20 });
many(src, ['App.tsx', 'main.tsx', 'router.tsx', 'index.css'], { maxDays: 20 });
const docs = folder('docs', lanova);
many(docs, ['architecture.md', 'api-contract.md', 'roadmap.md'], { maxDays: 25 });
const server = folder('server', lanova);
many(server, ['main.go', 'handlers.go', 'Application.kt', 'Routing.kt'], { maxDays: 25 });
many(lanova, ['README.md', 'package.json', 'tsconfig.json', 'vite.config.ts', 'docker-compose.yml', 'env.example'], { maxDays: 25 });
const portfolio = folder('Portfolio Site', projects);
many(portfolio, ['index.html', 'styles.css', 'script.js', 'hero.webp', 'deploy.sh']);
const analysis = folder('Data Analysis', projects);
many(analysis, ['analysis.py', 'sales_2026.csv', 'cleaning.sql', 'results.xlsx', 'notebook-export.html', 'config.yml']);
file('scratch.js', projects, { trashed: true });

const archives = folder('Archives', null);
const backups = folder('Backups', archives);
many(backups, ['phone-backup-2026-06.zip', 'photos-2024.tar.gz', 'documents-2025.7z', 'website-backup.rar']);
many(archives, ['old-projects.zip', 'email-archive-2023.zip', 'mixtapes.rar']);

const team = folder('Shared with Team', null, { shared: true });
many(team, ['Brand Guidelines.pdf', 'Sprint Board Export.csv', 'Shared Budget.xlsx', 'Onboarding Guide.docx', 'Team Photo.jpg']);

const ext = folder('External SSD', null);
const media = folder('Media Library', ext);
many(media, ['Interstellar (2014).mkv', 'Blade Runner 2049.mkv', 'Nature Documentary S01E01.mp4', 'Concert Live 2019.mp4']);
const b25 = folder('Backups 2025', ext);
many(b25, ['full-system-2025-12.img', 'laptop-home.tar', 'projects-snapshot.zip']);

const system = folder('System', null, { readOnly: true });
const logs = folder('Logs', system, { readOnly: true });
many(logs, ['server.log', 'access.log', 'errors.log', 'indexer.log'], { maxDays: 3 });
const cfg = folder('Config', system, { readOnly: true });
many(cfg, ['lanova.yml', 'devices.json', 'mime-types.json']);

// A trashed folder that still contains files
const oldF = folder('Old Mockups', projects);
many(oldF, ['mockup-v1.png', 'mockup-v2.png', 'feedback.txt']);
const oldRec = folders.find((f) => f.id === oldF);
oldRec.isTrashed = true;
oldRec.trashedAt = iso(ago(1, 8));

// Stars and shares
for (const f of files) if (!f.isStarred && rand() < 0.025) f.isStarred = true;
const byName = (n) => files.find((f) => f.name === n);
['Product Roadmap 2027.pptx', 'Q3 2026 Financial Report.pdf', 'Brand Guidelines.pdf', 'README.md', 'Resume 2026.pdf', 'Budget 2027 Draft.xlsx'].forEach((n) => (byName(n).isStarred = true));
const shareTargets = ['Product Roadmap 2027.pptx', 'Brand Guidelines.pdf', 'Shared Budget.xlsx', 'Resume 2026.pdf', 'Drone Footage - Coast.mov', 'architecture.md', 'Q3 2026 Financial Report.pdf'];
shareTargets.forEach((n) => (byName(n).isShared = true));

// ---------- Shares ----------
const perms = ['view', 'edit', 'view', 'download', 'view', 'edit', 'view'];
const shares = [];
const sharedItems = [...folders.filter((f) => f.isShared), ...shareTargets.map(byName)];
sharedItems.forEach((it, i) => {
  const created = ago(1, 90);
  const expires = i % 3 === 0 ? null : created + between(7, 120) * DAY;
  shares.push({
    id: `s_${String(i + 1).padStart(3, '0')}`,
    itemId: it.id,
    token: Array.from({ length: 10 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(rand() * 32)]).join(''),
    permission: perms[i % perms.length],
    status: expires && expires < REF ? 'expired' : i === 4 ? 'disabled' : 'active',
    createdAt: iso(created),
    expiresAt: expires ? iso(expires) : null,
    sharedWith: pick(['Anyone on the LAN', 'Team devices', 'Pixel 8 Pro', 'MacBook Air M3', 'Anyone with the link']),
    accessCount: between(0, 60),
  });
});

// ---------- Activities ----------
const deviceNames = ['NOVA-DESKTOP', 'Pixel 8 Pro', 'MacBook Air M3', 'Ubuntu ThinkPad', 'iPad Pro'];
const acts = [];
const recent = [...files].filter((f) => !f.isTrashed).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 40);
const types = ['upload', 'download', 'rename', 'move', 'create_folder', 'delete', 'share', 'copy'];
const destNames = ['Documents', 'Projects', 'Archives', 'Downloads'];
for (let i = 0; i < 28; i++) {
  const it = recent[i];
  const type = types[i % types.length];
  const at = REF - Math.floor((i * i * 0.35 + rand() * 0.8) * 3600000);
  const a = { id: `a_${String(i + 1).padStart(3, '0')}`, type, itemId: it.id, itemName: it.name, itemType: 'file', device: pick(deviceNames), timestamp: iso(at) };
  if (type === 'create_folder') { const fo = pick(folders); a.itemId = fo.id; a.itemName = fo.name; a.itemType = 'folder'; }
  if (type === 'rename') a.details = 'Renamed from "' + it.name.replace(/\.(\w+)$/, ' (old).$1') + '"';
  if (type === 'move') a.details = 'Moved to ' + pick(destNames);
  if (type === 'delete') a.details = 'Moved to Trash';
  if (type === 'copy') a.details = 'Copied to ' + pick(destNames);
  acts.push(a);
}

const write = (n, d) => writeFileSync(new URL(`../src/mocks/${n}`, import.meta.url), JSON.stringify(d, null, 2) + '\n');
write('folders.json', folders);
write('files.json', files);
write('shares.json', shares);
write('activities.json', acts);
console.log(`folders: ${folders.length}, files: ${files.length}, shares: ${shares.length}, activities: ${acts.length}`);
