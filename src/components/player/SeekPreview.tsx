import { useEffect, useRef, useState } from 'react';
import { cls, fmtClock } from '../../lib/format';
import { Spinner } from '../ui';

/** Servers whose ffmpeg can't cut frames (Nova for Android's): asked once per session. */
const noServerPreviews = new Set<string>();

/** Preview spots are this far apart: a few hundred per title, so they cache well. */
const stepFor = (duration: number) => Math.max(5, Math.round(duration / 200));

/**
 * The time and a picture of the spot under the pointer on the seek bar. The picture comes from the server (a cached
 * keyframe it cuts out), or from a second, hidden player on this device for downloaded copies and servers that can't.
 */
export function SeekPreview({ hover, duration, path, localUrl }: { hover: { x: number; t: number } | null; duration: number; path: string | null; localUrl: string | null }) {
  const step = stepFor(duration);
  const spot = hover ? Math.min(Math.floor(hover.t / step) * step, Math.max(0, duration - 1)) : null;
  const [server, setServer] = useState(() => Boolean(path) && !noServerPreviews.has(path!));
  const [image, setImage] = useState<{ spot: number; url: string } | null>(null);
  /** Spots the server had no picture for: an empty box instead of a spinner. */
  const [missing, setMissing] = useState<ReadonlySet<number>>(new Set());
  const cache = useRef(new Map<number, string>());

  useEffect(() => {
    const c = cache.current;
    return () => {
      for (const url of c.values()) URL.revokeObjectURL(url);
      c.clear();
    };
  }, [path]);

  useEffect(() => {
    if (spot == null || !server || !path) return;
    const hit = cache.current.get(spot);
    if (hit) {
      setImage({ spot, url: hit });
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`${path}/thumb?t=${spot}`, { signal: ctrl.signal, credentials: /^https?:/.test(path) ? 'omit' : 'include' });
        if (res.status === 501) {
          noServerPreviews.add(path);
          setServer(false);
          return;
        }
        if (!res.ok) {
          setMissing((m) => new Set(m).add(spot));
          return;
        }
        const url = URL.createObjectURL(await res.blob());
        cache.current.set(spot, url);
        if (cache.current.size > 120) {
          const [oldest, old] = cache.current.entries().next().value!;
          cache.current.delete(oldest);
          URL.revokeObjectURL(old);
        }
        setImage({ spot, url });
      } catch {
        /* the pointer moved on */
      }
    }, 120);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [spot, server, path]);

  // Fallback: this device decodes the frame itself (only once someone hovers, so nothing loads for nothing).
  const fallback = !server && localUrl;
  const video = useRef<HTMLVideoElement>(null);
  const [armed, setArmed] = useState(false);
  /** The spot the hidden player shows (it may still be seeking to the one under the pointer). */
  const [frame, setFrame] = useState<number | null>(null);
  const seeking = useRef<number | null>(null);
  useEffect(() => {
    if (fallback && spot != null) setArmed(true);
  }, [fallback, spot]);
  useEffect(() => {
    const v = video.current;
    if (!v || spot == null) return;
    const timer = window.setTimeout(() => {
      seeking.current = spot;
      // A seek always ends in `seeked`, also to where it already is; before the metadata is in, it waits for it.
      if (v.readyState >= 1) v.currentTime = spot;
    }, 80);
    return () => window.clearTimeout(timer);
  }, [spot, armed]);

  if (!hover && !armed) return null;
  const box = 'aspect-video w-40 rounded-lg bg-black object-cover shadow-2xl ring-1 ring-white/20';
  const picture = server ? (image?.spot === spot ? image.url : null) : null;
  const framed = fallback && frame === spot;
  // Nothing of this spot yet: an empty box (loading), never the picture of another moment.
  const placeholder = hover && !picture && !framed && (server || fallback);
  const loading = server ? spot != null && !missing.has(spot) : Boolean(fallback);
  // The hidden player stays mounted between hovers, so it keeps what it already loaded.
  return (
    <div
      className={cls('pointer-events-none absolute bottom-5 flex -translate-x-1/2 flex-col items-center gap-1', !hover && 'hidden')}
      style={hover ? { left: `clamp(84px, ${hover.x}%, calc(100% - 84px))` } : undefined}
    >
      {hover && picture && <img src={picture} alt="" className={box} />}
      {placeholder && <div className={cls(box, 'grid place-items-center')}>{loading && <Spinner className="size-4 text-white/50" />}</div>}
      {armed && (
        <video
          ref={video}
          src={localUrl!}
          muted
          preload="metadata"
          playsInline
          onLoadedMetadata={(e) => {
            if (seeking.current != null) e.currentTarget.currentTime = seeking.current;
          }}
          onSeeked={() => setFrame(seeking.current)}
          className={hover && framed ? box : 'hidden'}
        />
      )}
      {hover && <div className="rounded-md bg-black/85 px-2 py-0.5 text-xs tabular-nums">{fmtClock(hover.t)}</div>}
    </div>
  );
}
