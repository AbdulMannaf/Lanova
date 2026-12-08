/**
 * Audio player for the file preview, with the same controls as the video player: play/pause,
 * seek bar with buffered range and hover time, ±10 s, previous/next file, volume and mute,
 * playback speed, repeat and "play next automatically". Shows the cover art when the host has
 * a thumbnail for the file. Keyboard: Space/K play-pause, ←/→ 5 s (J/L 10 s), ↑/↓ volume,
 * M mute, 0-9 jump to 0-90 %, < > speed, N / P next / previous file.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Gauge, ListEnd, LoaderCircle, Pause, Play, Repeat, RotateCcw, RotateCw, SkipBack, SkipForward, TriangleAlert, Volume1, Volume2, VolumeX } from 'lucide-react';
import { DropdownMenu } from '../common/Menu';
import { FileIcon } from './FileIcon';
import { fileService } from '../../services';
import type { FileItem } from '../../types';
import { formatBytes } from '../../utils/files';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const VOLUME_KEY = 'lanova.videoVolume'; // shared with the video player
const AUTONEXT_KEY = 'lanova.audioAutoNext';

function clock(s: number) {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

function Btn({ label, onClick, children, active, disabled, className }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean; disabled?: boolean; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn('flex size-10 shrink-0 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent [&>svg]:size-[18px]', active && 'text-sky-300', className)}
    >
      {children}
    </button>
  );
}

function Cover({ item }: { item: FileItem }) {
  const url = fileService.getThumbnailUrl(item, 512);
  const [failed, setFailed] = useState(false);
  if (url && !failed) return <img src={url} alt="" draggable={false} onError={() => setFailed(true)} className="size-full object-cover" />;
  return (
    <div className="flex size-full items-center justify-center bg-gradient-to-br from-orange-400 to-pink-600">
      <FileIcon kind="audio" className="size-16 !text-white" />
    </div>
  );
}

export default function AudioPlayer({ src, item, onPrev, onNext }: { src: string; item: FileItem; onPrev?: () => void; onNext?: () => void }) {
  const { t } = useT();
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem(VOLUME_KEY) ?? 1));
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [autoNext, setAutoNext] = useState(() => localStorage.getItem(AUTONEXT_KEY) !== '0');
  const [waiting, setWaiting] = useState(true);
  const [failed, setFailed] = useState(false);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const next = useRef(onNext);
  next.current = autoNext ? onNext : undefined;

  const a = () => audio.current!;
  const toggle = useCallback(() => {
    const el = audio.current;
    if (!el) return;
    if (el.paused || el.ended) void el.play().catch(() => {});
    else el.pause();
  }, []);
  const seek = useCallback((to: number) => {
    const el = audio.current;
    if (el && Number.isFinite(el.duration)) el.currentTime = Math.max(0, Math.min(el.duration, to));
  }, []);
  const setVol = useCallback((x: number) => {
    const el = audio.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, x));
    el.muted = el.volume === 0;
  }, []);

  useEffect(() => {
    const el = audio.current!;
    el.volume = volume;
    const on = (type: string, fn: () => void) => (el.addEventListener(type, fn), () => el.removeEventListener(type, fn));
    const offs = [
      on('play', () => setPlaying(true)),
      on('pause', () => setPlaying(false)),
      on('timeupdate', () => setTime(el.currentTime)),
      on('durationchange', () => setDuration(el.duration)),
      on('loadedmetadata', () => setDuration(el.duration)),
      on('progress', () => el.buffered.length && setBuffered(el.buffered.end(el.buffered.length - 1))),
      on('volumechange', () => {
        setMuted(el.muted);
        setVolume(el.volume);
        localStorage.setItem(VOLUME_KEY, String(el.volume));
      }),
      on('ratechange', () => setSpeed(el.playbackRate)),
      on('waiting', () => setWaiting(true)),
      on('canplay', () => setWaiting(false)),
      on('playing', () => setWaiting(false)),
      on('ended', () => !el.loop && next.current?.()),
      on('error', () => (setFailed(true), setWaiting(false))),
    ];
    return () => offs.forEach((off) => off());
    // The element and its source are fixed for this component's lifetime (keyed by src).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keys work anywhere in the preview, except in fields and menus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = audio.current;
      const target = e.target as HTMLElement | null;
      if (!el || e.ctrlKey || e.metaKey || e.altKey || target?.closest('input:not([type=range]), textarea, [role=menu]')) return;
      const k = e.key;
      const handled = () => (e.preventDefault(), e.stopPropagation());
      if (k === ' ' || k === 'k' || k === 'K') return handled(), toggle();
      if (k === 'j' || k === 'J') return handled(), seek(el.currentTime - 10);
      if (k === 'l' || k === 'L') return handled(), seek(el.currentTime + 10);
      if (k === 'ArrowUp') return handled(), setVol(el.volume + 0.1);
      if (k === 'ArrowDown') return handled(), setVol(el.volume - 0.1);
      if (k === 'm' || k === 'M') return handled(), (el.muted = !el.muted);
      if ((k === 'n' || k === 'N') && onNext) return handled(), onNext();
      if ((k === 'p' || k === 'P') && onPrev) return handled(), onPrev();
      if (/^[0-9]$/.test(k)) return handled(), seek((Number(k) / 10) * el.duration);
      if (k === '>' || k === '.') return handled(), (el.playbackRate = SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(el.playbackRate) + 1)] ?? 1);
      if (k === '<' || k === ',') return handled(), (el.playbackRate = SPEEDS[Math.max(0, SPEEDS.indexOf(el.playbackRate) - 1)] ?? 1);
    };
    // Capture: ← / → seek here instead of switching files (the preview listens on window too).
    const arrows = (e: KeyboardEvent) => {
      const el = audio.current;
      if (!el || e.ctrlKey || e.metaKey || e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      if ((e.target as HTMLElement | null)?.closest('input:not([type=range]), textarea, [role=menu]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      seek(el.currentTime + (e.key === 'ArrowLeft' ? -5 : 5));
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keydown', arrows, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', arrows, true);
    };
  }, [toggle, seek, setVol, onNext, onPrev]);

  const pct = duration ? (time / duration) * 100 : 0;
  const VolIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div className="flex h-full items-center justify-center overflow-auto p-4">
      <section aria-label={t('files.audio.player', { name: item.name })} className="w-full max-w-md rounded-2xl border border-white/10 bg-white/5 p-5 text-white shadow-2xl sm:p-6">
        <div className="relative mx-auto mb-5 aspect-square w-full max-w-[16rem] overflow-hidden rounded-xl shadow-xl">
          <Cover item={item} />
          {waiting && !failed && (
            <span className="absolute inset-0 flex items-center justify-center bg-black/30">
              <LoaderCircle className="size-9 animate-spin text-white/85" aria-hidden />
            </span>
          )}
        </div>
        <p className="truncate text-center text-[15px] font-medium" title={item.name}>{item.name}</p>
        <p className="mb-4 text-center text-[12px] text-white/55">
          {formatBytes(item.size)} · {(item.extension ?? '').toUpperCase()}
        </p>
        {failed && (
          <p className="mb-3 flex items-center justify-center gap-2 rounded-md bg-black/40 px-3 py-2 text-[13px]" role="alert">
            <TriangleAlert className="size-4 shrink-0 text-amber-300" /> {t('files.audio.cannotPlay', { ext: (item.extension ?? '').toUpperCase() })}
          </p>
        )}

        <audio ref={audio} src={src} autoPlay loop={loop} preload="metadata" />

        {/* Seek bar */}
        <div
          className="group/seek relative flex h-5 cursor-pointer items-center"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setHover({ x: e.clientX - r.left, t: ((e.clientX - r.left) / r.width) * duration });
          }}
          onPointerLeave={() => setHover(null)}
        >
          <div className="pointer-events-none absolute inset-x-0 h-1 rounded-full bg-white/20 transition-[height] group-hover/seek:h-1.5">
            <div className="absolute inset-y-0 left-0 rounded-full bg-white/30" style={{ width: `${duration ? (buffered / duration) * 100 : 0}%` }} />
            <div className="absolute inset-y-0 left-0 rounded-full bg-sky-400" style={{ width: `${pct}%` }} />
          </div>
          <input
            type="range"
            min={0}
            max={duration || 0}
            step="any"
            value={time}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label={t('files.video.seek')}
            aria-valuetext={`${clock(time)} / ${clock(duration)}`}
            className="absolute inset-0 w-full cursor-pointer opacity-0"
          />
          <span className="pointer-events-none absolute size-3 -translate-x-1/2 rounded-full bg-white shadow" style={{ left: `${pct}%` }} />
          {hover && duration > 0 && (
            <span className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-black/80 px-1.5 py-0.5 text-[11.5px] tabular-nums" style={{ left: hover.x }}>
              {clock(hover.t)}
            </span>
          )}
        </div>
        <div className="mt-0.5 flex justify-between text-[11.5px] text-white/60 tabular-nums">
          <span>{clock(time)}</span>
          <span>{clock(duration)}</span>
        </div>

        {/* Main controls */}
        <div className="mt-2 flex items-center justify-center gap-1">
          <Btn label={t('files.audio.previous')} onClick={() => onPrev?.()} disabled={!onPrev}>
            <SkipBack className="fill-current" />
          </Btn>
          <Btn label={t('files.video.back10')} onClick={() => seek(a().currentTime - 10)}>
            <RotateCcw />
          </Btn>
          <button
            type="button"
            onClick={toggle}
            disabled={failed}
            aria-label={playing ? t('files.video.pause') : t('files.video.play')}
            title={playing ? t('files.video.pause') : t('files.video.play')}
            className="mx-1 flex size-14 items-center justify-center rounded-full bg-white text-zinc-900 shadow-lg transition hover:scale-105 disabled:opacity-40"
          >
            {playing ? <Pause className="size-6 fill-current" /> : <Play className="ml-0.5 size-6 fill-current" />}
          </button>
          <Btn label={t('files.video.forward10')} onClick={() => seek(a().currentTime + 10)}>
            <RotateCw />
          </Btn>
          <Btn label={t('files.audio.next')} onClick={() => onNext?.()} disabled={!onNext}>
            <SkipForward className="fill-current" />
          </Btn>
        </div>

        {/* Secondary controls */}
        <div className="mt-3 flex items-center gap-1">
          <Btn label={muted ? t('files.video.unmute') : t('files.video.mute')} onClick={() => (a().muted = !a().muted)}>
            <VolIcon />
          </Btn>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => setVol(Number(e.target.value))}
            aria-label={t('files.video.volume')}
            className="h-1 min-w-0 flex-1 cursor-pointer accent-sky-400"
          />
          <DropdownMenu
            align="right"
            minWidth={140}
            header={<p className="px-2 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{t('files.video.speed')}</p>}
            items={SPEEDS.map((s) => ({ key: String(s), label: s === 1 ? t('files.video.normal') : `${s}×`, checked: speed === s, onSelect: () => (a().playbackRate = s) }))}
            trigger={({ onClick }) => (
              <button type="button" onClick={onClick} title={t('files.video.speed')} aria-label={t('files.video.speedCurrent', { speed })} className="flex h-10 items-center gap-1 rounded-full px-2 text-[12px] text-white/85 hover:bg-white/15 hover:text-white">
                <Gauge className="size-[18px]" /> {speed !== 1 && `${speed}×`}
              </button>
            )}
          />
          <Btn label={t('files.video.loop')} onClick={() => setLoop(!loop)} active={loop}>
            <Repeat />
          </Btn>
          <Btn
            label={t('files.audio.autoNext')}
            active={autoNext}
            disabled={!onNext && !autoNext}
            onClick={() => {
              setAutoNext(!autoNext);
              localStorage.setItem(AUTONEXT_KEY, autoNext ? '0' : '1');
            }}
          >
            <ListEnd />
          </Btn>
        </div>
      </section>
    </div>
  );
}
