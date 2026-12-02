import type { IncomingMessage } from 'node:http';
import net from 'node:net';

export type ClientIpSource =
  | 'vercel-forwarded-for'
  | 'x-real-ip'
  | 'x-forwarded-for'
  | 'trusted-proxy-forwarded-for'
  | 'socket'
  | 'fallback';

export interface ClientIpInfo {
  /**
   * Canonical normalized client IPv4/IPv6 address when verified, or 'unknown' when
   * client IP cannot be reliably established. Never returns unvalidated header garbage.
   */
  ip: string;
  /**
   * Safe identity key for rate limiting. Always non-empty; uses 'ip:<canonical>'
   * when verified, or a bounded shared fallback bucket 'unverified:fallback' when
   * an authoritative IP cannot be verified.
   */
  rateLimitIdentity: string;
  /**
   * True only when extracted from a verified TCP socket peer (direct mode) or an
   * established trusted proxy header in a verified proxy environment (Vercel / configured proxy).
   */
  verified: boolean;
  source: ClientIpSource;
}

const CONTROL_OR_SPACE_RE = /[\s\r\n\0<>'"]/;

function extractIpv4FromMappedHextets(high: number, low: number): string {
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

function expandIpv6Hextets(addr: string): number[] | null {
  const clean = addr.toLowerCase();
  // Convert trailing embedded IPv4 (e.g., ::ffff:203.0.113.5 or 0:0:0:0:0:ffff:203.0.113.5)
  const lastColon = clean.lastIndexOf(':');
  let working = clean;
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes('.')) {
    const ipv4Part = clean.slice(lastColon + 1);
    if (net.isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split('.').map((n) => Number(n));
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return null;
    }
    const h1 = ((octets[0] << 8) | octets[1]).toString(16);
    const h2 = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${clean.slice(0, lastColon)}:${h1}:${h2}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 1) return null;

  const allParts = halves.length === 2
    ? [...left, ...Array<string>(missing).fill('0'), ...right]
    : left;
  if (allParts.length !== 8) return null;

  const hextets: number[] = [];
  for (const part of allParts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    hextets.push(Number.parseInt(part, 16));
  }
  return hextets;
}

/**
 * Formats 8 16-bit hextets to canonical RFC 5952 lowercase compressed IPv6 string,
 * and unwraps IPv4-mapped IPv6 (::ffff:0:0/96) to canonical IPv4.
 */
function canonicalizeIpv6(raw: string): string | null {
  const hextets = expandIpv6Hextets(raw);
  if (!hextets) return null;

  // ::ffff:a.b.c.d -> canonical IPv4
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff
  ) {
    return extractIpv4FromMappedHextets(hextets[6], hextets[7]);
  }

  // RFC 5952 longest run of >=2 zeros compressed to '::' (first tie wins)
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i += 1) {
    if (hextets[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen += 1;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }

  if (bestLen < 2) {
    return hextets.map((h) => h.toString(16)).join(':');
  }

  const left = hextets.slice(0, bestStart).map((h) => h.toString(16)).join(':');
  const right = hextets.slice(bestStart + bestLen).map((h) => h.toString(16)).join(':');
  return `${left}::${right}`;
}

/**
 * Parses and canonicalizes an IPv4, IPv6, IPv4-mapped IPv6, or bracketed/port-suffixed
 * IP literal. Returns null for any malformed or non-IP value.
 */
export function normalizeIpAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s || s.length > 128 || CONTROL_OR_SPACE_RE.test(s)) {
    return null;
  }

  // Strip IPv6 brackets and optional :port -> e.g. "[2001:db8::1]:443"
  if (s.startsWith('[')) {
    const closeIdx = s.indexOf(']');
    if (closeIdx <= 1) return null;
    const afterBracket = s.slice(closeIdx + 1);
    if (afterBracket && !/^:\d{1,5}$/.test(afterBracket)) {
      return null;
    }
    s = s.slice(1, closeIdx);
  } else if (s.includes('.') && s.includes(':') && !s.includes('::') && s.split(':').length === 2) {
    // Strip IPv4:port -> e.g. "203.0.113.5:54321"
    const [hostPart, portPart] = s.split(':');
    if (/^\d{1,5}$/.test(portPart) && net.isIP(hostPart) === 4) {
      s = hostPart;
    }
  }

  // Strip IPv6 zone identifier if present (e.g., fe80::1%eth0)
  const pctIdx = s.indexOf('%');
  if (pctIdx !== -1) {
    const zone = s.slice(pctIdx + 1);
    if (!zone || !/^[a-zA-Z0-9._-]{1,32}$/.test(zone)) {
      return null;
    }
    s = s.slice(0, pctIdx);
  }

  const family = net.isIP(s);
  if (family === 4) {
    const octets = s.split('.').map((o) => Number(o));
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return null;
    }
    return octets.join('.');
  }
  if (family === 6) {
    return canonicalizeIpv6(s);
  }
  return null;
}

function readHeaderString(
  headers: IncomingMessage['headers'] | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined;
  const val = headers[name];
  if (typeof val === 'string') return val;
  if (Array.isArray(val) && val.length > 0) {
    return val.filter((v): v is string => typeof v === 'string').join(', ');
  }
  return undefined;
}

/**
 * Extracts the rightmost valid IP from a comma-separated forwarded header.
 * Taking the rightmost hop prevents clients from spoofing the leftmost entries.
 */
