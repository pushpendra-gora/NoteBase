import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from './supabase';

export const ADMIN_COOKIE_NAME = 'notebase_admin_session';
export const COORDINATOR_COOKIE_NAME = 'notebase_coordinator_session';
export const ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours max session
export const COORDINATOR_IDLE_TIMEOUT_SECONDS = 60 * 60; // 1 hour inactivity limit
export const COORDINATOR_MAX_SESSION_TTL_SECONDS = 60 * 60 * 24; // 24 hours max sliding cap

const HMAC_COMPARE_KEY = crypto.randomBytes(32);
const DUMMY_SCRYPT_SALT = crypto.randomBytes(16).toString('hex');
const SCRYPT_OPTIONS = { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 } as const;

export interface SessionPayload {
  role: 'admin' | 'coordinator';
  id: string;
  name?: string;
  year?: string;
  branch?: string;
  jti?: string;
  authTime?: number;
  iat?: number;
  exp: number;
}

// In-memory revoked token store (instant local revocation + backed by DB `coordinators.active_session_id`)
const revokedSessionTokens = new Map<string, number>();

export function revokeSessionToken(jti?: string | null, expUnix?: number): void {
  if (!jti) return;
  const nowSec = Math.floor(Date.now() / 1000);
  if (revokedSessionTokens.size >= 2000) {
    for (const [k, exp] of revokedSessionTokens.entries()) {
      if (exp < nowSec) revokedSessionTokens.delete(k);
    }
  }
  revokedSessionTokens.set(jti, expUnix && expUnix > nowSec ? expUnix : nowSec + 60 * 60 * 24);
}

export function isSessionTokenRevoked(jti?: string | null): boolean {
  if (!jti) return false;
  const exp = revokedSessionTokens.get(jti);
  if (!exp) return false;
  if (exp < Math.floor(Date.now() / 1000)) {
    revokedSessionTokens.delete(jti);
    return false;
  }
  return true;
}

// In-memory login attempt tracking per IP/action (supplemented by Supabase `auth_rate_limits`)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const MAX_RATE_LIMIT_ENTRIES = 2000;

function sanitizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;
  return /^[a-fA-F0-9:.]+$/.test(trimmed) ? trimmed : null;
}

export function getClientIp(req: NextRequest): string {
  // Only trust Vercel platform edge headers on Vercel, or proxy headers when explicitly trusted
  if (process.env.VERCEL === '1') {
    const vercelIp = req.headers.get('x-vercel-forwarded-for');
    if (vercelIp) {
      const parts = vercelIp.split(',');
      const candidate = sanitizeIpCandidate(parts[parts.length - 1]);
      if (candidate) return candidate;
    }
  }
  if (process.env.VERCEL === '1' || process.env.TRUST_PROXY_HEADERS === '1') {
    const forwarded = req.headers.get('x-forwarded-for');
    if (forwarded) {
      const parts = forwarded.split(',');
      const rightmost = sanitizeIpCandidate(parts[parts.length - 1]);
      if (rightmost) return rightmost;
    }
    const realIp = sanitizeIpCandidate(req.headers.get('x-real-ip'));
    if (realIp) return realIp;
  }

  // Fallback to a single fixed local bucket rather than spoofable User-Agent headers
  return 'local-client';
}

export const LOGIN_MAX_FAILED_ATTEMPTS = 3;
export const LOGIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function pruneLoginAttemptsIfNeeded(now: number, maxAttempts = LOGIN_MAX_FAILED_ATTEMPTS): void {
  if (loginAttempts.size < MAX_RATE_LIMIT_ENTRIES) return;
  for (const [k, v] of loginAttempts.entries()) {
    if (now > v.resetAt) loginAttempts.delete(k);
  }
  // Never flush actively locked entries when pruning under cap pressure
  if (loginAttempts.size >= MAX_RATE_LIMIT_ENTRIES) {
    for (const [k, v] of loginAttempts.entries()) {
      if (v.count < maxAttempts) {
        loginAttempts.delete(k);
        if (loginAttempts.size < MAX_RATE_LIMIT_ENTRIES) break;
      }
    }
  }
}

export function formatRetryDuration(retryAfterSec: number): string {
  const totalSec = Math.max(1, Math.ceil(retryAfterSec));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0 && secs > 0) return `${mins}m ${secs}s`;
  if (mins > 0) return `${mins} minute${mins === 1 ? '' : 's'}`;
  return `${secs}s`;
}

