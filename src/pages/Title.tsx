import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Download,
  ExternalLink,
  FolderPlus,
  HardDrive,
  HardDriveDownload,
  Layers,
  ListChecks,
  ListPlus,
  Lock,
  MessagesSquare,
  MoreHorizontal,
  Play,
  Plus,
  Radio,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../lib/api';
import { downloadEpisodes, enableDeviceRule, missingOnDevice, useDeviceRules } from '../lib/autoDownload';
import { cls, episodeLabel, fmtAirTime, fmtRuntime, itemKeyFor, kindLabel, relTime, watchPath } from '../lib/format';
import { playIntent } from '../lib/intent';
import { offlineSupported, useOffline } from '../lib/offline';
import { useCollections, useContributions, useDetail, useEpisodes, useListToggle, useMediaProgress, usePrefs, useSession } from '../lib/queries';
import { errorText, toast, useApp } from '../lib/store';
import type { CatalogDetail, Discussion, Episode, Progress } from '../lib/types';
import { PosterCard, Rail } from '../components/media';
import { ThreadView } from '../components/ThreadView';
import { TrackingModal, trackStatusLabel, useTrackEntry, useTrackersConnected } from '../components/Tracking';
import { Trailer } from '../components/Trailer';
import { Avatar, Badge, Button, Chip, Empty, Input, Menu, MenuItem, Modal, Segmented, Spinner } from '../components/ui';

function IconAction({ label, onClick, children, active }: { label: string; onClick?: () => void; children: React.ReactNode; active?: boolean }) {
  return (
    <button onClick={onClick} className="group flex w-16 flex-col items-center gap-1.5 text-[11px] text-muted transition-colors hover:text-fg">
      <span className={cls('grid size-11 place-items-center rounded-full border transition-all group-active:scale-90', active ? 'border-transparent bg-white text-black' : 'border-white/20 bg-black/20 backdrop-blur group-hover:border-white/50')}>
        {children}
      </span>
      {label}
    </button>
  );
}

function TrackingAction({ detail }: { detail: CatalogDetail }) {
  const connected = useTrackersConnected();
  const entry = useTrackEntry(detail.mediaType === 'anime' ? detail.id : null, connected);
  const [open, setOpen] = useState(false);
  if (detail.mediaType !== 'anime' || !connected) return null;
  const e = entry.data?.anilist ?? entry.data?.mal;
  const label = e?.status ? trackStatusLabel(e.status) : 'Track';
  return (
    <>
      <IconAction label={label} onClick={() => setOpen(true)} active={Boolean(e?.status)}>
        <ListChecks className="size-5" />
      </IconAction>
      {open && <TrackingModal mediaId={detail.id} total={detail.totalEpisodes} kind="anime" onClose={() => setOpen(false)} />}
    </>
  );
}

/** Episode discussion threads on AniList and MyAnimeList, read right here when the site allows it. */
function DiscussModal({ detail, episode, onClose }: { detail: CatalogDetail; episode: number; onClose: () => void }) {
  const q = useQuery({ queryKey: ['discussions', detail.id, episode], queryFn: () => api.trackers.discussions(detail.id, episode), staleTime: 30 * 60_000 });
  const [open, setOpen] = useState<Discussion['embed']>(null);
  useEffect(() => {
    // One thread to read: open it straight away.
    const embeds = q.data?.filter((d) => d.embed) ?? [];
    if (embeds.length === 1 && q.data!.length === 1) setOpen(embeds[0]!.embed);
  }, [q.data]);
  return (
    <Modal open onClose={onClose} title={`Episode ${episode} discussions`} wide={Boolean(open)}>
      {open ? (
        <ThreadView site={open.site} id={open.id} onBack={(q.data?.length ?? 0) > 1 ? () => setOpen(null) : undefined} />
      ) : (
        <div className="-mx-2 space-y-1">
          {q.isLoading && (
            <div className="grid h-20 place-items-center">
              <Spinner />
            </div>
          )}
          {q.error && <p className="px-2 text-sm text-bad">{errorText(q.error)}</p>}
          {q.data?.map((d) => {
            const body = (
              <>
                <MessagesSquare className="size-5 shrink-0 text-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{d.title}</span>
                  <span className="block text-xs text-faint">
                    {d.site}
                    {d.comments != null ? ` · ${d.comments} comment${d.comments === 1 ? '' : 's'}` : ''}
                  </span>
                </span>
                {d.embed ? <ChevronRight className="size-4 text-faint" /> : <ExternalLink className="size-4 text-faint" />}
              </>
            );
            const row = 'flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-white/6';
            return d.embed ? (
              <button key={d.url} onClick={() => setOpen(d.embed)} className={row}>
                {body}
              </button>
            ) : (
              <a key={d.url} href={d.url} target="_blank" rel="noreferrer" className={row}>
                {body}
              </a>
            );
          })}
          {q.data && !q.data.length && <p className="px-2 text-sm text-muted">No discussion threads found for this episode yet.</p>}
        </div>
      )}
    </Modal>
  );
}

