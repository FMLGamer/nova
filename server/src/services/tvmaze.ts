/**
 * TVmaze: free, keyless TV data with a synopsis for most episodes, including many anime that ani.zip (no TVDB
 * mapping yet, common for new shows) and TMDB can't place. Nova uses it to fill in missing episode descriptions.
 */
import { cached } from '../lib/cache.js';
import { fetchJson, stripHtml } from '../lib/upstream.js';

const BASE = 'https://api.tvmaze.com';
const DAY = 24 * 3600_000;

interface MazeShow {
  id: number;
  name: string;
  premiered: string | null;
}

interface MazeEpisode {
  season: number;
  number: number | null;
  name: string | null;
  summary: string | null;
  airdate: string | null;
  runtime: number | null;
  type?: string;
}

export interface MazeEpisodeInfo {
  title: string | null;
  overview: string;
  airDate: string | null;
  runtime: number | null;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const year = (d: string | null | undefined) => (d ? Number(d.slice(0, 4)) || null : null);

/** The TVmaze show for an anime: by TVDB/IMDb id when known, else by an exact title match that premiered in time. */
async function findShow(key: string, q: { titles: string[]; year: number | null; tvdb?: number | null; imdb?: string | null }): Promise<number | null> {
  return cached(`tvmaze:show:${key}`, 7 * DAY, async () => {
    for (const [param, value] of [
      ['thetvdb', q.tvdb],
      ['imdb', q.imdb],
    ] as const) {
      if (!value) continue;
      const show = await fetchJson<MazeShow>(`${BASE}/lookup/shows?${param}=${encodeURIComponent(String(value))}`).catch(() => null);
      if (show?.id) return show.id;
    }
    const wanted = new Set(q.titles.map(norm).filter(Boolean));
    for (const title of q.titles.slice(0, 3)) {
      const hits = await fetchJson<{ show: MazeShow }[]>(`${BASE}/search/shows?q=${encodeURIComponent(title)}`).catch(() => []);
      // Only a show with exactly one of the anime's names, that started no later than the anime (a sequel's show
      // premiered with its first season).
      const hit = hits.find(({ show }) => wanted.has(norm(show.name)) && (q.year == null || year(show.premiered) == null || year(show.premiered)! <= q.year + 1));
      if (hit) return hit.show.id;
    }
    return null;
  });
}

/**
 * Episodes by number for one AniList entry (one season): the TVmaze season that aired in the anime's year with the
 * closest episode count, or every season in order for a long-runner that AniList keeps as one entry.
 */
export async function tvmazeAnimeEpisodes(
  key: string,
  q: { titles: string[]; year: number | null; count: number; sequel: boolean; tvdb?: number | null; imdb?: string | null },
): Promise<Map<number, MazeEpisodeInfo>> {
  const out = new Map<number, MazeEpisodeInfo>();
  const showId = await findShow(key, q);
  if (!showId) return out;
  const all = await cached(`tvmaze:episodes:${showId}`, 12 * 3600_000, () => fetchJson<MazeEpisode[]>(`${BASE}/shows/${showId}/episodes`));
  const regular = all.filter((e) => e.number != null && (e.type ?? 'regular') === 'regular' && e.season > 0);
  const seasons = new Map<number, MazeEpisode[]>();
  for (const e of regular) seasons.set(e.season, [...(seasons.get(e.season) ?? []), e]);
  const list = [...seasons.entries()].sort((a, b) => a[0] - b[0]);
  if (!list.length) return out;
  const biggest = Math.max(...list.map(([, eps]) => eps.length));
  let picked: MazeEpisode[] | null = null;
  if (q.count > biggest + 4) picked = list.flatMap(([, eps]) => eps);
  else {
    const inYear = list.filter(([, eps]) => year(eps[0]?.airdate) === q.year);
    if (inYear.length) {
      const near = (eps: MazeEpisode[]) => (q.count > 0 ? Math.abs(eps.length - q.count) : 0);
      picked = inYear.reduce((b, s) => (near(s[1]) < near(b[1]) ? s : b))[1];
    } else if (!q.sequel) picked = list[0]![1];
  }
  picked?.forEach((e, i) => {
    out.set(i + 1, {
      title: e.name && !/^episode\s*\d+$/i.test(e.name.trim()) ? e.name.trim() : null,
      overview: stripHtml(e.summary ?? ''),
      airDate: e.airdate || null,
      runtime: e.runtime ?? null,
    });
  });
  return out;
}