export function isLoginRateLimited(
  key: string,
  maxAttempts = LOGIN_MAX_FAILED_ATTEMPTS
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (now > entry.resetAt) {
    loginAttempts.delete(key);
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= maxAttempts) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordFailedLoginAttempt(
  key: string,
  maxAttempts = LOGIN_MAX_FAILED_ATTEMPTS,
  lockoutMs = LOGIN_LOCKOUT_WINDOW_MS
): { locked: boolean; attemptsRemaining: number; retryAfterSec: number } {
  const now = Date.now();
  pruneLoginAttemptsIfNeeded(now, maxAttempts);

  const entry = loginAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    const locked = 1 >= maxAttempts;
    loginAttempts.set(key, { count: 1, resetAt: now + lockoutMs });
    return {
      locked,
      attemptsRemaining: Math.max(0, maxAttempts - 1),
      retryAfterSec: locked ? Math.ceil(lockoutMs / 1000) : 0,
    };
  }

  entry.count += 1;
  if (entry.count >= maxAttempts) {
    entry.resetAt = now + lockoutMs;
    return {
      locked: true,
      attemptsRemaining: 0,
      retryAfterSec: Math.ceil(lockoutMs / 1000),
    };
  }

  return {
    locked: false,
    attemptsRemaining: Math.max(0, maxAttempts - entry.count),
    retryAfterSec: 0,
  };
}

export function resetLoginRateLimit(key: string): void {
  loginAttempts.delete(key);
}

const rateLimitLocks = new Map<string, Promise<unknown>>();

async function withRateLimitLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = rateLimitLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const settled = next.then(
    () => undefined,
    () => undefined
  );
  rateLimitLocks.set(key, settled);
  try {
    return await next;
  } finally {
    if (rateLimitLocks.get(key) === settled) {
      rateLimitLocks.delete(key);
    }
  }
}

/**
 * Distributed persistent rate-limit check backed by Supabase `auth_rate_limits`
 * (gracefully merges with fast local in-memory tracking).
 */
export async function checkPersistentRateLimit(
  client: SupabaseClient | null,
  key: string,
  maxAttempts = LOGIN_MAX_FAILED_ATTEMPTS
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const localLimit = isLoginRateLimited(key, maxAttempts);
  if (!localLimit.allowed) {
    return localLimit;
  }
  if (!client) {
    return localLimit;
  }

  try {
    const { data, error } = await client
      .from('auth_rate_limits')
      .select('attempts, locked_until, updated_at')
      .eq('key', key)
      .limit(1)
      .maybeSingle();

    if (error || !data) {
      return localLimit;
    }

    const now = Date.now();
    const lockedUntilMs = data.locked_until ? new Date(data.locked_until).getTime() : 0;
    if (lockedUntilMs > now && (data.attempts || 0) >= maxAttempts) {
      const retryAfterSec = Math.max(1, Math.ceil((lockedUntilMs - now) / 1000));
      loginAttempts.set(key, { count: data.attempts, resetAt: lockedUntilMs });
      return { allowed: false, retryAfterSec };
    }
    if (lockedUntilMs > 0 && lockedUntilMs <= now) {
      loginAttempts.delete(key);
      await client
        .from('auth_rate_limits')
        .delete()
        .eq('key', key)
        .eq('locked_until', data.locked_until);
      return { allowed: true, retryAfterSec: 0 };
    }
    return isLoginRateLimited(key, maxAttempts);
  } catch {
    return isLoginRateLimited(key, maxAttempts);
  }
}

