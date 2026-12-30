// Watch together between Nova apps that each run their own server (the Windows/macOS/Linux and Android apps).
// There is no server of ours in the middle: the apps in a session pass their messages through a handful of public
// Nostr relays. Those are plain outgoing WebSocket connections, so it works from any network, behind any router (the
// direct WebRTC links of 2.8 failed across many home and mobile networks). Every message is encrypted with a key made
// from the session code, which the relays never see; every app plays the title from its own sources.
// Everyone has the same say (play, pause, seek, the episode, subtitles, audio language); the session lives as long
// as anyone is in it, and anyone with the code can join (again) at any time.
import { schnorr } from '@noble/secp256k1';
import { api } from './api';
import type { RoomChat, RoomMember, RoomState } from './types';

const PROTOCOL = 'nova-watch-together-2';
/** Public relays that pass on short-lived events. Every app uses all of them, so any one that works is enough. */
const RELAYS = [
  'wss://relay.primal.net',
  'wss://nos.lol',
  'wss://relay.snort.social',
  'wss://nostr.mom',
  'wss://nostr.azzamo.net',
  'wss://relay.mostro.network',
  'wss://relay.nostr.net',
];
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** Leaving waits this long, so moving to the next episode (a new player) doesn't drop the connection. */
const LINGER_MS = 15_000;
/** Everyone says they're still there this often; someone not heard from for GONE_MS has left. */
const HEARTBEAT_MS = 15_000;
const GONE_MS = 50_000;
/** Relays limit event sizes: bigger profile pictures stay at home. */
const MAX_AVATAR = 24_000;

/** Codes look like `k7m2-x9qp-4hdt` (server rooms use six capitals, so the two never mix). */
export const isLinkedCode = (code: string | null | undefined): code is string => Boolean(code && /^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(code));

export function newLinkedCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const s = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** What someone typed or pasted (with or without dashes, any case, inside a sentence) as a code, if it is one. */
export function parseLinkedCode(input: string): string | null {
  const m = /([a-z0-9]{4})-?([a-z0-9]{4})-?([a-z0-9]{4})/i.exec(input.trim().replace(/\s+/g, ''));
  const code = m ? `${m[1]}-${m[2]}-${m[3]}`.toLowerCase() : null;
  return isLinkedCode(code) ? code : null;
}

/** The title being watched, as every Nova knows it (movies and series also by IMDb id: apps without a TMDB key use those). */
export type LinkedTarget = {
  mediaId: string;
  mediaType: string;
  season: number | null;
  episode: number | null;
  title: string;
  poster: string | null;
  imdbId: string | null;
};
type Playback = { playing: boolean; position: number; rate: number };
export type LinkedSettings = { subs: string | null; audio: string | null };
/** Last change wins: a higher version, or the higher writer id for changes made at the same time. */
type Stamp = { v: number; by: string };
type ChatMsg = { id: string; name: string; text: string; at: number; kind: 'chat' | 'system' };
type Presence = { name: string; avatar: string | null; buffering: boolean };

const newer = (a: Stamp, b: Stamp | null) => !b || a.v > b.v || (a.v === b.v && a.by > b.by);

export interface LinkedSnapshot {
  connected: boolean;
  members: RoomMember[];
  chat: RoomChat[];
  reactions: { id: number; emoji: string; name: string }[];
  target: LinkedTarget | null;
  settings: LinkedSettings;
}

type Listener<T> = (value: T) => void;

// ---------------------------------------------------------------- what others send, checked (anyone with the code can)

type Data = Record<string, unknown>;
const obj = (v: unknown): Data | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : null);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e6 ? v : null);
const stampOf = (d: Data): Stamp | null => (typeof d.v === 'number' && Number.isFinite(d.v) && typeof d.by === 'string' ? { v: d.v, by: d.by.slice(0, 80) } : null);
const avatarOf = (v: unknown): string | null => (typeof v === 'string' && v.length <= MAX_AVATAR && /^(https:|data:image\/)/.test(v) ? v : null);

function presenceOf(v: unknown, known?: Presence): Presence {
  const d = obj(v) ?? {};
  return {
    name: text(d.name, 60) || known?.name || 'Someone',
    // Heartbeats leave the picture out: the one from the greeting stays.
    avatar: 'avatar' in d ? avatarOf(d.avatar) : (known?.avatar ?? null),
    buffering: d.buffering === true,
  };
}

