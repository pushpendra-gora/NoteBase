import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { getSupabaseClient } from './supabase';

export const ADMIN_COOKIE_NAME = 'notebase_admin_session';
export const COORDINATOR_COOKIE_NAME = 'notebase_coordinator_session';
export const COORDINATOR_IDLE_TIMEOUT_SECONDS = 60 * 60; // 1 hour inactivity limit

export interface SessionPayload {
  role: 'admin' | 'coordinator';
  id: string;
  name?: string;
  year?: string;
  branch?: string;
  jti?: string;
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

// In-memory login attempt tracking per IP/action (mitigates brute-force & SQLi fuzzing)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const MAX_RATE_LIMIT_ENTRIES = 2000;

export function getClientIp(req: NextRequest): string {
  const vercelIp = req.headers.get('x-vercel-forwarded-for');
  if (vercelIp) {
    const first = vercelIp.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

export const LOGIN_MAX_FAILED_ATTEMPTS = 3;
export const LOGIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function pruneLoginAttemptsIfNeeded(now: number): void {
  if (loginAttempts.size < MAX_RATE_LIMIT_ENTRIES) return;
  for (const [k, v] of loginAttempts.entries()) {
    if (now > v.resetAt) loginAttempts.delete(k);
  }
  if (loginAttempts.size >= MAX_RATE_LIMIT_ENTRIES) {
    const oldestKey = loginAttempts.keys().next().value;
    if (oldestKey) loginAttempts.delete(oldestKey);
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
  pruneLoginAttemptsIfNeeded(now);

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

export function isSafeCredentialInput(value: unknown, maxLen = 128): value is string {
  if (typeof value !== 'string') return false;
  if (value.includes('\0')) return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLen;
}

export function timingSafeEqualString(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) {
    // Compare dummy equal-length buffer so timing stays uniform
    crypto.timingSafeEqual(aBuf, aBuf);
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export async function safeReadJsonBody<T = Record<string, any>>(
  req: NextRequest
): Promise<{ ok: true; body: T } | { ok: false }> {
  try {
    const parsed = await req.json();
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
  const explicit = process.env.ADMIN_SESSION_SECRET || process.env.SESSION_SECRET;
  if (explicit && explicit.trim().length >= 16) {
    return explicit.trim();
  }

  const serverSecrets = [
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    process.env.ADMIN_DEFAULT_PASSWORD || '',
    process.env.GOOGLE_DRIVE_WEBHOOK_URL || process.env.GDRIVE_WEBHOOK_URL || '',
    process.env.GOOGLE_DRIVE_WEBHOOK_URL_2 || process.env.GDRIVE_WEBHOOK_URL_2 || '',
    process.env.GOOGLE_DRIVE_WEBHOOK_URL_3 || process.env.GDRIVE_WEBHOOK_URL_3 || '',
    process.env.SUPABASE_URL || '',
  ].map((s) => s.trim());

  const hasServerSecret = serverSecrets.some((s) => s.length > 0);
  if (!hasServerSecret) {
    if (process.env.NODE_ENV === 'production') {
      if (!warnedMissingSigningSecret) {
        warnedMissingSigningSecret = true;
        console.error(
          'Security Error: Set ADMIN_SESSION_SECRET (or SUPABASE_SERVICE_ROLE_KEY / GOOGLE_DRIVE_WEBHOOK_URL) in environment variables.'
        );
      }
      return null;
    }
    if (!warnedMissingSigningSecret) {
      warnedMissingSigningSecret = true;
      console.warn(
        '[NoteBase Auth] Using development fallback session secret. Set ADMIN_SESSION_SECRET for production.'
      );
    }
    const devSeed = `notebase-dev-seed|${process.env.NEXT_PUBLIC_SUPABASE_URL || ''}`;
    return crypto.createHash('sha256').update(devSeed).digest('hex');
  }

  const seed = [
    ...serverSecrets,
    process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  ].join('|');
  return crypto.createHash('sha256').update(seed).digest('hex');
}

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain.trim(), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(plain: string, stored: string): boolean {
  if (typeof plain !== 'string' || typeof stored !== 'string') return false;
  if (plain.includes('\0') || stored.includes('\0')) return false;

  const cleanPlain = plain.trim();
  const cleanStored = stored.trim();
  if (!cleanPlain || !cleanStored) return false;

  if (cleanStored.startsWith('scrypt$')) {
    const parts = cleanStored.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hexHash] = parts;
    try {
      const derived = crypto.scryptSync(cleanPlain, salt, 64);
      const expected = Buffer.from(hexHash, 'hex');
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  // Legacy plaintext compatibility with constant-time comparison
  return timingSafeEqualString(cleanPlain, cleanStored);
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

export function isMissingSessionColumnError(error: any): boolean {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('active_session_id') ||
    msg.includes('session_expires_at')
  );
}

function isMissingAdminCredentialsTableError(error: any): boolean {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    (msg.includes('admin_credentials') && (msg.includes('does not exist') || msg.includes('schema cache')))
  );
}

/**
 * Verifies the signed admin cookie against Supabase `admin_credentials`
 * so logged-out, renamed, or password-rotated Admin sessions are rejected across all instances.
 */
export async function verifyActiveAdminSession(req: NextRequest): Promise<SessionPayload | null> {
  const payload = getAdminSession(req);
  if (!payload || !payload.id) return null;

  const defaultAdminId = (process.env.ADMIN_DEFAULT_ID || 'admin').trim() || 'admin';
  const client = getSupabaseClient();
  if (!client) {
    return payload.id === defaultAdminId ? payload : null;
  }

  try {
    const { data, error } = await client
      .from('admin_credentials')
      .select('id, updated_at, active_session_id')
      .eq('id', payload.id)
      .limit(1)
      .maybeSingle();

    if (error) {
      if (isMissingAdminCredentialsTableError(error)) {
        return payload.id === defaultAdminId ? payload : null;
      }
      if (isMissingSessionColumnError(error)) {
        const { data: legacyRow, error: legacyErr } = await client
          .from('admin_credentials')
          .select('id, updated_at')
          .eq('id', payload.id)
          .limit(1)
          .maybeSingle();
        if (legacyErr) {
          return isMissingAdminCredentialsTableError(legacyErr) && payload.id === defaultAdminId
            ? payload
            : null;
        }
        if (!legacyRow) return null;
        if (legacyRow.updated_at && typeof payload.iat === 'number') {
          const updatedSec = Math.floor(new Date(legacyRow.updated_at).getTime() / 1000);
          if (Number.isFinite(updatedSec) && payload.iat < updatedSec - 2) {
            return null;
          }
        }
        return payload;
      }
      return null;
    }

    if (!data) return null;

    if (data.active_session_id) {
      if (!payload.jti || data.active_session_id !== payload.jti) {
        return null;
      }
    } else if (data.updated_at && typeof payload.iat === 'number') {
      const updatedSec = Math.floor(new Date(data.updated_at).getTime() / 1000);
      if (Number.isFinite(updatedSec) && payload.iat < updatedSec - 2) {
        return null;
      }
    }

    return payload;
  } catch {
    return null;
  }
}

/**
 * Verifies the signed coordinator cookie AND checks Supabase `coordinators.active_session_id`
 * so logged-out, expired, or superseded tokens can never be replayed anywhere.
 */
export async function verifyActiveCoordinatorSession(req: NextRequest): Promise<SessionPayload | null> {
  const payload = getCoordinatorSession(req);
  if (!payload || !payload.id) return null;

  const client = getSupabaseClient();
  if (!client) return null;

  try {
    const { data, error } = await client
      .from('coordinators')
      .select('id, name, status, active_session_id, session_expires_at')
      .eq('id', payload.id)
      .limit(1)
      .maybeSingle();

    if (error) {
      if (isMissingSessionColumnError(error)) {
        // Fallback check if SQL migration columns haven't been added yet
        const { data: basicCoord, error: basicErr } = await client
          .from('coordinators')
          .select('id, name, status')
          .eq('id', payload.id)
          .limit(1)
          .maybeSingle();
        if (basicErr || !basicCoord || basicCoord.status === 'Inactive') return null;
        return {
          ...payload,
          name: basicCoord.name || payload.name,
        };
      }
      return null;
    }

    if (!data || data.status === 'Inactive') return null;
    // Token without jti (legacy cookie) or logged-out session (active_session_id === null) or old superseded token
    if (!payload.jti || !data.active_session_id || data.active_session_id !== payload.jti) {
      return null;
    }
    if (data.session_expires_at && new Date(data.session_expires_at).getTime() < Date.now()) {
      return null;
    }
    return {
      ...payload,
      name: data.name || payload.name,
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

export function getStaffSession(req: NextRequest): SessionPayload | null {
  return getAdminSession(req) || getCoordinatorSession(req);
}

export function isValidGoogleScriptUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'script.google.com' || parsed.hostname === 'script.googleusercontent.com')
    );
  } catch {
    return false;
  }
}
