import dns from 'node:dns/promises';
import net from 'node:net';

/** Loopback, private, link-local (cloud metadata), shared (CGNAT), unspecified and multicast addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const v6 = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (mapped) return isPrivateAddress(mapped[1]!);
  return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith('ff');
}

/**
 * Throws unless the URL is http(s) and every address its host resolves to is public. Guards requests a server makes
 * on someone else's say (a playlist's entries, a user's own AI endpoint) from reaching into the network it runs in.
 * (A host that changes its DNS answer between this check and the request isn't caught.)
 */
export async function assertPublicUrl(raw: string): Promise<void> {
  const u = new URL(raw);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only web addresses are allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);
  if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error(`${u.hostname} is not a public address`);
}

export const isPublicUrl = (raw: string): Promise<boolean> => assertPublicUrl(raw).then(
  () => true,
  () => false,
);

/** fetch() for a public URL, checking every redirect too. */
export async function fetchPublic(url: string, init: RequestInit = {}, maxRedirects = 5): Promise<Response> {
  let current = url;
  for (let hop = 0; ; hop++) {
    await assertPublicUrl(current);
    const res = await fetch(current, { ...init, redirect: 'manual' });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!next) return res;
    if (hop >= maxRedirects) throw new Error('Too many redirects');
    await res.body?.cancel();
    current = new URL(next, current).toString();
  }
}
