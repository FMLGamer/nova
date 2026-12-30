import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { db } from '../db/index.js';
import { COOKIE_NAME, config } from '../config.js';
import { HttpError, parse } from '../lib/http.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { signSession, verifySession } from '../auth/tokens.js';
import { requireAuth } from '../auth/middleware.js';
import {
  accountToDTO,
  createAccount,
  getAccountByUsername,
  getInviteByCode,
  markInviteUsed,
} from '../services/accounts.js';
import { createProfile, listProfiles, profileToDTO } from '../services/profiles.js';
import { getAccountSettings } from '../services/entitlements.js';
import { serverOptions } from '../services/serverOptions.js';
import { rateLimit } from '../lib/rateLimit.js';
import type { AccountRow, ProfileRow } from '../types.js';

export const authRouter = Router();

// Credential endpoints are the only unauthenticated write paths, so they get a
// per-IP cap to blunt password and invite-code guessing.
const credentialLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });

const usernameSchema = z
  .string()
  .trim()
  .min(3, 'must be at least 3 characters')
  .max(32, 'must be at most 32 characters')
  .regex(/^[a-zA-Z0-9_.-]+$/, 'may only contain letters, numbers, and _.-');

const passwordSchema = z.string().min(8, 'must be at least 8 characters').max(200);

const registerSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  inviteCode: z.string().trim().min(1, 'invite code is required'),
  remember: z.boolean().optional(),
});

const loginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
  remember: z.boolean().optional(),
});

/**
 * Issues the session cookie. Without "remember me" it is a browser-session
 * cookie (no maxAge, so it dies when the browser closes) and the token itself
 * expires the same day, so a copied cookie is not usable for a month.
 */
function setSessionCookie(req: Request, res: Response, accountId: string, remember: boolean): void {
  const ttl = remember ? config.sessionTtlSeconds : config.shortSessionTtlSeconds;
  res.cookie(COOKIE_NAME, signSession(accountId, ttl), {
    httpOnly: true,
    secure: config.cookieSecure ?? req.secure,
    sameSite: 'lax',
    ...(remember ? { maxAge: ttl * 1000 } : {}),
    path: '/',
  });
}

function sessionPayload(account: AccountRow, profiles: ProfileRow[]) {
  return {
    account: accountToDTO(account),
    profiles: profiles.map(profileToDTO),
    settings: getAccountSettings(account.id, account.is_admin === 1),
    server: { serverDownloads: serverOptions().serverDownloads },
  };
}

authRouter.post('/register', credentialLimit, (req, res) => {
  const { username, password, inviteCode, remember } = parse(registerSchema, req.body);

  const created = db.transaction(() => {
    const invite = getInviteByCode(inviteCode);
    if (!invite || invite.revoked === 1) throw new HttpError(400, 'Invalid invite code');
    if (invite.used_by) throw new HttpError(400, 'This invite code has already been used');
    if (getAccountByUsername(username)) throw new HttpError(409, 'Username is already taken');

    const account = createAccount({
      username,
      passwordHash: hashPassword(password),
      inviteId: invite.id,
    });
    markInviteUsed(invite.id, account.id);
    createProfile(account.id, { name: username });
    return account;
  })();

  setSessionCookie(req, res, created.id, remember ?? false);
  res.status(201).json(sessionPayload(created, listProfiles(created.id)));
});

authRouter.post('/login', credentialLimit, (req, res) => {
  const { username, password, remember } = parse(loginSchema, req.body);
  const account = getAccountByUsername(username);
  // Unknown names cost the same hashing time, so timing doesn't tell which usernames exist.
  const ok = verifyPassword(password, account?.password_hash ?? dummyHash());
  if (!account || !ok) {
    throw new HttpError(401, 'Incorrect username or password');
  }
  setSessionCookie(req, res, account.id, remember ?? false);
  res.json(sessionPayload(account, listProfiles(account.id)));
});

let dummy: string | null = null;
const dummyHash = () => (dummy ??= hashPassword(crypto.randomUUID()));

/** This browser's own session, in its own changes: not an API token (a leaked token mustn't take over the account). */
function ownSession(req: Request): { remember: boolean } {
  if (req.viaToken) throw new HttpError(403, 'Not with an API token: sign in to Nova');
  return { remember: verifySession(String(req.cookies?.[COOKIE_NAME] ?? ''))?.long ?? false };
}

const passwordChangeSchema = z.object({ current: z.string().min(1).max(200), password: passwordSchema });

/** A new password ends every other session; this one continues with a fresh cookie. */
authRouter.post('/password', credentialLimit, requireAuth, (req, res) => {
  const { remember } = ownSession(req);
  const { current, password } = parse(passwordChangeSchema, req.body);
  const account = req.account!;
  if (!verifyPassword(current, account.password_hash)) throw new HttpError(400, 'Your current password is not right');
  db.prepare('UPDATE accounts SET password_hash = ?, session_epoch = session_epoch + 1 WHERE id = ?').run(hashPassword(password), account.id);
  setSessionCookie(req, res, account.id, remember);
  res.status(204).end();
});

/** Signs out every other browser and app on this account (API tokens stay: they're revoked one by one). */
authRouter.post('/sessions/end', requireAuth, (req, res) => {
  const { remember } = ownSession(req);
  db.prepare('UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = ?').run(req.account!.id);
  setSessionCookie(req, res, req.account!.id, remember);
  res.status(204).end();
});

authRouter.post('/logout', (req, res) => {
  // Attributes must match the ones used when setting it or some browsers keep it.
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: config.cookieSecure ?? req.secure,
    sameSite: 'lax',
    path: '/',
  });
  res.status(204).end();
});

authRouter.get('/me', requireAuth, (req, res) => {
  const account = req.account!;
  res.json(sessionPayload(account, listProfiles(account.id)));
});
