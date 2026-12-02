import crypto from 'crypto';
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
  isMissingSessionColumnError,
  isSafeCredentialInput,
  recordFailedLoginAttempt,
  resetLoginRateLimit,
  revokeSessionToken,
  safeReadJsonBody,
  timingSafeEqualString,
  verifyActiveAdminSession,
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

      const newSessionJti = crypto.randomBytes(16).toString('hex');
      const client = getSupabaseClient();
      if (client) {
        const { error: sessErr } = await client
          .from('admin_credentials')
          .update({ active_session_id: newSessionJti })
          .eq('id', creds.id);
        if (sessErr && !isMissingSessionColumnError(sessErr) && !isMissingAdminTableError(sessErr)) {
          return NextResponse.json({ success: false, error: sessErr.message }, { status: 500 });
        }
      }

      // Login success: Set signed secure session cookie
      const response = NextResponse.json({
        success: true,
        adminId: creds.id,
      });

      response.cookies.set({
        name: ADMIN_COOKIE_NAME,
        value: createSignedSessionToken('admin', { id: creds.id, jti: newSessionJti }),
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 60 * 24 * 7, // 7 days
      });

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

      if (!isSafeCredentialInput(currentPassword, 128)) {
        return NextResponse.json(
          { success: false, error: 'Current password is required to update Admin account credentials.' },
          { status: 400 }
        );
      }

      const cleanNewId = typeof newId === 'string' ? newId.trim() : '';
      const cleanNewPassword = typeof newPassword === 'string' ? newPassword.trim() : '';

      if (cleanNewId.length > 0 && (!isSafeCredentialInput(newId, 64) || cleanNewId.length < 3)) {
        return NextResponse.json(
          { success: false, error: 'Admin ID must be between 3 and 64 characters.' },
          { status: 400 }
        );
      }

      if (cleanNewPassword.length > 0 && (!isSafeCredentialInput(newPassword, 128) || cleanNewPassword.length < 6)) {
        return NextResponse.json(
          { success: false, error: 'New password must be at least 6 characters long.' },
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

      const targetId = cleanNewId || creds.id;
      const isIdChanging = targetId !== creds.id;
      const isPassChanging = cleanNewPassword.length > 0;

      if (!isIdChanging && !isPassChanging) {
        return NextResponse.json(
          { success: false, error: 'Please enter a new Admin ID or a new password (min 6 chars).' },
          { status: 400 }
        );
      }

      const client = getSupabaseClient();
      if (!client) {
        return NextResponse.json(
          { success: false, error: 'Supabase database is not configured on the server. Cannot update Admin credentials.' },
          { status: 503 }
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
          return NextResponse.json({ success: false, error: collisionErr.message }, { status: 500 });
        }
        if (collision) {
          return NextResponse.json(
            { success: false, error: `Admin ID "${targetId}" is already in use.` },
            { status: 409 }
          );
        }
      }

      const { data: existingRow, error: lookupErr } = await client
        .from('admin_credentials')
        .select('id')
        .eq('id', creds.id)
        .limit(1)
        .maybeSingle();

      if (lookupErr) {
        return NextResponse.json({ success: false, error: lookupErr.message }, { status: 500 });
      }

      const hashedNewPassword = isPassChanging ? hashPassword(cleanNewPassword) : null;
      const nowIso = new Date().toISOString();
      const rotatedJti = crypto.randomBytes(16).toString('hex');

      let dbError: any = null;
      let affectedRowCount = 0;
      if (existingRow) {
        const updatePayload: Record<string, any> = {
          updated_at: nowIso,
          active_session_id: rotatedJti,
        };
        if (isIdChanging) updatePayload.id = targetId;
        if (hashedNewPassword) updatePayload.password = hashedNewPassword;

        let { data: updatedRows, error: updateErr } = await client
          .from('admin_credentials')
          .update(updatePayload)
          .eq('id', creds.id)
          .select('id');

        if (updateErr && isMissingSessionColumnError(updateErr)) {
          const { active_session_id: _omitSid, ...fallbackPayload } = updatePayload;
          const fallbackRes = await client
            .from('admin_credentials')
            .update(fallbackPayload)
            .eq('id', creds.id)
            .select('id');
          updatedRows = fallbackRes.data;
          updateErr = fallbackRes.error;
        }
        dbError = updateErr;
        affectedRowCount = Array.isArray(updatedRows) ? updatedRows.length : 0;
      } else {
        const insertPayload: Record<string, any> = {
          id: targetId,
          password: hashedNewPassword || creds.password,
          updated_at: nowIso,
          active_session_id: rotatedJti,
        };
        let { data: insertedRows, error: insertErr } = await client
          .from('admin_credentials')
          .insert(insertPayload)
          .select('id');

        if (insertErr && isMissingSessionColumnError(insertErr)) {
          const { active_session_id: _omitSid, ...fallbackInsert } = insertPayload;
          const fallbackRes = await client
            .from('admin_credentials')
            .insert(fallbackInsert)
            .select('id');
          insertedRows = fallbackRes.data;
          insertErr = fallbackRes.error;
        }
        dbError = insertErr;
        affectedRowCount = Array.isArray(insertedRows) ? insertedRows.length : 0;
      }

      if (dbError) {
        return NextResponse.json(
          { success: false, error: dbError.message },
          { status: 500 }
        );
      }

      if (affectedRowCount === 0) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Database update did not modify any row in admin_credentials. Please verify Supabase RLS policies or SUPABASE_SERVICE_ROLE_KEY.',
          },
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

      response.cookies.set({
        name: ADMIN_COOKIE_NAME,
        value: createSignedSessionToken('admin', { id: targetId, jti: rotatedJti }),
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
      if (session?.id) {
        const client = getSupabaseClient();
        if (client) {
          const nowIso = new Date().toISOString();
          let query = client
            .from('admin_credentials')
            .update({ active_session_id: null, updated_at: nowIso })
            .eq('id', session.id);
          if (session.jti) {
            query = query.eq('active_session_id', session.jti);
          }
          let { error: logoutErr } = await query;
          if (logoutErr && isMissingSessionColumnError(logoutErr)) {
            const fallbackRes = await client
              .from('admin_credentials')
              .update({ updated_at: nowIso })
              .eq('id', session.id);
            logoutErr = fallbackRes.error;
          }
          if (logoutErr && !isMissingSessionColumnError(logoutErr) && !isMissingAdminTableError(logoutErr)) {
            console.warn('Admin logout DB revocation warning:', logoutErr.message);
          }
        }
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
  const session = await verifyActiveAdminSession(req);
  if (session) {
    const creds = await getAdminServerCredentials(session.id).catch(() => null);
    return NextResponse.json({ authenticated: true, adminId: creds?.id || session.id });
  }
  const res = NextResponse.json({ authenticated: false });
  res.cookies.delete(ADMIN_COOKIE_NAME);
  return res;
}
