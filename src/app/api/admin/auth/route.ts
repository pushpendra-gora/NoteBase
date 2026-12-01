import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/supabase';
import {
  ADMIN_COOKIE_NAME,
  createSignedSessionToken,
  formatRetryDuration,
  getAdminSession,
  getClientIp,
  hashPassword,
  isLoginRateLimited,
  isSafeCredentialInput,
  recordFailedLoginAttempt,
  resetLoginRateLimit,
  revokeSessionToken,
  timingSafeEqualString,
  verifyPassword,
} from '@/lib/serverAuth';

export const dynamic = 'force-dynamic';

/**
 * Helper to fetch credentials securely on the server.
 * Automatically upgrades any legacy plaintext password in `admin_credentials` to a salted `scrypt$` hash.
 */
async function ensureRowHashed(
  client: NonNullable<ReturnType<typeof getSupabaseClient>>,
  rowId: string,
  rawPassword: string
): Promise<string> {
  const clean = (rawPassword || '').trim();
  if (!clean) return clean;
  if (clean.startsWith('scrypt$')) return clean;

  const hashed = hashPassword(clean);
  try {
    await client
      .from('admin_credentials')
      .update({
        password: hashed,
        updated_at: new Date().toISOString(),
      })
      .eq('id', rowId);
    return hashed;
  } catch {
    return clean;
  }
}

function isMissingAdminTableError(error: any): boolean {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    (msg.includes('admin_credentials') && (msg.includes('does not exist') || msg.includes('schema cache')))
  );
}

async function getAdminServerCredentials(targetId?: string): Promise<{ id: string; password: string }> {
  const client = getSupabaseClient();
  const defaultId = process.env.ADMIN_DEFAULT_ID || 'admin';
  const defaultPassword = process.env.ADMIN_DEFAULT_PASSWORD || 'admin123';

  if (!client) {
    return { id: defaultId, password: hashPassword(defaultPassword) };
  }

  if (targetId) {
    const { data: exactData, error: exactErr } = await client
      .from('admin_credentials')
      .select('id, password')
      .eq('id', targetId)
      .limit(1);

    if (exactErr && !isMissingAdminTableError(exactErr)) {
      throw new Error(`Database error verifying admin credentials: ${exactErr.message}`);
    }

    if (!exactErr && exactData && exactData.length > 0) {
      const rowId = exactData[0].id || defaultId;
      const storedPass = exactData[0].password || '';
      const finalPass = storedPass
        ? await ensureRowHashed(client, rowId, storedPass)
        : hashPassword(defaultPassword);
      return { id: rowId, password: finalPass };
    }
  }

  const { data, error } = await client
    .from('admin_credentials')
    .select('id, password')
    .limit(1);

  if (error) {
    if (isMissingAdminTableError(error)) {
      return { id: defaultId, password: hashPassword(defaultPassword) };
    }
    throw new Error(`Database error reading admin credentials: ${error.message}`);
  }

  if (!data || data.length === 0) {
    // Seed default admin with hashed password strictly when table is genuinely empty
    const hashedDefault = hashPassword(defaultPassword);
    const defaultAdmin = { id: defaultId, password: hashedDefault, updated_at: new Date().toISOString() };
    await client.from('admin_credentials').upsert(defaultAdmin);
    return { id: defaultId, password: hashedDefault };
  }

  const rowId = data[0].id || defaultId;
  const storedPass = data[0].password || '';
  const finalPass = storedPass
    ? await ensureRowHashed(client, rowId, storedPass)
    : hashPassword(defaultPassword);

  return {
    id: rowId,
    password: finalPass,
  };
}