export async function recordPersistentFailedAttempt(
  client: SupabaseClient | null,
  key: string,
  maxAttempts = LOGIN_MAX_FAILED_ATTEMPTS,
  lockoutMs = LOGIN_LOCKOUT_WINDOW_MS
): Promise<{ locked: boolean; attemptsRemaining: number; retryAfterSec: number }> {
  return withRateLimitLock(key, async () => {
    const local = recordFailedLoginAttempt(key, maxAttempts, lockoutMs);
    if (!client) return local;

    try {
      const MAX_CAS_ATTEMPTS = 8;
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const now = Date.now();
        const { data, error } = await client
          .from('auth_rate_limits')
          .select('attempts, locked_until, updated_at')
          .eq('key', key)
          .limit(1)
          .maybeSingle();

        if (error) return local;

        if (!data) {
          const nextAttempts = Math.max(local.locked ? maxAttempts : 1, 1);
          const nextResetAt = now + lockoutMs;
          const locked = nextAttempts >= maxAttempts;

          const { error: insertErr } = await client.from('auth_rate_limits').insert({
            key,
            attempts: nextAttempts,
            locked_until: new Date(nextResetAt).toISOString(),
            updated_at: new Date(now).toISOString(),
          });

          if (!insertErr) {
            loginAttempts.set(key, { count: nextAttempts, resetAt: nextResetAt });
            return {
              locked,
              attemptsRemaining: Math.max(0, maxAttempts - nextAttempts),
              retryAfterSec: locked ? Math.ceil(lockoutMs / 1000) : 0,
            };
          }

          if (insertErr.code === '23505') {
            continue;
          }
          return local;
        }

        const existingLockedUntil = data.locked_until ? new Date(data.locked_until).getTime() : 0;
        const isWindowActive = existingLockedUntil > now;
        const prevAttempts = isWindowActive ? Number(data.attempts || 0) : 0;
        const nextAttempts = isWindowActive
          ? Math.max(local.locked ? maxAttempts : 1, prevAttempts + 1)
          : 1;
        const locked = nextAttempts >= maxAttempts;
        const nextResetAt =
          isWindowActive && !(locked && prevAttempts < maxAttempts)
            ? existingLockedUntil
            : now + lockoutMs;

        let casQuery = client
          .from('auth_rate_limits')
          .update({
            attempts: nextAttempts,
            locked_until: new Date(nextResetAt).toISOString(),
            updated_at: new Date(now).toISOString(),
          })
          .eq('key', key)
          .eq('attempts', data.attempts);
        casQuery =
          data.locked_until != null
            ? casQuery.eq('locked_until', data.locked_until)
            : casQuery.is('locked_until', null);
        const { data: casRows, error: casErr } = await casQuery.select('key');

        if (casErr) return local;

        if (Array.isArray(casRows) && casRows.length > 0) {
          loginAttempts.set(key, { count: nextAttempts, resetAt: nextResetAt });
          return {
            locked,
            attemptsRemaining: Math.max(0, maxAttempts - nextAttempts),
            retryAfterSec: locked ? Math.max(1, Math.ceil((nextResetAt - now) / 1000)) : 0,
          };
        }
      }

      return local;
    } catch {
      return local;
    }
  });
}

export async function consumePersistentRateLimitSlot(
  client: SupabaseClient | null,
  key: string,
  maxAttempts: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  return withRateLimitLock(key, async () => {
    const preCheck = await checkPersistentRateLimit(client, key, maxAttempts);
    if (!preCheck.allowed) {
      return preCheck;
    }
    recordFailedLoginAttempt(key, maxAttempts, windowMs);
    if (!client) {
      return {
        allowed: true,
        retryAfterSec: 0,
      };
    }

    try {
      const MAX_CAS_ATTEMPTS = 8;
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const now = Date.now();
        const { data, error } = await client
          .from('auth_rate_limits')
          .select('attempts, locked_until')
          .eq('key', key)
          .limit(1)
          .maybeSingle();

        if (error) break;

        if (!data) {
          const nextResetAt = now + windowMs;
          const { error: insertErr } = await client.from('auth_rate_limits').insert({
            key,
            attempts: 1,
            locked_until: new Date(nextResetAt).toISOString(),
            updated_at: new Date(now).toISOString(),
          });
          if (!insertErr) {
            loginAttempts.set(key, { count: 1, resetAt: nextResetAt });
            return { allowed: true, retryAfterSec: 0 };
          }
          if (insertErr.code === '23505') continue;
          break;
        }

        const existingLockedUntil = data.locked_until ? new Date(data.locked_until).getTime() : 0;
        const isWindowActive = existingLockedUntil > now;
        const prevAttempts = isWindowActive ? Number(data.attempts || 0) : 0;
        if (isWindowActive && prevAttempts >= maxAttempts) {
          const retryAfterSec = Math.max(1, Math.ceil((existingLockedUntil - now) / 1000));
          loginAttempts.set(key, { count: prevAttempts, resetAt: existingLockedUntil });
          return { allowed: false, retryAfterSec };
        }

        const nextAttempts = isWindowActive ? prevAttempts + 1 : 1;
        const nextResetAt = isWindowActive ? existingLockedUntil : now + windowMs;
        let casQuery = client
          .from('auth_rate_limits')
          .update({
            attempts: nextAttempts,
            locked_until: new Date(nextResetAt).toISOString(),
            updated_at: new Date(now).toISOString(),
          })
          .eq('key', key)
          .eq('attempts', data.attempts);
        casQuery =
          data.locked_until != null
            ? casQuery.eq('locked_until', data.locked_until)
            : casQuery.is('locked_until', null);
        const { data: casRows, error: casErr } = await casQuery.select('key');

        if (casErr) break;
        if (Array.isArray(casRows) && casRows.length > 0) {
          loginAttempts.set(key, { count: nextAttempts, resetAt: nextResetAt });
          return { allowed: true, retryAfterSec: 0 };
        }
      }
    } catch {}

    const localFallback = isLoginRateLimited(key, maxAttempts);
    if (!localFallback.allowed) {
      return localFallback;
    }
    return {
      allowed: true,
      retryAfterSec: 0,
    };
  });
}

