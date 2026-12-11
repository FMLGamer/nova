import { db } from '../db/index.js';
import { cached } from '../lib/cache.js';
import { warmAnime } from './anilist.js';
import { detailFor, episodesFor } from './catalog.js';
import { trackedLists, trackerStatus } from './trackers.js';

export interface UpNext {
  mediaId: string;
  mediaType: 'tv' | 'anime';
  title: string;
  year: number | null;
  poster: string | null;
  backdrop: string | null;
  season: number;
  episode: number;
  episodeTitle: string;
  still: string | null;
  runtime: number | null;
  itemKey: string;
  /** When the series was last watched (or its list entry changed), "YYYY-MM-DD HH:MM:SS" UTC. */
  updatedAt: string;
}

interface Row {
  media_id: string;
  media_type: string;
  season: number | null;
  episode: number | null;
  position_seconds: number;
  duration_seconds: number | null;
  finished: number;
  updated_at: string;
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * The next aired, unstarted episode of every series this profile finished an episode of recently, and of the anime
 * on a connected AniList/MyAnimeList list as Watching (by the progress there: watched elsewhere or before Nova).
 * Continue Watching covers half-watched ones.
 */
export async function upNext(profileId: string): Promise<UpNext[]> {
  return cached(`upnext:${profileId}:${Math.floor(Date.now() / 300_000)}`, 300_000, async () => {
    const rows = db
      .prepare(
        `SELECT media_id, media_type, season, episode, position_seconds, duration_seconds, finished, updated_at
           FROM watch_progress WHERE profile_id = ? AND media_type IN ('tv','anime')
            AND updated_at > datetime('now', '-90 days')
          ORDER BY updated_at DESC`,
      )
      .all(profileId) as Row[];
    const byMedia = new Map<string, Row[]>();
    for (const r of rows) {
      const list = byMedia.get(r.media_id) ?? [];
      list.push(r);
      byMedia.set(r.media_id, list);
    }
    const status = trackerStatus(profileId);
    const tracked = status.anilist.connected || status.mal.connected ? await trackedLists(profileId).catch(() => []) : [];
    const keepingUp = new Map(tracked.filter((t) => t.status === 'watching' || t.status === 'rewatching').map((t) => [t.mediaId, t]));

    const done = (r: Row) => r.finished === 1 || (r.duration_seconds ? r.position_seconds / r.duration_seconds > 0.9 : false);
    const candidates: { mediaId: string; season: number; episode: number; updatedAt: string; list: Row[] }[] = [];
    for (const [mediaId, list] of [...byMedia.entries()].slice(0, 24)) {
      // Skip series with a half-watched episode: that one belongs to Continue Watching.
      if (list.some((r) => !done(r) && r.position_seconds > 30)) continue;
      const last = list.filter(done).sort((a, b) => (b.season ?? 1) - (a.season ?? 1) || (b.episode ?? 0) - (a.episode ?? 0))[0];
      if (!last) continue;
      const listed = keepingUp.get(mediaId);
      candidates.push({ mediaId, season: last.season ?? 1, episode: Math.max(last.episode ?? 0, listed?.progress ?? 0), updatedAt: list[0]!.updated_at, list });
    }
    for (const t of [...keepingUp.values()].filter((t) => t.mediaId.startsWith('anime:') && !byMedia.has(t.mediaId)).slice(0, 24)) {
      if (t.episodes != null && t.progress >= t.episodes) continue;
      candidates.push({ mediaId: t.mediaId, season: 1, episode: t.progress, updatedAt: sqliteTime(t.updatedAt), list: [] });
    }
    candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const out: UpNext[] = [];
    await warmAnime(candidates.map((c) => c.mediaId));
    for (const c of candidates) {
      const { mediaId, list } = c;
      try {
        const mediaType = mediaId.startsWith('anime:') ? 'anime' : 'tv';
        let season = c.season;
        let eps = await episodesFor(mediaId, season);
        let next = eps.find((e) => e.episode === c.episode + 1);
        if (!next && mediaType === 'tv') {
          season += 1;
          eps = await episodesFor(mediaId, season).catch(() => []);
          next = eps.find((e) => e.episode === 1);
        }
        if (!next) continue;
        if (next.airDate && next.airDate > today()) continue;
        const watchedNext = list.some((r) => (r.season ?? 1) === next!.season && r.episode === next!.episode);
        if (watchedNext) continue;
        const d = await detailFor(mediaId);
        if (mediaType === 'anime' && d.nextAiring && next.episode >= d.nextAiring.episode) continue;
        out.push({
          mediaId,
          mediaType,
          title: d.title,
          year: d.year,
          poster: d.poster,
          backdrop: d.backdrop,
          season: next.season,
          episode: next.episode,
          episodeTitle: next.title,
          still: next.still,
          runtime: next.runtime ?? d.runtime,
          itemKey: next.id,
          updatedAt: c.updatedAt,
        });
      } catch {
        /* provider hiccup: skip this one */
      }
      if (out.length >= 16) break;
    }
    return out;
  });
}

/** Unix seconds in watch_progress's "YYYY-MM-DD HH:MM:SS" (UTC), so both kinds sort together. */
const sqliteTime = (sec: number) => new Date(sec * 1000).toISOString().replace('T', ' ').slice(0, 19);