function playbackOf(v: unknown): (Playback & Stamp) | null {
  const d = obj(v);
  const stamp = d && stampOf(d);
  if (!d || !stamp || typeof d.position !== 'number' || !Number.isFinite(d.position) || d.position < 0) return null;
  const rate = typeof d.rate === 'number' && Number.isFinite(d.rate) ? Math.min(4, Math.max(0.25, d.rate)) : 1;
  return { playing: d.playing === true, position: d.position, rate, ...stamp };
}

function targetOf(v: unknown): (LinkedTarget & Stamp) | null {
  const d = obj(v);
  const stamp = d && stampOf(d);
  if (!d || !stamp || typeof d.mediaId !== 'string' || !/^[a-z]+:[\w.-]{1,120}$/.test(d.mediaId)) return null;
  return {
    mediaId: d.mediaId,
    mediaType: d.mediaId.split(':')[0]!,
    season: int(d.season),
    episode: int(d.episode),
    title: text(d.title, 300),
    poster: typeof d.poster === 'string' && /^https:\/\//.test(d.poster) ? d.poster.slice(0, 2000) : null,
    imdbId: typeof d.imdbId === 'string' && /^tt\d{1,12}$/.test(d.imdbId) ? d.imdbId : null,
    ...stamp,
  };
}

function settingsOf(v: unknown): (LinkedSettings & Stamp) | null {
  const d = obj(v);
  const stamp = d && stampOf(d);
  if (!d || !stamp) return null;
  return { subs: text(d.subs, 40) || null, audio: text(d.audio, 40) || null, ...stamp };
}

function chatOf(v: unknown): ChatMsg | null {
  const d = obj(v);
  const t = d && text(d.text, 500).trim();
  if (!d || !t || typeof d.id !== 'string' || typeof d.at !== 'number') return null;
  // Only Nova itself writes system lines.
  return { id: d.id.slice(0, 80), name: text(d.name, 60) || 'Someone', text: t, at: d.at, kind: 'chat' };
}

// ---------------------------------------------------------------- the relay link

type Envelope = { id: string; from: string; to?: string; at: number; type: string; data: unknown };

