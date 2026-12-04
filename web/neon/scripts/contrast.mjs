// Fails the build when a colour pair of neon.css falls below WCAG AA
// (4.5:1 for text, 3:1 for control outlines and focus rings).
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/neon.css', import.meta.url), 'utf8');
const block = (selector) => {
  const start = css.indexOf(`\n${selector} {`);
  const body = css.slice(start, css.indexOf('\n}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
};
const light = block(':root');
const dark = { ...light, ...block('.dark') };

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

let failed = 0;
for (const [name, t] of [['light', light], ['dark', dark]]) {
  const c = (k) => t[`c-${k}`];
  const pairs = [];
  const surfaces = ['bg', 'surface', 'surface-2', 'elevated', 'hover'];
  for (const bg of surfaces) for (const fg of ['fg', 'muted', 'faint', 'accent', 'danger']) pairs.push([`${fg} on ${bg}`, c(fg), c(bg), 4.5]);
  for (const bg of ['bg', 'surface', 'surface-2']) for (const fg of ['success', 'warning']) pairs.push([`${fg} on ${bg}`, c(fg), c(bg), 4.5]);
  for (const fg of ['fg', 'muted', 'accent']) pairs.push([`${fg} on accent-soft`, c(fg), c('accent-soft'), 4.5]);
  pairs.push(['danger on danger-soft', c('danger'), c('danger-soft'), 4.5]);
  pairs.push(['text on danger button', name === 'dark' ? '#3a0418' : '#ffffff', c('danger'), 4.5]);
  for (const stop of t['neon-gradient'].match(/#[0-9a-f]{6}/g)) pairs.push([`accent-fg on ${stop}`, c('accent-fg'), stop, 4.5]);
  pairs.push(['line-strong on surface', c('line-strong'), c('surface'), 3]);
  for (const [label, a, b, min] of pairs) {
    const r = ratio(a, b);
    if (r < min) {
      failed++;
      console.error(`${name}: ${label} is ${r.toFixed(2)}:1, needs ${min}:1`);
    }
  }
}
if (failed) process.exit(1);
console.log('Neon Light contrast check passed (light and dark)');
