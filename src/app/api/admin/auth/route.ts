import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/supabase';
import {
  ADMIN_COOKIE_NAME,
  ADMIN_SESSION_TTL_SECONDS,
  checkPersistentRateLimit,
  consumePersistentRateLimitSlot,
  createSignedSessionToken,
  formatRetryDuration,
  getAdminSession,
  getClientIp,
  hashPasswordAsync,
  isLatestPasswordHashFormat,
  isMissingSessionColumnError,
  isSafeCredentialInput,
  isStrongPassword,
  recordPersistentFailedAttempt,
  resetPersistentRateLimit,
  revokeSessionToken,
  safeReadJsonBody,
  timingSafeEqualString,
  verifyActiveAdminSession,
  verifyDummyPasswordAsync,
  verifyPasswordAsync,
} from '@/lib/serverAuth';
import { notifyAdminLoginAttempt } from '@/lib/telegramAlert';

export const dynamic = 'force-dynamic';

/**
 * Upgrades legacy plaintext or older-cost scrypt hashes to latest PHC scrypt format on successful login.
 */
async function upgradeAdminPasswordHash(
  client: NonNullable<ReturnType<typeof getSupabaseClient>>,
  rowId: string,
  plainPassword: string,
  storedPassword: string
): Promise<void> {
  if (isLatestPasswordHashFormat(storedPassword)) return;
  try {
    const hashed = await hashPasswordAsync(plainPassword);
    await client
      .from('admin_credentials')
      .update({
        password: hashed,
        updated_at: new Date().toISOString(),
      })
      .eq('id', rowId);
  } catch {
    // Non-fatal hash upgrade
  }
}

async function getAdminRowFromDb(
  client: NonNullable<ReturnType<typeof getSupabaseClient>>,
  targetAdminId?: string
): Promise<{ row: { id: string; password: string } | null; tableHasAnyRow: boolean }> {
  if (targetAdminId) {
    const { data: exactRow, error: exactErr } = await client
      .from('admin_credentials')
      .select('id, password')
      .eq('id', targetAdminId)
      .limit(1)
      .maybeSingle();

    if (exactErr) {
      throw new Error('Database error reading admin credentials.');
    }
    if (exactRow?.id && exactRow?.password) {
      return {
        row: { id: String(exactRow.id).trim(), password: String(exactRow.password) },
        tableHasAnyRow: true,
      };
    }
  }

  const { data, error } = await client
    .from('admin_credentials')
    .select('id, password')
    .order('id', { ascending: true })
    .limit(1);

  if (error) {
    throw new Error('Database error reading admin credentials.');
  }

  if (Array.isArray(data) && data.length > 0 && data[0]?.id && data[0]?.password) {
    return {
      row: targetAdminId ? null : { id: String(data[0].id).trim(), password: String(data[0].password) },
      tableHasAnyRow: true,
    };
  }

  // First-time bootstrap strictly when table is genuinely empty AND ADMIN_DEFAULT_PASSWORD (>= 8 chars) is explicitly set
  const defaultId = (process.env.ADMIN_DEFAULT_ID || 'admin').trim() || 'admin';
  const bootstrapPass = (process.env.ADMIN_DEFAULT_PASSWORD || '').trim();
  if (!isStrongPassword(bootstrapPass, 8)) {
    return { row: null, tableHasAnyRow: false };
  }

  const hashedDefault = await hashPasswordAsync(bootstrapPass);
  const { error: seedErr } = await client.from('admin_credentials').upsert({
    id: defaultId,
    password: hashedDefault,
    updated_at: new Date().toISOString(),
  });
  if (seedErr) {
    return { row: null, tableHasAnyRow: false };
  }
  const bootstrapped = { id: defaultId, password: hashedDefault };
  return {
    row: !targetAdminId || bootstrapped.id === targetAdminId ? bootstrapped : null,
    tableHasAnyRow: true,
  };
}

function setAdminSessionCookie(response: NextResponse, signedToken: string) {
  response.cookies.set({
    name: ADMIN_COOKIE_NAME,
    value: signedToken,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: ADMIN_SESSION_TTL_SECONDS,
  });
}

/**
 * POST handler for Admin Login and Password Change
 * NEVER exposes passwords to the client JavaScript bundle!
 */
