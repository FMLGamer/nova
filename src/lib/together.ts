// Watch together between Nova apps that each run their own server (the Windows/macOS/Linux and Android apps).
// There is no server in the middle: the apps in a session connect to each other directly (WebRTC, found through
// public Nostr relays, which only ever see encrypted handshakes), and every app plays the title from its own sources.
// Everyone has the same say (play, pause, seek, the episode, subtitles, audio language); the session lives as long
// as anyone is in it, and anyone with the code can join (again) at any time.
import { joinRoom, type Room } from 'trystero';
import { api } from './api';
import type { RoomChat, RoomMember, RoomState } from './types';

const APP_ID = 'nova-watch-together-1';
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** Leaving waits this long, so moving to the next episode (a new player) doesn't drop the connection. */
const LINGER_MS = 15_000;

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
type Hello = { name: string; avatar: string | null };
type HelloBack = {
  name: string;
  avatar: string | null;
  buffering: boolean;
  target: (LinkedTarget & Stamp) | null;
  playback: (Playback & Stamp) | null;
  settings: (LinkedSettings & Stamp) | null;
  chat: ChatMsg[];
};
type StateMsg = Playback & Stamp & { reason: string; name: string };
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

class LinkedSession {
  readonly code: string;
  private room: Room;
  private self = crypto.randomUUID();
  private me: Presence = { name: 'Someone', avatar: null, buffering: false };
  private target: (LinkedTarget & Stamp) | null = null;
  /** `at`: when (our clock) `position` was right. */
  private playback: (Playback & Stamp & { at: number }) | null = null;
  private settings: (LinkedSettings & Stamp) | null = null;
  private peers = new Map<string, Presence>();
  private chat: ChatMsg[] = [];
  private reactions: LinkedSnapshot['reactions'] = [];
  private connected = false;
  private refs = 0;
  private lingerTimer = 0;
  private snapshot: LinkedSnapshot;
  /** The player's own clock: where the video is right now (more exact than the last known state). */
  livePosition: (() => Playback | null) | null = null;

  private ui = new Set<() => void>();
  private onPlayback = new Set<(s: RoomState, by: string, reason: string) => void>();
  private onTarget = new Set<Listener<LinkedTarget>>();
  private onSettings = new Set<Listener<LinkedSettings>>();

  private sendHello;
  private sendState;
  private sendTarget;
  private sendSettings;
  private sendChat;
  private sendReact;
  private sendPresence;

  constructor(code: string) {
    this.code = code;
    // The code is both the meeting point and the password that encrypts the handshakes.
    this.room = joinRoom({ appId: APP_ID, password: code }, code);
    this.snapshot = this.makeSnapshot();
    this.sendHello = this.room.makeAction<Hello, HelloBack>('hello', { kind: 'request' });
    this.sendState = this.room.makeAction<StateMsg>('state');
    this.sendTarget = this.room.makeAction<LinkedTarget & Stamp>('target');
    this.sendSettings = this.room.makeAction<LinkedSettings & Stamp>('settings');
    this.sendChat = this.room.makeAction<ChatMsg>('chat');
    this.sendReact = this.room.makeAction<{ emoji: string; name: string }>('react');
    this.sendPresence = this.room.makeAction<Presence>('presence');

    void this.room.ready.then(() => {
      this.connected = true;
      this.changed();
    });
    this.room.onError((e) => console.warn('[together]', e.code, e.message));

    this.sendHello.onRequest((hello, ctx) => {
      this.addPeer(ctx.peerId, { name: hello.name, avatar: hello.avatar, buffering: false });
      return {
        ...this.me,
        target: this.target,
        playback: this.playbackNow(true),
        settings: this.settings,
        chat: this.chat.slice(-40),
      };
    });
    this.room.onPeerJoin(({ peerId }) => void this.greet(peerId));
    this.room.onPeerLeave(({ peerId }) => {
      const p = this.peers.get(peerId);
      this.peers.delete(peerId);
      if (p) this.system(`${p.name} left`);
      this.changed();
    });

    this.sendState.onMessage((s) => this.takePlayback(s, s.name, s.reason, 0));
    this.sendTarget.onMessage((t) => this.takeTarget(t));
    this.sendSettings.onMessage((s) => this.takeSettings(s));
    this.sendChat.onMessage((m) => {
      if (this.chat.some((c) => c.id === m.id)) return;
      this.chat = [...this.chat.slice(-99), m];
      this.changed();
    });
    this.sendReact.onMessage((r) => this.react(r.emoji, r.name));
    this.sendPresence.onMessage((p, ctx) => {
      this.peers.set(ctx.peerId, p);
      this.changed();
    });
  }

