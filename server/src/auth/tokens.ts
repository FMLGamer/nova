import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { db } from '../db/index.js';

export interface SessionClaims {
  /** Account id. */
  sub: string;
  /** The account's session epoch when it was issued: raising it ends the session. */
  ep: number;
  /** A "remember me" session (longer than the short one). */
  long: boolean;
}

export function signSession(accountId: string, ttlSeconds = config.sessionTtlSeconds): string {
  const row = db.prepare('SELECT session_epoch FROM accounts WHERE id = ?').get(accountId) as { session_epoch: number } | undefined;
  return jwt.sign({ sub: accountId, ep: row?.session_epoch ?? 0 }, config.sessionSecret, {
    algorithm: 'HS256',
    expiresIn: ttlSeconds,
  });
}

export function verifySession(token: string): SessionClaims | null {
  try {
    const decoded = jwt.verify(token, config.sessionSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (!decoded.sub) return null;
    const lifetime = (decoded.exp ?? 0) - (decoded.iat ?? 0);
    return { sub: String(decoded.sub), ep: Number(decoded.ep ?? 0), long: lifetime > config.shortSessionTtlSeconds };
  } catch {
    return null;
  }
}