const utf8 = new TextEncoder();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(s)));
function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Where the apps in one session meet: every relay, the session's topic, and the key from its code. */
async function sessionKeys(code: string): Promise<{ key: CryptoKey; topic: string; kind: number }> {
  const material = await crypto.subtle.importKey('raw', utf8.encode(code), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: utf8.encode(PROTOCOL), iterations: 100_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  const topic = hex(await sha256(`${PROTOCOL}:topic:${code}`));
  // A short-lived (ephemeral) event kind: relays pass these on without storing them.
  return { key, topic, kind: 20000 + (parseInt(topic.slice(0, 8), 16) % 10000) };
}

/** Sends and receives a session's encrypted messages through every relay at once (each message arrives once). */
class RelayLink {
  private sockets = new Map<string, WebSocket>();
  /** Sent in the last half minute: replayed to a relay that (re)connects later, so nothing said is lost on it. */
  private recent: { event: string; at: number }[] = [];
  private seen = new Set<string>();
  private keys: Promise<{ key: CryptoKey; topic: string; kind: number }>;
  private signer = schnorr.keygen();
  private pubkey = hex(this.signer.publicKey);
  private closed = false;
  open = 0;

  constructor(
    code: string,
    private self: string,
    private onMessage: (e: Envelope) => void,
    private onStatus: () => void,
  ) {
    this.keys = sessionKeys(code);
    void this.keys.then(() => RELAYS.forEach((url) => this.connect(url, 0)));
  }

  private remember(id: string): void {
    this.seen.add(id);
    if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value!);
  }

  private connect(url: string, attempt: number): void {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      return;
    }
    this.sockets.set(url, ws);
    let live = false;
    ws.onopen = () => {
      void this.keys.then(({ topic, kind }) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify(['REQ', 'nova', { kinds: [kind], '#x': [topic], since: Math.floor(Date.now() / 1000) - 30 }]));
        const now = Date.now();
        this.recent = this.recent.filter((r) => now - r.at < 30_000);
        for (const r of this.recent) ws.send(r.event);
        live = true;
        attempt = 0;
        this.open++;
        this.onStatus();
      });
    };
    ws.onmessage = (m) => void this.receive(String(m.data));
    ws.onclose = () => {
      if (live) {
        this.open--;
        this.onStatus();
      }
      if (this.sockets.get(url) === ws) this.sockets.delete(url);
      if (!this.closed) window.setTimeout(() => this.connect(url, attempt + 1), Math.min(60_000, 2000 * 2 ** attempt));
    };
  }

  private async receive(raw: string): Promise<void> {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(msg) || msg[0] !== 'EVENT') return;
    const ev = obj(msg[2]);
    if (!ev || typeof ev.id !== 'string' || typeof ev.content !== 'string' || ev.content.length > 200_000 || this.seen.has(ev.id)) return;
    this.remember(ev.id);
    if (ev.pubkey === this.pubkey) return;
    try {
      const { key } = await this.keys;
      const bytes = Uint8Array.from(atob(ev.content), (c) => c.charCodeAt(0));
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
      const env = obj(JSON.parse(new TextDecoder().decode(plain))) as Envelope | null;
      if (!env || typeof env.id !== 'string' || typeof env.from !== 'string' || typeof env.type !== 'string' || typeof env.at !== 'number') return;
      if (env.from === this.self || (env.to && env.to !== this.self) || this.seen.has(env.id)) return;
      // A relay replaying something old.
      if (Math.abs(Date.now() - env.at) > 10 * 60_000) return;
      this.remember(env.id);
      this.onMessage(env);
    } catch {
      /* not this session's (same event kind, other key), or tampered with */
    }
  }

  async send(type: string, data: unknown, to?: string, at = Date.now()): Promise<void> {
    if (this.closed) return;
    const { key, topic, kind } = await this.keys;
    const env: Envelope = { id: crypto.randomUUID(), from: this.self, ...(to ? { to } : {}), at, type, data };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8.encode(JSON.stringify(env))));
    const content = new Uint8Array(iv.length + sealed.length);
    content.set(iv);
    content.set(sealed, iv.length);
    const body = { pubkey: this.pubkey, created_at: Math.floor(Date.now() / 1000), kind, tags: [['x', topic]], content: b64(content) };
    const id = await sha256(JSON.stringify([0, body.pubkey, body.created_at, body.kind, body.tags, body.content]));
    const event = JSON.stringify(['EVENT', { ...body, id: hex(id), sig: hex(await schnorr.signAsync(id, this.signer.secretKey)) }]);
    this.remember(hex(id));
    this.recent.push({ event, at: Date.now() });
    if (this.recent.length > 40) this.recent.shift();
    for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) ws.send(event);
  }

  close(): void {
    this.closed = true;
    for (const ws of this.sockets.values()) ws.close();
    this.sockets.clear();
  }
}

class LinkedSession {
  readonly code: string;
  private link: RelayLink;
  private self = crypto.randomUUID();
  private me: Presence = { name: 'Someone', avatar: null, buffering: false };
  private target: (LinkedTarget & Stamp) | null = null;
  /** `at`: when (our clock) `position` was right. */
  private playback: (Playback & Stamp & { at: number }) | null = null;
  private settings: (LinkedSettings & Stamp) | null = null;
  /** `offset`: their clock minus ours (measured when they answered our hello), `seen`: last heard from (our clock). */
  private peers = new Map<string, Presence & { seen: number; offset: number }>();
  private chat: ChatMsg[] = [];
  private reactions: LinkedSnapshot['reactions'] = [];
  private connected = false;
  /** When we said hello: a welcome only measures the round trip if it answers one of these. */
  private hellos: number[] = [];
  private refs = 0;
  private lingerTimer = 0;
  private timers: number[] = [];
  private snapshot: LinkedSnapshot;
  /** The player's own clock: where the video is right now (more exact than the last known state). */
  livePosition: (() => Playback | null) | null = null;

  private ui = new Set<() => void>();
  private onPlayback = new Set<(s: RoomState, by: string, reason: string) => void>();
  private onTarget = new Set<Listener<LinkedTarget>>();
  private onSettings = new Set<Listener<LinkedSettings>>();

