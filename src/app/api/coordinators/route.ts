import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, getSupabaseClient } from '@/lib/supabase';
import {
  hashPasswordAsync,
  isStrongPassword,
  safeReadJsonBody,
  verifyActiveAdminSession,
  verifyPasswordAsync,
} from '@/lib/serverAuth';
import { adjustMaterialCounts } from '@/lib/serverCounters';
import { isBranchMatch } from '@/lib/coordinatorService';

export const dynamic = 'force-dynamic';

const ALLOWED_YEARS = new Set(['1st Year', '2nd Year', '3rd Year', '4th Year']);

function normalizeCoordinatorMobile(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed || trimmed.length > 24 || !/^\+?[\d\s\-()]+$/.test(trimmed)) return null;
  const compact = trimmed.replace(/[\s\-()]/g, '');
  if (!/^\+?\d{10,15}$/.test(compact)) return null;
  return compact;
}

function isMissingMobileColumnError(error: unknown): boolean {
  const errObj = error as { message?: unknown; details?: unknown; code?: unknown } | null;
  const msg = String(errObj?.message || errObj?.details || '').toLowerCase();
  const code = String(errObj?.code || '');
  return (
    msg.includes('mobile_number') &&
    (code === '42703' || code === 'PGRST204' || msg.includes('does not exist') || msg.includes('schema cache'))
  );
}

function isMissingCreatedAtColumnError(error: unknown): boolean {
  const errObj = error as { message?: unknown; details?: unknown; code?: unknown } | null;
  const msg = String(errObj?.message || errObj?.details || '').toLowerCase();
  const code = String(errObj?.code || '');
  return (
    msg.includes('created_at') &&
    (code === '42703' || code === 'PGRST204' || msg.includes('does not exist') || msg.includes('schema cache'))
  );
}

/**
 * GET /api/coordinators
 * Fetches all coordinators directly from Supabase (Admin only, never exposes passwords)
 */
