/**
 * The one way Nova talks to AniList. AniList allows 90 requests a minute (30 while it is degraded) and answers
 * 429 beyond that, which used to break the first minute after a launch when every page asks at once. Requests
 * are queued under the limit the API reports, identical requests in flight are shared, and a 429 waits for
 * Retry-After instead of failing. Background work (scheduled jobs, refreshing copies that are still shown) only
 * uses two thirds of the budget and always lets someone who is waiting go first.
 */
import { createHash } from 'node:crypto';
import { isBackground } from './background.js';
import { HttpError } from './http.js';

const ENDPOINT = 'https://graphql.anilist.co';
const WINDOW_MS = 60_000;
const CONCURRENCY = 4;
const BUSY = 'AniList is busy right now (its rate limit was reached)';

let limit = 30;
let blockedUntil = 0;
const sent: number[] = [];
let running = 0;
let foregroundWaiting = 0;
const waiting: { foreground: (() => void)[]; background: (() => void)[] } = { foreground: [], background: [] };
const inflight = new Map<string, { promise: Promise<unknown>; job: Job }>();

/** `background` turns false when someone starts waiting for the same request. */
interface Job {
  background: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for room in the per-minute budget, then for one of the concurrent connections. */
async function slot(job: Job, deadline: number): Promise<void> {
  let counted = false;
  try {
    for (;;) {
      if (!job.background && !counted) {
        foregroundWaiting++;
        counted = true;
      }
      const now = Date.now();
      while (sent.length && sent[0]! <= now - WINDOW_MS) sent.shift();
      const cap = job.background ? Math.max(1, Math.floor((limit * 2) / 3)) : limit;
      let wait = Math.max(blockedUntil - now, sent.length >= cap ? sent[sent.length - cap]! + WINDOW_MS - now : 0);
      if (wait <= 0 && job.background && foregroundWaiting > 0) wait = 250;
      if (wait <= 0) break;
      if (now + wait > deadline) throw new HttpError(503, BUSY, { retryAfter: wait / 1000 });
      await sleep(Math.min(wait, job.background ? 5_000 : 1_000));
    }
    sent.push(Date.now());
  } finally {
    if (counted) foregroundWaiting--;
  }
  if (running >= CONCURRENCY) await new Promise<void>((r) => waiting[job.background ? 'background' : 'foreground'].push(r));
  running++;
}

function release(): void {
  running--;
  (waiting.foreground.shift() ?? waiting.background.shift())?.();
}

/*
 * What used AniList's budget, for Settings → Server options. AniList counts every request (aliases separately) against one
 * budget per IP address, signed in or not: a personal token doesn't raise it (checked with one: same counter).
 */
const LOG_MS = 24 * 3600_000;
const usage: { at: number; label: string; status: number }[] = [];
let reportedLimit = 0;
let reportedRemaining: number | null = null;

function note(label: string, status: number): void {
  const now = Date.now();
  usage.push({ at: now, label, status });
  while (usage.length && usage[0]!.at < now - LOG_MS) usage.shift();
}

export interface AnilistUsage {
  limit: number | null;
  remaining: number | null;
  waitSec: number;
  lastMinute: number;
  lastHour: number;
  lastDay: number;
  limitedLastDay: number;
  sources: { label: string; hour: number; day: number; limited: number }[];
}

/** Requests in the last minute/hour/day by what asked (status 429 = AniList refused, 0 = Nova gave up waiting). */
export function anilistUsage(): AnilistUsage {
  const now = Date.now();
  while (usage.length && usage[0]!.at < now - LOG_MS) usage.shift();
  const sent = usage.filter((u) => u.status !== 0);
  const by = new Map<string, { label: string; hour: number; day: number; limited: number }>();
  for (const u of usage) {
    const s = by.get(u.label) ?? { label: u.label, hour: 0, day: 0, limited: 0 };
    if (u.status === 429 || u.status === 0) s.limited++;
    if (u.status !== 0) {
      s.day++;
      if (u.at > now - 3600_000) s.hour++;
    }
    by.set(u.label, s);
  }
  return {
    limit: reportedLimit || null,
    remaining: reportedRemaining,
    waitSec: Math.max(0, Math.ceil((blockedUntil - now) / 1000)),
    lastMinute: sent.filter((u) => u.at > now - WINDOW_MS).length,
    lastHour: sent.filter((u) => u.at > now - 3600_000).length,
    lastDay: sent.length,
    limitedLastDay: usage.filter((u) => u.status === 429 || u.status === 0).length,
    sources: [...by.values()].sort((a, b) => b.day - a.day || b.limited - a.limited),
  };
}

/** Tracks the limit AniList reports so the queue follows it (it drops to 30/min when AniList is degraded). */
function learn(res: Response): void {
  const reported = Number(res.headers.get('x-ratelimit-limit'));
  // A few requests of headroom for other clients on the same IP.
  if (reported > 0) {
    reportedLimit = reported;
    limit = Math.max(10, reported - 5);
  }
  if (res.headers.has('x-ratelimit-remaining')) reportedRemaining = Number(res.headers.get('x-ratelimit-remaining'));
  const remaining = Number(res.headers.get('x-ratelimit-remaining'));
  // Other Nova apps (or anything else) on the same network share the budget: our count follows AniList's own, up
  // (what others used is added) and down (its window moved on sooner than ours would), so several apps on one IP
  // neither run each other into the limit nor wait longer than needed. Requests still on their way may not be in
  // AniList's count yet.
  if (reported > 0 && res.headers.has('x-ratelimit-remaining')) {
    const now = Date.now();
    while (sent.length && sent[0]! <= now - WINDOW_MS) sent.shift();
    const used = Math.max(0, reported - remaining);
    for (let others = used - sent.length; others > 0; others--) sent.push(now);
    while (sent.length > used + running) sent.shift();
  }
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (res.headers.has('x-ratelimit-remaining') && remaining <= 1 && reset > 0) blockedUntil = Math.max(blockedUntil, reset * 1000);
  if (res.status === 429) {
    const after = Number(res.headers.get('retry-after'));
    blockedUntil = Math.max(blockedUntil, Date.now() + (after > 0 ? after * 1000 : 30_000));
  }
}

interface Options {
  token?: string;
  timeoutMs?: number;
  /** How long a call may queue for the rate limit before giving up with a 503 (background work waits longer). */
  maxWaitMs?: number;
  /** What asked, for the usage overview. */
  label?: string;
  /** Nobody is waiting for it (defaults to whether it runs in the background context). */
  background?: boolean;
}

async function send<T>(body: string, opts: Options, job: Job): Promise<T> {
  const deadline = Date.now() + (opts.maxWaitMs ?? (job.background ? 5 * 60_000 : 15_000));
  const label = opts.label ?? 'Other';
  for (let attempt = 0; ; attempt++) {
    try {
      await slot(job, deadline);
    } catch (err) {
      note(label, 0);
      throw err;
    }
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
        body,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
      });
    } catch {
      release();
      if (attempt < 1) {
        await sleep(1_000);
        continue;
      }
      throw new HttpError(502, 'AniList could not be reached');
    }
    release();
    learn(res);
    note(label, res.status);
    if (res.status === 429 && attempt < 3) continue;
    if (res.status >= 500 && attempt < 1) {
      await sleep(1_000);
      continue;
    }
    if (res.status === 401 && opts.token) throw new HttpError(401, 'AniList rejected the sign-in; connect the account again in Settings → Tracking');
    const json = (await res.json().catch(() => null)) as { data?: T; errors?: { message: string; status?: number }[] } | null;
    if (res.status === 404 || json?.errors?.some((e) => e.status === 404)) throw new HttpError(404, 'Not found on AniList');
    if (res.status === 429) throw new HttpError(503, BUSY, { retryAfter: Math.max(5, (blockedUntil - Date.now()) / 1000) });
    if (!res.ok || !json?.data) throw new HttpError(502, json?.errors?.[0]?.message ? `AniList: ${json.errors[0].message}` : `AniList answered ${res.status}`);
    return json.data;
  }
}

/** A GraphQL query against AniList (`token` for a user's own lists). Identical concurrent queries share one request. */
export function anilistQuery<T>(query: string, variables: Record<string, unknown> = {}, opts: Options = {}): Promise<T> {
  const body = JSON.stringify({ query, variables });
  const key = createHash('sha1').update(`${opts.token ?? ''}\n${body}`).digest('hex');
  const background = opts.background ?? isBackground();
  const have = inflight.get(key);
  if (have) {
    if (!background) have.job.background = false;
    return have.promise as Promise<T>;
  }
  const job: Job = { background };
  const promise = send<T>(body, opts, job).finally(() => inflight.delete(key));
  inflight.set(key, { promise, job });
  return promise;
}