/**
 * POST handler for Admin Login and Password Change
 * NEVER exposes passwords to the client JavaScript bundle!
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: 'Invalid request payload.' }, { status: 400 });
    }
    const { action, id, password, currentPassword, newPassword } = body;

    // 1. ACTION: LOGIN
    if (action === 'login') {
      if (!isSafeCredentialInput(id, 64) || !isSafeCredentialInput(password, 128)) {
        return NextResponse.json(
          { success: false, error: 'Please enter valid Admin ID and Password.' },
          { status: 400 }
        );
      }

      const ipKey = `admin-login:${getClientIp(req)}`;
      const limit = isLoginRateLimited(ipKey);
      if (!limit.allowed) {
        return NextResponse.json(
          {
            success: false,
            error: `Too many wrong login attempts. Please try again after ${formatRetryDuration(limit.retryAfterSec)}.`,
          },
          { status: 429 }
        );
      }

      const cleanId = id.trim();
      const creds = await getAdminServerCredentials(cleanId);

      const isIdMatch = timingSafeEqualString(cleanId, (creds.id || '').trim());
      const isPassMatch = verifyPassword(password, creds.password);

      if (!isIdMatch || !isPassMatch) {
        const attempt = recordFailedLoginAttempt(ipKey);
        if (attempt.locked) {
          return NextResponse.json(
            {
              success: false,
              error: `3 incorrect login attempts. Admin login is locked for ${formatRetryDuration(attempt.retryAfterSec)}.`,
            },
            { status: 429 }
          );
        }
        return NextResponse.json(
          {
            success: false,
            error: `Invalid Admin ID or Password. ${attempt.attemptsRemaining} attempt(s) remaining before a 15-minute lockout.`,
          },
          { status: 401 }
        );
      }

      resetLoginRateLimit(ipKey);

      // Login success: Set signed secure session cookie
      const response = NextResponse.json({
        success: true,
        adminId: creds.id,
      });

      response.cookies.set({
        name: ADMIN_COOKIE_NAME,
        value: createSignedSessionToken('admin', { id: creds.id }),
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 60 * 24 * 7, // 7 days
      });

      return response;
    }

    // 2. ACTION: CHANGE PASSWORD (Requires active verified admin session)
    if (action === 'change-password') {
      const session = getAdminSession(req);
      if (!session) {
        return NextResponse.json(
          { success: false, error: 'Unauthorized. Please sign in as Admin first.' },
          { status: 401 }
        );
      }

      if (!isSafeCredentialInput(currentPassword, 128) || !isSafeCredentialInput(newPassword, 128) || newPassword.trim().length < 6) {
        return NextResponse.json(
          { success: false, error: 'Valid current password and new password (min 6 chars) are required.' },
          { status: 400 }
        );
      }

      const creds = await getAdminServerCredentials(session.id);

      if (!verifyPassword(currentPassword, creds.password)) {
        return NextResponse.json(
          { success: false, error: 'Current password does not match.' },
          { status: 400 }
        );
      }

      const hashedNewPassword = hashPassword(newPassword.trim());
      const client = getSupabaseClient();
      if (!client) {
        return NextResponse.json(
          { success: false, error: 'Supabase database is not configured on the server. Cannot update Admin password.' },
          { status: 503 }
        );
      }

      const { error: updateErr } = await client
        .from('admin_credentials')
        .upsert(
          {
            id: creds.id,
            password: hashedNewPassword,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        );
      if (updateErr) {
        return NextResponse.json(
          { success: false, error: updateErr.message },
          { status: 500 }
        );
      }

      if (session.jti) {
        revokeSessionToken(session.jti, session.exp);
      }

      const response = NextResponse.json({
        success: true,
        message: 'Admin password updated successfully in database.',
      });

      response.cookies.set({
        name: ADMIN_COOKIE_NAME,
        value: createSignedSessionToken('admin', { id: creds.id }),
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 60 * 24 * 7,
      });

      return response;
    }

    // 3. ACTION: LOGOUT
    if (action === 'logout') {
      const session = getAdminSession(req);
      if (session?.jti) {
        revokeSessionToken(session.jti, session.exp);
      }
      const response = NextResponse.json({ success: true });
      response.cookies.delete(ADMIN_COOKIE_NAME);
      return response;
    }

    return NextResponse.json({ success: false, error: 'Unknown action.' }, { status: 400 });
  } catch (error: any) {
    console.error('Admin Auth Error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Internal server error.' },
      { status: 500 }
    );
  }
}

/**
 * GET handler to check session status (also ensures any legacy plaintext admin password in DB is upgraded to scrypt$)
 */
export async function GET(req: NextRequest) {
  const session = getAdminSession(req);
  if (session) {
    await getAdminServerCredentials(session.id).catch(() => {});
    return NextResponse.json({ authenticated: true, adminId: session.id });
  }
  return NextResponse.json({ authenticated: false });
}
