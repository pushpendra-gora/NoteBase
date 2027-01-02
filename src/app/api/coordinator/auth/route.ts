import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/supabase';
import { isBranchMatch, normalizeBranch } from '@/lib/coordinatorService';
import {
  COORDINATOR_COOKIE_NAME,
  COORDINATOR_IDLE_TIMEOUT_SECONDS,
  COORDINATOR_MAX_SESSION_TTL_SECONDS,
  checkPersistentRateLimit,
  consumePersistentRateLimitSlot,
  createSignedSessionToken,
  formatRetryDuration,
  getClientIp,
  getCoordinatorSession,
  hashPasswordAsync,
  isLatestPasswordHashFormat,
  isMissingSessionColumnError,
  isSafeCredentialInput,
  isStrongPassword,
  recordPersistentFailedAttempt,
  resetPersistentRateLimit,
  revokeSessionToken,
  safeReadJsonBody,
  verifyActiveCoordinatorSession,
  verifyDummyPasswordAsync,
  verifyPasswordAsync,
} from '@/lib/serverAuth';

export const dynamic = 'force-dynamic';

const ALLOWED_YEARS = new Set(['1st Year', '2nd Year', '3rd Year', '4th Year']);

function setCoordinatorCookie(response: NextResponse, signedToken: string) {
  response.cookies.set({
    name: COORDINATOR_COOKIE_NAME,
    value: signedToken,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: COORDINATOR_IDLE_TIMEOUT_SECONDS,
  });
}

