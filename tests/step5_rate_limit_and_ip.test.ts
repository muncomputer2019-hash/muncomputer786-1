import assert from 'node:assert/strict';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import * as OTPAuth from 'otpauth';
import type { Firestore } from 'firebase-admin/firestore';
import { createApp } from '../server/app.js';
import {
  extractClientIp,
  getClientIp,
  normalizeIpAddress,
} from '../server/clientIp.js';
import { decryptTotpSecret } from '../server/crypto.js';
import { Phase03Store } from '../server/phase03Store.js';
import {
  BoundedMemoryRateLimitBackend,
  FirestoreRateLimitBackend,
  buildRateLimitBucketKey,
  evaluateRequestRateLimit,
  resetGlobalMemoryRateLimiterForTests,
  resolveRateLimitPolicies,
  setGlobalRateLimitBackendForTests,
  type RateLimitBackend,
} from '../server/rateLimiter.js';
import { SecurityStore } from '../server/securityStore.js';

function makeMockReq(
  headers: Record<string, string | string[] | undefined>,
  remoteAddress?: string
): IncomingMessage {
  return {
    headers,
    socket: { remoteAddress } as IncomingMessage['socket'],
  } as unknown as IncomingMessage;
}

class TransactionalMockFirestore {
  public readonly docs = new Map<string, Record<string, unknown>>();
  private txTail: Promise<void> = Promise.resolve();

  public collection(name: string) {
    assert.equal(name, 'auth_rate_limits');
    const docsMap = this.docs;
    return {
      doc: (id: string) => ({ id, path: `${name}/${id}` }),
      where: (field: string, op: string, val: unknown) => ({
        limit: (n: number) => ({
          get: async () => {
            const matched: Array<{ ref: { delete: () => Promise<void> } }> = [];
            for (const [docId, docVal] of docsMap.entries()) {
              if (
                field === 'expiresAtMs' &&
                op === '<=' &&
                typeof docVal.expiresAtMs === 'number' &&
                typeof val === 'number' &&
                docVal.expiresAtMs <= val
              ) {
                matched.push({
                  ref: {
                    delete: async () => {
                      docsMap.delete(docId);
                    },
                  },
                });
                if (matched.length >= n) break;
              }
            }
            return { docs: matched };
          },
        }),
      }),
    };
  }

  public async runTransaction<T>(
    fn: (tx: {
      get: (ref: { id: string }) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
      set: (ref: { id: string }, data: Record<string, unknown>) => void;
    }) => Promise<T>
  ): Promise<T> {
    // Serialize read-modify-write commits just like Firestore optimistic transaction locks
    const prev = this.txTail;
    let release!: () => void;
    this.txTail = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      const stagedWrites = new Map<string, Record<string, unknown>>();
      const tx = {
        get: async (ref: { id: string }) => {
          // Yield to microtask/timer queue so concurrent requests genuinely interleave before lock release
          await new Promise((r) => setTimeout(r, 2));
          const val = this.docs.get(ref.id);
          return {
            exists: val !== undefined,
            data: () => (val ? { ...val } : undefined),
          };
        },
        set: (ref: { id: string }, data: Record<string, unknown>) => {
          stagedWrites.set(ref.id, { ...data });
        },
      };
      const out = await fn(tx);
      for (const [k, v] of stagedWrites.entries()) {
        this.docs.set(k, v);
      }
      return out;
    } finally {
      release();
    }
  }
}

