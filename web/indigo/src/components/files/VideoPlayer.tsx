/**
 * Video player for the file preview, with Lanova's own controls instead of the browser's:
 * play/pause, seek bar with buffered range and hover time, elapsed/total time, ±10 s, volume and
 * mute, playback speed, loop, picture-in-picture and full screen. Keyboard: Space/K play-pause,
 * ←/→ 5 s (J/L 10 s), ↑/↓ volume, M mute, F full screen, 0-9 jump to 0-90 %, < > speed.
 * Controls hide while playing and come back on pointer movement or focus; tapping the video
 * toggles play, double-click toggles full screen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Gauge, LoaderCircle, Maximize, Minimize, Pause, PictureInPicture2, Play, Repeat, RotateCcw, RotateCw, TriangleAlert, Volume1, Volume2, VolumeX } from 'lucide-react';
import { DropdownMenu } from '../common/Menu';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const VOLUME_KEY = 'lanova.videoVolume';

function clock(s: number) {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

function Btn({ label, onClick, children, active, className }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label} aria-pressed={active} className={cn('flex size-9 shrink-0 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white [&>svg]:size-[18px]', active && 'text-sky-300', className)}>
      {children}
    </button>
  );
}

export default function VideoPlayer({ src, name, autoPlay = true }: { src: string; name: string; autoPlay?: boolean }) {
  const { t } = useT();
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem(VOLUME_KEY) ?? 1));
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [full, setFull] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(true);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const hideTimer = useRef(0);

  const v = () => video.current!;
  const toggle = useCallback(() => {
    const el = video.current;
    if (!el) return;
    if (el.paused || el.ended) void el.play().catch(() => {});
    else el.pause();
  }, []);
  const seek = useCallback((to: number) => {
    const el = video.current;
    if (el && Number.isFinite(el.duration)) el.currentTime = Math.max(0, Math.min(el.duration, to));
  }, []);
  const setVol = useCallback((x: number) => {
    const el = video.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, x));
    el.muted = el.volume === 0;
  }, []);
  const toggleFull = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void box.current?.requestFullscreen?.().catch(() => {});
  }, []);

  // Controls hide after 2.5 s of playback without pointer movement.
  const poke = useCallback(() => {
    setShown(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => !video.current?.paused && setShown(false), 2500);
  }, []);

  useEffect(() => {
    const el = video.current!;
    el.volume = volume;
    const on = (type: string, fn: () => void) => (el.addEventListener(type, fn), () => el.removeEventListener(type, fn));
    const offs = [
      on('play', () => (setPlaying(true), poke())),
      on('pause', () => (setPlaying(false), setShown(true))),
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
      on('error', () => (setFailed(true), setWaiting(false))),
    ];
    const fs = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', fs);
    return () => {
      offs.forEach((off) => off());
      document.removeEventListener('fullscreenchange', fs);
      window.clearTimeout(hideTimer.current);
    };
    // The element and its source are fixed for this component's lifetime (keyed by src).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKey = (e: React.KeyboardEvent) => {
    const el = video.current;
    if (!el || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    const handled = () => (e.preventDefault(), e.stopPropagation(), poke());
    if (k === ' ' || k === 'k' || k === 'K') return handled(), toggle();
    if (k === 'ArrowLeft') return handled(), seek(el.currentTime - 5);
    if (k === 'ArrowRight') return handled(), seek(el.currentTime + 5);
    if (k === 'j' || k === 'J') return handled(), seek(el.currentTime - 10);
    if (k === 'l' || k === 'L') return handled(), seek(el.currentTime + 10);
    if (k === 'ArrowUp') return handled(), setVol(el.volume + 0.1);
    if (k === 'ArrowDown') return handled(), setVol(el.volume - 0.1);
    if (k === 'm' || k === 'M') return handled(), (el.muted = !el.muted);
    if (k === 'f' || k === 'F') return handled(), toggleFull();
    if (k === 'Home') return handled(), seek(0);
    if (k === 'End') return handled(), seek(el.duration);
    if (/^[0-9]$/.test(k)) return handled(), seek((Number(k) / 10) * el.duration);
    if (k === '>' || k === '.') return handled(), (el.playbackRate = SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(el.playbackRate) + 1)] ?? 1);
    if (k === '<' || k === ',') return handled(), (el.playbackRate = SPEEDS[Math.max(0, SPEEDS.indexOf(el.playbackRate) - 1)] ?? 1);
  };

  const pct = duration ? (time / duration) * 100 : 0;
  const VolIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  const pip = typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && document.pictureInPictureEnabled;

  return (
    <div className="flex h-full items-center justify-center p-2 sm:p-4">
      <div
        ref={box}
        tabIndex={0}
        role="region"
        aria-label={t('files.video.player', { name })}
        onKeyDown={onKey}
        onPointerMove={poke}
        onFocus={poke}
        className={cn('group/video relative flex max-h-full w-full max-w-full items-center justify-center overflow-hidden bg-black outline-none sm:rounded-lg', full ? 'h-full' : 'h-full', !shown && playing && 'cursor-none')}
      >
        <video
          ref={video}
          src={src}
          autoPlay={autoPlay}
          loop={loop}
          playsInline
          preload="metadata"
          onClick={toggle}
          onDoubleClick={toggleFull}
          className="max-h-full max-w-full"
        />
        {waiting && !failed && <LoaderCircle className="pointer-events-none absolute size-10 animate-spin text-white/80" aria-hidden />}
        {failed && (
          <p className="absolute mx-4 flex max-w-md items-center gap-2 rounded-md bg-black/70 px-3 py-2 text-[13px] text-white" role="alert">
            <TriangleAlert className="size-4 shrink-0 text-amber-300" /> {t('files.video.cannotPlayFormat', { ext: (/\.([^.]+)$/.exec(name)?.[1] ?? '').toUpperCase() })}
          </p>
        )}
        {!playing && !waiting && !failed && (
          <button type="button" onClick={toggle} aria-label={t('files.video.play')} className="absolute flex size-16 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur transition hover:scale-105 hover:bg-black/70">
            <Play className="ml-1 size-8 fill-white" />
          </button>
        )}

        <div className={cn('absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/50 to-transparent px-2 pt-8 pb-1.5 transition-opacity duration-200 sm:px-3', shown || !playing ? 'opacity-100' : 'pointer-events-none opacity-0')}>
          {/* Seek bar */}
          <div
            className="group/seek relative flex h-5 cursor-pointer items-center"
            onPointerMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setHover({ x: e.clientX - r.left, t: ((e.clientX - r.left) / r.width) * duration });
            }}
            onPointerLeave={() => setHover(null)}
          >
            <div className="pointer-events-none absolute inset-x-0 h-1 rounded-full bg-white/25 transition-[height] group-hover/seek:h-1.5">
              <div className="absolute inset-y-0 left-0 rounded-full bg-white/35" style={{ width: `${duration ? (buffered / duration) * 100 : 0}%` }} />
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
            <span className="pointer-events-none absolute size-3 -translate-x-1/2 rounded-full bg-white shadow transition-transform group-hover/seek:scale-110" style={{ left: `${pct}%` }} />
            {hover && duration > 0 && (
              <span className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-black/80 px-1.5 py-0.5 text-[11.5px] text-white tabular-nums" style={{ left: hover.x }}>
                {clock(hover.t)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-0.5 text-white">
            <Btn label={playing ? t('files.video.pause') : t('files.video.play')} onClick={toggle}>
              {playing ? <Pause className="fill-white" /> : <Play className="fill-white" />}
            </Btn>
            <Btn label={t('files.video.back10')} onClick={() => seek(v().currentTime - 10)} className="max-sm:hidden">
              <RotateCcw />
            </Btn>
            <Btn label={t('files.video.forward10')} onClick={() => seek(v().currentTime + 10)} className="max-sm:hidden">
              <RotateCw />
            </Btn>
            <div className="group/vol flex items-center">
              <Btn label={muted ? t('files.video.unmute') : t('files.video.mute')} onClick={() => (v().muted = !v().muted)}>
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
                className="h-1 w-0 cursor-pointer accent-sky-400 opacity-0 transition-all group-hover/vol:w-20 group-hover/vol:opacity-100 focus:w-20 focus:opacity-100 max-sm:hidden"
              />
            </div>
            <span className="ml-1 text-[12px] whitespace-nowrap text-white/85 tabular-nums">
              {clock(time)} <span className="text-white/50">/ {clock(duration)}</span>
            </span>
            <div className="ml-auto flex items-center gap-0.5">
              <DropdownMenu
                align="right"
                minWidth={140}
                header={<p className="px-2 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{t('files.video.speed')}</p>}
                items={SPEEDS.map((s) => ({ key: String(s), label: s === 1 ? t('files.video.normal') : `${s}×`, checked: speed === s, onSelect: () => (v().playbackRate = s) }))}
                trigger={({ onClick }) => (
                  <button type="button" onClick={onClick} title={t('files.video.speed')} aria-label={t('files.video.speedCurrent', { speed })} className="flex h-9 items-center gap-1 rounded-full px-2 text-[12px] text-white/85 hover:bg-white/15 hover:text-white">
                    <Gauge className="size-[18px]" /> {speed !== 1 && `${speed}×`}
                  </button>
                )}
              />
              <Btn label={t('files.video.loop')} onClick={() => setLoop(!loop)} active={loop} className="max-sm:hidden">
                <Repeat />
              </Btn>
              {pip && (
                <Btn label={t('files.video.pip')} onClick={() => void (document.pictureInPictureElement ? document.exitPictureInPicture() : v().requestPictureInPicture().catch(() => {}))} className="max-sm:hidden">
                  <PictureInPicture2 />
                </Btn>
              )}
              <Btn label={full ? t('files.video.exitFullscreen') : t('files.video.fullscreen')} onClick={toggleFull}>
                {full ? <Minimize /> : <Maximize />}
              </Btn>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