  constructor(code: string) {
    this.code = code;
    this.snapshot = this.makeSnapshot();
    this.link = new RelayLink(code, this.self, (e) => this.receive(e), () => this.linkChanged());
    this.timers.push(
      window.setInterval(() => void this.link.send('presence', { name: this.me.name, buffering: this.me.buffering }), HEARTBEAT_MS),
      window.setInterval(() => this.dropSilent(), 5000),
    );
  }

  private hello(to?: string): void {
    const at = Date.now();
    this.hellos = [...this.hellos.slice(-9), at];
    void this.link.send('hello', this.shared(), to, at);
  }

  /** How others see this app (a big profile picture stays home). */
  private shared(): Presence {
    return { ...this.me, avatar: avatarOf(this.me.avatar) };
  }

  private linkChanged(): void {
    const up = this.link.open > 0;
    if (up === this.connected) return;
    this.connected = up;
    // Introduces us once a relay is up (so the round trip is measured right), and catches up after losing them all.
    if (up) this.hello();
    this.changed();
  }

  private receive(e: Envelope): void {
    const known = this.peers.get(e.from);
    if (known) known.seen = Date.now();
    const d = obj(e.data) ?? {};
    switch (e.type) {
      case 'hello':
        this.addPeer(e.from, presenceOf(d, known));
        void this.link.send(
          'welcome',
          { ...this.shared(), echo: e.at, target: this.target, playback: this.playbackNow(true), settings: this.settings, chat: this.chat.filter((c) => c.kind === 'chat').slice(-30) },
          e.from,
        );
        break;
      case 'welcome': {
        // `echo` is our hello's time: half the round trip is how old their state is, and gives their clock's offset.
        // (Relays may pass on an old hello of ours, whose answer says nothing about the trip.)
        const rtt = typeof d.echo === 'number' && this.hellos.includes(d.echo) ? Date.now() - d.echo : NaN;
        const timed = rtt >= 0 && rtt < 10_000;
        const halfTrip = timed ? rtt / 2 : 0;
        this.addPeer(e.from, presenceOf(d, known), timed ? e.at + halfTrip - Date.now() : undefined);
        const name = this.peers.get(e.from)!.name;
        const t = targetOf(d.target);
        if (t) this.takeTarget(t);
        const p = playbackOf(d.playback);
        if (p) this.takePlayback(p, name, 'join', halfTrip / 1000);
        const s = settingsOf(d.settings);
        if (s) this.takeSettings(s);
        const have = new Set(this.chat.map((c) => c.id));
        const missed = (Array.isArray(d.chat) ? d.chat : []).map(chatOf).filter((c): c is ChatMsg => c !== null && !have.has(c.id));
        if (missed.length) this.chat = [...this.chat, ...missed].sort((a, b) => a.at - b.at).slice(-100);
        this.changed();
        break;
      }
      case 'presence':
        this.addPeer(e.from, presenceOf(d, known));
        // Someone we missed coming in: ask them where they are.
        if (!known) this.hello(e.from);
        break;
      case 'bye':
        if (known) {
          this.peers.delete(e.from);
          this.system(`${known.name} left`);
          this.changed();
        }
        break;
      case 'state': {
        const p = playbackOf(d);
        if (p) this.takePlayback(p, text(d.name, 60) || known?.name || 'Someone', text(d.reason, 20), this.lag(e));
        break;
      }
      case 'target': {
        const t = targetOf(d);
        if (t) this.takeTarget(t);
        break;
      }
      case 'settings': {
        const s = settingsOf(d);
        if (s) this.takeSettings(s);
        break;
      }
      case 'chat': {
        const m = chatOf(d);
        if (!m || this.chat.some((c) => c.id === m.id)) return;
        this.chat = [...this.chat.slice(-99), m];
        this.changed();
        break;
      }
      case 'react': {
        const emoji = text(d.emoji, 8);
        if (emoji) this.react(emoji, text(d.name, 60) || known?.name || 'Someone');
        break;
      }
    }
  }

  /**
   * How long ago a message was sent (by the sender's clock, corrected by what we measured of it). Not capped low: a
   * relay that connected late passes on what was said before, and a state that is still the newest has kept running.
   */
  private lag(e: Envelope): number {
    const sentAt = e.at - (this.peers.get(e.from)?.offset ?? 0);
    return Math.max(0, (Date.now() - sentAt) / 1000);
  }

