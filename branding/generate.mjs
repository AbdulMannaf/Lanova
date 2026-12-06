#!/usr/bin/env node
/**
 * Generates every Lanova icon from the single source branding/icon.svg, so the
 * web interface, the desktop window, the executable and installers can never
 * drift apart (they did: Wails had created its own default icon).
 *
 *   node branding/generate.mjs          (run by desktop/scripts/build.*)
 *
 * Outputs (all committed):
 *   web/shared/public/favicon.svg, icon-192.png, icon-512.png, apple-touch-icon.png
 *   desktop/gui/public/favicon.svg
 *   desktop/packaging/appicon.png          (Wails app icon, 1024 px)
 *   desktop/packaging/windows/icon.ico     (exe, window, taskbar, NSIS installer: 16–256 px)
 *   desktop/packaging/linux/icons/<n>x<n>/lanova.png (hicolor sizes for .deb/AppImage)
 */
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const svg = readFileSync(join(here, 'icon.svg'));

function png(size) {
  return new Resvg(svg, { fitTo: { mode: 'width', value: size }, background: 'rgba(0,0,0,0)' }).render().asPng();
}

function write(rel, data) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
  console.log('  ' + rel);
}

/** ICO with PNG-compressed images (supported by Windows Vista and later). */
function ico(sizes) {
  const images = sizes.map((s) => ({ s, data: png(s) }));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ s, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(s >= 256 ? 0 : s, e); // 0 means 256
    header.writeUInt8(s >= 256 ? 0 : s, e + 1);
    header.writeUInt8(0, e + 2); // palette
    header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4); // colour planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.data)]);
}

console.log('Generating icons from branding/icon.svg');
for (const dest of ['web/shared/public/favicon.svg', 'desktop/gui/public/favicon.svg']) {
  copyFileSync(join(here, 'icon.svg'), join(root, dest));
  console.log('  ' + dest);
}
write('web/shared/public/icon-192.png', png(192));
write('web/shared/public/icon-512.png', png(512));
write('web/shared/public/apple-touch-icon.png', png(180));
write('desktop/packaging/appicon.png', png(1024));
write('desktop/packaging/windows/icon.ico', ico([16, 20, 24, 32, 40, 48, 64, 96, 128, 256]));
for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) write(`desktop/packaging/linux/icons/${s}x${s}/lanova.png`, png(s));
// Android launcher icon (legacy mipmaps; minSdk 26 still accepts PNG mipmaps).
for (const [d, s] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
  write(`android/app/src/main/res/mipmap-${d}/ic_launcher.png`, png(s));
}
// Android notification icon: white glyph only (status-bar icons are alpha masks).
const glyph = Buffer.from(svg.toString().replace(/<rect[^>]*\/>/, '').replaceAll('#fff', '#ffffff'));
for (const [d, s] of [['mdpi', 24], ['hdpi', 36], ['xhdpi', 48], ['xxhdpi', 72], ['xxxhdpi', 96]]) {
  const img = new Resvg(glyph, { fitTo: { mode: 'width', value: s }, background: 'rgba(0,0,0,0)' }).render().asPng();
  write(`android/app/src/main/res/drawable-${d}/ic_stat_lanova.png`, img);
}
