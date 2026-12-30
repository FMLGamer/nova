import { AnimatePresence, motion } from 'motion/react';
import { Fragment, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { NavLink, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Archive,
  Check,
  Copy,
  Cpu,
  Database,
  Download,
  FlaskConical,
  FolderPlus,
  Globe,
  HardDrive,
  KeyRound,
  Library,
  Lock,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  Shield,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { desktop, useDesktopInfo } from '../lib/desktop';
import { cls, fmtBytes, relTime } from '../lib/format';
import { fuzzyMatch } from '../lib/fuzzy';
import { useAppConfig, useSession } from '../lib/queries';
import { errorText, toast } from '../lib/store';
import type { AccountSettings, ConfigField, DirectoryChannel, InstallPreview, LibraryItem, LibrarySource, PermissionSummary, PluginInfo } from '../lib/types';
import { Badge, Button, Card, Chip, Empty, Input, Modal, Row, Segmented, Select, SettingsFilter, SettingsGroup, SettingsSearch, Spinner, Switch, TextArea } from '../components/ui';
import { LiveVideo } from './Live';

const SECTIONS = [
  { id: '', label: 'Overview', icon: Activity, group: 'Server', search: true },
  { id: 'people', label: 'People', icon: Users, group: 'Server', search: true },
  { id: 'library', label: 'Library', icon: Library, group: 'Content', search: true },
  { id: 'downloads', label: 'Downloads', icon: Download, group: 'Content', search: true },
  { id: 'live', label: 'Live TV', icon: Radio, group: 'Content', search: false },
  { id: 'plugins', label: 'Plugins', icon: Plug, group: 'Content', search: false },
  { id: 'backups', label: 'Backups', icon: Archive, group: 'Maintenance', search: true },
  { id: 'advanced', label: 'Advanced', icon: SlidersHorizontal, group: 'Advanced', search: true },
];

function useAct() {
  const qc = useQueryClient();
  return async (fn: () => Promise<unknown>, ok?: string, keys: string[][] = []) => {
    try {
      await fn();
      if (ok) toast(ok, 'ok');
      for (const k of keys) await qc.invalidateQueries({ queryKey: k });
    } catch (e) {
      toast(errorText(e), 'bad');
    }
  };
}

function Stat({ icon, label, value, tone }: { icon: ReactNode; label: string; value: ReactNode; tone?: 'warn' }) {
  return (
    <Card className="p-5!">
      <div className={cls('mb-3 grid size-10 place-items-center rounded-xl', tone === 'warn' ? 'bg-warn/15 text-warn' : 'bg-white/8 text-accent')}>{icon}</div>
      <div className="font-display text-3xl font-bold">{value}</div>
      <div className="text-sm text-muted">{label}</div>
    </Card>
  );
}

// ---------------------------------------------------------------- overview
function Overview() {
  const { data, isLoading } = useQuery({ queryKey: ['admin-overview'], queryFn: api.admin.overview, refetchInterval: 30_000 });
  if (isLoading || !data) return <Spinner />;
  const s = data.server;
  const free = s.library.storage.freeBytes;
  const total = s.library.storage.totalBytes;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat icon={<Users className="size-5" />} label="Accounts" value={data.accounts.length} />
        <Stat icon={<Plug className="size-5" />} label={s.plugins.pending ? `${s.plugins.pending} need approval` : 'Plugins'} value={s.plugins.total} tone={s.plugins.pending ? 'warn' : undefined} />
        <Stat icon={<Download className="size-5" />} label="Downloads waiting" value={s.approvals} tone={s.approvals ? 'warn' : undefined} />
        <Stat icon={<Library className="size-5" />} label="Matches to review" value={s.review} tone={s.review ? 'warn' : undefined} />
      </div>
      <Card>
        <h3 className="font-display text-lg font-semibold">Server</h3>
        <div className="mt-2 divide-y divide-line">
          <Row label="Version">{s.version}</Row>
          <Row label="Plugin sandbox" hint="Plugins run in isolated worker processes with Node's permission model.">
            <Badge tone={s.sandbox ? 'ok' : 'warn'}>{s.sandbox ? 'Enforced' : 'Unavailable'}</Badge>
          </Row>
          <Row label="Hardware transcoding">
            <Badge tone={s.hwAccel ? 'ok' : 'default'}>{s.hwAccel ? s.hwAccel.toUpperCase() : 'Software'}</Badge>
          </Row>
          <Row label="Library storage" hint={s.library.lastScan ? `Last scan ${relTime(s.library.lastScan.at)} · ${fmtBytes(s.library.storage.usedByLibrary)} in the library` : 'Never scanned'}>
            {s.library.enabled ? `${fmtBytes(free)} free of ${fmtBytes(total)}` : <Badge>Not configured</Badge>}
          </Row>
          <Row label="Live channels">{s.liveChannels}</Row>
          <Row label="Last backup">{s.backups[0] ? relTime(s.backups[0].createdAt) : 'None yet'}</Row>
          <Row label="Transcode slots">{data.limits.maxTranscodes}</Row>
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- advanced
function Advanced() {
  const act = useAct();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['admin-overview'], queryFn: api.admin.overview });
  const options = useQuery({ queryKey: ['admin-options'], queryFn: api.admin.options });
  return (
    <div className="space-y-6">
      <SettingsGroup title="Downloads">
        <Row
          label="Offer downloading to the server"
          hint="Adds “Download to server” and server auto-download next to downloading to a device, for people allowed server downloads (People). Off, Nova only downloads to devices."
        >
          <Switch
            checked={Boolean(options.data?.serverDownloads)}
            disabled={!options.data}
            onChange={(v) =>
              act(async () => {
                await api.admin.saveOptions({ serverDownloads: v });
                await qc.invalidateQueries({ queryKey: ['admin-options'] });
                await qc.invalidateQueries({ queryKey: ['session'] });
              })
            }
          />
        </Row>
      </SettingsGroup>
      {data && (
        <SettingsGroup title="Network">
          <PortRow port={data.server.port} fromEnv={data.server.portFromEnv} />
        </SettingsGroup>
      )}
      <AnilistUsageGroup />
      <Integrations />
    </div>
  );
}

/** What used AniList's rate limit, which is per network: a personal token doesn't raise it. */
function AnilistUsageGroup() {
  const { data } = useQuery({ queryKey: ['admin-anilist'], queryFn: api.admin.anilist, refetchInterval: 15_000 });
  if (!data) return null;
  return (
    <SettingsGroup title="AniList" hint="Anime details, schedules and tracking come from AniList, which allows a number of requests a minute per network, signed in or not. Nova stays under it, shares it with other Nova apps on the same network and answers whatever someone is looking at first.">
      <Row label="Rate limit" hint={data.waitSec ? `AniList asked to wait ${data.waitSec} s.` : 'What AniList allows right now (30 while it is under heavy load, 90 otherwise).'}>
        {data.limit ? `${data.limit} a minute` : 'Not asked yet'}
      </Row>
      <Row label="Requests" hint={data.limitedLastDay ? `${data.limitedLastDay} waited too long or were refused in the last day.` : 'None waited too long or were refused in the last day.'}>
        <span className="tabular-nums">
          {data.lastMinute} last minute · {data.lastHour} last hour · {data.lastDay} last day
        </span>
      </Row>
      {data.sources.length > 0 && (
        <Row label="By source" hint="Requests in the last hour / day." stack>
          <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1 text-sm tabular-nums">
            {data.sources.map((s) => (
              <Fragment key={s.label}>
                <span className="truncate">
                  {s.label}
                  {s.limited > 0 && <span className="text-warn"> · {s.limited} refused</span>}
                </span>
                <span className="text-right text-muted">{s.hour}</span>
                <span className="text-right text-muted">{s.day}</span>
              </Fragment>
            ))}
          </div>
        </Row>
      )}
    </SettingsGroup>
  );
}

/** The port the server listens on: editable in the desktop app (it restarts), fixed by PORT on a server. */
function PortRow({ port, fromEnv }: { port: number; fromEnv: boolean }) {
  const [info, setInfo] = useDesktopInfo();
  const [value, setValue] = useState<string | null>(null);
  if (!info || !desktop) {
    return (
      <Row label="Port" hint={fromEnv ? 'Set by the PORT environment variable; publish it under the same or another port in your container settings.' : 'Change it with the PORT environment variable.'}>
        <code className="rounded bg-white/8 px-1.5 py-0.5 text-sm">{port}</code>
      </Row>
    );
  }
  const shown = value ?? String(info.settings.port ?? '');
  const wanted = shown.trim() ? Number(shown) : null;
  const valid = wanted === null || (Number.isInteger(wanted) && wanted >= 1024 && wanted <= 65535);
  const changed = wanted !== (info.settings.port ?? null);
  return (
    <Row
      label="Port"
      hint={
        valid ? (
          <>
            Right now <code className="rounded bg-white/8 px-1">http://127.0.0.1:{info.port}</code>. Leave it empty for the usual 11471: Nova websites that stream through this app look for it there.
          </>
        ) : (
          <span className="text-bad">Use a number from 1024 to 65535.</span>
        )
      }
    >
      <div className="flex items-center gap-2">
        <Input value={shown} onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, ''))} placeholder="11471" inputMode="numeric" className="w-24 text-center" aria-label="Port" />
        <Button
          size="sm"
          variant="white"
          disabled={!valid || !changed}
          onClick={async () => {
            const settings = await desktop!.setSettings({ port: wanted });
            setInfo((i) => (i ? { ...i, settings } : i));
            await desktop!.relaunch?.();
          }}
        >
          Save & restart
        </Button>
      </div>
    </Row>
  );
}

