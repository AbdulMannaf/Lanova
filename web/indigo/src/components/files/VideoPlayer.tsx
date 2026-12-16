/**
 * Video player for the file preview, with Lanova's own controls instead of the browser's:
 * play/pause, seek bar with buffered range and hover time, elapsed/total time, ±10 s, volume and
 * mute, playback speed, loop, picture-in-picture and full screen. Keyboard: Space/K play-pause,
 * ←/→ 5 s (J/L 10 s), ↑/↓ volume, M mute, F full screen, 0-9 jump to 0-90 %, < > speed.
 * Controls hide while playing and come back on pointer movement or focus; clicking the video
 * toggles play, double-click toggles full screen. Touch: tap toggles play, double tap on the left or
 * right half seeks 10 s back or forward (more taps add 10 s each), and sliding up or down changes
 * the brightness on the left half and the volume on the right half.
 *
 * A video the browser cannot play (an error, or sound without a picture, as with HEVC in many
 * browsers) is played again converted by the host (docs/API.md "Video streaming") when it can.
 * The converted stream starts at a given second, so the player keeps that offset: the times shown
 * and the seek bar are for the whole video, and a seek past what has loaded restarts the stream.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Gauge, LoaderCircle, Sun, Maximize, Minimize, Pause, PictureInPicture2, Play, Repeat, RotateCcw, RotateCw, TriangleAlert, Volume1, Volume2, VolumeX } from 'lucide-react';
import { DropdownMenu } from '../common/Menu';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';
import { fileService } from '../../services';
import type { VideoStreamInfo } from '../../types';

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

export default function VideoPlayer({ src, name, fileId, autoPlay = true }: { src: string; name: string; fileId?: string; autoPlay?: boolean }) {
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
  const loopRef = useRef(false);
  loopRef.current = loop;
  const [full, setFull] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(true);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const hideTimer = useRef(0);
  // Brightness of the picture (a CSS filter: a page cannot change the screen's brightness).
  const [bright, setBright] = useState(1);
  // What a touch gesture is changing, shown in the middle of the video while it lasts.
  const [level, setLevel] = useState<{ kind: 'volume' | 'brightness'; value: number } | null>(null);
  const [skip, setSkip] = useState<{ side: 'back' | 'forward'; secs: number } | null>(null);
  const touch = useRef<{ id: number; x: number; y: number; side: 'left' | 'right'; mode: 'volume' | 'brightness' | null; start: number } | null>(null);
  const tapTimer = useRef(0);
  const lastTap = useRef({ at: 0, side: 'left' as 'left' | 'right', chain: 0 });
  const levelTimer = useRef(0);
  const skipTimer = useRef(0);
  const lastType = useRef('mouse');
  // Converted playback: the host's stream info, and the second of the whole video the current stream starts at.
  const [stream, setStream] = useState<VideoStreamInfo | null>(null);
  const [current, setCurrent] = useState(src);
  const streamRef = useRef<VideoStreamInfo | null>(null);
  const offset = useRef(0);
  const triedStream = useRef(false);

  const v = () => video.current!;
  /** Position and length in the whole video (also while a converted stream plays from an offset). */
  const position = () => offset.current + (video.current?.currentTime ?? 0);
  const total = () => streamRef.current?.duration ?? video.current?.duration ?? 0;
  const loadedEnd = (el: HTMLVideoElement) => (el.buffered.length ? el.buffered.end(el.buffered.length - 1) : 0);
  /** The browser cannot show this video: ask the host to convert it (once). */
  const tryStream = useCallback(() => {
    if (!fileId || triedStream.current) return false;
    triedStream.current = true;
    fileService.getVideoStreamInfo(fileId).then(
      (info) => {
        streamRef.current = info;
        offset.current = 0;
        setStream(info);
        setDuration(info.duration);
        setFailed(false);
        setWaiting(true);
        setCurrent(fileService.getVideoStreamUrl(fileId, 0));
      },
      () => (setFailed(true), setWaiting(false)),
    );
    return true;
  }, [fileId]);
  const toggle = useCallback(() => {
    const el = video.current;
    if (!el) return;
    if (el.paused || el.ended) void el.play().catch(() => {});
    else el.pause();
  }, []);
  const seek = useCallback(
    (to: number) => {
      const el = video.current;
      if (!el) return;
      const info = streamRef.current;
      if (!info) {
        if (Number.isFinite(el.duration)) el.currentTime = Math.max(0, Math.min(el.duration, to));
        return;
      }
      to = Math.max(0, Math.min(Math.max(0, info.duration - 0.5), to));
      const rel = to - offset.current;
      // Inside what this stream has loaded: a normal seek; anywhere else: the host starts again there.
      if (rel >= 0 && rel <= loadedEnd(el)) return void (el.currentTime = rel);
      offset.current = to;
      setTime(to);
      setBuffered(to);
      setWaiting(true);
      setCurrent(fileService.getVideoStreamUrl(fileId!, to));
    },
    [fileId],
  );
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
      on('timeupdate', () => setTime(offset.current + el.currentTime)),
      on('durationchange', () => !streamRef.current && setDuration(el.duration)),
      on('loadedmetadata', () => {
        if (streamRef.current) return;
        setDuration(el.duration);
        // Sound without a picture: the browser cannot decode this video codec (HEVC, often).
        if (el.videoWidth === 0 && tryStream()) el.pause();
      }),
      on('progress', () => el.buffered.length && setBuffered(offset.current + loadedEnd(el))),
      on('ended', () => streamRef.current && loopRef.current && seek(0)),
      on('volumechange', () => {
        setMuted(el.muted);
        setVolume(el.volume);
        localStorage.setItem(VOLUME_KEY, String(el.volume));
      }),
      on('ratechange', () => setSpeed(el.playbackRate)),
      on('waiting', () => setWaiting(true)),
      on('canplay', () => setWaiting(false)),
      on('playing', () => setWaiting(false)),
      on('error', () => {
        if (!streamRef.current && tryStream()) return;
        setFailed(true);
        setWaiting(false);
      }),
    ];
    const fs = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', fs);
    return () => {
      offs.forEach((off) => off());
      document.removeEventListener('fullscreenchange', fs);
      window.clearTimeout(hideTimer.current);
      window.clearTimeout(tapTimer.current);
      window.clearTimeout(levelTimer.current);
      window.clearTimeout(skipTimer.current);
    };
    // The element and its source are fixed for this component's lifetime (keyed by src).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showLevel = (kind: 'volume' | 'brightness', value: number, hideAfter?: number) => {
    setLevel({ kind, value });
    window.clearTimeout(levelTimer.current);
    if (hideAfter) levelTimer.current = window.setTimeout(() => setLevel(null), hideAfter);
  };
  const onVideoPointerDown = (e: React.PointerEvent<HTMLVideoElement>) => {
    lastType.current = e.pointerType;
    if (e.pointerType !== 'touch' || touch.current) return;
    const r = e.currentTarget.getBoundingClientRect();
    touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, side: e.clientX < r.left + r.width / 2 ? 'left' : 'right', mode: null, start: 0 };
  };
  const onVideoPointerMove = (e: React.PointerEvent<HTMLVideoElement>) => {
    const g = touch.current;
    const el = video.current;
    if (!g || !el || g.id !== e.pointerId) return;
    const dy = g.y - e.clientY;
    if (!g.mode) {
      if (Math.abs(dy) < 14 || Math.abs(dy) < Math.abs(e.clientX - g.x)) return;
      g.mode = g.side === 'left' ? 'brightness' : 'volume';
      g.start = g.mode === 'volume' ? (el.muted ? 0 : el.volume) : bright;
      g.y = e.clientY;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone */
      }
      return;
    }
    // A slide over 60 % of the video's height goes from nothing to full.
    const delta = dy / (e.currentTarget.getBoundingClientRect().height * 0.6);
    if (g.mode === 'volume') {
      const x = Math.max(0, Math.min(1, g.start + delta));
      setVol(x);
      showLevel('volume', x);
    } else {
      const x = Math.max(0.2, Math.min(2, g.start + delta * 1.8));
      setBright(x);
      showLevel('brightness', x);
    }
  };
  const onVideoPointerUp = (e: React.PointerEvent<HTMLVideoElement>) => {
    const g = touch.current;
    if (!g || g.id !== e.pointerId) return;
    touch.current = null;
    if (g.mode) return showLevel(g.mode, g.mode === 'volume' ? video.current?.volume ?? 0 : bright, 700);
    if (e.type !== 'pointerup' || Math.hypot(e.clientX - g.x, e.clientY - g.y) > 14) return;
    const now = Date.now();
    const prev = lastTap.current;
    // A second tap soon after on the same side seeks; while a seek is showing, every tap adds to it.
    if (now - prev.at < (prev.chain ? 700 : 300) && prev.side === g.side) {
      window.clearTimeout(tapTimer.current);
      const chain = prev.chain + 1;
      lastTap.current = { at: now, side: g.side, chain };
      const back = g.side === 'left';
      seek(position() + (back ? -10 : 10));
      setSkip({ side: back ? 'back' : 'forward', secs: chain * 10 });
      window.clearTimeout(skipTimer.current);
      skipTimer.current = window.setTimeout(() => setSkip(null), 700);
      return;
    }
    lastTap.current = { at: now, side: g.side, chain: 0 };
    window.clearTimeout(tapTimer.current);
    tapTimer.current = window.setTimeout(() => (toggle(), poke()), 300);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const el = video.current;
    if (!el || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    const handled = () => (e.preventDefault(), e.stopPropagation(), poke());
    if (k === ' ' || k === 'k' || k === 'K') return handled(), toggle();
    if (k === 'ArrowLeft') return handled(), seek(position() - 5);
    if (k === 'ArrowRight') return handled(), seek(position() + 5);
    if (k === 'j' || k === 'J') return handled(), seek(position() - 10);
    if (k === 'l' || k === 'L') return handled(), seek(position() + 10);
    if (k === 'ArrowUp') return handled(), setVol(el.volume + 0.1);
    if (k === 'ArrowDown') return handled(), setVol(el.volume - 0.1);
    if (k === 'm' || k === 'M') return handled(), (el.muted = !el.muted);
    if (k === 'f' || k === 'F') return handled(), toggleFull();
    if (k === 'Home') return handled(), seek(0);
    if (k === 'End') return handled(), seek(total());
    if (/^[0-9]$/.test(k)) return handled(), seek((Number(k) / 10) * total());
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
          src={current}
          autoPlay={autoPlay || !!stream}
          loop={loop && !stream}
          playsInline
          preload="metadata"
          onClick={() => lastType.current !== 'touch' && toggle()}
          onDoubleClick={() => lastType.current !== 'touch' && toggleFull()}
          onPointerDown={onVideoPointerDown}
          onPointerMove={onVideoPointerMove}
          onPointerUp={onVideoPointerUp}
          onPointerCancel={onVideoPointerUp}
          style={bright !== 1 ? { filter: `brightness(${bright})` } : undefined}
          className="max-h-full max-w-full touch-none"
        />
        {level && (
          <div className="pointer-events-none absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-full bg-black/70 px-3 py-2 text-white" role="status">
            {level.kind === 'volume' ? level.value === 0 ? <VolumeX className="size-5" /> : <Volume2 className="size-5" /> : <Sun className="size-5" />}
            <span className="h-1 w-24 overflow-hidden rounded-full bg-white/25">
              <span className="block h-full bg-white" style={{ width: `${level.kind === 'volume' ? level.value * 100 : ((level.value - 0.2) / 1.8) * 100}%` }} />
            </span>
            <span className="w-10 text-right text-[12px] tabular-nums">{Math.round(level.value * 100)}%</span>
            <span className="sr-only">{t(level.kind === 'volume' ? 'files.video.volume' : 'files.video.brightness')}</span>
          </div>
        )}
        {skip && (
          <div className={cn('pointer-events-none absolute top-1/2 flex -translate-y-1/2 flex-col items-center gap-1 rounded-full bg-black/55 px-4 py-3 text-white', skip.side === 'back' ? 'left-[12%]' : 'right-[12%]')} role="status">
            {skip.side === 'back' ? <RotateCcw className="size-6" /> : <RotateCw className="size-6" />}
            <span className="text-[12px] tabular-nums">{t(skip.side === 'back' ? 'files.video.skippedBack' : 'files.video.skippedForward', { n: skip.secs })}</span>
          </div>
        )}
        {stream && (
          <span className={cn('pointer-events-none absolute top-2 left-2 rounded bg-black/60 px-2 py-0.5 text-[11.5px] text-white/85 transition-opacity', shown || !playing ? 'opacity-100' : 'opacity-0')}>
            {t('files.video.converted')}
          </span>
        )}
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
          {/* Phones: the time sits above the seek bar, so the buttons below fit one row. */}
          <span className="block px-1 text-[11.5px] whitespace-nowrap text-white/85 tabular-nums sm:hidden">
            {clock(time)} <span className="text-white/50">/ {clock(duration)}</span>
          </span>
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
            <Btn label={t('files.video.back10')} onClick={() => seek(position() - 10)}>
              <RotateCcw />
            </Btn>
            <Btn label={t('files.video.forward10')} onClick={() => seek(position() + 10)}>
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
                className="h-1 w-16 cursor-pointer accent-sky-400 transition-all sm:w-0 sm:opacity-0 sm:group-hover/vol:w-20 sm:group-hover/vol:opacity-100 sm:focus:w-20 sm:focus:opacity-100"
              />
            </div>
            <span className="ml-1 text-[12px] whitespace-nowrap text-white/85 tabular-nums max-sm:hidden">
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