  private addPeer(peerId: string, p: Presence, offset?: number): void {
    const known = this.peers.get(peerId);
    this.peers.set(peerId, { ...p, seen: Date.now(), offset: offset ?? known?.offset ?? 0 });
    if (!known) this.system(`${p.name} joined`);
    this.changed();
  }

  private dropSilent(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, p] of this.peers) {
      if (now - p.seen < GONE_MS) continue;
      this.peers.delete(id);
      this.system(`${p.name} left`);
      changed = true;
    }
    if (changed) this.changed();
  }

  private system(text: string): void {
    this.chat = [...this.chat.slice(-99), { id: crypto.randomUUID(), name: 'Nova', text, at: Date.now(), kind: 'system' }];
  }

  private react(emoji: string, name: string): void {
    const id = Math.random();
    this.reactions = [...this.reactions.slice(-12), { id, emoji, name }];
    this.changed();
    window.setTimeout(() => {
      this.reactions = this.reactions.filter((r) => r.id !== id);
      this.changed();
    }, 3500);
  }

  /** Where the session is now; `live` asks this app's player (when answering others: more exact than the last change). */
  private playbackNow(live = false): (Playback & Stamp) | null {
    if (!this.playback) return null;
    const own = live ? this.livePosition?.() : null;
    if (own) return { ...own, v: this.playback.v, by: this.playback.by };
    const { at, ...p } = this.playback;
    return { ...p, position: p.playing ? p.position + ((Date.now() - at) / 1000) * p.rate : p.position };
  }

  private takePlayback(s: Playback & Stamp, byName: string, reason: string, lagSeconds: number): void {
    if (!newer(s, this.playback)) return;
    const position = s.playing ? s.position + lagSeconds * s.rate : s.position;
    this.playback = { playing: s.playing, position, rate: s.rate, v: s.v, by: s.by, at: Date.now() };
    const state: RoomState = { playing: s.playing, position, rate: s.rate, at: Date.now() };
    for (const f of this.onPlayback) f(state, byName, reason);
  }

  private takeTarget(t: LinkedTarget & Stamp): void {
    if (!newer(t, this.target)) return;
    const same = this.target && this.target.mediaId === t.mediaId && this.target.season === t.season && this.target.episode === t.episode;
    this.target = t;
    this.changed();
    if (!same) for (const f of this.onTarget) f(t);
  }

  private takeSettings(s: LinkedSettings & Stamp): void {
    if (!newer(s, this.settings)) return;
    this.settings = s;
    this.changed();
    for (const f of this.onSettings) f(s);
  }

  private stamp(cur: Stamp | null): Stamp {
    return { v: (cur?.v ?? 0) + 1, by: this.self };
  }

  // ---------------------------------------------------------------- what this app does

  setMe(name: string, avatar: string | null): void {
    if (this.me.name === name && this.me.avatar === avatar) return;
    this.me = { ...this.me, name, avatar };
    void this.link.send('presence', this.shared());
    this.changed();
  }

  setBuffering(on: boolean): void {
    if (this.me.buffering === on) return;
    this.me = { ...this.me, buffering: on };
    void this.link.send('presence', { name: this.me.name, buffering: on });
    this.changed();
  }

  /** Something else to watch: everyone follows, starting paused at the beginning. */
  setTarget(t: LinkedTarget): void {
    const same = this.target && this.target.mediaId === t.mediaId && this.target.season === t.season && this.target.episode === t.episode;
    if (same) return;
    this.target = { ...t, ...this.stamp(this.target) };
    void this.link.send('target', this.target);
    this.playback = { playing: false, position: 0, rate: this.playback?.rate ?? 1, ...this.stamp(this.playback), at: Date.now() };
    void this.link.send('state', { ...this.playbackNow()!, reason: 'target', name: this.me.name });
    this.changed();
  }

  setPlayback(p: Playback, reason: string): void {
    this.playback = { ...p, ...this.stamp(this.playback), at: Date.now() };
    void this.link.send('state', { ...p, v: this.playback.v, by: this.playback.by, reason, name: this.me.name });
  }

  setSettings(patch: Partial<LinkedSettings>): void {
    const next = { subs: this.settings?.subs ?? null, audio: this.settings?.audio ?? null, ...patch };
    this.settings = { ...next, ...this.stamp(this.settings) };
    void this.link.send('settings', this.settings);
    this.changed();
  }

  say(message: string): void {
    const m: ChatMsg = { id: crypto.randomUUID(), name: this.me.name, text: message.slice(0, 500), at: Date.now(), kind: 'chat' };
    this.chat = [...this.chat.slice(-99), m];
    void this.link.send('chat', m);
    this.changed();
  }

  sendReaction(emoji: string): void {
    this.react(emoji, this.me.name);
    void this.link.send('react', { emoji, name: this.me.name });
  }

  /** Where everyone is now (when known), for a player that just opened. */
  currentPlayback(): RoomState | null {
    const p = this.playbackNow();
    return p ? { playing: p.playing, position: p.position, rate: p.rate, at: Date.now() } : null;
  }

  currentTarget(): LinkedTarget | null {
    return this.target;
  }

  currentSettings(): LinkedSettings | null {
    return this.settings;
  }

  peerCount(): number {
    return this.peers.size;
  }

  // ---------------------------------------------------------------- subscriptions

  listen(f: () => void): () => void {
    this.ui.add(f);
    return () => this.ui.delete(f);
  }
  listenPlayback(f: (s: RoomState, by: string, reason: string) => void): () => void {
    this.onPlayback.add(f);
    return () => this.onPlayback.delete(f);
  }
  listenTarget(f: Listener<LinkedTarget>): () => void {
    this.onTarget.add(f);
    return () => this.onTarget.delete(f);
  }
  listenSettings(f: Listener<LinkedSettings>): () => void {
    this.onSettings.add(f);
    return () => this.onSettings.delete(f);
  }

  getSnapshot = (): LinkedSnapshot => this.snapshot;

  private makeSnapshot(): LinkedSnapshot {
    const members: RoomMember[] = [
      { id: 'you', name: this.me.name, avatar: this.me.avatar, buffering: this.me.buffering, host: false },
      ...[...this.peers.entries()].map(([id, p]) => ({ id, name: p.name, avatar: p.avatar, buffering: p.buffering, host: false })),
    ];
    return {
      connected: this.connected,
      members,
      chat: this.chat.map((c) => ({ id: c.id, from: c.kind === 'system' ? 'system' : c.name, name: c.name, text: c.text, at: c.at, kind: c.kind })),
      reactions: this.reactions,
      target: this.target,
      settings: { subs: this.settings?.subs ?? null, audio: this.settings?.audio ?? null },
    };
  }

  private changed(): void {
    this.snapshot = this.makeSnapshot();
    for (const f of this.ui) f();
  }

  // ---------------------------------------------------------------- lifetime

  retain(): void {
    this.refs++;
    window.clearTimeout(this.lingerTimer);
  }

  release(): void {
    this.refs = Math.max(0, this.refs - 1);
    if (this.refs) return;
    window.clearTimeout(this.lingerTimer);
    this.lingerTimer = window.setTimeout(() => {
      if (this.refs) return;
      sessions.delete(this.code);
      for (const t of this.timers) window.clearInterval(t);
      void this.link.send('bye', null).finally(() => window.setTimeout(() => this.link.close(), 1000));
    }, LINGER_MS);
  }
}

const sessions = new Map<string, LinkedSession>();

/** The session for a code (joined on first use, left a little after nothing uses it any more). */
export function linkedSession(code: string): LinkedSession {
  let s = sessions.get(code);
  if (!s) {
    s = new LinkedSession(code);
    sessions.set(code, s);
    try {
      localStorage.setItem('nova.together.last', JSON.stringify({ code, at: Date.now() }));
    } catch {
      /* private mode */
    }
  }
  return s;
}

export type { LinkedSession };

/** The id this Nova uses for a session's title: movies and series may go by TMDB or by IMDb ids, depending on the app. */
export async function localMediaId(t: LinkedTarget): Promise<string> {
  if (t.imdbId && (t.mediaType === 'movie' || t.mediaType === 'tv')) {
    const id = await api.catalog.resolve(t.imdbId, t.mediaType === 'movie' ? 'movie' : 'series').catch(() => null);
    if (id) return id;
  }
  return t.mediaId;
}

/** The code of the session this app was in last, for "rejoin". */
export function lastLinkedCode(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem('nova.together.last') ?? 'null') as { code: string; at: number } | null;
    return v && isLinkedCode(v.code) && Date.now() - v.at < 24 * 3600_000 ? v.code : null;
  } catch {
    return null;
  }
}