export async function resetPersistentRateLimit(
  client: SupabaseClient | null,
  key: string
): Promise<void> {
  resetLoginRateLimit(key);
  if (!client) return;
  try {
    await client.from('auth_rate_limits').delete().eq('key', key);
  } catch {
    // Non-fatal cleanup
  }
}

/**
 * Atomically marks a single-use uploadInitToken JTI as consumed across serverless instances.
 * Returns true if first use (allowed), false if already consumed (replay) or DB persistence fails.
 */
export async function consumeSingleUseTokenPersistent(
  client: SupabaseClient | null,
  jti: string,
  expEpochSec?: number
): Promise<boolean> {
  if (!jti) return false;
  if (isSessionTokenRevoked(jti)) return false;

  const expiresMs =
    typeof expEpochSec === 'number' && Number.isFinite(expEpochSec)
      ? Math.max(Date.now() + 60_000, expEpochSec * 1000)
      : Date.now() + 15 * 60 * 1000;

  if (!client) {
    revokeSessionToken(jti, expEpochSec);
    return true;
  }

  const key = `upload_jti:${jti}`;
  try {
    // Best-effort prune of expired single-use JTI rows so auth_rate_limits stays compact
    await client
      .from('auth_rate_limits')
      .delete()
      .like('key', 'upload_jti:%')
      .lte('locked_until', new Date().toISOString());

    const { error } = await client.from('auth_rate_limits').insert({
      key,
      attempts: 1,
      locked_until: new Date(expiresMs).toISOString(),
      updated_at: new Date().toISOString(),
    });
    if (error) {
      return false;
    }
    revokeSessionToken(jti, expEpochSec);
    return true;
  } catch {
    return false;
  }
}

/**
 * Releases a previously reserved single-use token JTI when a transient error occurs
 * before any irreversible finalize side effect takes place.
 */
export async function releaseSingleUseTokenPersistent(
  client: SupabaseClient | null,
  jti: string
): Promise<void> {
  if (!jti) return;
  revokedSessionTokens.delete(jti);
  if (!client) return;
  try {
    await client.from('auth_rate_limits').delete().eq('key', `upload_jti:${jti}`);
  } catch {
    // Non-fatal cleanup
  }
}

export function isSafeCredentialInput(value: unknown, maxLen = 128): value is string {
  if (typeof value !== 'string') return false;
  if (value.includes('\0')) return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLen;
}

export function isStrongPassword(value: unknown, minLen = 8, maxLen = 128): value is string {
  if (typeof value !== 'string') return false;
  if (value.includes('\0')) return false;
  return value.trim().length >= minLen && value.length <= maxLen;
}

export function timingSafeEqualString(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const aMac = crypto.createHmac('sha256', HMAC_COMPARE_KEY).update(a, 'utf8').digest();
  const bMac = crypto.createHmac('sha256', HMAC_COMPARE_KEY).update(b, 'utf8').digest();
  return crypto.timingSafeEqual(aMac, bMac);
}

export async function safeReadJsonBody<T = Record<string, unknown>>(
  req: NextRequest,
  maxBytes = 256 * 1024
): Promise<{ ok: true; body: T } | { ok: false }> {
  try {
    const contentType = (req.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('application/json') && !contentType.includes('+json')) {
      return { ok: false };
    }
    const declaredLen = Number(req.headers.get('content-length') || 0);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      return { ok: false };
    }

    let raw = '';
    const reader = req.body?.getReader();
    if (reader) {
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            void reader.cancel().catch(() => {});
            return { ok: false };
          }
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        try {
          reader.releaseLock();
        } catch {}
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      raw = new TextDecoder('utf-8', { fatal: false }).decode(merged);
    } else {
      raw = await req.text();
      if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
        return { ok: false };
      }
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false };
    }
    return { ok: true, body: parsed as T };
  } catch {
    return { ok: false };
  }
}