export async function GET(req: NextRequest) {
  const session = await verifyActiveCoordinatorSession(req);
  if (!session) {
    const response = NextResponse.json(
      { authenticated: false },
      { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
    );
    response.cookies.delete(COORDINATOR_COOKIE_NAME);
    return response;
  }
  return NextResponse.json(
    {
      authenticated: true,
      coordinator: {
        id: session.id,
        name: session.name,
        year: session.year,
        branch: session.branch,
      },
    },
    { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
  );
}

export async function PUT(req: NextRequest) {
  const session = await verifyActiveCoordinatorSession(req);
  if (!session || !session.jti) {
    const response = NextResponse.json(
      { authenticated: false, expired: true },
      { status: 401, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
    );
    response.cookies.delete(COORDINATOR_COOKIE_NAME);
    return response;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const authTimeSec = session.authTime ?? session.iat ?? nowSec;
  if (nowSec - authTimeSec >= COORDINATOR_MAX_SESSION_TTL_SECONDS) {
    revokeSessionToken(session.jti, session.exp);
    const clearClient = getSupabaseClient();
    if (clearClient) {
      const { error: clearErr } = await clearClient
        .from('coordinators')
        .update({ active_session_id: null, session_expires_at: null })
        .eq('id', session.id)
        .eq('active_session_id', session.jti);
      if (clearErr && isMissingSessionColumnError(clearErr)) {
        await clearClient
          .from('coordinators')
          .update({ active_session_id: null })
          .eq('id', session.id)
          .eq('active_session_id', session.jti);
      }
    }
    const maxExpiredRes = NextResponse.json(
      { authenticated: false, expired: true },
      { status: 401, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
    );
    maxExpiredRes.cookies.delete(COORDINATOR_COOKIE_NAME);
    return maxExpiredRes;
  }

  const remainingMaxSec = Math.max(60, COORDINATOR_MAX_SESSION_TTL_SECONDS - (nowSec - authTimeSec));
  const nextTtlSec = Math.min(COORDINATOR_IDLE_TIMEOUT_SECONDS, remainingMaxSec);

  const refreshedToken = createSignedSessionToken(
    'coordinator',
    {
      id: session.id,
      name: session.name,
      branch: session.branch,
      year: session.year,
      jti: session.jti,
      authTime: authTimeSec,
    },
    nextTtlSec
  );

  const client = getSupabaseClient();
  if (client) {
    let { data: touchedRows, error: touchErr } = await client
      .from('coordinators')
      .update({
        session_expires_at: new Date(
          Date.now() + nextTtlSec * 1000
        ).toISOString(),
      })
      .eq('id', session.id)
      .eq('active_session_id', session.jti)
      .select('id');
    if (touchErr && isMissingSessionColumnError(touchErr)) {
      const legacyTouch = await client
        .from('coordinators')
        .select('id')
        .eq('id', session.id)
        .eq('active_session_id', session.jti)
        .limit(1);
      touchedRows = legacyTouch.data;
      touchErr = legacyTouch.error;
    }
    if (touchErr) {
      return NextResponse.json(
        { authenticated: false, error: 'Failed to refresh session.' },
        { status: 500, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
      );
    }
    if (!touchedRows || touchedRows.length === 0) {
      const expiredRes = NextResponse.json(
        { authenticated: false, expired: true },
        { status: 401, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
      );
      expiredRes.cookies.delete(COORDINATOR_COOKIE_NAME);
      return expiredRes;
    }
  }

  const response = NextResponse.json(
    { authenticated: true },
    { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
  );
  setCoordinatorCookie(response, refreshedToken);
  return response;
}

export async function DELETE(req: NextRequest) {
  const session = getCoordinatorSession(req);
  if (session?.jti) {
    revokeSessionToken(session.jti, session.exp);
  }
  if (session?.id && session?.jti) {
    const client = getSupabaseClient();
    if (client) {
      let { error: logoutErr } = await client
        .from('coordinators')
        .update({ active_session_id: null, session_expires_at: null })
        .eq('id', session.id)
        .eq('active_session_id', session.jti);
      if (logoutErr && isMissingSessionColumnError(logoutErr)) {
        const legacyLogout = await client
          .from('coordinators')
          .update({ active_session_id: null })
          .eq('id', session.id)
          .eq('active_session_id', session.jti);
        logoutErr = legacyLogout.error;
      }
      if (logoutErr) {
        const errRes = NextResponse.json(
          { success: false, error: 'Failed to log out cleanly.' },
          { status: 500, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
        );
        errRes.cookies.delete(COORDINATOR_COOKIE_NAME);
        return errRes;
      }
    }
  }
  const response = NextResponse.json(
    { success: true },
    { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
  );
  response.cookies.delete(COORDINATOR_COOKIE_NAME);
  return response;
}

export async function POST(req: NextRequest) {
  try {
    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid request payload.' }, { status: 400 });
    }
    const { year, branch, password } = parsed.body;

    if (!isSafeCredentialInput(year, 32) || !ALLOWED_YEARS.has(year.trim()) || !isSafeCredentialInput(branch, 80)) {
      return NextResponse.json(
        { success: false, error: 'Please select valid Year and Branch.' },
        { status: 400 }
      );
    }

    if (!isSafeCredentialInput(password, 128)) {
      return NextResponse.json(
        { success: false, error: 'Please enter a valid Coordinator Password.' },
        { status: 400 }
      );
    }

    const cleanYear = year.trim();
    const cleanBranch = branch.trim();

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is currently unreachable.' },
        { status: 503 }
      );
    }

    // Scope rate limiting to both (IP + Year + Branch) and broader distributed branch scope
    const scopeSuffix = `${cleanYear.toLowerCase()}::${normalizeBranch(cleanBranch)}`;
    const rateKey = `coord-login:${getClientIp(req)}:${scopeSuffix}`;
    const scopeRateKey = `coord-scope:${scopeSuffix}`;
    const [limit, scopeLimit, burstLimit] = await Promise.all([
      checkPersistentRateLimit(client, rateKey),
      checkPersistentRateLimit(client, scopeRateKey, 25),
      consumePersistentRateLimitSlot(client, `coord-burst:${getClientIp(req)}`, 6, 30_000),
    ]);
    if (!limit.allowed || !scopeLimit.allowed || !burstLimit.allowed) {
      const retrySec = Math.max(limit.retryAfterSec, scopeLimit.retryAfterSec, burstLimit.retryAfterSec);
      return NextResponse.json(
        {
          success: false,
          error: `Too many wrong password attempts for ${cleanYear} - ${cleanBranch}. Please try again after ${formatRetryDuration(retrySec)}.`,
        },
        { status: 429 }
      );
    }

    // Query coordinator records for this year from Supabase securely on server
    const { data, error } = await client
      .from('coordinators')
      .select('id, name, branch, year, initials, status, password')
      .eq('year', cleanYear);

    if (error) {
      console.error('Coordinator login DB query error:', error);
      return NextResponse.json(
        { success: false, error: 'Database error while verifying coordinator credentials. Please try again.' },
        { status: 503 }
      );
    }

    const activeCoords = Array.isArray(data)
      ? data.filter((c) => isBranchMatch(c.branch, cleanBranch) && c.status !== 'Inactive')
      : [];

    let matchingCoord: (typeof activeCoords)[number] | null = null;
    if (activeCoords.length > 0) {
      for (const candidate of activeCoords) {
        const storedPass = (candidate.password || '').trim();
        if (storedPass && (await verifyPasswordAsync(password, storedPass))) {
          matchingCoord = candidate;
          break;
        }
      }
    } else {
      await verifyDummyPasswordAsync();
    }

    if (!matchingCoord) {
      const [attempt, scopeAttempt] = await Promise.all([
        recordPersistentFailedAttempt(client, rateKey),
        recordPersistentFailedAttempt(client, scopeRateKey, 25),
      ]);
      if (attempt.locked || scopeAttempt.locked) {
        const retrySec = Math.max(attempt.retryAfterSec, scopeAttempt.retryAfterSec);
        return NextResponse.json(
          {
            success: false,
            error: `Too many incorrect login attempts for ${cleanYear} - ${cleanBranch}. Login locked for ${formatRetryDuration(retrySec)}.`,
          },
          { status: 429 }
        );
      }
      return NextResponse.json(
        {
          success: false,
          error: `Invalid credentials for ${cleanYear} - ${cleanBranch}.`,
        },
        { status: 401 }
      );
    }

    const correctPassword = (matchingCoord.password || '').trim();

    // Upgrade legacy plaintext or older-cost hashes to latest PHC scrypt format on login
    if (!isLatestPasswordHashFormat(correctPassword)) {
      const { error: upgradeErr } = await client
        .from('coordinators')
        .update({ password: await hashPasswordAsync(password) })
        .eq('id', matchingCoord.id);
      if (upgradeErr) {
        console.warn('Coordinator password hash upgrade skipped:', upgradeErr.message);
      }
    }

    await Promise.all([
      resetPersistentRateLimit(client, rateKey),
      resetPersistentRateLimit(client, scopeRateKey),
    ]);

    // Always issue a brand-new revocable session token ID (`jti`) on every fresh login
    // Sign before mutating DB so missing signing secret fails cleanly without dirty session state
    const newSessionId = crypto.randomBytes(16).toString('hex');
    const signedCoordinatorToken = createSignedSessionToken(
      'coordinator',
      {
        id: matchingCoord.id,
        name: matchingCoord.name,
        branch: matchingCoord.branch,
        year: matchingCoord.year,
        jti: newSessionId,
        authTime: Math.floor(Date.now() / 1000),
      },
      COORDINATOR_IDLE_TIMEOUT_SECONDS
    );
    const expiresAtIso = new Date(
      Date.now() + COORDINATOR_IDLE_TIMEOUT_SECONDS * 1000
    ).toISOString();

    let { data: sessionUpdatedRows, error: sessionErr } = await client
      .from('coordinators')
      .update({
        active_session_id: newSessionId,
        session_expires_at: expiresAtIso,
      })
      .eq('id', matchingCoord.id)
      .select('id');
    if (sessionErr && isMissingSessionColumnError(sessionErr)) {
      const legacySession = await client
        .from('coordinators')
        .update({ active_session_id: newSessionId })
        .eq('id', matchingCoord.id)
        .select('id');
      sessionUpdatedRows = legacySession.data;
      sessionErr = legacySession.error;
    }
    if (sessionErr || !sessionUpdatedRows || sessionUpdatedRows.length === 0) {
      console.error('Coordinator session persistence error:', sessionErr?.message || 'Coordinator row not found');
      return NextResponse.json(
        { success: false, error: 'Failed to establish coordinator session.' },
        { status: 500 }
      );
    }

    // Record Coordinator login audit event in Supabase (non-blocking if table isn't created yet)
    try {
      const logEntry = {
        id: `coord-log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        coordinator_id: matchingCoord.id,
        coordinator_name: matchingCoord.name,
        year: cleanYear,
        branch: matchingCoord.branch,
        ip_address: getClientIp(req),
        user_agent: (req.headers.get('user-agent') || '').slice(0, 240),
        logged_in_at: new Date().toISOString(),
      };
      const { error: logErr } = await client.from('coordinator_login_logs').insert(logEntry);
      if (logErr) {
        console.warn('Coordinator login audit log skipped:', logErr.message);
      }
    } catch {
      // Login still succeeds even if coordinator_login_logs table hasn't been initialized yet
    }

    // Success: Set signed coordinator session cookie (1-hour sliding inactivity limit)
    const response = NextResponse.json({
      success: true,
      coordinator: {
        id: matchingCoord.id,
        name: matchingCoord.name,
        branch: matchingCoord.branch,
        year: matchingCoord.year,
        initials: matchingCoord.initials,
      },
    });

    setCoordinatorCookie(response, signedCoordinatorToken);

    return response;
  } catch (error: unknown) {
    console.error('Coordinator Auth Error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error.' },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const session = await verifyActiveCoordinatorSession(req);
    if (!session) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Please log in as Coordinator.' },
        { status: 401 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is currently unreachable.' },
        { status: 503 }
      );
    }

    const pwRateKey = `coord-pwchange:${session.id}`;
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

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid request payload.' }, { status: 400 });
    }
    const { currentPassword, newPassword, newName } = parsed.body;

    if (!isSafeCredentialInput(currentPassword, 128)) {
      return NextResponse.json(
        { success: false, error: 'Current password is required to update profile settings.' },
        { status: 400 }
      );
    }

    const cleanNewName = typeof newName === 'string' ? newName.trim() : '';
    const rawNewPassword = typeof newPassword === 'string' ? newPassword : '';

    if (cleanNewName.length > 0 && (!isSafeCredentialInput(newName, 80) || cleanNewName.length < 2)) {
      return NextResponse.json(
        { success: false, error: 'Coordinator Name must be between 2 and 80 characters.' },
        { status: 400 }
      );
    }

    if (rawNewPassword.length > 0 && !isStrongPassword(rawNewPassword, 8)) {
      return NextResponse.json(
        { success: false, error: 'New password must be at least 8 characters long.' },
        { status: 400 }
      );
    }

    const { data, error } = await client
      .from('coordinators')
      .select('id, name, initials, password')
      .eq('id', session.id)
      .limit(1)
      .maybeSingle();

    if (error || !data) {
      return NextResponse.json(
        { success: false, error: 'Coordinator account not found.' },
        { status: 404 }
      );
    }

    if (!(await verifyPasswordAsync(currentPassword, data.password || ''))) {
      await recordPersistentFailedAttempt(client, pwRateKey, 5);
      return NextResponse.json(
        { success: false, error: 'Current password does not match.' },
        { status: 400 }
      );
    }
    await resetPersistentRateLimit(client, pwRateKey);

    const currentDbName = (data.name || session.name || 'Coordinator').trim();
    const isNameChanging = Boolean(cleanNewName && cleanNewName !== currentDbName);
    const isPasswordChanging = rawNewPassword.length > 0;

    if (!isNameChanging && !isPasswordChanging) {
      return NextResponse.json(
        { success: false, error: 'Please enter a new Name or a new password (min 8 chars).' },
        { status: 400 }
      );
    }

    const finalName = isNameChanging ? cleanNewName : currentDbName;
    const finalInitials = isNameChanging
      ? finalName
          .split(/\s+/)
          .filter(Boolean)
          .map((part: string) => part[0])
          .join('')
          .toUpperCase()
          .slice(0, 2) || 'CO'
      : data.initials || 'CO';

    const updatePayload: Record<string, string> = {};
    if (isNameChanging) {
      updatePayload.name = finalName;
      updatePayload.initials = finalInitials;
    }
    if (isPasswordChanging) {
      if (session.year && session.branch) {
        const { data: sameYearCoords, error: peerErr } = await client
          .from('coordinators')
          .select('id, name, branch, password')
          .eq('year', session.year);
        if (peerErr) {
          console.error('Coordinator password collision check error:', peerErr.message);
          return NextResponse.json(
            { success: false, error: 'Failed to verify password uniqueness.' },
            { status: 500 }
          );
        }
        const sameComboPeers = (sameYearCoords || []).filter(
          (c) => c.id !== session.id && isBranchMatch(c.branch || '', session.branch || '')
        );
        for (const peer of sameComboPeers) {
          const storedPeerPass = (peer.password || '').trim();
          if (storedPeerPass && (await verifyPasswordAsync(rawNewPassword, storedPeerPass))) {
            return NextResponse.json(
              {
                success: false,
                error: 'Another coordinator in your Year & Branch already uses this password. Please choose a different password.',
              },
              { status: 409 }
            );
          }
        }
      }
      updatePayload.password = await hashPasswordAsync(rawNewPassword);
    }

    const rotatedSessionId = crypto.randomBytes(16).toString('hex');
    const signedRotatedToken = createSignedSessionToken(
      'coordinator',
      {
        id: session.id,
        name: finalName,
        branch: session.branch,
        year: session.year,
        jti: rotatedSessionId,
        authTime: session.authTime ?? session.iat,
      },
      COORDINATOR_IDLE_TIMEOUT_SECONDS
    );
    const rotatedExpiresAt = new Date(
      Date.now() + COORDINATOR_IDLE_TIMEOUT_SECONDS * 1000
    ).toISOString();

    const patchFields: Record<string, string> = {
      ...updatePayload,
      active_session_id: rotatedSessionId,
      session_expires_at: rotatedExpiresAt,
    };
    const runCoordinatorProfileUpdate = (fields: Record<string, string>) => {
      let query = client
        .from('coordinators')
        .update(fields)
        .eq('id', session.id);
      if (session.jti) {
        query = query.eq('active_session_id', session.jti);
      }
      return query.select('id, name, initials');
    };

    let { data: updatedRows, error: updateErr } = await runCoordinatorProfileUpdate(patchFields);
    if (updateErr && isMissingSessionColumnError(updateErr)) {
      const legacyFields = { ...patchFields };
      delete legacyFields.session_expires_at;
      const legacyPatch = await runCoordinatorProfileUpdate(legacyFields);
      updatedRows = legacyPatch.data;
      updateErr = legacyPatch.error;
    }

    if (updateErr) {
      console.error('Coordinator profile update error:', updateErr.message);
      return NextResponse.json(
        { success: false, error: 'Failed to update coordinator profile.' },
        { status: 500 }
      );
    }

    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Session is no longer active. Please sign in again.' },
        { status: 401 }
      );
    }

    if (session.jti) {
      revokeSessionToken(session.jti, session.exp);
    }

    const response = NextResponse.json({
      success: true,
      coordinator: {
        id: data.id,
        name: finalName,
        initials: finalInitials,
        year: session.year,
        branch: session.branch,
      },
      message:
        isNameChanging && isPasswordChanging
          ? 'Coordinator name and password updated in Supabase database.'
          : isNameChanging
          ? 'Coordinator name updated in Supabase database.'
          : 'Password updated successfully in Supabase database.',
    });
    setCoordinatorCookie(response, signedRotatedToken);
    return response;
  } catch (error: unknown) {
    console.error('Coordinator profile PATCH error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error.' },
      { status: 500 }
    );
  }
}