  /** Swap names and the session's state with someone who just connected; the newer of each wins. */
  private async greet(peerId: string): Promise<void> {
    const started = performance.now();
    try {
      const back = await this.sendHello.request({ name: this.me.name, avatar: this.me.avatar }, { target: peerId, timeoutMs: 10_000 });
      const halfTrip = (performance.now() - started) / 2000;
      this.addPeer(peerId, { name: back.name, avatar: back.avatar, buffering: back.buffering });
      if (back.target) this.takeTarget(back.target);
      if (back.playback) this.takePlayback(back.playback, back.name, 'join', halfTrip);
      if (back.settings) this.takeSettings(back.settings);
      const known = new Set(this.chat.map((c) => c.id));
      const missed = back.chat.filter((c) => !known.has(c.id));
      if (missed.length) this.chat = [...this.chat, ...missed].sort((a, b) => a.at - b.at).slice(-100);
      this.changed();
    } catch {
      /* gone again, or an old app: the other side greets us too */
    }
  }

  private addPeer(peerId: string, p: Presence): void {
    const fresh = !this.peers.has(peerId);
    this.peers.set(peerId, p);
    if (fresh) this.system(`${p.name} joined`);
    this.changed();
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
    void this.sendPresence.send(this.me);
    this.changed();
  }

  setBuffering(on: boolean): void {
    if (this.me.buffering === on) return;
    this.me = { ...this.me, buffering: on };
    void this.sendPresence.send(this.me);
    this.changed();
  }

  /** Something else to watch: everyone follows, starting paused at the beginning. */
  setTarget(t: LinkedTarget): void {
    const same = this.target && this.target.mediaId === t.mediaId && this.target.season === t.season && this.target.episode === t.episode;
    if (same) return;
    this.target = { ...t, ...this.stamp(this.target) };
    void this.sendTarget.send(this.target);
    this.playback = { playing: false, position: 0, rate: this.playback?.rate ?? 1, ...this.stamp(this.playback), at: Date.now() };
    void this.sendState.send({ ...this.playbackNow()!, reason: 'target', name: this.me.name });
    this.changed();
  }

  setPlayback(p: Playback, reason: string): void {
    this.playback = { ...p, ...this.stamp(this.playback), at: Date.now() };
    void this.sendState.send({ ...p, v: this.playback.v, by: this.playback.by, reason, name: this.me.name });
  }

  setSettings(patch: Partial<LinkedSettings>): void {
    const next = { subs: this.settings?.subs ?? null, audio: this.settings?.audio ?? null, ...patch };
    this.settings = { ...next, ...this.stamp(this.settings) };
    void this.sendSettings.send(this.settings);
    this.changed();
  }

  say(text: string): void {
    const m: ChatMsg = { id: crypto.randomUUID(), name: this.me.name, text: text.slice(0, 500), at: Date.now(), kind: 'chat' };
    this.chat = [...this.chat.slice(-99), m];
    void this.sendChat.send(m);
    this.changed();
  }

  sendReaction(emoji: string): void {
    this.react(emoji, this.me.name);
    void this.sendReact.send({ emoji, name: this.me.name });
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
      void this.room.leave();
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