function CollectionsMenu({ detail }: { detail: CatalogDetail }) {
  const qc = useQueryClient();
  const { data: collections } = useCollections();
  const containing = useQuery({ queryKey: ['containing', detail.id], queryFn: () => api.me.containing(detail.id) });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const toggle = async (id: string, on: boolean) => {
    try {
      if (on) await api.me.removeFromCollection(id, detail.id);
      else await api.me.addToCollection(id, { mediaId: detail.id, mediaType: detail.mediaType, title: detail.title, poster: detail.poster, year: detail.year });
      qc.invalidateQueries({ queryKey: ['containing', detail.id] });
      qc.invalidateQueries({ queryKey: ['collections'] });
    } catch (e) {
      toast(errorText(e), 'bad');
    }
  };
  return (
    <>
      <Menu
        align="left"
        up
        width="w-64"
        trigger={(_o, t) => (
          <IconAction label="Collect" onClick={t} active={Boolean(containing.data?.length)}>
            <FolderPlus className="size-5" />
          </IconAction>
        )}
      >
        {(close) => (
          <>
            {collections?.map((c) => {
              const on = containing.data?.includes(c.id) ?? false;
              return (
                <MenuItem key={c.id} active={on} onClick={() => toggle(c.id, on)}>
                  {c.name}
                </MenuItem>
              );
            })}
            <MenuItem
              icon={<Plus />}
              onClick={() => {
                close();
                setCreating(true);
              }}
            >
              New collection…
            </MenuItem>
          </>
        )}
      </Menu>
      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="New collection"
        footer={
          <Button
            variant="primary"
            disabled={!name.trim()}
            onClick={async () => {
              const c = await api.me.createCollection({ name: name.trim() });
              await toggle(c.id, false);
              setCreating(false);
              setName('');
              toast(`Added to ${c.name}`, 'ok');
            }}
          >
            Create & add
          </Button>
        }
      >
        <Input autoFocus placeholder="e.g. Rainy Sunday" value={name} onChange={(e) => setName(e.target.value)} />
      </Modal>
    </>
  );
}

function ShareModal({ detail, onClose }: { detail: CatalogDetail; onClose: () => void }) {
  const [days, setDays] = useState('7');
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title={`Share ${detail.title}`}>
      <p className="text-sm text-muted">Guests get a link that only opens this title — no account needed. It stops working when it expires.</p>
      <div className="mt-4">
        <Segmented
          value={days}
          onChange={setDays}
          options={[
            { value: '1', label: '1 day' },
            { value: '7', label: '1 week' },
            { value: '30', label: '1 month' },
            { value: '0', label: 'Never' },
          ]}
        />
      </div>
      {url ? (
        <div className="mt-5 flex gap-2">
          <Input readOnly value={url} onFocus={(e) => e.target.select()} />
          <Button
            variant="white"
            onClick={() => {
              navigator.clipboard?.writeText(url);
              toast('Link copied', 'ok');
            }}
          >
            Copy
          </Button>
        </div>
      ) : (
        <Button
          className="mt-5 w-full"
          variant="primary"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await api.shares.create({ scope: 'title', target: detail.id, label: detail.title, expiresInDays: days === '0' ? null : Number(days) });
              setUrl(r.url);
            } catch (e) {
              toast(errorText(e), 'bad');
            } finally {
              setBusy(false);
            }
          }}
        >
          Create link
        </Button>
      )}
    </Modal>
  );
}