let warnedMissingSigningSecret = false;

function getSigningSecret(): string | null {
  const explicit = (process.env.ADMIN_SESSION_SECRET || process.env.SESSION_SECRET || '').trim();
  if (explicit.length >= 32) {
    return explicit;
  }

  if (process.env.NODE_ENV === 'production') {
    if (!warnedMissingSigningSecret) {
      warnedMissingSigningSecret = true;
      console.error(
        'Security Error: ADMIN_SESSION_SECRET (>= 32 chars) is required in production.'
      );
    }
    return null;
  }

  if (explicit.length >= 16) {
    return explicit;
  }

  const devServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (devServiceKey.length >= 16) {
    return crypto.createHash('sha256').update(`notebase-dev|${devServiceKey}`).digest('hex');
  }

  if (!warnedMissingSigningSecret) {
    warnedMissingSigningSecret = true;
    console.warn(
      '[NoteBase Auth] Set ADMIN_SESSION_SECRET (>= 32 chars) in .env.local for session signing.'
    );
  }
  return null;
}

function scryptDeriveAsync(
  plain: string,
  salt: string,
  opts: { N: number; r: number; p: number; maxmem?: number }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(plain, salt, 64, opts, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export async function hashPasswordAsync(plain: string): Promise<string> {
  if (typeof plain !== 'string' || plain.includes('\0') || !plain) {
    throw new Error('Invalid password input.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptDeriveAsync(plain, salt, SCRYPT_OPTIONS)).toString('hex');
  return `$scrypt$N=${SCRYPT_OPTIONS.N},r=${SCRYPT_OPTIONS.r},p=${SCRYPT_OPTIONS.p}$${salt}$${derived}`;
}

export function isLatestPasswordHashFormat(stored: string): boolean {
  return typeof stored === 'string' && stored.startsWith(`$scrypt$N=${SCRYPT_OPTIONS.N},r=${SCRYPT_OPTIONS.r},p=${SCRYPT_OPTIONS.p}$`);
}

export async function verifyPasswordAsync(plain: string, stored: string): Promise<boolean> {
  if (typeof plain !== 'string' || typeof stored !== 'string') return false;
  if (plain.includes('\0') || stored.includes('\0')) return false;
  if (!plain || !stored.trim()) return false;

  const cleanStored = stored.trim();

  if (cleanStored.startsWith('$scrypt$')) {
    const parts = cleanStored.split('$');
    if (parts.length !== 5) return false;
    const [, , paramStr, salt, hexHash] = parts;
    const params: Record<string, number> = {};
    for (const seg of paramStr.split(',')) {
      const [k, v] = seg.split('=');
      if (k && v) params[k] = Number(v);
    }
    if (!Number.isFinite(params.N) || !Number.isFinite(params.r) || !Number.isFinite(params.p)) {
      return false;
    }
    try {
      const derived = await scryptDeriveAsync(plain, salt, {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem: 256 * 1024 * 1024,
      });
      const expected = Buffer.from(hexHash, 'hex');
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  if (cleanStored.startsWith('scrypt$')) {
    const parts = cleanStored.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hexHash] = parts;
    try {
      const derived = await scryptDeriveAsync(plain, salt, { N: 16384, r: 8, p: 1 });
      const expected = Buffer.from(hexHash, 'hex');
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  // Legacy plaintext compatibility with fixed-length HMAC comparison
  return timingSafeEqualString(plain, cleanStored);
}

export async function verifyDummyPasswordAsync(): Promise<void> {
  try {
    await scryptDeriveAsync('notebase-dummy-timing-guard', DUMMY_SCRYPT_SALT, SCRYPT_OPTIONS);
  } catch {
    // Ignore
  }
}

export function createSignedSessionToken(
  role: 'admin' | 'coordinator',
  claims: Omit<SessionPayload, 'role' | 'exp' | 'iat'>,
  ttlSeconds = 60 * 60 * 24 * 7
): string {
  const secret = getSigningSecret();
  if (!secret) {
    throw new Error('Server session signing secret is not configured.');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    ...claims,
    jti: claims.jti || crypto.randomBytes(16).toString('hex'),
    iat: nowSec,
    role,
    exp: nowSec + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySignedSessionToken(
  token: string | undefined | null,
  expectedRole?: 'admin' | 'coordinator'
): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;

  const secret = getSigningSecret();
  if (!secret) return null;

  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(encoded)
      .digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (isSessionTokenRevoked(payload.jti)) {
      return null;
    }
    if (expectedRole && payload.role !== expectedRole) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function isMissingSessionColumnError(error: unknown): boolean {
  const errObj = error as { message?: unknown; code?: unknown } | null;
  const msg = String(errObj?.message || '').toLowerCase();
  const code = String(errObj?.code || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('active_session_id') ||
    msg.includes('session_expires_at')
  );
}

/**
 * Fail-closed verification of the signed admin cookie against Supabase `admin_credentials`.
 */
export async function verifyActiveAdminSession(req: NextRequest): Promise<SessionPayload | null> {
  const payload = getAdminSession(req);
  if (!payload || !payload.id || !payload.jti) return null;

  const client = getSupabaseClient();
  if (!client) return null;

  try {
    let { data, error } = await client
      .from('admin_credentials')
      .select('id, active_session_id, session_expires_at')
      .eq('id', payload.id)
      .limit(1)
      .maybeSingle();

    if (error && isMissingSessionColumnError(error)) {
      const legacy = await client
        .from('admin_credentials')
        .select('id, active_session_id')
        .eq('id', payload.id)
        .limit(1)
        .maybeSingle();
      data = legacy.data ? { ...legacy.data, session_expires_at: null } : null;
      error = legacy.error;
    }

    if (error || !data) {
      return null;
    }

    if (!data.active_session_id || data.active_session_id !== payload.jti) {
      return null;
    }

    if (data.session_expires_at && new Date(data.session_expires_at).getTime() < Date.now()) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

/**
 * Fail-closed verification of the signed coordinator cookie against Supabase `coordinators.active_session_id`
 * so logged-out, expired, or superseded tokens can never be replayed anywhere.
 */
export async function verifyActiveCoordinatorSession(req: NextRequest): Promise<SessionPayload | null> {
  const payload = getCoordinatorSession(req);
  if (!payload || !payload.id || !payload.jti) return null;

  const client = getSupabaseClient();
  if (!client) return null;

  try {
    let { data, error } = await client
      .from('coordinators')
      .select('id, name, year, branch, status, active_session_id, session_expires_at')
      .eq('id', payload.id)
      .limit(1)
      .maybeSingle();

    if (error && isMissingSessionColumnError(error)) {
      const legacy = await client
        .from('coordinators')
        .select('id, name, year, branch, status, active_session_id')
        .eq('id', payload.id)
        .limit(1)
        .maybeSingle();
      data = legacy.data ? { ...legacy.data, session_expires_at: null } : null;
      error = legacy.error;
    }

    if (error || !data || data.status === 'Inactive') return null;
    if (!data.active_session_id || data.active_session_id !== payload.jti) {
      return null;
    }
    if (data.session_expires_at && new Date(data.session_expires_at).getTime() < Date.now()) {
      return null;
    }
    return {
      ...payload,
      name: data.name || payload.name,
      year: data.year || payload.year,
      branch: data.branch || payload.branch,
    };
  } catch {
    return null;
  }
}

export async function verifyActiveStaffSession(req: NextRequest): Promise<SessionPayload | null> {
  const admin = await verifyActiveAdminSession(req);
  if (admin) return admin;
  return verifyActiveCoordinatorSession(req);
}

export function getAdminSession(req: NextRequest): SessionPayload | null {
  const token = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  return verifySignedSessionToken(token, 'admin');
}

export function getCoordinatorSession(req: NextRequest): SessionPayload | null {
  const token = req.cookies.get(COORDINATOR_COOKIE_NAME)?.value;
  return verifySignedSessionToken(token, 'coordinator');
}

export function isValidGoogleScriptUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'script.google.com') {
      return false;
    }
    // Reject empty/dot segments; support both personal (/macros/s/<id>/exec) and Google Workspace (/a/macros/<domain>/s/<id>/exec)
    if (parsed.pathname.includes('..')) {
      return false;
    }
    return /^\/(?:a\/(?:macros\/[a-zA-Z0-9.-]+\/|[a-zA-Z0-9.-]+\/macros\/)|macros\/)s\/[a-zA-Z0-9_-]+\/exec$/.test(
      parsed.pathname
    );
  } catch {
    return false;
  }
}