// ---------------------------------------------------------------- integrations
const INTEGRATIONS: { key: string; label: string; hint: ReactNode; secret?: boolean }[] = [
  { key: 'tmdbApiKey', label: 'TMDB API key', hint: <>Optional. Movies and shows already work without it (IMDb data via Cinemeta); a key adds TMDB's trending lists, cast photos and recommendations. Free at <a className="underline" href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer">themoviedb.org</a>. Changing it changes the ids of new titles, so set it once.</>, secret: true },
  { key: 'openSubtitlesApiKey', label: 'OpenSubtitles API key', hint: 'Optional. Without it, install the OpenSubtitles v3 plugin for keyless subtitle search.', secret: true },
  { key: 'openSubtitlesUsername', label: 'OpenSubtitles username', hint: 'Needed to download subtitles.' },
  { key: 'openSubtitlesPassword', label: 'OpenSubtitles password', hint: 'Stored encrypted.', secret: true },
  { key: 'deeplApiKey', label: 'DeepL API key', hint: 'Optional: better subtitle translation.', secret: true },
  {
    key: 'anilistClientId',
    label: 'AniList client ID',
    hint: (
      <>
        Optional: one-click AniList tracking for everyone. Create a client at{' '}
        <a className="underline" href="https://anilist.co/settings/developer" target="_blank" rel="noreferrer">
          anilist.co/settings/developer
        </a>{' '}
        with redirect URL <code>https://anilist.co/api/v2/oauth/pin</code>.
      </>
    ),
  },
  {
    key: 'malClientId',
    label: 'MyAnimeList client ID',
    hint: (
      <>
        Optional: lets people connect MyAnimeList. Create an app (type “web”) at{' '}
        <a className="underline" href="https://myanimelist.net/apiconfig" target="_blank" rel="noreferrer">
          myanimelist.net/apiconfig
        </a>{' '}
        with redirect URL <code className="break-all">{`${window.location.origin}/api/trackers/mal/callback`}</code>.
      </>
    ),
  },
  { key: 'malClientSecret', label: 'MyAnimeList client secret', hint: 'The secret of that MyAnimeList app.', secret: true },
];

function Integrations() {
  const act = useAct();
  const { data } = useQuery({ queryKey: ['admin-integrations'], queryFn: api.admin.integrations });
  const [draft, setDraft] = useState<Record<string, string>>({});
  if (!data) return null;
  const typed = Object.fromEntries(Object.entries(draft).filter(([, v]) => v.trim()));
  const dirty = Object.keys(typed).length > 0;
  return (
    <Card>
      <h3 className="font-display text-lg font-semibold">Integrations</h3>
      <p className="mt-1 text-sm text-muted">Keys for outside services. Anything set through environment variables is shown as managed.</p>
      <div className="mt-2 divide-y divide-line">
        {INTEGRATIONS.map((f) => {
          const st = data[f.key];
          return (
            <Row key={f.key} label={f.label} hint={f.hint}>
              {st?.fromEnv ? (
                <Badge tone="ok">Set by environment</Badge>
              ) : (
                <div className="flex items-center gap-2">
                  <Input
                    type={f.secret ? 'password' : 'text'}
                    autoComplete="off"
                    placeholder={st?.set ? '•••••••• (saved)' : 'Not set'}
                    value={draft[f.key] ?? ''}
                    onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                    className="w-64"
                  />
                  {st?.set && (
                    <button
                      onClick={() =>
                        confirm(`Remove the ${f.label}? Nova goes back to working without it.`) &&
                        act(() => api.admin.saveIntegrations({ [f.key]: '' }), 'Removed', [['admin-integrations'], ['home']])
                      }
                      aria-label={`Remove the ${f.label}`}
                      title="Remove (back to the default)"
                      className="grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-white/8 hover:text-bad"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </div>
              )}
            </Row>
          );
        })}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        {dirty && (
          <Button variant="ghost" onClick={() => setDraft({})}>
            Discard
          </Button>
        )}
        <Button
          variant="primary"
          disabled={!dirty}
          onClick={() =>
            act(
              async () => {
                await api.admin.saveIntegrations(typed);
                setDraft({});
              },
              'Saved',
              [['admin-integrations'], ['home']],
            )
          }
        >
          Save keys
        </Button>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- people
const ENTITLEMENTS: { key: keyof AccountSettings; label: string }[] = [
  { key: 'multiProfile', label: 'Multiple profiles' },
  { key: 'downloadsEnabled', label: 'Server downloads' },
  { key: 'autoApproveDownloads', label: 'Skip download approval' },
  { key: 'transcodingEnabled', label: 'Transcoding' },
  { key: 'liveTvEnabled', label: 'Live TV' },
  { key: 'musicBooksEnabled', label: 'Music & free books' },
  { key: 'assistantEnabled', label: 'Assistant' },
];

function People() {
  const { data: session } = useSession();
  const { data: appConfig } = useAppConfig();
  const { data } = useQuery({ queryKey: ['admin-overview'], queryFn: api.admin.overview });
  const invites = useQuery({ queryKey: ['invites'], queryFn: api.admin.invites });
  const act = useAct();
  const [note, setNote] = useState('');
  const [reset, setReset] = useState<{ id: string; password: string } | null>(null);
  const link = (code: string) => `${location.origin}/register?code=${encodeURIComponent(code)}`;
  return (
    <div className="space-y-6">
      <Card>
        <h3 className="font-display text-lg font-semibold">Invite someone</h3>
        <p className="mt-1 text-sm text-muted">Each code works once. Share the link — the code is filled in for them.</p>
        <div className="mt-4 flex gap-2">
          <Input placeholder="Who is it for? (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button
            variant="primary"
            icon={<Plus className="size-4" />}
            onClick={() =>
              act(async () => {
                const inv = await api.admin.createInvite(note.trim() || undefined);
                await navigator.clipboard?.writeText(link(inv.code));
                setNote('');
              }, 'Invite link copied', [['invites']])
            }
          >
            Create
          </Button>
        </div>
        <div className="mt-4 divide-y divide-line">
          {invites.data
            ?.filter((i) => i.status === 'available')
            .map((i) => (
              <Row key={i.id} label={<span className="font-mono tracking-widest">{i.code}</span>} hint={[i.note, `created ${relTime(i.createdAt)}`].filter(Boolean).join(' · ')}>
                <div className="flex gap-1">
                  <Button size="sm" icon={<Copy className="size-3.5" />} onClick={() => navigator.clipboard?.writeText(link(i.code)).then(() => toast('Copied', 'ok'))}>
                    Link
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => act(() => api.admin.revokeInvite(i.id), 'Revoked', [['invites']])}>
                    Revoke
                  </Button>
                </div>
              </Row>
            ))}
        </div>
      </Card>
      {data?.accounts.map((a) => (
        <Card key={a.id}>
          <div className="flex flex-wrap items-center gap-3">
            <div className="mr-auto">
              <div className="flex items-center gap-2 font-display text-lg font-semibold">
                {a.username} {a.isAdmin && <Badge tone="accent">Admin</Badge>}
              </div>
              <div className="text-xs text-faint">
                {a.usage.profiles} profiles · {Math.round(a.usage.watchSeconds / 3600)}h watched · {a.usage.lastActivity ? `active ${relTime(a.usage.lastActivity)}` : 'never active'}
              </div>
            </div>
            <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => act(() => api.admin.flushAccount(a.id), 'Cache cleared', [['admin-overview']])}>
              Clear cache ({fmtBytes(a.usage.cacheBytes)})
            </Button>
            {a.id !== session?.account.id && appConfig?.mode === 'server' && (
              <Button size="sm" icon={<KeyRound className="size-3.5" />} onClick={() => setReset(reset?.id === a.id ? null : { id: a.id, password: '' })}>
                New password
              </Button>
            )}
            {a.id !== session?.account.id && (
              <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => confirm(`Delete ${a.username} and everything they own?`) && act(() => api.admin.deleteAccount(a.id), 'Account deleted', [['admin-overview']])}>
                Delete
              </Button>
            )}
          </div>
          {reset?.id === a.id && (
            <form
              className="mt-4 flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                act(async () => {
                  await api.admin.setPassword(a.id, reset.password);
                  setReset(null);
                }, `New password set: ${a.username} is signed out everywhere`);
              }}
            >
              <Input type="password" autoComplete="new-password" autoFocus placeholder={`New password for ${a.username}`} aria-label="New password" value={reset.password} onChange={(e) => setReset({ id: a.id, password: e.target.value })} className="max-w-xs" />
              <Button type="submit" variant="white" size="sm" disabled={reset.password.length < 8}>
                Set
              </Button>
            </form>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {ENTITLEMENTS.map((e) => {
              const on = Boolean(a.settings[e.key]);
              return (
                <Chip key={e.key} active={on} onClick={() => act(() => api.admin.updateAccount(a.id, { [e.key]: !on }), undefined, [['admin-overview']])}>
                  {on && <Check className="size-3.5" />} {e.label}
                </Chip>
              );
            })}
          </div>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="text-sm">
              <span className="text-muted">Streaming cache</span>
              <Select value={a.settings.cacheMb} onChange={(e) => act(() => api.admin.updateAccount(a.id, { cacheMb: Number(e.target.value) }), undefined, [['admin-overview']])} className="mt-1">
                {[...new Set([0, 2048, 4096, 8192, 16384, 32768, 65536, a.settings.cacheMb])].sort((x, y) => x - y).map((v) => (
                  <option key={v} value={v}>
                    {v === 0 ? 'Server default' : fmtBytes(v * 1024 * 1024)}
                  </option>
                ))}
              </Select>
            </label>
            <label className="text-sm">
              <span className="text-muted">Profile limit</span>
              <Select value={a.settings.maxProfiles} onChange={(e) => act(() => api.admin.updateAccount(a.id, { maxProfiles: Number(e.target.value) }), undefined, [['admin-overview']])} className="mt-1">
                {[1, 2, 3, 4, 5, 6, 8, 10].map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </Select>
            </label>
          </div>
        </Card>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- plugins
function Permissions({ p }: { p: PermissionSummary }) {
  const rows: [ReactNode, string, string[]][] = [
    [<Globe key="g" className="size-4" />, 'Network', p.network],
    [<HardDrive key="h" className="size-4" />, 'Files', p.fs.map((f) => `${f.path} (${f.access})`)],
    [<Database key="d" className="size-4" />, 'Storage', p.storage ? ['Own key-value store'] : []],
    [<Shield key="s" className="size-4" />, 'Server API', p.api],
  ];
  const any = rows.some((r) => r[2].length);
  if (!any) return <p className="text-sm text-ok">Asks for no special access.</p>;
  return (
    <div className="space-y-2">
      {rows
        .filter((r) => r[2].length)
        .map(([icon, label, items]) => (
          <div key={label} className="flex gap-3 rounded-xl bg-white/4 p-3">
            <span className="mt-0.5 text-accent">{icon}</span>
            <div className="min-w-0">
              <div className="text-sm font-semibold">{label}</div>
              <div className="mt-1 flex flex-wrap gap-1">
                {items.map((i) => (
                  <code key={i} className="rounded-md bg-white/8 px-1.5 py-0.5 text-xs">
                    {i}
                  </code>
                ))}
              </div>
            </div>
          </div>
        ))}
    </div>
  );
}

function ConfigForm({ fields, values, onChange }: { fields: (ConfigField & { managed?: boolean })[]; values: Record<string, unknown>; onChange: (k: string, v: unknown) => void }) {
  const isSet = (f: ConfigField) => values[f.key] != null && values[f.key] !== '' && values[f.key] !== f.default;
  return (
    <div className="space-y-3">
      {fields.map((f) => (
        <label key={f.key} className="block">
          <span className="flex items-center text-sm font-medium">
            {f.title}
            {f.required && <span className="text-bad"> *</span>}
            {f.managed && <Badge className="ml-2">Set by server env</Badge>}
            {!f.managed && f.type !== 'checkbox' && isSet(f) && (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  onChange(f.key, null);
                }}
                className="ml-auto flex items-center gap-1 text-xs font-normal text-faint hover:text-fg"
                title={f.default != null && f.default !== '' ? `Back to ${String(f.default)}` : 'Clear'}
              >
                <RotateCcw className="size-3" /> {f.default != null && f.default !== '' ? 'Default' : 'Clear'}
              </button>
            )}
          </span>
          {f.description && <span className="block text-xs text-faint">{f.description}</span>}
          <div className="mt-1.5">
            {f.type === 'checkbox' ? (
              <Switch checked={Boolean(values[f.key] ?? f.default)} onChange={(v) => onChange(f.key, v)} disabled={f.managed} />
            ) : f.type === 'select' ? (
              <Select value={String(values[f.key] ?? f.default ?? '')} onChange={(e) => onChange(f.key, e.target.value)} disabled={f.managed}>
                {f.options?.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </Select>
            ) : f.type === 'textarea' ? (
              <TextArea value={String(values[f.key] ?? '')} onChange={(e) => onChange(f.key, e.target.value)} disabled={f.managed} />
            ) : (
              <Input
                type={f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : 'text'}
                value={String(values[f.key] ?? '')}
                placeholder={f.default != null ? String(f.default) : undefined}
                onChange={(e) => onChange(f.key, f.type === 'number' ? Number(e.target.value) : e.target.value)}
                disabled={f.managed}
              />
            )}
          </div>
        </label>
      ))}
    </div>
  );
}

function InstallDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const act = useAct();
  const preview = useQuery({ queryKey: ['plugin-preview', url], queryFn: () => api.admin.preview(url), retry: false });
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const p: InstallPreview | undefined = preview.data;
  const fields = [...(p?.manifest.nova?.config ?? []), ...(p?.manifest.config ?? [])];
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title="Install plugin"
      wide
      footer={
        p && (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={p.installed}
              onClick={async () => {
                setBusy(true);
                await act(() => api.admin.install(url, config), `${p.manifest.name} installed`, [['admin-plugins'], ['contributions']]);
                setBusy(false);
                onClose();
              }}
            >
              {p.installed ? 'Already installed' : 'Allow & install'}
            </Button>
          </>
        )
      }
    >
      {preview.isLoading && <Spinner />}
      {preview.error && <p className="text-sm text-bad">{errorText(preview.error)}</p>}
      {p && (
        <div className="space-y-5">
          <div className="flex items-center gap-4">
            {p.manifest.logo ? <img src={p.manifest.logo} alt="" className="size-14 rounded-2xl bg-white/5 object-contain" /> : <div className="bg-gradient-accent grid size-14 place-items-center rounded-2xl text-on-accent"><Plug /></div>}
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-display text-xl font-semibold">
                {p.manifest.name} <Badge>{p.kind === 'stremio' ? 'Stremio add-on' : 'Nova plugin'}</Badge>
              </div>
              <div className="text-sm text-muted">v{p.manifest.version} · {p.manifest.types.join(', ')}</div>
            </div>
          </div>
          {p.manifest.description && <p className="line-clamp-4 text-sm text-muted">{p.manifest.description}</p>}
          <div>
            <div className="mb-2 text-sm font-semibold">It will be able to</div>
            {p.kind === 'stremio' ? (
              <p className="text-sm text-muted">
                Stremio add-ons run on their own server. Nova only calls <code>{new URL(p.sourceUrl).host}</code> and never runs their code here.
              </p>
            ) : (
              <Permissions p={p.permissions} />
            )}
            {p.kind === 'local' && !p.sandbox && <p className="mt-2 text-sm text-warn">This server can't enforce the sandbox — only install plugins you trust.</p>}
          </div>
          {fields.length > 0 && (
            <div>
              <div className="mb-2 text-sm font-semibold">Settings</div>
              <ConfigForm fields={fields} values={config} onChange={(k, v) => setConfig((c) => ({ ...c, [k]: v }))} />
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function PluginCard({ p }: { p: PluginInfo }) {
  const act = useAct();
  const [open, setOpen] = useState<'config' | 'logs' | null>(null);
  const [config, setConfig] = useState<Record<string, unknown>>(() => Object.fromEntries(p.config.map((c) => [c.key, c.value])));
  const logs = useQuery({ queryKey: ['plugin-logs', p.id], queryFn: () => api.admin.logs(p.id), enabled: open === 'logs', refetchInterval: open === 'logs' ? 3000 : false });
  const keys = [['admin-plugins'], ['contributions']];
  const running = p.runtime.status === 'running' || p.runtime.status === 'remote';
  return (
    <Card className="p-5!">
      <div className="flex items-start gap-4">
        {p.logo ? <img src={p.logo} alt="" className="size-12 shrink-0 rounded-xl bg-white/5 object-contain" /> : <div className="grid size-12 shrink-0 place-items-center rounded-xl bg-white/8 text-accent"><Plug className="size-5" /></div>}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-display text-lg font-semibold">{p.name}</span>
            <span className="text-xs text-faint">v{p.version}</span>
            <Badge>{p.kind === 'stremio' ? 'Stremio' : 'Nova'}</Badge>
            {p.status === 'pending' && <Badge tone="warn">Needs approval</Badge>}
            {p.enabled && p.status === 'approved' && <Badge tone={running ? 'ok' : 'bad'}>{running ? (p.runtime.status === 'remote' ? 'Remote' : 'Running') : p.runtime.status}</Badge>}
          </div>
          <div className="mt-0.5 text-sm text-muted">{p.description}</div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {p.resources.map((r) => (
              <span key={r} className="rounded-md bg-white/6 px-1.5 py-0.5 text-[11px] text-faint">
                {r}
              </span>
            ))}
          </div>
          {p.runtime.lastError && <p className="mt-2 rounded-lg bg-bad/10 px-2.5 py-1.5 text-xs text-bad">{p.runtime.lastError}</p>}
        </div>
        <Switch checked={p.enabled} onChange={(v) => act(() => api.admin.updatePlugin(p.id, { enabled: v }), undefined, keys)} />
      </div>

      {(p.status === 'pending' || p.pendingUpdate) && (
        <div className="mt-4 rounded-2xl border border-warn/30 bg-warn/5 p-4">
          <div className="mb-2 text-sm font-semibold">{p.pendingUpdate ? `Update to v${p.pendingUpdate.version} asks for:` : 'Asks for:'}</div>
          <Permissions p={p.pendingUpdate?.permissions ?? p.requested} />
          <Button className="mt-3" variant="primary" size="sm" onClick={() => act(() => api.admin.approve(p.id), 'Approved', keys)}>
            Approve
          </Button>
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {p.config.length > 0 && (
          <Button size="sm" onClick={() => setOpen(open === 'config' ? null : 'config')}>
            Settings
          </Button>
        )}
        <Button size="sm" icon={<FlaskConical className="size-3.5" />} onClick={() => act(async () => {
          const r = await api.admin.test(p.id);
          toast(`${r.ok ? '✓' : '✗'} ${r.message} (${r.ms} ms)`, r.ok ? 'ok' : 'bad');
        })}>
          Test
        </Button>
        {p.kind === 'local' && (
          <Button size="sm" icon={<ScrollText className="size-3.5" />} onClick={() => setOpen(open === 'logs' ? null : 'logs')}>
            Logs
          </Button>
        )}
        <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => act(async () => {
          const r = await api.admin.checkUpdate(p.id);
          toast(r.result === 'none' ? 'Up to date' : r.result === 'updated' ? `Updated to v${r.plugin.version}` : 'Update needs your approval', 'ok');
        }, undefined, keys)}>
          Check for update
        </Button>
        <label className="ml-auto flex items-center gap-2 text-xs text-muted">
          Priority
          <input
            type="number"
            defaultValue={p.priority}
            onBlur={(e) => Number(e.target.value) !== p.priority && act(() => api.admin.updatePlugin(p.id, { priority: Number(e.target.value) }), undefined, keys)}
            className="h-8 w-16 rounded-lg border border-line bg-white/5 px-2 text-sm"
          />
        </label>
        <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => confirm(`Uninstall ${p.name}?`) && act(() => api.admin.uninstall(p.id), 'Uninstalled', keys)}>
          Remove
        </Button>
      </div>

      <AnimatePresence>
        {open === 'config' && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="mt-4 border-t border-line pt-4">
              <ConfigForm fields={p.config} values={config} onChange={(k, v) => setConfig((c) => ({ ...c, [k]: v }))} />
              <Button className="mt-4" variant="primary" size="sm" onClick={() => act(() => api.admin.updatePlugin(p.id, { config }), 'Saved', keys)}>
                Save settings
              </Button>
            </div>
          </motion.div>
        )}
        {open === 'logs' && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <pre className="mt-4 max-h-72 overflow-auto rounded-xl bg-black/40 p-3 font-mono text-[11px] leading-relaxed">
              {logs.data?.length
                ? logs.data.map((l) => `${l.timestamp.slice(11, 19)} ${l.level.toUpperCase().padEnd(5)} ${l.msg}`).join('\n')
                : 'No log lines yet.'}
            </pre>
          </motion.div>
        )}
      </AnimatePresence>
    </Card>
  );
}

function Plugins() {
  const installed = useQuery({ queryKey: ['admin-plugins'], queryFn: api.admin.plugins });
  const registry = useQuery({ queryKey: ['plugin-registry'], queryFn: api.admin.registry, staleTime: 10 * 60_000, retry: false });
  const [url, setUrl] = useState('');
  const [installing, setInstalling] = useState<string | null>(null);
  const [tab, setTab] = useState<'installed' | 'discover'>('installed');
  const list = installed.data?.plugins ?? [];
  return (
    <div className="space-y-6">
      <Card>
        <h3 className="font-display text-lg font-semibold">Add a plugin</h3>
        <p className="mt-1 text-sm text-muted">Paste a Nova plugin or Stremio add-on manifest URL (it ends in <code>manifest.json</code>). Configured Stremio add-ons like Torrentio work as-is.</p>
        <form
          className="mt-4 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) setInstalling(url.trim().replace(/^stremio:\/\//, 'https://'));
          }}
        >
          <Input placeholder="https://…/manifest.json" value={url} onChange={(e) => setUrl(e.target.value)} />
          <Button type="submit" variant="primary" disabled={!url.trim()}>
            Review
          </Button>
        </form>
      </Card>
      <Segmented value={tab} onChange={setTab} options={[{ value: 'installed', label: `Installed ${list.length}` }, { value: 'discover', label: 'Discover' }]} />
      {tab === 'installed' && (
        <div className="space-y-4">
          {installed.isLoading && <Spinner />}
          {!installed.isLoading && !list.length && <Empty icon={<Plug />} title="No plugins yet">Sources, catalogues, subtitles and live TV all come from plugins. Start in Discover.</Empty>}
          {list.map((p) => (
            <PluginCard key={p.id} p={p} />
          ))}
        </div>
      )}
      {tab === 'discover' && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {registry.isLoading && <Spinner />}
          {registry.error && <p className="text-sm text-bad">{errorText(registry.error)}</p>}
          {registry.data?.map((r) => (
            <Card key={`${r.registry}:${r.id}`} className="flex flex-col p-5!">
              <div className="flex items-start gap-3">
                {r.logo ? <img src={r.logo} alt="" className="size-11 rounded-xl bg-white/5 object-contain" /> : <div className="grid size-11 place-items-center rounded-xl bg-white/8 text-accent"><Plug className="size-5" /></div>}
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{r.name}</div>
                  <div className="mt-0.5 flex flex-wrap gap-1">
                    <Badge>{r.kind === 'stremio' ? 'Stremio' : 'Nova'}</Badge>
                    {r.tags?.slice(0, 3).map((t) => (
                      <Badge key={t}>{t}</Badge>
                    ))}
                  </div>
                </div>
              </div>
              <p className="mt-3 flex-1 text-sm text-muted">{r.description}</p>
              <div className="mt-4 flex gap-2">
                {r.configure && (
                  <a href={r.configure} target="_blank" rel="noopener noreferrer">
                    <Button size="sm">Configure first</Button>
                  </a>
                )}
                <Button size="sm" variant={r.installed ? 'ghost' : 'white'} disabled={r.installed} onClick={() => setInstalling(r.manifest)}>
                  {r.installed ? 'Installed' : 'Install'}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {installing && <InstallDialog url={installing} onClose={() => setInstalling(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- library
function ReviewItem({ item, pick, onPick }: { item: LibraryItem; pick: string | undefined; onPick: (mediaId: string) => void }) {
  const act = useAct();
  const [q, setQ] = useState('');
  const search = useQuery({ queryKey: ['candidates', item.kind, q], queryFn: () => api.server.candidates(item.kind, q, item.year), enabled: q.length >= 2 });
  const options = q.length >= 2 ? (search.data ?? []) : item.candidates;
  return (
    <Card className="p-4!">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{item.folder ?? item.title}</div>
          <div className="text-xs text-faint">
            {item.kind} · {item.fileCount} files · {fmtBytes(item.sizeBytes)}
            {item.matchConfidence != null && ` · best guess ${item.matchConfidence}%`}
          </div>
        </div>
        <label className="glass flex h-9 items-center gap-2 rounded-full px-3">
          <Search className="size-4 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search instead" className="w-32 bg-transparent text-sm focus:outline-none" />
        </label>
      </div>
      <div className="scrollbar-none mt-3 flex gap-3 overflow-x-auto">
        {options.map((c) => (
          <button key={c.mediaId} onClick={() => onPick(c.mediaId)} className={cls('w-28 shrink-0 rounded-xl p-1.5 text-left ring-2 transition', pick === c.mediaId ? 'bg-white/10 ring-accent' : 'ring-transparent hover:bg-white/5')}>
            {c.poster ? <img src={c.poster} alt="" className="aspect-[2/3] w-full rounded-lg object-cover" /> : <div className="aspect-[2/3] rounded-lg bg-white/5" />}
            <div className="mt-1.5 truncate text-xs font-semibold">{c.title}</div>
            <div className="text-[11px] text-faint">
              {c.year ?? '—'} · {c.confidence}%
            </div>
          </button>
        ))}
        {!options.length && <p className="py-6 text-sm text-muted">No candidates — search for the right title.</p>}
      </div>
      {pick && (
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="white" onClick={() => act(() => api.server.match(item.id, pick, false), 'Matched', [['review'], ['admin-overview']])}>
            Match this item
          </Button>
          {(item.kind === 'tv' || item.kind === 'anime') && (
            <Button size="sm" onClick={() => act(() => api.server.match(item.id, pick, true), 'Matched the whole season', [['review'], ['admin-overview']])}>
              Match the whole season
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function ReadingFolders() {
  const act = useAct();
  const qc = useQueryClient();
  const { data: cfg } = useAppConfig();
  const sources = useQuery({ queryKey: ['library-sources'], queryFn: api.server.sources });
  const [path, setPath] = useState('');
  const [kind, setKind] = useState<LibrarySource['kind']>('book');
  const [busy, setBusy] = useState(false);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.server.addSource({ path: path.trim(), kind });
      toast(`Added ${r.source.name} · ${r.result.added} file${r.result.added === 1 ? '' : 's'} found`, 'ok');
      setPath('');
      for (const k of [['library-sources'], ['server-items'], ['server-status']]) qc.invalidateQueries({ queryKey: k });
    } catch (err) {
      toast(errorText(err), 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <h3 className="font-display text-lg font-semibold">Reading folders</h3>
      <p className="mt-1 text-sm text-muted">
        Folders of e-books (EPUB, PDF), comics (CBZ) and manga on {cfg?.mode === 'desktop' ? 'this computer' : 'the server'}. Nova reads them where they are and never changes
        or deletes anything in them. Comics and manga are grouped by their top folder (one series per folder).
      </p>
      <div className="mt-3 divide-y divide-line">
        {sources.data?.map((s) => (
          <Row
            key={s.id}
            label={
              <span className="flex items-center gap-2">
                {s.name} <Badge>{s.kind === 'book' ? 'Books' : s.kind === 'comic' ? 'Comics' : 'Manga'}</Badge> {!s.available && <Badge tone="bad">Offline</Badge>}
              </span>
            }
            hint={`${s.path} · ${s.fileCount} file${s.fileCount === 1 ? '' : 's'}`}
          >
            <button
              onClick={() => act(() => api.server.removeSource(s.id), 'Folder removed (its files are untouched)', [['library-sources'], ['server-items']])}
              aria-label={`Remove ${s.name}`}
              className="rounded-lg p-2 text-muted hover:text-bad"
            >
              <Trash2 className="size-4" />
            </button>
          </Row>
        ))}
      </div>
      <form onSubmit={add} className="mt-4 flex flex-wrap items-center gap-2">
        <Input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder={cfg?.mode === 'desktop' ? 'C:\\Users\\you\\Documents\\Comics' : '/media/books'}
          aria-label="Folder path"
          className="min-w-56 flex-1"
        />
        <Segmented
          size="sm"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'book', label: 'Books' },
            { value: 'comic', label: 'Comics' },
            { value: 'manga', label: 'Manga' },
          ]}
        />
        <Button type="submit" variant="white" loading={busy} disabled={!path.trim()} icon={<FolderPlus className="size-4" />}>
          Add folder
        </Button>
      </form>
    </Card>
  );
}

function LibraryAdmin() {
  const act = useAct();
  const status = useQuery({ queryKey: ['server-status'], queryFn: api.server.status });
  const sources = useQuery({ queryKey: ['library-sources'], queryFn: api.server.sources });
  const review = useQuery({ queryKey: ['review'], queryFn: api.server.review });
  const profiles = useQuery({ queryKey: ['quality-profiles'], queryFn: api.server.qualityProfiles });
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [scanning, setScanning] = useState(false);
  const accepted = useMemo(() => Object.entries(picks).map(([itemId, mediaId]) => ({ itemId, mediaId })), [picks]);
  return (
    <div className="space-y-6">
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <div className="mr-auto">
            <h3 className="font-display text-lg font-semibold">Server library</h3>
            <p className="text-sm text-muted">
              {status.data?.enabled
                ? `Scanned ${status.data.lastScan ? relTime(status.data.lastScan.at) : 'never'} · ${fmtBytes(status.data.storage.freeBytes)} free`
                : 'No library folder for downloads is configured on the server (LIBRARY_DIR). Reading folders below still work.'}
            </p>
          </div>
          <Button
            variant="primary"
            loading={scanning}
            disabled={!status.data?.enabled && !sources.data?.length}
            icon={<RefreshCw className="size-4" />}
            onClick={async () => {
              setScanning(true);
              await act(async () => {
                const r = await api.server.scan();
                toast(`Scan done — ${r.added} added, ${r.removed} removed${r.review ? `, ${r.review} to review` : ''}`, 'ok');
              }, undefined, [['review'], ['server-status']]);
              setScanning(false);
            }}
          >
            Scan now
          </Button>
        </div>
      </Card>

      <ReadingFolders />

      <div>
        <div className="mb-3 flex items-center gap-3">
          <h3 className="mr-auto font-display text-xl font-semibold">Review matches {review.data?.length ? <span className="text-faint">· {review.data.length}</span> : null}</h3>
          {accepted.length > 1 && (
            <Button variant="white" onClick={() => act(() => api.server.bulkMatch(accepted).then(() => setPicks({})), `Matched ${accepted.length} items`, [['review'], ['admin-overview']])}>
              Apply {accepted.length} picks
            </Button>
          )}
        </div>
        {!review.data?.length && <p className="text-sm text-muted">Everything is matched. Uncertain matches land here after a scan.</p>}
        <div className="space-y-3">
          {review.data?.map((i) => (
            <ReviewItem key={i.id} item={i} pick={picks[i.id]} onPick={(m) => setPicks((p) => ({ ...p, [i.id]: m }))} />
          ))}
        </div>
      </div>

      <Card>
        <h3 className="font-display text-lg font-semibold">Quality profiles</h3>
        <p className="mt-1 text-sm text-muted">Used by auto-download rules. The default applies when a rule doesn't pick one.</p>
        <div className="mt-3 divide-y divide-line">
          {profiles.data?.map((q) => (
            <Row
              key={q.id}
              label={<span className="flex items-center gap-2">{q.name} {q.isDefault && <Badge tone="accent">Default</Badge>}</span>}
              hint={`${q.torrent.qualities.map((x) => (x === '2160p' ? '4K' : x)).join(', ')} · ≤ ${q.torrent.maxSizeGb} GB · ${q.torrent.codecs.join('/')}${q.torrent.allowHdr ? ' · HDR' : ''}`}
            >
              <div className="flex gap-1">
                {!q.isDefault && (
                  <Button size="sm" onClick={() => act(() => api.server.saveQualityProfile({ id: q.id, name: q.name, isDefault: true }), 'Default changed', [['quality-profiles']])}>
                    Make default
                  </Button>
                )}
                {!q.isDefault && (
                  <button onClick={() => act(() => api.server.deleteQualityProfile(q.id), 'Removed', [['quality-profiles']])} aria-label="Delete profile" className="rounded-lg p-2 text-muted hover:text-bad">
                    <Trash2 className="size-4" />
                  </button>
                )}
              </div>
            </Row>
          ))}
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- downloads
function DownloadsAdmin() {
  const act = useAct();
  const { data } = useQuery({ queryKey: ['admin-downloads'], queryFn: () => api.server.downloads(true), refetchInterval: 5000 });
  const pending = data?.filter((d) => d.status === 'pending') ?? [];
  const rest = data?.filter((d) => d.status !== 'pending') ?? [];
  const keys = [['admin-downloads'], ['admin-overview']];
  return (
    <div className="space-y-6">
      <div>
        <h3 className="mb-3 font-display text-xl font-semibold">Waiting for approval</h3>
        {!pending.length && <p className="text-sm text-muted">Nothing to approve.</p>}
        <div className="space-y-2">
          {pending.map((d) => (
            <Card key={d.id} className="flex items-center gap-4 p-3!">
              {d.poster && <img src={d.poster} alt="" className="h-14 w-10 rounded-lg object-cover" />}
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{d.title}</div>
                <div className="truncate text-xs text-faint">
                  {d.username} · {d.release.title} · {fmtBytes(d.release.sizeBytes)}
                </div>
              </div>
              <Button size="sm" variant="white" icon={<Check className="size-3.5" />} onClick={() => act(() => api.server.approve(d.id, true), 'Approved', keys)}>
                Approve
              </Button>
              <Button size="sm" variant="danger" icon={<X className="size-3.5" />} onClick={() => act(() => api.server.approve(d.id, false), 'Declined', keys)}>
                Decline
              </Button>
            </Card>
          ))}
        </div>
      </div>
      <div>
        <h3 className="mb-3 font-display text-xl font-semibold">All downloads</h3>
        <div className="divide-y divide-line rounded-3xl border border-line">
          {rest.map((d) => (
            <div key={d.id} className="flex items-center gap-3 px-4 py-3 text-sm">
              <Badge tone={d.status === 'completed' ? 'ok' : d.status === 'failed' ? 'bad' : 'default'}>{d.status}</Badge>
              <span className="min-w-0 flex-1 truncate">{d.title}</span>
              <span className="text-xs text-faint">{d.username}</span>
              <span className="w-16 text-right text-xs text-muted tabular-nums">{d.status === 'downloading' ? `${Math.round(d.progress * 100)}%` : fmtBytes(d.bytesTotal || d.release.sizeBytes)}</span>
            </div>
          ))}
          {!rest.length && <p className="p-4 text-sm text-muted">No downloads yet.</p>}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- live tv
const SOURCE_FIELDS: Record<string, { key: string; label: string; type?: string; placeholder?: string }[]> = {
  m3u: [{ key: 'url', label: 'Playlist URL', placeholder: 'https://…/playlist.m3u' }],
  xtream: [
    { key: 'server', label: 'Server', placeholder: 'http://provider:8080' },
    { key: 'username', label: 'Username' },
    { key: 'password', label: 'Password', type: 'password' },
  ],
  stalker: [
    { key: 'portal', label: 'Portal URL', placeholder: 'http://portal/stalker_portal/c/' },
    { key: 'mac', label: 'MAC address', placeholder: '00:1A:79:…' },
  ],
  hdhomerun: [{ key: 'host', label: 'Tuner address', placeholder: '192.168.1.50' }],
  plugin: [{ key: 'pluginId', label: 'Plugin id' }],
};

function Directory() {
  const act = useAct();
  const dir = useQuery({ queryKey: ['iptv-dir'], queryFn: api.live.directory, staleTime: Infinity });
  const [by, setBy] = useState<'countries' | 'categories' | 'languages'>('countries');
  const [code, setCode] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<DirectoryChannel | null>(null);
  const [filter, setFilter] = useState('');
  const list = useQuery({ queryKey: ['iptv-list', by, code], queryFn: () => api.live.directoryList(by, code), enabled: Boolean(code) });
  const options = by === 'countries' ? dir.data?.countries.map((c) => ({ value: c.code, label: `${c.flag ?? ''} ${c.name}` })) : by === 'categories' ? dir.data?.categories.map((c) => ({ value: c.id, label: c.name })) : dir.data?.languages.map((c) => ({ value: c.code, label: c.name }));
  const shown = (list.data ?? []).filter((c) => !filter || c.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Card>
      <h3 className="font-display text-lg font-semibold">Public channel directory</h3>
      <p className="mt-1 text-sm text-muted">Free-to-air streams collected by iptv-org. Preview, tick the ones you want, add them to everyone's lineup.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Segmented size="sm" value={by} onChange={(v) => { setBy(v); setCode(''); }} options={[{ value: 'countries', label: 'Country' }, { value: 'categories', label: 'Category' }, { value: 'languages', label: 'Language' }]} />
        <Select value={code} onChange={(e) => setCode(e.target.value)} className="h-9 w-56">
          <option value="">Choose…</option>
          {options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
        {list.data && <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" className="h-9 w-40" />}
      </div>
      {list.isLoading && code && <Spinner className="mt-4" />}
      {preview && (
        <div className="mt-4 aspect-video overflow-hidden rounded-2xl bg-black">
          <LiveVideo play={{ ...preview.preview, name: preview.name, logo: preview.logo }} onError={(m) => toast(m, 'bad')} />
        </div>
      )}
      {list.data && (
        <>
          <div className="mt-4 max-h-[420px] divide-y divide-line overflow-y-auto rounded-2xl border border-line">
            {shown.map((c) => (
              <label key={c.url} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-white/4">
                <input
                  type="checkbox"
                  checked={picked.has(c.url)}
                  onChange={(e) => {
                    const n = new Set(picked);
                    if (e.target.checked) n.add(c.url);
                    else n.delete(c.url);
                    setPicked(n);
                  }}
                  className="size-4 accent-[var(--a1)]"
                />
                {c.logo ? <img src={c.logo} alt="" loading="lazy" className="h-6 w-9 object-contain" /> : <Radio className="size-4 text-faint" />}
                <span className="min-w-0 flex-1 truncate text-sm">{c.name}</span>
                <span className="text-xs text-faint">{c.group}</span>
                <button onClick={(e) => { e.preventDefault(); setPreview(c); }} className="rounded-lg px-2 py-1 text-xs text-muted hover:bg-white/8 hover:text-fg">
                  Preview
                </button>
              </label>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Button size="sm" onClick={() => setPicked(new Set(shown.map((c) => c.url)))}>
              Select all {shown.length}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!picked.size}
              onClick={() =>
                act(async () => {
                  const n = await api.live.directoryAdd((list.data ?? []).filter((c) => picked.has(c.url)).map(({ name, url, tvgId, logo, group, country }) => ({ name, url, tvgId, logo, group, country })));
                  toast(`Added ${n} channels`, 'ok');
                  setPicked(new Set());
                }, undefined, [['live-sources'], ['live-channels']])
              }
            >
              Add {picked.size || ''} to lineup
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

function LiveAdmin() {
  const act = useAct();
  const sources = useQuery({ queryKey: ['live-sources'], queryFn: api.live.sources });
  const [kind, setKind] = useState('m3u');
  const [name, setName] = useState('');
  const [epg, setEpg] = useState('');
  const [cfg, setCfg] = useState<Record<string, string>>({});
  const keys = [['live-sources'], ['live-channels'], ['admin-overview']];
  return (
    <div className="space-y-6">
      <Card>
        <h3 className="font-display text-lg font-semibold">Add a TV source</h3>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select value={kind} onChange={(e) => { setKind(e.target.value); setCfg({}); }}>
            <option value="m3u">M3U playlist</option>
            <option value="xtream">Xtream Codes</option>
            <option value="stalker">Stalker / Ministra portal</option>
            <option value="hdhomerun">HDHomeRun tuner</option>
            {(sources.data?.plugins.length ?? 0) > 0 && <option value="plugin">Plugin</option>}
          </Select>
          <Input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
          {kind === 'plugin' ? (
            <Select value={cfg.pluginId ?? ''} onChange={(e) => setCfg({ pluginId: e.target.value })} className="sm:col-span-2">
              <option value="">Choose a plugin…</option>
              {sources.data?.plugins.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </Select>
          ) : (
            (SOURCE_FIELDS[kind] ?? []).map((f) => (
              <Input key={f.key} type={f.type} placeholder={f.placeholder ?? f.label} value={cfg[f.key] ?? ''} onChange={(e) => setCfg({ ...cfg, [f.key]: e.target.value })} className={SOURCE_FIELDS[kind]!.length === 1 ? 'sm:col-span-2' : undefined} />
            ))
          )}
          {kind !== 'hdhomerun' && <Input className="sm:col-span-2" placeholder="Guide (XMLTV) URL — optional" value={epg} onChange={(e) => setEpg(e.target.value)} />}
          <Button
            variant="primary"
            className="sm:col-span-2"
            disabled={!name.trim()}
            onClick={() =>
              act(async () => {
                const s = await api.live.addSource({ kind, name: name.trim(), config: cfg, epgUrl: epg.trim() || null });
                const r = await api.live.refreshSource(s.id);
                toast(`${r.source.channelCount} channels, ${r.programmes} guide entries`, 'ok');
                setName('');
                setCfg({});
                setEpg('');
              }, undefined, keys)
            }
          >
            Add & load channels
          </Button>
        </div>
      </Card>
      <div className="space-y-3">
        {sources.data?.sources.map((s) => (
          <Card key={s.id} className="flex flex-wrap items-center gap-3 p-4!">
            <Radio className="size-5 text-accent" />
            <div className="min-w-0 flex-1">
              <div className="font-semibold">
                {s.name} <span className="text-xs font-normal text-faint">· {s.kind}</span>
              </div>
              <div className="text-xs text-faint">
                {s.channelCount} channels · {s.lastRefreshedAt ? `refreshed ${relTime(s.lastRefreshedAt)}` : 'never refreshed'}
                {s.epgUrl ? ' · guide' : ''}
              </div>
              {s.error && <div className="mt-1 text-xs text-bad">{s.error}</div>}
            </div>
            <Switch checked={s.enabled} onChange={(v) => act(() => api.live.updateSource(s.id, { enabled: v }), undefined, keys)} />
            <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => act(async () => {
              const r = await api.live.refreshSource(s.id);
              toast(`${r.source.channelCount} channels, ${r.programmes} guide entries`, 'ok');
            }, undefined, keys)}>
              Refresh
            </Button>
            <button onClick={() => confirm(`Remove ${s.name}?`) && act(() => api.live.deleteSource(s.id), 'Removed', keys)} aria-label="Remove" className="rounded-lg p-2 text-muted hover:text-bad">
              <Trash2 className="size-4" />
            </button>
          </Card>
        ))}
      </div>
      <Directory />
    </div>
  );
}

// ---------------------------------------------------------------- backups
function Backups() {
  const act = useAct();
  const { data } = useQuery({ queryKey: ['backups'], queryFn: api.admin.backups });
  return (
    <div className="space-y-6">
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <div className="mr-auto">
            <h3 className="font-display text-lg font-semibold">Database backups</h3>
            <p className="text-sm text-muted">{data ? `Daily at ${String(data.hourUtc).padStart(2, '0')}:00 UTC, keeping the last ${data.keep}.` : '…'} Each user can export their own history and lists from Settings.</p>
          </div>
          <Button variant="primary" icon={<Archive className="size-4" />} onClick={() => act(() => api.admin.backupNow(), 'Backup created', [['backups']])}>
            Back up now
          </Button>
        </div>
      </Card>
      <div className="divide-y divide-line rounded-3xl border border-line">
        {data?.backups.map((b) => (
          <div key={b.name} className="flex items-center gap-3 px-4 py-3">
            <Lock className="size-4 text-faint" />
            <span className="min-w-0 flex-1 truncate font-mono text-sm">{b.name}</span>
            <span className="text-xs text-faint">{relTime(b.createdAt)}</span>
            <span className="w-20 text-right text-xs text-muted">{fmtBytes(b.size)}</span>
            <a href={api.admin.backupUrl(b.name)} download aria-label="Download backup" className="rounded-lg p-2 text-muted hover:bg-white/8 hover:text-fg">
              <Download className="size-4" />
            </a>
          </div>
        ))}
        {!data?.backups.length && <p className="p-4 text-sm text-muted">No backups yet.</p>}
      </div>
    </div>
  );
}

export default function Admin() {
  const { section = '' } = useParams();
  const { data: session } = useSession();
  const [query, setQuery] = useState('');
  if (!session?.account.isAdmin) return <Empty icon={<Shield />} title="Admins only" />;
  const q = query.trim();
  const active = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0]!;
  const render = (id: string) => (
    <>
      {id === '' && <Overview />}
      {id === 'people' && <People />}
      {id === 'plugins' && <Plugins />}
      {id === 'library' && <LibraryAdmin />}
      {id === 'downloads' && <DownloadsAdmin />}
      {id === 'live' && <LiveAdmin />}
      {id === 'backups' && <Backups />}
      {id === 'advanced' && <Advanced />}
    </>
  );
  return (
    <div className="px-5 pt-24 sm:px-10 sm:pt-28">
      <h1 className="flex items-center gap-3 font-display text-4xl font-bold sm:text-6xl">
        Server <Cpu className="size-8 text-faint sm:size-10" />
      </h1>
      <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-[220px_minmax(0,1fr)]">
        <div className="space-y-4">
          <SettingsSearch value={query} onChange={setQuery} placeholder="Search server settings" />
          <nav className={cls('scrollbar-none -mx-5 flex gap-1 overflow-x-auto px-5 lg:mx-0 lg:flex-col lg:px-0', q && 'opacity-50')}>
            {SECTIONS.map((s, i) => (
              <Fragment key={s.id}>
                {s.group !== SECTIONS[i - 1]?.group && <div className="hidden px-3 pt-3 pb-1 text-[11px] font-semibold tracking-wider text-faint uppercase first:pt-0 lg:block">{s.group}</div>}
                <NavLink to={`/admin${s.id ? `/${s.id}` : ''}`} end onClick={() => setQuery('')} className="relative flex shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium">
                  {({ isActive }) => (
                    <>
                      {isActive && !q && <motion.span layoutId="admin-nav" className="absolute inset-0 rounded-xl bg-white/10" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
                      <s.icon className={cls('relative size-4', isActive && !q ? 'text-accent' : 'text-faint')} />
                      <span className={cls('relative', isActive && !q ? 'text-fg' : 'text-muted')}>{s.label}</span>
                    </>
                  )}
                </NavLink>
              </Fragment>
            ))}
          </nav>
        </div>
        {q ? (
          <div data-searching="" className="max-w-4xl space-y-8 pb-10">
            {SECTIONS.map((s) => {
              const all = fuzzyMatch(s.label, q);
              // Lists (plugins, channels) only come along when their page is what you searched for.
              if (!all && !s.search) return null;
              return (
                <section key={s.id} data-section="" data-all={all ? '' : undefined}>
                  <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-muted">
                    <s.icon className="size-4 text-faint" /> {s.label}
                  </h2>
                  <SettingsFilter.Provider value={{ q, all, context: s.label }}>{render(s.id)}</SettingsFilter.Provider>
                </section>
              );
            })}
            <p data-search-empty="" className="text-sm text-muted">
              Nothing matches “{q}”.
            </p>
          </div>
        ) : (
          <motion.div key={active.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="max-w-4xl pb-10">
            {render(active.id)}
          </motion.div>
        )}
      </div>
    </div>
  );
}