function DownloadMenu({ detail, intentSeason, intentEpisode, season }: { detail: CatalogDetail; intentSeason: number | null; intentEpisode: number | null; season: number }) {
  const { data: session } = useSession();
  const offline = useOffline();
  const qc = useQueryClient();
  const deviceRule = useDeviceRules((s) => s.rules.find((r) => r.mediaId === detail.id));
  const isSeries = detail.mediaType !== 'movie';
  const itemKey = itemKeyFor(detail.id, intentSeason, intentEpisode);
  const job = offline.jobs[itemKey];
  const saved = offline.entries.some((e) => e.itemKey === itemKey);
  const working = Object.values(offline.jobs).filter((j) => j.itemKey.startsWith(`${detail.id}:`) || j.itemKey === detail.id);
  const onDevice = offlineSupported();
  // Downloading to the server is opt-in per server (Settings → Server options) on top of the account being allowed to.
  const toServerToo = Boolean(session?.settings.downloadsEnabled && session.server?.serverDownloads);
  if (!onDevice && !toServerToo) return null;

  const toServer = async () => {
    try {
      const s = await api.play.sourcesSync({ mediaId: detail.id, season: intentSeason ?? undefined, episode: intentEpisode ?? undefined });
      const best = s.releases[0];
      if (!best) throw new Error('No source found');
      const d = await api.server.requestDownload(best.id, itemKey, detail.poster);
      toast(d.status === 'pending' ? 'Requested — waiting for an admin to approve' : 'Downloading to the server', 'ok');
      qc.invalidateQueries({ queryKey: ['server-downloads'] });
    } catch (e) {
      toast(errorText(e), 'bad');
    }
  };
  const rule = async (mode: 'new' | 'missing') => {
    try {
      const r = await api.server.saveRule({ mediaId: detail.id, title: detail.title, poster: detail.poster, mode, runNow: true });
      toast(r.queued ? `${r.queued} episode${r.queued > 1 ? 's' : ''} queued on the server` : mode === 'new' ? 'The server downloads new episodes from now on' : 'Nothing missing right now', 'ok');
    } catch (e) {
      toast(errorText(e), 'bad');
    }
  };
  const many = async (what: 'season' | 'missing') => {
    try {
      const eps = what === 'season' ? (await qc.fetchQuery({ queryKey: ['episodes', detail.id, season], queryFn: () => api.catalog.episodes(detail.id, season), staleTime: 30 * 60_000 })).filter((e) => !e.airDate || Date.parse(e.airDate) <= Date.now()) : await missingOnDevice(detail);
      if (eps.length > 30 && !confirm(`Download ${eps.length} episodes to this device? They take up space until you remove them.`)) return;
      const n = downloadEpisodes(detail, eps);
      toast(n ? `Downloading ${n} episode${n > 1 ? 's' : ''}` : 'Those are all downloaded already', 'ok');
    } catch (e) {
      toast(errorText(e), 'bad');
    }
  };
  const seasonLabel = detail.mediaType === 'anime' ? 'every episode' : detail.seasons.find((s) => s.season === season)?.name || (season === 0 ? 'the specials' : `season ${season}`);

  return (
    <Menu
      align="left"
      up
      width="w-72"
      trigger={(_o, t) => (
        <IconAction label={job ? (job.phase === 'downloading' ? `${Math.round(job.progress * 100)}%` : 'Waiting') : working.length > 1 ? `${working.length} downloading` : 'Download'} onClick={t} active={saved}>
          {job || working.length ? <Spinner className="size-5 text-current" /> : <Download className="size-5" />}
        </IconAction>
      )}
    >
      {(close) => (
        <>
          {onDevice && (
            <MenuItem
              icon={saved ? <Trash2 /> : job ? <X /> : <Download />}
              hint={isSeries ? episodeLabel(detail.mediaType, intentSeason, intentEpisode) : undefined}
              onClick={() => {
                close();
                if (job) return offline.cancel(itemKey);
                if (saved) return void offline.remove(itemKey).then(() => toast('Download removed'));
                void offline.saveBest({
                  itemKey,
                  mediaId: detail.id,
                  mediaType: detail.mediaType,
                  title: detail.title,
                  subtitle: episodeLabel(detail.mediaType, intentSeason, intentEpisode, true),
                  poster: detail.poster,
                  season: intentSeason,
                  episode: intentEpisode,
                });
              }}
            >
              {job ? 'Cancel download' : saved ? 'Remove download' : isSeries ? 'Download this episode' : 'Download'}
            </MenuItem>
          )}
          {onDevice && isSeries && (
            <>
              <MenuItem
                icon={<Layers />}
                onClick={() => {
                  close();
                  void many('season');
                }}
              >
                Download {seasonLabel}
              </MenuItem>
              {detail.mediaType !== 'anime' && (
                <MenuItem
                  icon={<ListPlus />}
                  hint="All seasons"
                  onClick={() => {
                    close();
                    void many('missing');
                  }}
                >
                  Download every missing episode
                </MenuItem>
              )}
              <MenuItem
                icon={<Zap />}
                active={Boolean(deviceRule)}
                onClick={async () => {
                  close();
                  if (deviceRule) {
                    useDeviceRules.getState().remove(detail.id);
                    toast('New episodes no longer download automatically');
                    return;
                  }
                  try {
                    await enableDeviceRule(detail);
                    toast('New episodes download to this device as they come out (while Nova is open)', 'ok');
                  } catch (e) {
                    toast(errorText(e), 'bad');
                  }
                }}
              >
                Auto-download new episodes
              </MenuItem>
            </>
          )}
          {toServerToo && (
            <>
              <div className="mx-3 mt-2 mb-1 text-[11px] font-semibold tracking-wide text-faint uppercase">On the server</div>
              <MenuItem
                icon={<HardDrive />}
                onClick={() => {
                  close();
                  void toServer();
                }}
              >
                {isSeries ? 'Download this episode' : 'Download to server'}
              </MenuItem>
              {isSeries && (
                <>
                  <MenuItem
                    icon={<ListPlus />}
                    onClick={() => {
                      close();
                      void rule('missing');
                    }}
                  >
                    Get every missing episode
                  </MenuItem>
                  <MenuItem
                    icon={<Zap />}
                    onClick={() => {
                      close();
                      void rule('new');
                    }}
                  >
                    Auto-download new episodes
                  </MenuItem>
                </>
              )}
            </>
          )}
        </>
      )}
    </Menu>
  );
}