export async function POST(req: NextRequest) {
  try {
    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid request payload.' }, { status: 400 });
    }
    const { action, id, newId, password, currentPassword, newPassword } = parsed.body;

    // 1. ACTION: LOGIN
    if (action === 'login') {
      if (!isSafeCredentialInput(id, 64) || !isSafeCredentialInput(password, 128)) {
        return NextResponse.json(
          { success: false, error: 'Please enter valid Admin ID and Password.' },
          { status: 400 }
        );
      }

      const client = getSupabaseClient();
      if (!client) {
        return NextResponse.json(
          { success: false, error: 'Database service is unavailable. Verify server environment configuration.' },
          { status: 503 }
        );
      }

      const cleanId = id.trim();
      const ipKey = `admin-login:${getClientIp(req)}`;
      const accountKey = `admin-login-id:${getClientIp(req)}:${cleanId.toLowerCase()}`;
      const globalAccountKey = `admin-login-global:${cleanId.toLowerCase()}`;
      const GLOBAL_ADMIN_MAX_ATTEMPTS = 20;
      const [ipLimit, accountLimit, globalLimit, burstLimit] = await Promise.all([
        checkPersistentRateLimit(client, ipKey),
        checkPersistentRateLimit(client, accountKey),
        checkPersistentRateLimit(client, globalAccountKey, GLOBAL_ADMIN_MAX_ATTEMPTS),
        consumePersistentRateLimitSlot(client, `admin-burst:${getClientIp(req)}`, 6, 30_000),
      ]);
      if (!ipLimit.allowed || !accountLimit.allowed || !globalLimit.allowed || !burstLimit.allowed) {
        const retrySec = Math.max(
          ipLimit.retryAfterSec || 0,
          accountLimit.retryAfterSec || 0,
          globalLimit.retryAfterSec || 0,
          burstLimit.retryAfterSec || 0
        );
        await notifyAdminLoginAttempt(req, {
          success: false,
          adminId: cleanId,
          outcome: 'rate_limited',
          detail: `Login attempt throttled (${formatRetryDuration(retrySec)} remaining).`,
        });
        return NextResponse.json(
          {
            success: false,
            error: `Too many wrong login attempts. Please try again after ${formatRetryDuration(retrySec)}.`,
          },
          { status: 429 }
        );
      }

      const { row: creds, tableHasAnyRow } = await getAdminRowFromDb(client, cleanId);
      if (!tableHasAnyRow) {
        await notifyAdminLoginAttempt(req, {
          success: false,
          adminId: cleanId,
          outcome: 'db_uninitialized',
          detail: 'Admin account not initialized in database.',
        });
        return NextResponse.json(
          { success: false, error: 'Admin account is not initialized in database.' },
          { status: 503 }
        );
      }

      const isIdMatch = Boolean(creds && timingSafeEqualString(cleanId, creds.id));
      const isPassMatch =
        isIdMatch && creds
          ? await verifyPasswordAsync(password, creds.password)
          : (await verifyDummyPasswordAsync(), false);

      if (!isIdMatch || !isPassMatch || !creds) {
        const [ipAttempt, accountAttempt, globalAttempt] = await Promise.all([
          recordPersistentFailedAttempt(client, ipKey),
          recordPersistentFailedAttempt(client, accountKey),
          recordPersistentFailedAttempt(client, globalAccountKey, GLOBAL_ADMIN_MAX_ATTEMPTS),
        ]);
        if (ipAttempt.locked || accountAttempt.locked || globalAttempt.locked) {
          const retrySec = Math.max(
            ipAttempt.retryAfterSec || 0,
            accountAttempt.retryAfterSec || 0,
            globalAttempt.retryAfterSec || 0
          );
          await notifyAdminLoginAttempt(req, {
            success: false,
            adminId: cleanId,
            outcome: 'wrong_credentials_locked',
            detail: `Invalid Admin ID/Password triggered lockout (${formatRetryDuration(retrySec)}).`,
          });
          return NextResponse.json(
            {
              success: false,
              error: `Too many incorrect login attempts. Please try again after ${formatRetryDuration(retrySec)}.`,
            },
            { status: 429 }
          );
        }
        await notifyAdminLoginAttempt(req, {
          success: false,
          adminId: cleanId,
          outcome: 'wrong_credentials',
          detail: `Invalid Admin ID or Password (${ipAttempt.attemptsRemaining} attempt(s) remaining on IP).`,
        });
        return NextResponse.json(
          {
            success: false,
            error: 'Invalid Admin ID or Password.',
          },
          { status: 401 }
        );
      }

      await Promise.all([
        resetPersistentRateLimit(client, ipKey),
        resetPersistentRateLimit(client, accountKey),
        resetPersistentRateLimit(client, globalAccountKey),
        upgradeAdminPasswordHash(client, creds.id, password, creds.password),
      ]);

      const newSessionJti = crypto.randomBytes(16).toString('hex');
      const signedAdminToken = createSignedSessionToken(
        'admin',
        { id: creds.id, jti: newSessionJti },
        ADMIN_SESSION_TTL_SECONDS
      );

      const expiresAtIso = new Date(Date.now() + ADMIN_SESSION_TTL_SECONDS * 1000).toISOString();
      let { data: updatedSessRows, error: sessErr } = await client
        .from('admin_credentials')
        .update({ active_session_id: newSessionJti, session_expires_at: expiresAtIso })
        .eq('id', creds.id)
        .select('id');
      if (sessErr && isMissingSessionColumnError(sessErr)) {
        const legacySess = await client
          .from('admin_credentials')
          .update({ active_session_id: newSessionJti })
          .eq('id', creds.id)
          .select('id');
        updatedSessRows = legacySess.data;
        sessErr = legacySess.error;
      }
      if (sessErr || !updatedSessRows || updatedSessRows.length === 0) {
        console.error('Admin session persistence error:', sessErr?.message || 'Admin row not found');
        await notifyAdminLoginAttempt(req, {
          success: false,
          adminId: creds.id,
          outcome: 'session_error',
          detail: 'Credentials matched, but database session write failed.',
        });
        return NextResponse.json({ success: false, error: 'Failed to establish session.' }, { status: 500 });
      }

      await notifyAdminLoginAttempt(req, {
        success: true,
        adminId: creds.id,
        outcome: 'success',
        detail: 'Authenticated & Admin session cookie issued.',
      });

      const response = NextResponse.json({
        success: true,
        adminId: creds.id,
      });
      setAdminSessionCookie(response, signedAdminToken);
      return response;
    }

    // 2. ACTION: UPDATE PROFILE / CHANGE ADMIN ID & PASSWORD (Requires active verified admin session)
    if (action === 'change-password' || action === 'update-profile') {
      const session = await verifyActiveAdminSession(req);
      if (!session) {
        return NextResponse.json(
          { success: false, error: 'Unauthorized. Please sign in as Admin first.' },
          { status: 401 }
        );
      }

      const client = getSupabaseClient();
      if (!client) {
        return NextResponse.json(
          { success: false, error: 'Database service is unavailable.' },
          { status: 503 }
        );
      }

      const pwRateKey = `admin-pwchange:${session.id}`;
      const pwLimit = await checkPersistentRateLimit(client, pwRateKey, 5);
      if (!pwLimit.allowed) {
        return NextResponse.json(
          {
            success: false,
            error: `Too many failed attempts. Please try again after ${formatRetryDuration(pwLimit.retryAfterSec)}.`,
          },
          { status: 429 }
        );
      }

      if (!isSafeCredentialInput(currentPassword, 128)) {
        return NextResponse.json(
          { success: false, error: 'Current password is required to update Admin account credentials.' },
          { status: 400 }
        );
      }

      const cleanNewId = typeof newId === 'string' ? newId.trim() : '';
      const rawNewPassword = typeof newPassword === 'string' ? newPassword : '';

      if (cleanNewId.length > 0 && (!isSafeCredentialInput(newId, 64) || cleanNewId.length < 3)) {
        return NextResponse.json(
          { success: false, error: 'Admin ID must be between 3 and 64 characters.' },
          { status: 400 }
        );
      }

      if (rawNewPassword.length > 0 && !isStrongPassword(rawNewPassword, 8)) {
        return NextResponse.json(
          { success: false, error: 'New password must be at least 8 characters long.' },
          { status: 400 }
        );
      }

      const { row: creds } = await getAdminRowFromDb(client, session.id);
      if (!creds || creds.id !== session.id) {
        return NextResponse.json({ success: false, error: 'Admin account not found.' }, { status: 404 });
      }

      const isCurrentPassValid = await verifyPasswordAsync(currentPassword, creds.password);
      if (!isCurrentPassValid) {
        await recordPersistentFailedAttempt(client, pwRateKey, 5);
        return NextResponse.json(
          { success: false, error: 'Current password does not match.' },
          { status: 400 }
        );
      }
      await resetPersistentRateLimit(client, pwRateKey);

      const targetId = cleanNewId || creds.id;
      const isIdChanging = targetId !== creds.id;
      const isPassChanging = rawNewPassword.length > 0;

      if (!isIdChanging && !isPassChanging) {
        return NextResponse.json(
          { success: false, error: 'Please enter a new Admin ID or a new password (min 8 chars).' },
          { status: 400 }
        );
      }

      if (isIdChanging) {
        const { data: collision, error: collisionErr } = await client
          .from('admin_credentials')
          .select('id')
          .eq('id', targetId)
          .limit(1)
          .maybeSingle();

        if (collisionErr) {
          console.error('Admin ID collision check error:', collisionErr.message);
          return NextResponse.json({ success: false, error: 'Failed to verify Admin ID availability.' }, { status: 500 });
        }
        if (collision) {
          return NextResponse.json(
            { success: false, error: `Admin ID "${targetId}" is already in use.` },
            { status: 409 }
          );
        }
      }

      const hashedNewPassword = isPassChanging ? await hashPasswordAsync(rawNewPassword) : null;
      const nowIso = new Date().toISOString();
      const rotatedJti = crypto.randomBytes(16).toString('hex');
      const signedRotatedToken = createSignedSessionToken(
        'admin',
        { id: targetId, jti: rotatedJti },
        ADMIN_SESSION_TTL_SECONDS
      );

      const rotatedExpiresAtIso = new Date(
        Date.now() + ADMIN_SESSION_TTL_SECONDS * 1000
      ).toISOString();
      const updatePayload: Record<string, string> = {
        updated_at: nowIso,
        active_session_id: rotatedJti,
        session_expires_at: rotatedExpiresAtIso,
      };
      if (isIdChanging) updatePayload.id = targetId;
      if (hashedNewPassword) updatePayload.password = hashedNewPassword;

      let { data: updatedRows, error: updateErr } = await client
        .from('admin_credentials')
        .update(updatePayload)
        .eq('id', creds.id)
        .eq('active_session_id', session.jti)
        .select('id');
      if (updateErr && isMissingSessionColumnError(updateErr)) {
        const legacyPayload = { ...updatePayload };
        delete legacyPayload.session_expires_at;
        const legacyRes = await client
          .from('admin_credentials')
          .update(legacyPayload)
          .eq('id', creds.id)
          .eq('active_session_id', session.jti)
          .select('id');
        updatedRows = legacyRes.data;
        updateErr = legacyRes.error;
      }

      if (updateErr) {
        console.error('Admin credentials update error:', updateErr.message);
        return NextResponse.json(
          { success: false, error: 'Failed to update Admin credentials in database.' },
          { status: 500 }
        );
      }

      if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
        return NextResponse.json(
          { success: false, error: 'Unable to update Admin credentials.' },
          { status: 500 }
        );
      }

      if (session.jti) {
        revokeSessionToken(session.jti, session.exp);
      }

      const successMessage =
        isIdChanging && isPassChanging
          ? 'Admin ID and password updated successfully in database.'
          : isIdChanging
          ? 'Admin ID updated successfully in database.'
          : 'Admin password updated successfully in database.';

      const response = NextResponse.json({
        success: true,
        adminId: targetId,
        message: successMessage,
      });
      setAdminSessionCookie(response, signedRotatedToken);
      return response;
    }

    // 3. ACTION: LOGOUT
    if (action === 'logout') {
      const session = getAdminSession(req);
      if (session?.jti) {
        revokeSessionToken(session.jti, session.exp);
      }
      if (session?.id && session?.jti) {
        const client = getSupabaseClient();
        if (client) {
          let { error: logoutErr } = await client
            .from('admin_credentials')
            .update({
              active_session_id: null,
              session_expires_at: null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', session.id)
            .eq('active_session_id', session.jti);
          if (logoutErr && isMissingSessionColumnError(logoutErr)) {
            const legacyLogout = await client
              .from('admin_credentials')
              .update({ active_session_id: null, updated_at: new Date().toISOString() })
              .eq('id', session.id)
              .eq('active_session_id', session.jti);
            logoutErr = legacyLogout.error;
          }
          if (logoutErr) {
            console.warn('Admin logout DB revocation warning:', logoutErr.message);
          }
        }
      }
      const response = NextResponse.json({ success: true });
      response.cookies.delete(ADMIN_COOKIE_NAME);
      return response;
    }

    return NextResponse.json({ success: false, error: 'Unknown action.' }, { status: 400 });
  } catch (error: unknown) {
    console.error('Admin Auth Error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error.' },
      { status: 500 }
    );
  }
}

/**
 * GET handler to check session status (read-only verification).
 */
export async function GET(req: NextRequest) {
  const session = await verifyActiveAdminSession(req);
  if (session) {
    return NextResponse.json({ authenticated: true, adminId: session.id });
  }
  const res = NextResponse.json({ authenticated: false });
  res.cookies.delete(ADMIN_COOKIE_NAME);
  return res;
}