export async function GET(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Admin sign-in required.' },
        { status: 401 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is currently unavailable.' },
        { status: 503 }
      );
    }

    let { data, error } = await fetchAllRowsPaginated(() =>
      client
        .from('coordinators')
        .select('id, name, branch, year, initials, mobile_number, status, created_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
    );

    if (error && isMissingCreatedAtColumnError(error)) {
      const noCreatedFallback = await fetchAllRowsPaginated<{
        id: string;
        name: string;
        branch: string;
        year: string;
        initials: string;
        mobile_number?: string;
        status: string;
      }>(() =>
        client
          .from('coordinators')
          .select('id, name, branch, year, initials, mobile_number, status')
          .order('id', { ascending: false })
      );
      if (!noCreatedFallback.error) {
        data = noCreatedFallback.data.map((row) => ({
          ...row,
          mobile_number: row.mobile_number ?? '',
          created_at: '',
        }));
        error = null;
      } else if (isMissingMobileColumnError(noCreatedFallback.error)) {
        const minimalFallback = await fetchAllRowsPaginated<{
          id: string;
          name: string;
          branch: string;
          year: string;
          initials: string;
          status: string;
        }>(() =>
          client
            .from('coordinators')
            .select('id, name, branch, year, initials, status')
            .order('id', { ascending: false })
        );
        data = minimalFallback.data.map((row) => ({ ...row, mobile_number: '', created_at: '' }));
        error = minimalFallback.error;
      } else {
        error = noCreatedFallback.error;
      }
    }

    if (error && isMissingMobileColumnError(error)) {
      const fallback = await fetchAllRowsPaginated<{
        id: string;
        name: string;
        branch: string;
        year: string;
        initials: string;
        status: string;
        created_at: string;
      }>(() =>
        client
          .from('coordinators')
          .select('id, name, branch, year, initials, status, created_at')
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
      );
      data = fallback.data.map((row) => ({ ...row, mobile_number: '' }));
      error = fallback.error;
    }

    if (error) {
      console.error('Error fetching coordinators from Supabase:', error);
      return NextResponse.json(
        { success: false, error: 'Failed to load coordinators.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      coordinators: data || [],
    });
  } catch (err: unknown) {
    console.error('API /api/coordinators GET error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error while fetching coordinators.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/coordinators
 * Inserts or upserts a coordinator in Supabase
 */
export async function POST(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Admin sign-in required.' },
        { status: 401 }
      );
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const { id, name, branch, year, password, initials, status, mobile_number } = parsed.body;

    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json(
        { success: false, error: 'Coordinator Name is required.' },
        { status: 400 }
      );
    }
    const cleanMobile = normalizeCoordinatorMobile(mobile_number);
    if (!cleanMobile) {
      return NextResponse.json(
        { success: false, error: 'Valid Coordinator Mobile Number (10-15 digits) is required.' },
        { status: 400 }
      );
    }
    if (typeof branch !== 'string' || !branch.trim() || typeof year !== 'string' || !year.trim()) {
      return NextResponse.json(
        { success: false, error: 'Branch and Year are required.' },
        { status: 400 }
      );
    }
    if (!isStrongPassword(password, 8)) {
      return NextResponse.json(
        { success: false, error: 'Password must be at least 8 characters long.' },
        { status: 400 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is currently unavailable.' },
        { status: 503 }
      );
    }

    const cleanName = name.trim().slice(0, 80);
    const cleanYear = year.trim();
    if (!ALLOWED_YEARS.has(cleanYear)) {
      return NextResponse.json(
        { success: false, error: 'Please select a valid academic year (1st Year - 4th Year).' },
        { status: 400 }
      );
    }
    const cleanBranch = branch.trim().slice(0, 100);
    const cleanInitials =
      (typeof initials === 'string' && initials.trim().toUpperCase().slice(0, 2)) ||
      cleanName
        .split(/\s+/)
        .filter(Boolean)
        .map((n: string) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2) ||
      'CO';
    const targetId =
      typeof id === 'string' && id.trim()
        ? id.trim()
        : `coord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const { data: sameYearCoords, error: sameYearErr } = await fetchAllRowsPaginated(() =>
      client
        .from('coordinators')
        .select('id, name, branch, year, password')
        .eq('year', cleanYear)
        .order('id', { ascending: true })
    );
    if (sameYearErr) {
      console.error('Coordinators POST lookup error:', sameYearErr);
      return NextResponse.json(
        { success: false, error: 'Failed to verify existing coordinators.' },
        { status: 500 }
      );
    }

    // Multiple coordinators are allowed per Year & Branch, but each must use a distinct login password
    const sameComboCoords = (sameYearCoords || []).filter(
      (c) => c.id !== targetId && isBranchMatch(c.branch || '', cleanBranch)
    );
    for (const peer of sameComboCoords) {
      const storedPass = (peer.password || '').trim();
      if (storedPass && (await verifyPasswordAsync(password, storedPass))) {
        return NextResponse.json(
          {
            success: false,
            error: `Another coordinator ("${peer.name}") in ${cleanYear} • ${cleanBranch} already uses this password. Please assign a unique password for each coordinator.`,
          },
          { status: 409 }
        );
      }
    }

    const { data: existingCoord, error: existingErr } = await client
      .from('coordinators')
      .select('id')
      .eq('id', targetId)
      .limit(1)
      .maybeSingle();
    if (existingErr) {
      console.error('Coordinators POST existing lookup error:', existingErr);
      return NextResponse.json(
        { success: false, error: 'Failed to check existing coordinator record.' },
        { status: 500 }
      );
    }

    const record: Record<string, string | null> = {
      id: targetId,
      name: cleanName,
      branch: cleanBranch,
      year: cleanYear,
      password: await hashPasswordAsync(password),
      initials: cleanInitials,
      mobile_number: cleanMobile,
      status: status === 'Inactive' ? 'Inactive' : 'Active',
    };
    if (existingCoord) {
      // Invalidate active coordinator sessions if existing coordinator is overwritten via POST upsert
      record.active_session_id = null;
      record.session_expires_at = null;
    }

    const SAFE_COLUMNS = 'id, name, branch, year, initials, mobile_number, status, created_at';
    const LEGACY_SAFE_COLUMNS = 'id, name, branch, year, initials, mobile_number, status';

    // Attempt upsert on primary key `id`
    let { data, error } = await client
      .from('coordinators')
      .upsert(record, { onConflict: 'id' })
      .select(SAFE_COLUMNS);

    if (error && isMissingCreatedAtColumnError(error)) {
      const legacyUpsert = await client
        .from('coordinators')
        .upsert(record, { onConflict: 'id' })
        .select(LEGACY_SAFE_COLUMNS);
      data = legacyUpsert.data as typeof data;
      error = legacyUpsert.error;
    }

    // If upsert fails on genuine new record, try direct insert
    if (error && !existingCoord && !isMissingMobileColumnError(error)) {
      const insertResult = await client
        .from('coordinators')
        .insert(record)
        .select(SAFE_COLUMNS);
      if (!insertResult.error) {
        data = insertResult.data;
        error = null;
      } else if (isMissingCreatedAtColumnError(insertResult.error)) {
        const legacyInsert = await client
          .from('coordinators')
          .insert(record)
          .select(LEGACY_SAFE_COLUMNS);
        if (!legacyInsert.error) {
          data = legacyInsert.data as typeof data;
          error = null;
        } else {
          error = legacyInsert.error;
        }
      } else {
        error = insertResult.error;
      }
    }

    if (error) {
      console.error('Supabase error inserting coordinator:', error);
      if (isMissingMobileColumnError(error)) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Database column 'mobile_number' is missing on table 'coordinators'. Run `ALTER TABLE public.coordinators ADD COLUMN IF NOT EXISTS mobile_number text default '';` in Supabase SQL Editor.",
          },
          { status: 500 }
        );
      }
      return NextResponse.json(
        { success: false, error: 'Failed to save coordinator record.' },
        { status: 500 }
      );
    }

    if (!existingCoord) {
      await adjustMaterialCounts(client, { coordinators: 1 });
    }

    const createdRow = Array.isArray(data) && data.length > 0 ? data[0] : null;
    const resolvedCreatedAt =
      createdRow && typeof (createdRow as { created_at?: unknown }).created_at === 'string'
        ? (createdRow as { created_at: string }).created_at
        : new Date().toISOString();

    return NextResponse.json({
      success: true,
      coordinator: {
        id: record.id,
        name: record.name,
        branch: record.branch,
        year: record.year,
        initials: record.initials,
        mobile_number: record.mobile_number,
        status: record.status,
        created_at: resolvedCreatedAt,
      },
      data,
    });
  } catch (err: unknown) {
    console.error('API /api/coordinators POST error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error while saving coordinator.' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/coordinators
 * Updates an existing coordinator in Supabase
 */
export async function PUT(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Admin sign-in required.' },
        { status: 401 }
      );
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const { id, name, branch, year, password, initials, status, mobile_number } = parsed.body;

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json(
        { success: false, error: 'Coordinator ID is required for update.' },
        { status: 400 }
      );
    }
    const cleanId = id.trim();

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const updatePayload: Record<string, string | null> = {};
    if (typeof name === 'string' && name.trim()) updatePayload.name = name.trim().slice(0, 80);
    if (typeof branch === 'string' && branch.trim()) updatePayload.branch = branch.trim().slice(0, 100);
    if (typeof year === 'string' && year.trim()) {
      const cleanYear = year.trim();
      if (!ALLOWED_YEARS.has(cleanYear)) {
        return NextResponse.json(
          { success: false, error: 'Please select a valid academic year (1st Year - 4th Year).' },
          { status: 400 }
        );
      }
      updatePayload.year = cleanYear;
    }
    if (mobile_number !== undefined) {
      if (typeof mobile_number !== 'string') {
        return NextResponse.json(
          { success: false, error: 'Invalid Mobile Number format.' },
          { status: 400 }
        );
      }
      if (mobile_number.trim().length > 0) {
        const cleanMobile = normalizeCoordinatorMobile(mobile_number);
        if (!cleanMobile) {
          return NextResponse.json(
            { success: false, error: 'Please enter a valid 10-15 digit Mobile Number.' },
            { status: 400 }
          );
        }
        updatePayload.mobile_number = cleanMobile;
      } else {
        updatePayload.mobile_number = '';
      }
    }
    if (typeof password === 'string' && password.length > 0) {
      if (!isStrongPassword(password, 8)) {
        return NextResponse.json(
          { success: false, error: 'Password must be at least 8 characters long.' },
          { status: 400 }
        );
      }
      updatePayload.password = await hashPasswordAsync(password);
    }
    if (typeof initials === 'string' && initials.trim()) updatePayload.initials = initials.trim().toUpperCase().slice(0, 2);
    if (status === 'Active' || status === 'Inactive') updatePayload.status = status;

    if (Object.keys(updatePayload).length === 0) {
      return NextResponse.json(
        { success: false, error: 'No valid coordinator fields provided to update.' },
        { status: 400 }
      );
    }

    const shouldRevokeSession = Boolean(
      updatePayload.password ||
        updatePayload.year ||
        updatePayload.branch ||
        updatePayload.status === 'Inactive'
    );
    if (shouldRevokeSession) {
      updatePayload.active_session_id = null;
      updatePayload.session_expires_at = null;
    }

    const hasNewPlaintextPassword = typeof password === 'string' && password.length > 0;
    if (hasNewPlaintextPassword) {
      let targetYear = updatePayload.year || '';
      let targetBranch = updatePayload.branch || '';

      if (!targetYear || !targetBranch) {
        const { data: currentRow, error: currentErr } = await client
          .from('coordinators')
          .select('year, branch')
          .eq('id', cleanId)
          .limit(1)
          .maybeSingle();

        if (currentErr) {
          console.error('Coordinators PUT current lookup error:', currentErr);
          return NextResponse.json(
            { success: false, error: 'Failed to load existing coordinator details.' },
            { status: 500 }
          );
        }
        targetYear = targetYear || currentRow?.year || '';
        targetBranch = targetBranch || currentRow?.branch || '';
      }

      if (targetYear && targetBranch) {
        const { data: sameYearCoords, error: sameYearErr } = await fetchAllRowsPaginated(() =>
          client
            .from('coordinators')
            .select('id, name, branch, year, password')
            .eq('year', targetYear)
            .order('id', { ascending: true })
        );
        if (sameYearErr) {
          console.error('Coordinators PUT password check error:', sameYearErr);
          return NextResponse.json(
            { success: false, error: 'Failed to verify coordinator password uniqueness.' },
            { status: 500 }
          );
        }

        const sameComboPeers = (sameYearCoords || []).filter(
          (c) => c.id !== cleanId && isBranchMatch(c.branch || '', targetBranch)
        );
        for (const peer of sameComboPeers) {
          const storedPass = (peer.password || '').trim();
          if (storedPass && (await verifyPasswordAsync(password, storedPass))) {
            return NextResponse.json(
              {
                success: false,
                error: `Another coordinator ("${peer.name}") in ${targetYear} • ${targetBranch} already uses this password. Please assign a unique password for each coordinator.`,
              },
              { status: 409 }
            );
          }
        }
      }
    }

    const { data: updatedRows, error } = await client
      .from('coordinators')
      .update(updatePayload)
      .eq('id', cleanId)
      .select('id');

    if (error) {
      console.error('Supabase error updating coordinator:', error);
      if (isMissingMobileColumnError(error)) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Database column 'mobile_number' is missing on table 'coordinators'. Run `ALTER TABLE public.coordinators ADD COLUMN IF NOT EXISTS mobile_number text default '';` in Supabase SQL Editor.",
          },
          { status: 500 }
        );
      }
      return NextResponse.json(
        { success: false, error: 'Failed to update coordinator.' },
        { status: 500 }
      );
    }

    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Coordinator not found.' },
        { status: 404 }
      );
    }

    const safeUpdated = { ...updatePayload };
    delete safeUpdated.password;
    delete safeUpdated.active_session_id;
    delete safeUpdated.session_expires_at;
    return NextResponse.json({ success: true, updated: safeUpdated });
  } catch (err: unknown) {
    console.error('API /api/coordinators PUT error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error while updating coordinator.' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/coordinators
 * Deletes a coordinator from Supabase
 */
export async function DELETE(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Admin sign-in required.' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Coordinator ID is required.' },
        { status: 400 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const { data: deletedRows, error } = await client
      .from('coordinators')
      .delete()
      .eq('id', id)
      .select('id');

    if (error) {
      console.error('Supabase error deleting coordinator:', error);
      return NextResponse.json(
        { success: false, error: 'Failed to delete coordinator.' },
        { status: 500 }
      );
    }

    if (deletedRows && deletedRows.length > 0) {
      await adjustMaterialCounts(client, { coordinators: -deletedRows.length });
    }

    return NextResponse.json({ success: true, deletedId: id });
  } catch (err: unknown) {
    console.error('API /api/coordinators DELETE error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error while deleting coordinator.' },
      { status: 500 }
    );
  }
}