async function reqJson(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

function solveSvgCaptcha(svg: string): string {
  const matches = Array.from(
    String(svg || '').matchAll(/<text[^>]*x="([\d.]+)"[^>]*>([^<]+)<\/text>/g)
  ).map((m) => ({ x: Number(m[1]), ch: m[2] }));
  matches.sort((a, b) => a.x - b.x);
  return matches.map((m) => m.ch).join('').trim();
}

test('1-4. Client IP extraction rejects spoofed XFF, handles missing/malformed headers safely, and canonicalizes IPv4/IPv6/mapped IPv6', async () => {
  const originalEnv = { ...process.env };
  try {
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    delete process.env.TRUSTED_PROXY_IPS;

    // 1. Non-Vercel direct socket mode MUST ignore arbitrary X-Forwarded-For headers
    const spoofedDirectReq = makeMockReq(
      { 'x-forwarded-for': '198.51.100.1, 203.0.113.99' },
      '192.0.2.44'
    );
    const directInfo = extractClientIp(spoofedDirectReq);
    assert.equal(directInfo.ip, '192.0.2.44');
    assert.equal(directInfo.verified, true);
    assert.equal(directInfo.source, 'socket');
    assert.equal(getClientIp(spoofedDirectReq), '192.0.2.44');

    // Non-Vercel with explicitly trusted proxy allowlist ignores spoofed leftmost entries and picks rightmost non-proxy hop
    process.env.TRUSTED_PROXY_IPS = '10.0.0.5';
    const trustedProxyReq = makeMockReq(
      { 'x-forwarded-for': '8.8.8.8, 198.51.100.77, 10.0.0.5' },
      '10.0.0.5'
    );
    const trustedInfo = extractClientIp(trustedProxyReq);
    assert.equal(trustedInfo.ip, '198.51.100.77');
    assert.equal(trustedInfo.verified, true);
    assert.equal(trustedInfo.source, 'trusted-proxy-forwarded-for');
    delete process.env.TRUSTED_PROXY_IPS;

    // 2. Vercel mode trusts authoritative x-vercel-forwarded-for or rightmost x-forwarded-for (NEVER index 0)
    process.env.VERCEL = '1';
    const spoofedVercelXff = makeMockReq(
      { 'x-forwarded-for': '1.2.3.4, 5.6.7.8, 198.51.100.10' },
      '::ffff:127.0.0.1'
    );
    const vXffInfo = extractClientIp(spoofedVercelXff);
    assert.equal(vXffInfo.ip, '198.51.100.10');
    assert.equal(vXffInfo.source, 'x-forwarded-for');
    assert.equal(vXffInfo.rateLimitIdentity, 'ip:198.51.100.10');

    const vercelHdrReq = makeMockReq(
      {
        'x-forwarded-for': '9.9.9.9, 10.10.10.10',
        'x-vercel-forwarded-for': '203.0.113.25',
      },
      '127.0.0.1'
    );
    const vAuthInfo = extractClientIp(vercelHdrReq);
    assert.equal(vAuthInfo.ip, '203.0.113.25');
    assert.equal(vAuthInfo.source, 'vercel-forwarded-for');

    // 3. Missing or malformed IP header on Vercel safely falls back without trusting garbage
    const missingVercelReq = makeMockReq({}, '127.0.0.1');
    const missingInfo = extractClientIp(missingVercelReq);
    assert.equal(missingInfo.ip, 'unknown');
    assert.equal(missingInfo.verified, false);
    assert.equal(missingInfo.source, 'fallback');
    assert.equal(missingInfo.rateLimitIdentity, 'unverified:fallback');

    const malformedReq = makeMockReq(
      {
        'x-vercel-forwarded-for': 'not-an-ip, 999.999.999.999',
        'x-real-ip': 'evil.host\r\n',
        'x-forwarded-for': 'javascript:alert(1)',
      },
      'bad-socket-val'
    );
    const malformedInfo = extractClientIp(malformedReq);
    assert.equal(malformedInfo.ip, 'unknown');
    assert.equal(malformedInfo.verified, false);
    assert.equal(malformedInfo.rateLimitIdentity, 'unverified:fallback');

    // 4. Canonical normalization across IPv4, IPv4:port, IPv4-mapped IPv6, IPv6, and [IPv6]:port
    assert.equal(normalizeIpAddress('203.0.113.5:54321'), '203.0.113.5');
    assert.equal(normalizeIpAddress('::ffff:203.0.113.5'), '203.0.113.5');
    assert.equal(normalizeIpAddress('0000:0000:0000:0000:0000:ffff:cb00:7105'), '203.0.113.5');
    assert.equal(normalizeIpAddress('[2001:0db8:0000:0000::0001]:443'), '2001:db8::1');
    assert.equal(normalizeIpAddress('2001:DB8::1%eth0'), '2001:db8::1');

    // Verify equivalent IPv4 & IPv4-mapped IPv6 map to the exact same rate-limit bucket key
    const backend = new BoundedMemoryRateLimitBackend();
    const policy = resolveRateLimitPolicies(4).auth_login_credentials;
    delete process.env.VERCEL;
    for (let i = 0; i < 4; i += 1) {
      const r = await evaluateRequestRateLimit({
        req: makeMockReq({}, i % 2 === 0 ? '198.51.100.7' : '::ffff:198.51.100.7'),
        policy,
        backend,
      });
      assert.equal(r.allowed, true);
    }
    const fifth = await evaluateRequestRateLimit({
      req: makeMockReq({}, '0:0:0:0:0:ffff:198.51.100.7'),
      policy,
      backend,
    });
    assert.equal(fifth.allowed, false);
  } finally {
    process.env = originalEnv;
  }
});

test('1 & 5-6. Spoofed XFF ignored by Express app & Vercel CAPTCHA fast-path enforces distributed 429 without booting Express', async () => {
  const originalEnv = { ...process.env };
  const prevApp = (globalThis as Record<string, unknown>).__munApp;
  const prevStore = (globalThis as Record<string, unknown>).__munStore;
  const mockFs = new TransactionalMockFirestore();
  const sharedBackend = new FirestoreRateLimitBackend(async () => mockFs as unknown as Firestore);

  try {
    // First test direct non-Vercel Express app with changing XFF headers
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    const store = new SecurityStore();
    const app = createApp(store, {
      enableRateLimit: true,
      maxAuthRequestsPerMinute: 3,
      maxCaptchaRequestsPerMinute: 3,
      rateLimitBackend: sharedBackend,
    });
    assert.equal(app.get('trust proxy'), false);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      for (let i = 1; i <= 3; i += 1) {
        const res = await reqJson(baseUrl, 'GET', '/api/auth/captcha', undefined, {
          'X-Forwarded-For': `198.51.100.${i}, 203.0.113.${i}`,
        });
        assert.equal(res.status, 200);
        assert.equal(res.body.success, true);
      }
      // 4th request with yet another spoofed XFF MUST STILL BE BLOCKED with 429
      const blocked = await reqJson(baseUrl, 'GET', '/api/auth/captcha', undefined, {
        'X-Forwarded-For': '1.1.1.1, 8.8.8.8',
      });
      assert.equal(blocked.status, 429);
      assert.equal(blocked.body.success, false);
      assert.ok(blocked.headers.get('retry-after'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Now test compiled Vercel handler GET /api/auth/captcha fast-path directly
    mockFs.docs.clear();
    (globalThis as Record<string, unknown>).__munApp = undefined;
    (globalThis as Record<string, unknown>).__munStore = undefined;
    process.env.NODE_ENV = 'production';
    process.env.VERCEL = '1';
    setGlobalRateLimitBackendForTests(sharedBackend);

    const { default: serverlessHandler } = await import('../api/index.js');
    const vServer = http.createServer((req, res) => {
      void serverlessHandler(req, res);
    });
    await new Promise<void>((resolve) => vServer.listen(0, '127.0.0.1', resolve));
    const vUrl = `http://127.0.0.1:${(vServer.address() as AddressInfo).port}`;

    try {
      // Simulate an attacker rotating leftmost XFF while Vercel edge appends real client IP 198.51.100.88
      const captchaLimit = resolveRateLimitPolicies().captcha_fetch.maxRequests;
      for (let i = 1; i <= captchaLimit; i += 1) {
        const res = await reqJson(vUrl, 'GET', '/api/index?__path=/api/auth/captcha', undefined, {
          'x-forwarded-for': `10.9.8.${i}, 198.51.100.88`,
        });
        assert.equal(res.status, 200);
        assert.ok(res.body.data.challengeId.startsWith('cap1.'));
        assert.equal((globalThis as Record<string, unknown>).__munApp, undefined);
      }
      const fastBlocked = await reqJson(vUrl, 'GET', '/api/index?__path=/api/auth/captcha', undefined, {
        'x-forwarded-for': '203.0.113.200, 198.51.100.88',
      });
      assert.equal(fastBlocked.status, 429);
      assert.equal(fastBlocked.body.success, false);
      assert.equal(fastBlocked.body.data, null);
      assert.equal((globalThis as Record<string, unknown>).__munApp, undefined);
      assert.ok(fastBlocked.headers.get('retry-after'));
    } finally {
      await new Promise<void>((resolve) => vServer.close(() => resolve()));
    }
  } finally {
    setGlobalRateLimitBackendForTests(undefined);
    process.env = originalEnv;
    (globalThis as Record<string, unknown>).__munApp = prevApp;
    (globalThis as Record<string, unknown>).__munStore = prevStore;
  }
});

test('7-11. Every auth, OTP, TOTP, password reset, and public appointment OTP route enforces its own 429 policy scope', async () => {
  const store = new SecurityStore();
  const phase03Store = new Phase03Store();
  const backend = new BoundedMemoryRateLimitBackend();
  const app = createApp(store, {
    enableRateLimit: true,
    maxAuthRequestsPerMinute: 2,
    maxCaptchaRequestsPerMinute: 2,
    phase03Store,
    rateLimitBackend: backend,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const checkEndpointLimit = async (method: string, path: string, payload?: unknown) => {
      const r1 = await reqJson(baseUrl, method, path, payload);
      const r2 = await reqJson(baseUrl, method, path, payload);
      assert.notEqual(r1.status, 429, `${method} ${path} req 1 must not be 429`);
      assert.notEqual(r2.status, 429, `${method} ${path} req 2 must not be 429`);
      const r3 = await reqJson(baseUrl, method, path, payload);
      assert.equal(r3.status, 429, `${method} ${path} req 3 must return 429`);
      assert.equal(r3.body.success, false);
      assert.ok(r3.headers.get('x-ratelimit-limit'));
      assert.equal(r3.headers.get('x-ratelimit-remaining'), '0');
    };

    // 7. /api/auth/login-credentials (and check /api/auth/login-credentials throttle doesn't consume /api/auth/captcha)
    await checkEndpointLimit('POST', '/api/auth/login-credentials', {
      userId: 'MC2627110002',
      password: 'WrongPassword#123',
    });

    // 8. /api/auth/verify-captcha (separate scope still has full quota after login-credentials exhausted)
    await checkEndpointLimit('POST', '/api/auth/verify-captcha', {
      challengeId: 'missing_ch',
      captchaId: 'missing_cap',
      captchaAnswer: 'ABCDE',
    });

    // 9. OTP routes: send-otp, resend-otp, verify-sms-otp
    await checkEndpointLimit('POST', '/api/auth/send-otp', { challengeId: 'missing_ch' });
    // Note send-otp & resend-otp share auth_otp_send scope (already exhausted -> immediate 429)
    const resendAfterSend = await reqJson(baseUrl, 'POST', '/api/auth/resend-otp', {
      challengeId: 'missing_ch',
    });
    assert.equal(resendAfterSend.status, 429);

    await checkEndpointLimit('POST', '/api/auth/verify-sms-otp', {
      challengeId: 'missing_ch',
      otp: '123456',
    });

    // 10. /api/auth/verify-totp
    await checkEndpointLimit('POST', '/api/auth/verify-totp', {
      challengeId: 'missing_ch',
      code: '123456',
    });

    // 11. /api/auth/forgot-password & /api/auth/reset-password (share auth_password_reset scope)
    await checkEndpointLimit('POST', '/api/auth/forgot-password', { userId: 'UNKNOWN_USER' });
    const resetAfterForgot = await reqJson(baseUrl, 'POST', '/api/auth/reset-password', {
      challengeId: 'bad',
      otp: '123456',
      newPassword: 'StrongPassword@999',
      confirmPassword: 'StrongPassword@999',
    });
    assert.equal(resetAfterForgot.status, 429);

    // Public appointment OTP route (15/10min) also ignores spoofed XFF and enforces 429
    const pubLimit = resolveRateLimitPolicies().public_appointment_otp.maxRequests;
    for (let i = 0; i < pubLimit; i += 1) {
      const r = await reqJson(
        baseUrl,
        'POST',
        '/api/public/appointments/otp/send',
        { mobile: 'invalid', serviceId: '', bookingSessionId: '' },
        { 'X-Forwarded-For': `198.51.100.${i + 10}` }
      );
      assert.equal(r.status, 400);
    }
    const pubBlocked = await reqJson(
      baseUrl,
      'POST',
      '/api/public/appointments/otp/send',
      { mobile: 'invalid', serviceId: '', bookingSessionId: '' },
      { 'X-Forwarded-For': '203.0.113.250' }
    );
    assert.equal(pubBlocked.status, 429);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('12-13. Multi-instance shared FirestoreRateLimitBackend shares counters and prevents concurrent burst race bypasses', async () => {
  const mockFs = new TransactionalMockFirestore();
  const backendA = new FirestoreRateLimitBackend(async () => mockFs as unknown as Firestore);
  const backendB = new FirestoreRateLimitBackend(async () => mockFs as unknown as Firestore);

  const appA = createApp(new SecurityStore(), {
    enableRateLimit: true,
    maxAuthRequestsPerMinute: 4,
    rateLimitBackend: backendA,
  });
  const appB = createApp(new SecurityStore(), {
    enableRateLimit: true,
    maxAuthRequestsPerMinute: 4,
    rateLimitBackend: backendB,
  });

  const srvA = http.createServer(appA);
  const srvB = http.createServer(appB);
  await new Promise<void>((resolve) => srvA.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => srvB.listen(0, '127.0.0.1', resolve));
  const urlA = `http://127.0.0.1:${(srvA.address() as AddressInfo).port}`;
  const urlB = `http://127.0.0.1:${(srvB.address() as AddressInfo).port}`;

  try {
    // 12. Split 4 requests evenly across Instance A (2) and Instance B (2) -> 5th on Instance B MUST return 429
    for (const targetUrl of [urlA, urlB, urlA, urlB]) {
      const r = await reqJson(targetUrl, 'POST', '/api/auth/login-credentials', {
        userId: 'BAD',
        password: 'BAD',
      });
      assert.equal(r.status, 401);
    }
    const fifthOnB = await reqJson(urlB, 'POST', '/api/auth/login-credentials', {
      userId: 'BAD',
      password: 'BAD',
    });
    assert.equal(fifthOnB.status, 429);

    // 13. Concurrent burst of 12 simultaneous requests across Instance A & B on auth_totp_verify (limit=4)
    const burst = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        reqJson(idx % 2 === 0 ? urlA : urlB, 'POST', '/api/auth/verify-totp', {
          challengeId: 'missing',
          code: '123456',
        })
      )
    );
    const allowedCount = burst.filter((r) => r.status !== 429).length;
    const blockedCount = burst.filter((r) => r.status === 429).length;
    assert.equal(allowedCount, 4, 'Transactional backend must admit exactly 4 concurrent burst requests');
    assert.equal(blockedCount, 8, 'Transactional backend must block all 8 excess concurrent requests');

    // Verify stored key never leaks plaintext IP as document ID
    for (const [docId, docVal] of mockFs.docs.entries()) {
      assert.ok(docId.startsWith('rl_'));
      assert.ok(!docId.includes('127.0.0.1'));
      assert.ok(docVal.expiresAt instanceof Date);
    }
  } finally {
    await new Promise<void>((resolve) => srvA.close(() => resolve()));
    await new Promise<void>((resolve) => srvB.close(() => resolve()));
  }
});

test('14. Window expiry resets counters cleanly & bounded memory backend enforces 5000-bucket ceiling', async () => {
  const mockFs = new TransactionalMockFirestore();
  const backend = new FirestoreRateLimitBackend(async () => mockFs as unknown as Firestore);
  const policy = {
    scope: 'auth_login_credentials' as const,
    maxRequests: 2,
    windowMs: 1000,
    message: 'Too many attempts',
  };
  const start = 1_700_000_000_000;

  assert.equal(
    (await evaluateRequestRateLimit({ req: makeMockReq({}, '203.0.113.55'), policy, backend, nowMs: start })).allowed,
    true
  );
  assert.equal(
    (await evaluateRequestRateLimit({ req: makeMockReq({}, '203.0.113.55'), policy, backend, nowMs: start + 100 })).allowed,
    true
  );
  assert.equal(
    (await evaluateRequestRateLimit({ req: makeMockReq({}, '203.0.113.55'), policy, backend, nowMs: start + 200 })).allowed,
    false
  );

  // After window expires (+1005ms), counter resets and allows requests again
  const afterExpiry = await evaluateRequestRateLimit({
    req: makeMockReq({}, '203.0.113.55'),
    policy,
    backend,
    nowMs: start + 1005,
  });
  assert.equal(afterExpiry.allowed, true);
  assert.equal(afterExpiry.count, 1);

  // Bounded memory eviction check
  const backingMap = new Map<string, { count: number; resetAt: number }>();
  const memBackend = new BoundedMemoryRateLimitBackend(backingMap);
  for (let i = 0; i < 5120; i += 1) {
    await memBackend.consume({
      scope: 'captcha_fetch',
      identity: `ip:198.51.100.${i % 250}:${i}`,
      limit: 10,
      windowMs: 60_000,
      nowMs: start,
    });
  }
  assert.ok(backingMap.size <= 5000, `Expected <= 5000 buckets, got ${backingMap.size}`);
  assert.ok(buildRateLimitBucketKey('captcha_fetch', 'ip:1.2.3.4').startsWith('rl_'));
  resetGlobalMemoryRateLimiterForTests();
});

test('15. Storage outage fails closed with 503 AND legitimate 4-layer auth succeeds end-to-end with rate limiting enabled', async () => {
  // Part A: Failing rate-limit storage backend MUST fail safely (503), never silently disable protection
  const failingBackend: RateLimitBackend = {
    name: 'failing-backend',
    async consume() {
      throw new Error('Simulated Firestore connection outage');
    },
  };
  const failApp = createApp(new SecurityStore(), {
    enableRateLimit: true,
    rateLimitBackend: failingBackend,
  });
  const failSrv = http.createServer(failApp);
  await new Promise<void>((resolve) => failSrv.listen(0, '127.0.0.1', resolve));
  const failUrl = `http://127.0.0.1:${(failSrv.address() as AddressInfo).port}`;

  try {
    const outRes = await reqJson(failUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627110002',
      password: 'Manager@2026!',
    });
    assert.equal(outRes.status, 503);
    assert.equal(outRes.body.success, false);
    assert.ok(outRes.headers.get('retry-after'));
  } finally {
    await new Promise<void>((resolve) => failSrv.close(() => resolve()));
  }

  // Part B: Full legitimate 4-layer authentication flow succeeds with distributed rate limiting active
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  const store = new SecurityStore();
  const mockFs = new TransactionalMockFirestore();
  const healthyBackend = new FirestoreRateLimitBackend(async () => mockFs as unknown as Firestore);
  const app = createApp(store, {
    enableRateLimit: true,
    rateLimitBackend: healthyBackend,
  });
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  let capturedOtp = '';
  try {
    process.env.ALLOW_SANDBOX_OTP = 'false';
    process.env.FAST2SMS_API_KEY = 'mock-f2s-key-step5';
    process.env.FAST2SMS_TEMPLATE_ID = '232252';
    process.env.FAST2SMS_SENDER_ID = 'MUNCMP';

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://www.fast2sms.com/')) {
        const parsed = init?.body ? JSON.parse(String(init.body)) : {};
        capturedOtp = String(parsed.variables_values || '');
        return new Response(JSON.stringify({ return: true, request_id: 'req-step5-e2e' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const capRes = await reqJson(baseUrl, 'GET', '/api/auth/captcha');
    assert.equal(capRes.status, 200);
    const answer = solveSvgCaptcha(capRes.body.data.svg);

    const credRes = await reqJson(baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627110002',
      password: 'Manager@2026!',
    });
    assert.equal(credRes.status, 200);

    const verifyCapRes = await reqJson(baseUrl, 'POST', '/api/auth/verify-captcha', {
      challengeId: credRes.body.data.challengeId,
      captchaId: capRes.body.data.challengeId,
      captchaAnswer: answer,
    });
    assert.equal(verifyCapRes.status, 200);
    assert.match(capturedOtp, /^\d{6}$/);

    const verifyOtpRes = await reqJson(baseUrl, 'POST', '/api/auth/verify-sms-otp', {
      challengeId: verifyCapRes.body.data.challengeId,
      otp: capturedOtp,
    });
    assert.equal(verifyOtpRes.status, 200);

    const mgr = store.findUserByUserId('MC2627110002')!;
    const secret = decryptTotpSecret(mgr.totpSecretEncrypted!);
    const totp = new OTPAuth.TOTP({
      issuer: 'MUN COMPUTER',
      label: mgr.email || mgr.userId,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secret),
    });

    const totpRes = await reqJson(baseUrl, 'POST', '/api/auth/verify-totp', {
      challengeId: verifyOtpRes.body.data.challengeId,
      code: totp.generate(),
    });
    assert.equal(totpRes.status, 200);
    assert.ok(totpRes.body.data.accessToken);

    const meRes = await reqJson(baseUrl, 'GET', '/api/auth/me', undefined, {
      Authorization: `Bearer ${totpRes.body.data.accessToken}`,
    });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.data.user.userId, 'MC2627110002');
  } finally {
    globalThis.fetch = originalFetch;
    process.env = originalEnv;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});