function extractRightmostValidIp(headerVal: string | undefined): string | null {
  if (!headerVal || headerVal.length > 2048) return null;
  const parts = headerVal.split(',');
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const candidate = normalizeIpAddress(parts[i]);
    if (candidate) {
      return candidate;
    }
  }
  return null;
}

export function isVercelRuntimeEnv(): boolean {
  const v = String(process.env.VERCEL || '').trim().toLowerCase();
  return v === '1' || v === 'true' || Boolean((process.env.VERCEL_ENV || '').trim());
}

function getTrustedProxyAllowlist(): Set<string> {
  const raw = String(process.env.TRUSTED_PROXY_IPS || '').trim();
  const set = new Set<string>();
  if (!raw) return set;
  for (const token of raw.split(',')) {
    const norm = normalizeIpAddress(token);
    if (norm) set.add(norm);
  }
  return set;
}

/**
 * Centralized, proxy-aware client IP extractor.
 *
 * Trust model:
 * - Express `trust proxy` remains disabled (`false`) so Express never blindly accepts
 *   arbitrary leftmost `X-Forwarded-For` values.
 * - On Vercel Serverless (`VERCEL=1` / `VERCEL_ENV`), Vercel's edge proxy sets
 *   `x-vercel-forwarded-for` (authoritative) and `x-real-ip` / `x-forwarded-for`
 *   (appending the edge peer at the right). Only those established Vercel proxy
 *   headers are consulted, in strict precedence:
 *     1) `x-vercel-forwarded-for` (rightmost valid IP)
 *     2) `x-real-ip` (single valid IP)
 *     3) `x-forwarded-for` (rightmost valid IP — never index 0)
 * - Outside Vercel, forwarded headers are ONLY consulted if `TRUSTED_PROXY_IPS`
 *   explicitly allowlists the direct `req.socket.remoteAddress` peer (and then only
 *   the rightmost valid non-trusted-proxy IP in `x-forwarded-for` / `x-real-ip`).
 * - Otherwise (direct Node/local server or untrusted peer), forwarded headers are
 *   completely ignored and the verified TCP peer `req.socket.remoteAddress` is used.
 * - If no reliable IP can be determined, `verified` is false, `ip` is `'unknown'`,
 *   and `rateLimitIdentity` uses `'unverified:fallback'` so attackers cannot forge
 *   identities or bypass rate limits with missing/malformed headers.
 */
export function extractClientIp(req: IncomingMessage): ClientIpInfo {
  const socketIp = normalizeIpAddress(req.socket?.remoteAddress);
  const inVercel = isVercelRuntimeEnv();

  if (inVercel) {
    const vercelFwd = extractRightmostValidIp(readHeaderString(req.headers, 'x-vercel-forwarded-for'));
    if (vercelFwd) {
      return {
        ip: vercelFwd,
        rateLimitIdentity: `ip:${vercelFwd}`,
        verified: true,
        source: 'vercel-forwarded-for',
      };
    }

    const realIpRaw = readHeaderString(req.headers, 'x-real-ip');
    const realIp = realIpRaw && !realIpRaw.includes(',') ? normalizeIpAddress(realIpRaw) : null;
    if (realIp) {
      return {
        ip: realIp,
        rateLimitIdentity: `ip:${realIp}`,
        verified: true,
        source: 'x-real-ip',
      };
    }

    const xffRightmost = extractRightmostValidIp(readHeaderString(req.headers, 'x-forwarded-for'));
    if (xffRightmost) {
      return {
        ip: xffRightmost,
        rateLimitIdentity: `ip:${xffRightmost}`,
        verified: true,
        source: 'x-forwarded-for',
      };
    }

    // In Vercel serverless, if edge headers are absent or all malformed, the internal
    // socket address (if loopback/private) is NOT an end-user IP. Do not pretend it is verified.
    return {
      ip: 'unknown',
      rateLimitIdentity: 'unverified:fallback',
      verified: false,
      source: 'fallback',
    };
  }

  const trustedProxies = getTrustedProxyAllowlist();
  if (socketIp && trustedProxies.has(socketIp)) {
    const xffRaw = readHeaderString(req.headers, 'x-forwarded-for');
    if (xffRaw && xffRaw.length <= 2048) {
      const parts = xffRaw.split(',');
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const candidate = normalizeIpAddress(parts[i]);
        if (candidate && !trustedProxies.has(candidate)) {
          return {
            ip: candidate,
            rateLimitIdentity: `ip:${candidate}`,
            verified: true,
            source: 'trusted-proxy-forwarded-for',
          };
        }
      }
    }
    const realIpRaw = readHeaderString(req.headers, 'x-real-ip');
    const realIp = realIpRaw && !realIpRaw.includes(',') ? normalizeIpAddress(realIpRaw) : null;
    if (realIp) {
      return {
        ip: realIp,
        rateLimitIdentity: `ip:${realIp}`,
        verified: true,
        source: 'x-real-ip',
      };
    }
    return {
      ip: 'unknown',
      rateLimitIdentity: 'unverified:fallback',
      verified: false,
      source: 'fallback',
    };
  }

  if (socketIp) {
    return {
      ip: socketIp,
      rateLimitIdentity: `ip:${socketIp}`,
      verified: true,
      source: 'socket',
    };
  }

  return {
    ip: 'unknown',
    rateLimitIdentity: 'unverified:fallback',
    verified: false,
    source: 'fallback',
  };
}

/**
 * Convenience helper replacing legacy duplicated `getClientIp` / `getIp` helpers.
 * Always returns a validated canonical IP or `'unknown'`.
 */
export function getClientIp(req: IncomingMessage): string {
  return extractClientIp(req).ip;
}
