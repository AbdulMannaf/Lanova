import { t as tr } from '../i18n';
/**
 * Procedurally generated sample media for mock mode, so previews work offline
 * on a LAN without bundling large assets.
 */

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const cache = new Map<string, string>();

/** Deterministic landscape-style SVG image. */
export function mockImageUrl(seed: string, w = 640, h = 420): string {
  const key = `${seed}:${w}x${h}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const n = hash(seed);
  const hue = n % 360;
  const hue2 = (hue + 40 + ((n >> 8) % 80)) % 360;
  const sunX = 15 + ((n >> 4) % 70);
  const sunY = 18 + ((n >> 12) % 25);
  const m1 = 45 + ((n >> 3) % 20);
  const m2 = 55 + ((n >> 9) % 20);
  const variant = n % 3;
  const hills =
    variant === 0
      ? `<path d="M0 ${h * m1 / 100} L${w * 0.25} ${h * 0.35} L${w * 0.5} ${h * m2 / 100} L${w * 0.75} ${h * 0.3} L${w} ${h * 0.55} V${h} H0Z" fill="hsl(${hue2} 35% 30%)"/>`
      : variant === 1
        ? `<path d="M0 ${h * 0.7} Q${w * 0.3} ${h * 0.45} ${w * 0.6} ${h * 0.68} T${w} ${h * 0.6} V${h} H0Z" fill="hsl(${hue2} 40% 32%)"/>`
        : `<rect x="${w * 0.1}" y="${h * 0.4}" width="${w * 0.12}" height="${h * 0.6}" fill="hsl(${hue2} 25% 22%)"/><rect x="${w * 0.26}" y="${h * 0.3}" width="${w * 0.1}" height="${h * 0.7}" fill="hsl(${hue2} 25% 26%)"/><rect x="${w * 0.4}" y="${h * 0.5}" width="${w * 0.16}" height="${h * 0.5}" fill="hsl(${hue2} 25% 20%)"/><rect x="${w * 0.62}" y="${h * 0.25}" width="${w * 0.11}" height="${h * 0.75}" fill="hsl(${hue2} 25% 24%)"/><rect x="${w * 0.78}" y="${h * 0.45}" width="${w * 0.14}" height="${h * 0.55}" fill="hsl(${hue2} 25% 18%)"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 62%)"/><stop offset="1" stop-color="hsl(${hue2} 60% 42%)"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><circle cx="${w * sunX / 100}" cy="${h * sunY / 100}" r="${h * 0.09}" fill="hsl(${(hue + 30) % 360} 90% 85%)" opacity=".9"/>${hills}<path d="M0 ${h * 0.82} Q${w * 0.5} ${h * 0.75} ${w} ${h * 0.85} V${h} H0Z" fill="hsl(${hue2} 30% 16%)" opacity=".85"/></svg>`;
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  cache.set(key, url);
  return url;
}

/** Short synthesized melody encoded as a WAV blob URL. */
export function mockAudioUrl(seed: string): string {
  const key = `audio:${seed}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const rate = 22050;
  const seconds = 12;
  const n = rate * seconds;
  const data = new Int16Array(n);
  const h = hash(seed);
  const scale = [0, 2, 4, 7, 9, 12, 14];
  const base = 196 * Math.pow(2, (h % 5) / 12);
  const beat = rate * (0.25 + ((h >> 4) % 3) * 0.05);
  for (let i = 0; i < n; i++) {
    const step = Math.floor(i / beat);
    const note = scale[(hash(seed + step) >> 3) % scale.length];
    const f = base * Math.pow(2, note / 12);
    const t = i / rate;
    const local = (i % beat) / beat;
    const env = Math.min(1, local * 30) * Math.exp(-local * 3.2);
    const bass = Math.sin(2 * Math.PI * (base / 2) * t) * 0.18;
    const v = (Math.sin(2 * Math.PI * f * t) * 0.5 + Math.sin(4 * Math.PI * f * t) * 0.12) * env + bass * (0.6 + 0.4 * Math.sin(t * 1.3));
    const fade = Math.min(1, t / 0.3, (seconds - t) / 0.8);
    data[i] = Math.max(-1, Math.min(1, v * 0.55 * fade)) * 32767;
  }
  const buf = new ArrayBuffer(44 + data.byteLength);
  const dv = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  dv.setUint32(4, 36 + data.byteLength, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, 'data');
  dv.setUint32(40, data.byteLength, true);
  new Int16Array(buf, 44).set(data);
  const url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  cache.set(key, url);
  return url;
}

/** Records a short animated canvas clip as WebM. Resolves undefined if unsupported. */
export async function mockVideoUrl(seed: string, title: string): Promise<string | undefined> {
  const key = `video:${seed}`;
  const hit = cache.get(key);
  if (hit) return hit;
  if (typeof MediaRecorder === 'undefined') return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  const ctx = canvas.getContext('2d');
  if (!ctx || !('captureStream' in canvas)) return undefined;
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
  if (!mime) return undefined;
  const h = hash(seed);
  const hue = h % 360;
  const stream = canvas.captureStream(30);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_200_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const duration = 4000;
  const start = performance.now();
  let raf = 0;
  const draw = () => {
    const t = (performance.now() - start) / 1000;
    const g = ctx.createLinearGradient(0, 0, 640, 360);
    g.addColorStop(0, `hsl(${(hue + t * 20) % 360} 65% 35%)`);
    g.addColorStop(1, `hsl(${(hue + 80 + t * 20) % 360} 65% 18%)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 640, 360);
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.fillStyle = `hsla(${(hue + i * 40) % 360} 80% 70% / .35)`;
      ctx.arc(320 + Math.cos(t * (0.6 + i * 0.2) + i) * (80 + i * 25), 180 + Math.sin(t * (0.8 + i * 0.15) + i) * (50 + i * 12), 18 + i * 6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,255,255,.92)';
    ctx.font = '600 22px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(title.length > 44 ? title.slice(0, 43) + '…' : title, 320, 320);
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,.6)';
    ctx.fillText(tr('ui.mockClip'), 320, 340);
    raf = requestAnimationFrame(draw);
  };
  draw();
  rec.start(250);
  await new Promise((r) => setTimeout(r, duration));
  await new Promise<void>((resolve) => {
    rec.onstop = () => resolve();
    rec.stop();
  });
  cancelAnimationFrame(raf);
  stream.getTracks().forEach((t) => t.stop());
  const url = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
  cache.set(key, url);
  return url;
}
