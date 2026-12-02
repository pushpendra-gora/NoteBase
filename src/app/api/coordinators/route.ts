import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, getSupabaseClient } from '@/lib/supabase';
import {
  hashPassword,
  isMissingSessionColumnError,
  safeReadJsonBody,
  verifyActiveAdminSession,
} from '@/lib/serverAuth';
import { adjustMaterialCounts } from '@/lib/serverCounters';
import { isBranchMatch } from '@/lib/coordinatorService';

export const dynamic = 'force-dynamic';

function resolveClient(req: NextRequest, isAdmin = false) {
  const customUrl = isAdmin ? (req.headers.get('x-supabase-url') || undefined) : undefined;
  const customKey = isAdmin ? (req.headers.get('x-supabase-key') || req.headers.get('x-supabase-anon-key') || undefined) : undefined;
  return getSupabaseClient(customUrl, customKey);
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

    const client = resolveClient(req, true);
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Supabase client is not configured. Please set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY on Vercel or in Admin Settings.' },
        { status: 503 }
      );
    }

    const { data, error } = await fetchAllRowsPaginated(() =>
      client
        .from('coordinators')
        .select('id, name, branch, year, initials, status, created_at')
        .order('created_at', { ascending: false })
    );

    if (error) {
      console.error('Error fetching coordinators from Supabase:', error);
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      coordinators: data || [],
    });
  } catch (err: any) {
    console.error('API /api/coordinators GET error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Internal server error while fetching coordinators.' },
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
    const { id, name, branch, year, password, initials, status } = parsed.body;

    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json(
        { success: false, error: 'Coordinator Name is required.' },
        { status: 400 }
      );
    }
    if (typeof branch !== 'string' || !branch.trim() || typeof year !== 'string' || !year.trim()) {
      return NextResponse.json(
        { success: false, error: 'Branch and Year are required.' },
        { status: 400 }
      );
    }
    if (typeof password !== 'string' || !password.trim()) {
      return NextResponse.json(
        { success: false, error: 'Password is required.' },
        { status: 400 }
      );
    }

    const client = resolveClient(req, true);
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Supabase database is not connected. Please verify NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY on Vercel or Admin Settings.' },
        { status: 503 }
      );
    }

    const cleanName = name.trim();
    const cleanYear = year.trim();
    const cleanBranch = branch.trim();
    const cleanInitials =
      (typeof initials === 'string' && initials.trim()) ||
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

    const { data: sameYearCoords } = await fetchAllRowsPaginated(() =>
      client
        .from('coordinators')
        .select('id, name, branch, year')
        .eq('year', cleanYear)
    );

    const duplicateCoord = (sameYearCoords || []).find(
      (c: any) => c.id !== targetId && isBranchMatch(c.branch || '', cleanBranch)
    );
    if (duplicateCoord) {
      return NextResponse.json(
        {
          success: false,
          error: `Coordinator "${duplicateCoord.name}" is already registered for ${cleanYear} • ${cleanBranch}. Only 1 coordinator is allowed per Year & Branch.`,
        },
        { status: 409 }
      );
    }

    const { data: existingCoord } = await client
      .from('coordinators')
      .select('id')
      .eq('id', targetId)
      .limit(1)
      .maybeSingle();

    const record: Record<string, any> = {
      id: targetId,
      name: cleanName,
      branch: cleanBranch,
      year: cleanYear,
      password: hashPassword(password.trim()),
      initials: cleanInitials,
      status: status === 'Inactive' ? 'Inactive' : 'Active',
    };
    if (existingCoord) {
      // Invalidate active coordinator sessions if existing coordinator is overwritten via POST upsert
      record.active_session_id = null;
      record.session_expires_at = null;
    }

    const SAFE_COLUMNS = 'id, name, branch, year, initials, status, created_at';

    // Attempt upsert on primary key `id`
    let { data, error } = await client
      .from('coordinators')
      .upsert(record, { onConflict: 'id' })
      .select(SAFE_COLUMNS);

    if (error && existingCoord && isMissingSessionColumnError(error)) {
      const { active_session_id: _omitSid, session_expires_at: _omitExp, ...fallbackRecord } = record;
      const fallbackUpsert = await client
        .from('coordinators')
        .upsert(fallbackRecord, { onConflict: 'id' })
        .select(SAFE_COLUMNS);
      data = fallbackUpsert.data;
      error = fallbackUpsert.error;
    }

    // If upsert fails on genuine new record, try direct insert
    if (error && !existingCoord) {
      const insertResult = await client
        .from('coordinators')
        .insert(record)
        .select(SAFE_COLUMNS);
      if (!insertResult.error) {
        data = insertResult.data;
        error = null;
      } else {
        error = insertResult.error;
      }
    }

    if (error) {
      console.error('Supabase error inserting coordinator:', error);
      const isTableMissing = error.message.includes('does not exist') || error.code === '42P01';
      return NextResponse.json(
        { 
          success: false, 
          error: isTableMissing 
            ? "Table 'coordinators' does not exist in Supabase. Please run supabase-schema.sql in Supabase SQL Editor."
            : error.message,
          code: error.code,
        },
        { status: 500 }
      );
    }

    if (!existingCoord) {
      await adjustMaterialCounts(client, { coordinators: 1 });
    }

    return NextResponse.json({
      success: true,
      coordinator: {
        id: record.id,
        name: record.name,
        branch: record.branch,
        year: record.year,
        initials: record.initials,
        status: record.status,
      },
      data,
    });
  } catch (err: any) {
    console.error('API /api/coordinators POST error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Internal server error while saving coordinator to Supabase.' },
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
    const { id, name, branch, year, password, initials, status } = parsed.body;

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json(
        { success: false, error: 'Coordinator ID is required for update.' },
        { status: 400 }
      );
    }
    const cleanId = id.trim();

    const client = resolveClient(req, true);
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Supabase client is not connected.' },
        { status: 503 }
      );
    }

    const updatePayload: any = {};
    if (typeof name === 'string' && name.trim()) updatePayload.name = name.trim();
    if (typeof branch === 'string' && branch.trim()) updatePayload.branch = branch.trim();
    if (typeof year === 'string' && year.trim()) updatePayload.year = year.trim();
    if (typeof password === 'string' && password.trim()) updatePayload.password = hashPassword(password.trim());
    if (typeof initials === 'string' && initials.trim()) updatePayload.initials = initials.trim();
    if (status === 'Active' || status === 'Inactive') updatePayload.status = status;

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

    if (updatePayload.year || updatePayload.branch) {
      const { data: currentRow } = await client
        .from('coordinators')
        .select('year, branch')
        .eq('id', cleanId)
        .limit(1)
        .maybeSingle();

      const targetYear = updatePayload.year || currentRow?.year || '';
      const targetBranch = updatePayload.branch || currentRow?.branch || '';

      if (targetYear && targetBranch) {
        const { data: sameYearCoords } = await fetchAllRowsPaginated(() =>
          client
            .from('coordinators')
            .select('id, name, branch, year')
            .eq('year', targetYear)
        );

        const duplicateCoord = (sameYearCoords || []).find(
          (c: any) => c.id !== cleanId && isBranchMatch(c.branch || '', targetBranch)
        );
        if (duplicateCoord) {
          return NextResponse.json(
            {
              success: false,
              error: `Coordinator "${duplicateCoord.name}" is already registered for ${targetYear} • ${targetBranch}. Only 1 coordinator is allowed per Year & Branch.`,
            },
            { status: 409 }
          );
        }
      }
    }

    let { data: updatedRows, error } = await client
      .from('coordinators')
      .update(updatePayload)
      .eq('id', cleanId)
      .select('id');

    if (error && shouldRevokeSession && isMissingSessionColumnError(error)) {
      const { active_session_id: _omitSid, session_expires_at: _omitExp, ...fallbackPayload } =
        updatePayload;
      const fallbackRes = await client
        .from('coordinators')
        .update(fallbackPayload)
        .eq('id', cleanId)
        .select('id');
      updatedRows = fallbackRes.data;
      error = fallbackRes.error;
    }

    if (error) {
      console.error('Supabase error updating coordinator:', error);
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 500 }
      );
    }

    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Coordinator not found.' },
        { status: 404 }
      );
    }

    const {
      password: _omitPassword,
      active_session_id: _omitSessionId,
      session_expires_at: _omitSessionExp,
      ...safeUpdated
    } = updatePayload;
    return NextResponse.json({ success: true, updated: safeUpdated });
  } catch (err: any) {
    console.error('API /api/coordinators PUT error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Internal server error while updating coordinator.' },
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

    const client = resolveClient(req, true);
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Supabase client is not connected.' },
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
        { success: false, error: error.message },
        { status: 500 }
      );
    }

    if (deletedRows && deletedRows.length > 0) {
      await adjustMaterialCounts(client, { coordinators: -deletedRows.length });
    }

    return NextResponse.json({ success: true, deletedId: id });
  } catch (err: any) {
    console.error('API /api/coordinators DELETE error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Internal server error while deleting coordinator.' },
      { status: 500 }
    );
  }
}
