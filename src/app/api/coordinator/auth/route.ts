import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/supabase';
import { isBranchMatch } from '@/lib/coordinatorService';
import {
  COORDINATOR_COOKIE_NAME,
  COORDINATOR_IDLE_TIMEOUT_SECONDS,
  createSignedSessionToken,
  formatRetryDuration,
  getClientIp,
  getCoordinatorSession,
  hashPassword,
  isLoginRateLimited,
  isMissingSessionColumnError,
  isSafeCredentialInput,
  recordFailedLoginAttempt,
  resetLoginRateLimit,
  revokeSessionToken,
  safeReadJsonBody,
  verifyActiveCoordinatorSession,
  verifyPassword,
} from '@/lib/serverAuth';

export const dynamic = 'force-dynamic';

const ALLOWED_YEARS = new Set(['1st Year', '2nd Year', '3rd Year', '4th Year']);

function setCoordinatorCookie(
  response: NextResponse,
  claims: { id: string; name?: string; branch?: string; year?: string; jti: string }
) {
  response.cookies.set({
    name: COORDINATOR_COOKIE_NAME,
    value: createSignedSessionToken(
      'coordinator',
      {
        id: claims.id,
        name: claims.name,
        branch: claims.branch,
        year: claims.year,
        jti: claims.jti,
      },
      COORDINATOR_IDLE_TIMEOUT_SECONDS
    ),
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

  const client = getSupabaseClient();
  if (client) {
    const { error: touchErr } = await client
      .from('coordinators')
      .update({
        session_expires_at: new Date(
          Date.now() + COORDINATOR_IDLE_TIMEOUT_SECONDS * 1000
        ).toISOString(),
      })
      .eq('id', session.id)
      .eq('active_session_id', session.jti);
    if (touchErr && !isMissingSessionColumnError(touchErr)) {
      return NextResponse.json(
        { authenticated: false, error: touchErr.message },
        { status: 500, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
      );
    }
  }

  const response = NextResponse.json(
    { authenticated: true },
    { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
  );
  setCoordinatorCookie(response, {
    id: session.id,
    name: session.name,
    branch: session.branch,
    year: session.year,
    jti: session.jti,
  });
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
        logoutErr = null;
      }
      if (logoutErr) {
        const errRes = NextResponse.json(
          { success: false, error: logoutErr.message },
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

    // Scope rate limiting strictly to (IP + Year + Branch) so locking one combination never blocks others
    const rateKey = `coord-login:${getClientIp(req)}:${cleanYear.toLowerCase()}::${cleanBranch.toLowerCase()}`;
    const limit = isLoginRateLimited(rateKey);
    if (!limit.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many wrong password attempts for ${cleanYear} - ${cleanBranch}. Please try again after ${formatRetryDuration(limit.retryAfterSec)}.`,
        },
        { status: 429 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is currently unreachable.' },
        { status: 503 }
      );
    }

    // Query coordinator records for this year from Supabase securely on server
    const { data, error } = await client
      .from('coordinators')
      .select('id, name, branch, year, initials, status, password')
      .eq('year', cleanYear);

    if (error || !data || data.length === 0) {
      return NextResponse.json(
        { success: false, error: `No coordinator account found for ${cleanYear} - ${cleanBranch}. Please ask Admin to register you first.` },
        { status: 404 }
      );
    }

    // Find all coordinators matching Year + Branch
    const branchCoords = data.filter((c) => isBranchMatch(c.branch, cleanBranch));

    if (branchCoords.length === 0) {
      return NextResponse.json(
        { success: false, error: `No coordinator account found for ${cleanYear} - ${cleanBranch}. Please ask Admin to register you first.` },
        { status: 404 }
      );
    }

    const activeCoords = branchCoords.filter((c) => c.status !== 'Inactive');
    if (activeCoords.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Your coordinator account is currently set to Inactive. Please contact Admin.' },
        { status: 403 }
      );
    }

    const inputPassword = password.trim();
    const matchingCoord = activeCoords.find((c) => {
      const cp = (c.password || '').trim();
      return Boolean(cp && verifyPassword(inputPassword, cp));
    });

    if (!matchingCoord) {
      const attempt = recordFailedLoginAttempt(rateKey);
      if (attempt.locked) {
        return NextResponse.json(
          {
            success: false,
            error: `3 incorrect password attempts for ${cleanYear} - ${cleanBranch}. Login locked for ${formatRetryDuration(attempt.retryAfterSec)}.`,
          },
          { status: 429 }
        );
      }
      return NextResponse.json(
        {
          success: false,
          error: `Incorrect password! ${attempt.attemptsRemaining} attempt(s) remaining before a 15-minute lockout for ${cleanYear} - ${cleanBranch}.`,
        },
        { status: 401 }
      );
    }

    const correctPassword = (matchingCoord.password || '').trim();

    // Automatically upgrade any legacy plaintext coordinator password in DB to scrypt$ hash
    if (!correctPassword.startsWith('scrypt$')) {
      const { error: upgradeErr } = await client
        .from('coordinators')
        .update({ password: hashPassword(inputPassword) })
        .eq('id', matchingCoord.id);
      if (upgradeErr) {
        console.warn('Coordinator password hash upgrade skipped:', upgradeErr.message);
      }
    }

    resetLoginRateLimit(rateKey);

    // Always issue a brand-new revocable session token ID (`jti`) on every fresh login
    const newSessionId = crypto.randomBytes(16).toString('hex');
    const expiresAtIso = new Date(
      Date.now() + COORDINATOR_IDLE_TIMEOUT_SECONDS * 1000
    ).toISOString();

    const { error: sessionErr } = await client
      .from('coordinators')
      .update({
        active_session_id: newSessionId,
        session_expires_at: expiresAtIso,
      })
      .eq('id', matchingCoord.id);
    if (sessionErr && !isMissingSessionColumnError(sessionErr)) {
      return NextResponse.json(
        { success: false, error: `Failed to persist coordinator session: ${sessionErr.message}` },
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
      await client.from('coordinator_login_logs').insert(logEntry);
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

    setCoordinatorCookie(response, {
      id: matchingCoord.id,
      name: matchingCoord.name,
      branch: matchingCoord.branch,
      year: matchingCoord.year,
      jti: newSessionId,
    });

    return response;
  } catch (error: any) {
    console.error('Coordinator Auth Error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Internal server error.' },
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
    const cleanNewPassword = typeof newPassword === 'string' ? newPassword.trim() : '';

    if (typeof newName === 'string' && (!isSafeCredentialInput(newName, 80) || cleanNewName.length < 2)) {
      return NextResponse.json(
        { success: false, error: 'Coordinator Name must be between 2 and 80 characters.' },
        { status: 400 }
      );
    }

    if (
      cleanNewPassword.length > 0 &&
      (!isSafeCredentialInput(newPassword, 128) || cleanNewPassword.length < 6)
    ) {
      return NextResponse.json(
        { success: false, error: 'New password must be at least 6 characters long.' },
        { status: 400 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is currently unreachable.' },
        { status: 503 }
      );
    }

    const { data, error } = await client
      .from('coordinators')
      .select('id, name, initials, password')
      .eq('id', session.id)
      .limit(1)
      .single();

    if (error || !data) {
      return NextResponse.json(
        { success: false, error: 'Coordinator account not found.' },
        { status: 404 }
      );
    }

    if (!verifyPassword(currentPassword, data.password || '')) {
      return NextResponse.json(
        { success: false, error: 'Current password does not match.' },
        { status: 400 }
      );
    }

    const currentDbName = (data.name || session.name || 'Coordinator').trim();
    const isNameChanging = Boolean(cleanNewName && cleanNewName !== currentDbName);
    const isPasswordChanging = cleanNewPassword.length > 0;

    if (!isNameChanging && !isPasswordChanging) {
      return NextResponse.json(
        { success: false, error: 'Please enter a new Name or a new password (min 6 chars).' },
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

    const updatePayload: Record<string, any> = {};
    if (isNameChanging) {
      updatePayload.name = finalName;
      updatePayload.initials = finalInitials;
    }
    if (isPasswordChanging) {
      updatePayload.password = hashPassword(cleanNewPassword);
    }

    const { data: updatedRows, error: updateErr } = await client
      .from('coordinators')
      .update(updatePayload)
      .eq('id', session.id)
      .select('id, name, initials');

    if (updateErr) {
      return NextResponse.json(
        { success: false, error: updateErr.message },
        { status: 500 }
      );
    }

    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Database update did not modify coordinator record. Please verify Supabase RLS policies or SUPABASE_SERVICE_ROLE_KEY.',
        },
        { status: 500 }
      );
    }

    if (session.jti) {
      revokeSessionToken(session.jti, session.exp);
    }

    const rotatedSessionId = crypto.randomBytes(16).toString('hex');
    const rotatedExpiresAt = new Date(
      Date.now() + COORDINATOR_IDLE_TIMEOUT_SECONDS * 1000
    ).toISOString();

    const { error: rotateErr } = await client
      .from('coordinators')
      .update({
        active_session_id: rotatedSessionId,
        session_expires_at: rotatedExpiresAt,
      })
      .eq('id', session.id);
    if (rotateErr && !isMissingSessionColumnError(rotateErr)) {
      return NextResponse.json(
        { success: false, error: `Profile updated, but failed to rotate session: ${rotateErr.message}` },
        { status: 500 }
      );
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
    setCoordinatorCookie(response, {
      id: session.id,
      name: finalName,
      branch: session.branch,
      year: session.year,
      jti: rotatedSessionId,
    });
    return response;
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Internal server error.' },
      { status: 500 }
    );
  }
}