/** Bottom-right of an episode: download it to this device, see how far it is, or remove it again. */
function EpisodeDownload({ detail, ep }: { detail: CatalogDetail; ep: Episode }) {
  const itemKey = itemKeyFor(detail.id, ep.season, ep.episode);
  const job = useOffline((s) => s.jobs[itemKey]);
  const saved = useOffline((s) => s.entries.some((e) => e.itemKey === itemKey));
  if (!offlineSupported()) return null;
  const label = job ? (job.phase === 'downloading' ? `Downloading ${Math.round(job.progress * 100)}% (click to cancel)` : 'Waiting to download (click to cancel)') : saved ? 'Downloaded (click to remove)' : 'Download';
  const click = (e: React.MouseEvent) => {
    e.stopPropagation();
    const offline = useOffline.getState();
    if (job) return offline.cancel(itemKey);
    if (saved) {
      if (confirm(`Remove the download of ${episodeLabel(detail.mediaType, ep.season, ep.episode, true)}?`)) void offline.remove(itemKey);
      return;
    }
    void offline.saveBest({
      itemKey,
      mediaId: detail.id,
      mediaType: detail.mediaType,
      title: detail.title,
      subtitle: episodeLabel(detail.mediaType, ep.season, ep.episode, true),
      poster: detail.poster,
      season: ep.season,
      episode: ep.episode,
    });
  };
  return (
    <button
      onClick={click}
      aria-label={label}
      title={label}
      className={cls('grid size-7 shrink-0 place-items-center rounded-full transition', saved ? 'text-accent' : job ? 'text-fg' : 'text-faint opacity-0 group-hover:opacity-100 hover:text-fg max-sm:opacity-100 focus-visible:opacity-100')}
    >
      {job ? (
        job.phase === 'downloading' ? (
          <svg viewBox="0 0 20 20" className="size-5 -rotate-90">
            <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
            <circle cx="10" cy="10" r="8" fill="none" stroke="var(--a1)" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${Math.max(0.04, job.progress) * 50.3} 50.3`} />
          </svg>
        ) : (
          <Spinner className="size-4 text-current" />
        )
      ) : saved ? (
        <HardDriveDownload className="size-5" />
      ) : (
        <Download className="size-5" />
      )}
    </button>
  );
}

function EpisodeRow({
  ep,
  detail,
  progress,
  onServer,
  focused,
  trackedProgress,
  hideSpoilers,
}: {
  ep: Episode;
  detail: CatalogDetail;
  progress?: Progress;
  onServer: boolean;
  focused?: boolean;
  /** Episodes watched according to AniList / MyAnimeList (anime only). */
  trackedProgress: number | null;
  hideSpoilers: boolean;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const rowRef = useRef<HTMLDivElement>(null);
  const [discuss, setDiscuss] = useState(false);
  useEffect(() => {
    if (focused) rowRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focused]);
  const pct = progress?.durationSeconds ? progress.positionSeconds / progress.durationSeconds : 0;
  const tracked = trackedProgress != null && ep.episode <= trackedProgress;
  const watched = progress?.finished || pct > 0.92 || tracked;
  const upcoming = ep.airDate ? Date.parse(ep.airDate) > Date.now() : false;
  const veiled = hideSpoilers && !watched && pct === 0;
  const markWatched = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (watched) {
        await api.progress.remove(ep.id);
        // Lists only go back when this was the last episode they counted.
        if (tracked) qc.setQueryData(['track-entry', detail.id], await api.trackers.setEntry(detail.id, { progress: ep.episode - 1, status: 'watching' }));
      } else
        await api.progress.save({
          itemKey: ep.id,
          mediaType: detail.mediaType,
          mediaId: detail.id,
          season: ep.season,
          episode: ep.episode,
          positionSeconds: (ep.runtime ?? 24) * 60,
          durationSeconds: (ep.runtime ?? 24) * 60,
          finished: true,
          title: detail.title,
          poster: detail.poster,
          backdrop: detail.backdrop,
          year: detail.year,
        });
    } catch (err) {
      toast(errorText(err), 'bad');
    }
    qc.invalidateQueries({ queryKey: ['media-progress'] });
    qc.invalidateQueries({ queryKey: ['summary'] });
    qc.invalidateQueries({ queryKey: ['continue'] });
    // The lists update in the background; look again in a moment.
    if (detail.mediaType === 'anime') window.setTimeout(() => qc.invalidateQueries({ queryKey: ['track-entry', detail.id] }), 2500);
  };
  return (
    <motion.div
      ref={rowRef}
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      onClick={() => navigate(watchPath({ mediaId: detail.id, season: ep.season, episode: ep.episode }))}
      title={upcoming ? 'Not out yet according to the listings, which are sometimes wrong: Nova looks for sources anyway' : undefined}
      className={cls('group flex cursor-pointer gap-4 rounded-2xl p-2.5 transition-colors hover:bg-white/5', upcoming && 'opacity-60 hover:opacity-100', focused && 'bg-white/6 ring-1 ring-accent/60')}
    >
      <div className="relative aspect-video w-36 shrink-0 overflow-hidden rounded-xl bg-ink-800 sm:w-52">
        {ep.still ? (
          <img src={ep.still} alt="" loading="lazy" className={cls('size-full object-cover transition-transform duration-300 group-hover:scale-105', veiled && 'scale-110 blur-xl')} />
        ) : (
          <div className="grid size-full place-items-center font-display text-2xl text-faint">{ep.episode}</div>
        )}
        <div className="absolute inset-0 grid place-items-center bg-black/30 opacity-0 transition-opacity group-hover:opacity-100">
          <span className="grid size-10 place-items-center rounded-full bg-white/95 text-black">
            <Play className="size-4 translate-x-px fill-current" />
          </span>
        </div>
        {pct > 0 && !watched && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-black/50">
            <div className="h-full bg-progress" style={{ width: `${pct * 100}%` }} />
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col py-1">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-faint">
              {episodeLabel(detail.mediaType, ep.season, ep.episode)}
              {ep.runtime ? ` · ${fmtRuntime(ep.runtime)}` : ''}
              {ep.airDate ? ` · ${upcoming ? 'Airs ' : ''}${new Date(ep.airDate).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: upcoming ? undefined : 'numeric' })}` : ''}
              {ep.filler && <span className="ml-1.5 rounded bg-warn/15 px-1.5 py-0.5 text-[10px] font-semibold text-warn uppercase">{ep.filler}</span>}
            </div>
            <div className="mt-0.5 truncate font-semibold">{veiled ? `Episode ${ep.episode}` : ep.title}</div>
          </div>
          {onServer && (
            <span title="On your server" className="mt-0.5 text-accent">
              <HardDrive className="size-4" />
            </span>
          )}
          {!upcoming && detail.mediaType === 'anime' && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setDiscuss(true);
              }}
              aria-label="Episode discussions"
              title="Discussions on AniList and MyAnimeList"
              className="rounded-full p-1 text-faint opacity-0 transition group-hover:opacity-100 hover:text-fg max-sm:opacity-100"
            >
              <MessagesSquare className="size-5" />
            </button>
          )}
          {!upcoming && (
            <button onClick={markWatched} aria-label={watched ? 'Mark unwatched' : 'Mark watched'} title={watched ? 'Mark unwatched' : 'Mark watched'} className={cls('rounded-full p-1 transition', watched ? 'text-ok' : 'text-faint opacity-0 group-hover:opacity-100 hover:text-fg max-sm:opacity-100')}>
              <CheckCircle2 className="size-5" />
            </button>
          )}
        </div>
        <div className="mt-1 flex flex-1 items-end gap-2">
          <div className="min-w-0 flex-1">{ep.overview && !veiled && <p className="line-clamp-2 text-sm text-muted max-sm:hidden">{ep.overview}</p>}</div>
          {!upcoming && <EpisodeDownload detail={detail} ep={ep} />}
        </div>
      </div>
      {discuss && (
        // Portal clicks still bubble through React: keep them from opening the episode.
        <div onClick={(e) => e.stopPropagation()}>
          <DiscussModal detail={detail} episode={ep.episode} onClose={() => setDiscuss(false)} />
        </div>
      )}
    </motion.div>
  );
}

function Episodes({ detail, progress, serverEpisodes, initialSeason, focusEpisode, onSeason }: { detail: CatalogDetail; progress: Progress[]; serverEpisodes: Set<string>; initialSeason: number; focusEpisode: number | null; onSeason: (season: number) => void }) {
  const seasons = detail.mediaType === 'anime' ? [] : detail.seasons.filter((s) => s.episodeCount > 0);
  const [season, setSeason] = useState(initialSeason);
  useEffect(() => setSeason(initialSeason), [initialSeason]);
  useEffect(() => onSeason(season), [season, onSeason]);
  const { data: episodes, isLoading } = useEpisodes(detail.id, season);
  // Filler marks come from a slower source; the list shows first and gets its badges when they arrive.
  const long = detail.mediaType === 'anime' && (episodes?.length ?? 0) >= 20;
  const filler = useQuery({ queryKey: ['filler', detail.malId], queryFn: () => api.catalog.filler(detail.malId!), enabled: long && Boolean(detail.malId), staleTime: 24 * 3600_000, retry: false });
  const { data: prefs } = usePrefs();
  const connected = useTrackersConnected();
  const entry = useTrackEntry(detail.mediaType === 'anime' ? detail.id : null, connected);
  const trackedProgress = entry.data ? (entry.data.anilist?.progress ?? entry.data.mal?.progress ?? null) : null;
  const [page, setPage] = useState(0);
  const PAGE = 50;
  const list = useMemo(() => {
    const marks = filler.data;
    if (!episodes || !marks) return episodes ?? [];
    return episodes.map((e) => (marks[e.episode] && !e.filler ? { ...e, filler: marks[e.episode] } : e));
  }, [episodes, filler.data]);
  const pages = Math.ceil(list.length / PAGE);
  const focus = season === initialSeason ? focusEpisode : null;
  useEffect(() => {
    // Jump to the chunk holding the episode you asked for, or the one you're on.
    const at = focus ?? progress.find((x) => x.season === season || detail.mediaType === 'anime')?.episode;
    const idx = at ? list.findIndex((e) => e.episode === at) : -1;
    if (idx >= 0 && list.length > PAGE) setPage(Math.floor(idx / PAGE));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.length, season, focus]);
  const byKey = useMemo(() => new Map(progress.map((p) => [p.itemKey, p])), [progress]);

  return (
    <section className="px-5 sm:px-10">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="font-display text-2xl font-semibold">Episodes</h2>
        {seasons.length > 1 && (
          <div className="scrollbar-none -mx-1 flex max-w-full gap-1.5 overflow-x-auto px-1">
            {seasons.map((s) => (
              <Chip key={s.season} active={season === s.season} onClick={() => setSeason(s.season)}>
                {s.season === 0 ? 'Specials' : s.name || `Season ${s.season}`}
              </Chip>
            ))}
          </div>
        )}
      </div>
      {pages > 1 && (
        <div className="scrollbar-none mb-3 flex gap-1.5 overflow-x-auto">
          {Array.from({ length: pages }).map((_, i) => (
            <Chip key={i} active={page === i} onClick={() => setPage(i)}>
              {i * PAGE + 1}–{Math.min(list.length, (i + 1) * PAGE)}
            </Chip>
          ))}
        </div>
      )}
      {isLoading && (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex gap-4 p-2.5">
              <div className="skeleton aspect-video w-36 rounded-xl sm:w-52" />
              <div className="flex-1 space-y-2 py-2">
                <div className="skeleton h-3 w-24 rounded" />
                <div className="skeleton h-4 w-1/2 rounded" />
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="grid grid-cols-1 gap-1 lg:grid-cols-2">
        {list.slice(page * PAGE, (page + 1) * PAGE).map((ep) => (
          <EpisodeRow
            key={ep.id}
            ep={ep}
            detail={detail}
            progress={byKey.get(ep.id)}
            onServer={serverEpisodes.has(`${ep.season}:${ep.episode}`)}
            focused={focus === ep.episode}
            trackedProgress={trackedProgress}
            hideSpoilers={Boolean(prefs?.ui.hideSpoilers)}
          />
        ))}
      </div>
      {!isLoading && !list.length && <p className="text-sm text-muted">No episode list yet.</p>}
    </section>
  );
}

function People({ detail }: { detail: CatalogDetail }) {
  if (detail.characters.length) {
    return (
      <Rail title="Characters & voice actors" wide>
        {detail.characters.map((c) => (
          <div key={c.name} className="flex items-center gap-3 rounded-2xl border border-line bg-white/[0.02] p-2.5">
            {c.image ? <img src={c.image} alt="" loading="lazy" className="size-14 shrink-0 rounded-xl object-cover" /> : <Avatar avatar="slate" name={c.name} className="size-14 rounded-xl" />}
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{c.name}</div>
              <div className="truncate text-xs text-faint capitalize">{c.role.toLowerCase()}</div>
              {c.voiceActor && <div className="mt-1 truncate text-xs text-muted">{c.voiceActor}</div>}
            </div>
            {c.voiceActorImage && <img src={c.voiceActorImage} alt="" loading="lazy" className="size-12 shrink-0 rounded-full object-cover" />}
          </div>
        ))}
      </Rail>
    );
  }
  if (!detail.cast.length) return null;
  return (
    <Rail title="Cast" dense>
      {detail.cast.map((c) => (
        <div key={c.name + c.character} className="text-center">
          {c.photo ? <img src={c.photo} alt="" loading="lazy" className="mx-auto aspect-square w-full rounded-full object-cover ring-1 ring-white/10" /> : <Avatar avatar="slate" name={c.name} className="mx-auto aspect-square w-full text-2xl" />}
          <div className="mt-2 truncate text-[13px] font-semibold">{c.name}</div>
          <div className="truncate text-xs text-faint">{c.character}</div>
        </div>
      ))}
    </Rail>
  );
}

const REL_ORDER = ['PREQUEL', 'SEQUEL', 'PARENT', 'SIDE_STORY', 'SPIN_OFF', 'ALTERNATIVE', 'RELATED', 'RECOMMENDATION'];

export function Title() {
  const { type = '', id = '' } = useParams();
  const [search] = useSearchParams();
  const focusEpisode = Number(search.get('e')) || null;
  const focusSeason = focusEpisode ? (type === 'anime' ? 1 : Number(search.get('s')) || 1) : null;
  const mediaId = `${type}:${id}`;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: detail, isLoading, error } = useDetail(mediaId);
  const { data: progress } = useMediaProgress(mediaId);
  const { data: prefs } = usePrefs();
  const { data: session } = useSession();
  const { data: contrib } = useContributions();
  const list = useListToggle();
  const setAmbient = useApp((s) => s.setAmbient);
  const openAssistant = useApp((s) => s.openAssistant);
  const [trailerOn, setTrailerOn] = useState(false);
  const [trailerFailed, setTrailerFailed] = useState(false);
  const [sharing, setSharing] = useState(false);
  /** The season the episode list shows: "Download season" takes that one. */
  const [shownSeason, setShownSeason] = useState<number | null>(null);
  const serverFiles = useQuery({ queryKey: ['server-files', mediaId], queryFn: () => api.server.mediaFiles(mediaId), retry: false });
  const airings = useQuery({ queryKey: ['airings', detail?.title], queryFn: () => api.live.airings(detail!.title), enabled: Boolean(detail && session?.settings.liveTvEnabled), retry: false });
  const intent = detail ? playIntent(detail, progress) : null;

  useEffect(() => setAmbient(detail?.backdrop ?? detail?.poster ?? null), [detail?.backdrop, detail?.poster, setAmbient]);
  useEffect(() => {
    setTrailerOn(false);
    setTrailerFailed(false);
    if (!detail?.trailer || prefs?.ui.autoplayPreviews === false) return;
    const t = window.setTimeout(() => setTrailerOn(true), 1600);
    return () => window.clearTimeout(t);
  }, [detail?.trailer, prefs?.ui.autoplayPreviews, mediaId]);

  const serverEpisodes = useMemo(() => new Set((serverFiles.data ?? []).filter((f) => f.episode != null).map((f) => `${f.season ?? 1}:${f.episode}`)), [serverFiles.data]);
  const serverItem = serverFiles.data?.[0]?.itemId;
  const relations = useMemo(
    () => [...(detail?.relations ?? [])].sort((a, b) => REL_ORDER.indexOf(a.relationType) - REL_ORDER.indexOf(b.relationType)),
    [detail?.relations],
  );

  if (isLoading) {
    return (
      <div>
        <div className="skeleton h-[72svh] w-full" />
      </div>
    );
  }
  if (error || !detail) return <Empty title="Couldn't load this title">{errorText(error)}</Empty>;

  const isSeries = detail.mediaType !== 'movie';
  const firstSeason = focusSeason ?? intent?.season ?? (detail.mediaType === 'anime' ? 1 : (detail.seasons.find((s) => s.season >= 1)?.season ?? 1));
  const titleActions = (contrib?.actions ?? []).filter((a) => a.placement === 'title' && (!a.types?.length || a.types.includes(detail.mediaType)));
  const play = (season?: number | null, episode?: number | null, extra?: Record<string, string>) =>
    navigate(watchPath({ mediaId, season: season ?? intent?.season, episode: episode ?? intent?.episode }, extra));

  return (
    <div>
      <section className="relative h-[72svh] min-h-[520px] w-full overflow-hidden">
        <motion.img
          key={detail.backdrop}
          src={detail.backdrop ?? detail.poster ?? undefined}
          alt=""
          initial={{ scale: 1.08, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.7, ease: [0.2, 0, 0, 1] }}
          className="absolute inset-0 size-full object-cover"
        />
        {trailerOn && detail.trailer && !trailerFailed && <Trailer videoKey={detail.trailer.key} onFail={() => setTrailerFailed(true)} />}
        <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/40 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-bg/95 via-bg/40 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 px-5 pb-8 sm:px-10">
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: [0.2, 0, 0, 1] }} className="max-w-3xl">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Badge>{kindLabel(detail.mediaType)}</Badge>
              {serverFiles.data?.length ? (
                <Badge tone="accent">
                  <HardDrive className="size-3" /> On your server
                </Badge>
              ) : null}
              {detail.status && <span className="text-xs text-white/60">{detail.status.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</span>}
            </div>
            <h1 className="font-display text-[clamp(2.2rem,5.5vw,4.6rem)] leading-[0.98] font-bold text-balance">{detail.title}</h1>
            {detail.tagline && <p className="mt-2 text-lg text-white/70 italic">{detail.tagline}</p>}
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-white/80">
              {detail.rating != null && detail.rating > 0 && (
                <span className="nova-score flex items-center gap-1 font-semibold text-white">
                  <Star className="size-3.5 fill-amber-300 text-amber-300" /> {detail.rating.toFixed(1)}
                </span>
              )}
              {detail.year && <span>{detail.year}</span>}
              {fmtRuntime(detail.runtime) && <span>{fmtRuntime(detail.runtime)}</span>}
              {isSeries && detail.mediaType === 'tv' && detail.seasons.length > 0 && <span>{detail.seasons.filter((s) => s.season > 0).length} seasons</span>}
              {detail.mediaType === 'anime' && detail.totalEpisodes && <span>{detail.totalEpisodes} episodes</span>}
              {detail.genres.slice(0, 4).map((g) => (
                <span key={g} className="rounded-full border border-white/20 px-2.5 py-0.5 text-xs">
                  {g}
                </span>
              ))}
            </div>
            {detail.nextAiring && (
              <div className="mt-3 inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs backdrop-blur">
                <span className="size-1.5 animate-pulse rounded-full bg-ok" /> Episode {detail.nextAiring.episode} airs {relTime(detail.nextAiring.airingAt * 1000)}
              </div>
            )}
            <p className="mt-4 line-clamp-4 max-w-2xl text-[15px] leading-relaxed text-white/80">{detail.overview}</p>
          </motion.div>

          <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, delay: 0.06 }} className="mt-7 flex flex-wrap items-end gap-x-3 gap-y-4">
            <div className="mr-3">
              <Button size="lg" variant="white" icon={<Play className="size-5 fill-current" />} onClick={() => play()} className="min-w-44">
                {intent?.label ?? 'Play'}
                {intent?.sub && <span className="font-normal text-black/55">· {intent.sub}</span>}
              </Button>
              {intent && intent.progress > 0 && (
                <div className="mx-2 mt-2 h-1 overflow-hidden rounded-full bg-white/20">
                  <div className="h-full rounded-full bg-white" style={{ width: `${intent.progress * 100}%` }} />
                </div>
              )}
            </div>
            <IconAction label="My List" onClick={() => list.toggle(detail)} active={list.has(detail.id)}>
              {list.has(detail.id) ? <Check className="size-5" /> : <Plus className="size-5" />}
            </IconAction>
            <CollectionsMenu detail={detail} />
            <TrackingAction detail={detail} />
            <DownloadMenu detail={detail} intentSeason={intent?.season ?? null} intentEpisode={intent?.episode ?? null} season={shownSeason ?? firstSeason} />
            <IconAction label="Together" onClick={() => play(undefined, undefined, { room: 'new' })}>
              <Users className="size-5" />
            </IconAction>
            <Menu
              align="left"
              up
              width="w-64"
              trigger={(_o, t) => (
                <IconAction label="More" onClick={t}>
                  <MoreHorizontal className="size-5" />
                </IconAction>
              )}
            >
              {(close) => (
                <>
                  <MenuItem
                    icon={<Share2 />}
                    onClick={() => {
                      close();
                      setSharing(true);
                    }}
                  >
                    Share with a guest
                  </MenuItem>
                  {session?.settings.assistantEnabled && (
                    <MenuItem
                      icon={<Sparkles />}
                      onClick={() => {
                        close();
                        openAssistant({ kind: 'title', id: detail.id, label: detail.title, data: { mediaType: detail.mediaType, year: detail.year } });
                      }}
                    >
                      Ask the assistant
                    </MenuItem>
                  )}
                  {serverItem && (
                    <MenuItem
                      icon={<Lock />}
                      onClick={async () => {
                        close();
                        const items = await api.server.items({ q: detail.title });
                        const it = items.find((x) => x.id === serverItem);
                        const updated = await api.server.setPrivate(serverItem, !(it?.privateMine ?? false)).catch((e) => toast(errorText(e), 'bad'));
                        if (updated) toast(updated.private ? 'Only you can see this on the server now' : 'Visible to everyone again', 'ok');
                        qc.invalidateQueries({ queryKey: ['server-files', mediaId] });
                      }}
                    >
                      Private on the server
                    </MenuItem>
                  )}
                  {detail.mediaType === 'anime' && (
                    <MenuItem icon={<ExternalLink />} onClick={() => window.open(`https://anilist.co/anime/${detail.id.split(':')[1]}`, '_blank', 'noopener')}>
                      Open on AniList
                    </MenuItem>
                  )}
                  {detail.malId && (
                    <MenuItem icon={<ExternalLink />} onClick={() => window.open(`https://myanimelist.net/anime/${detail.malId}`, '_blank', 'noopener')}>
                      Open on MyAnimeList
                    </MenuItem>
                  )}
                  {detail.imdbId && (
                    <MenuItem icon={<ExternalLink />} onClick={() => window.open(`https://www.imdb.com/title/${detail.imdbId}/`, '_blank', 'noopener')}>
                      Open on IMDb
                    </MenuItem>
                  )}
                  {titleActions.map((a) => (
                    <MenuItem
                      key={`${a.pluginId}:${a.id}`}
                      icon={<Sparkles />}
                      hint={a.pluginName}
                      onClick={async () => {
                        close();
                        try {
                          const r = await api.plugins.action(a.pluginId, a.id, { mediaId: detail.id, title: detail.title, mediaType: detail.mediaType, ids: { imdb: detail.imdbId, mal: detail.malId } });
                          if (r.toast) toast(r.toast);
                          if (r.navigate) navigate(r.navigate);
                          if (r.openUrl) window.open(r.openUrl, '_blank', 'noopener');
                        } catch (e) {
                          toast(errorText(e), 'bad');
                        }
                      }}
                    >
                      {a.label}
                    </MenuItem>
                  ))}
                </>
              )}
            </Menu>
          </motion.div>
        </div>
      </section>

      <div className="relative z-10 space-y-12 pt-6">
        {isSeries && (
          <Episodes
            detail={detail}
            progress={progress ?? []}
            serverEpisodes={serverEpisodes}
            initialSeason={firstSeason}
            focusEpisode={focusEpisode}
            onSeason={setShownSeason}
          />
        )}

        {relations.length > 0 && (
          <Rail title={detail.mediaType === 'anime' ? 'Related' : 'More like this'}>
            {relations.map((r) => (
              <PosterCard
                key={r.id}
                item={{ id: r.id, mediaType: r.id.split(':')[0] as CatalogDetail['mediaType'], title: r.title, year: null, poster: r.poster }}
                hint={r.relationType !== 'RECOMMENDATION' ? r.relationType.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : undefined}
              />
            ))}
          </Rail>
        )}

        <People detail={detail} />

        <section className="grid grid-cols-1 gap-6 px-5 sm:grid-cols-2 sm:px-10 lg:grid-cols-3">
          {detail.studios.length > 0 && (
            <div>
              <div className="text-xs font-semibold tracking-wider text-faint uppercase">Studio</div>
              <div className="mt-1 text-sm">{detail.studios.join(', ')}</div>
            </div>
          )}
          {airings.data && airings.data.length > 0 && (
            <div className="sm:col-span-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-faint uppercase">
                <Radio className="size-3.5" /> On TV soon
              </div>
              <div className="mt-2 space-y-1.5">
                {airings.data.slice(0, 4).map((a) => (
                  <Link key={`${a.channelId}:${a.start}`} to={`/live?c=${encodeURIComponent(a.channelId)}`} className="flex items-center gap-3 rounded-xl p-1.5 text-sm hover:bg-white/5">
                    {a.channelLogo ? <img src={a.channelLogo} alt="" className="h-6 w-10 object-contain" /> : <Radio className="size-4 text-faint" />}
                    <span className="flex-1 truncate">{a.subtitle ?? a.title}</span>
                    <span className="text-xs text-muted">
                      {new Date(a.start * 1000).toLocaleDateString(undefined, { weekday: 'short' })} {fmtAirTime(a.start)} · {a.channelName}
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
      <AnimatePresence>{sharing && <ShareModal detail={detail} onClose={() => setSharing(false)} />}</AnimatePresence>
    </div>
  );
}
