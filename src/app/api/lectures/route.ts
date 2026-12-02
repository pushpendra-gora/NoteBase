import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, fetchRangeChunked, getSupabaseClient } from '@/lib/supabase';
import { safeReadJsonBody, verifyActiveAdminSession, verifyActiveCoordinatorSession } from '@/lib/serverAuth';
import { isBranchMatch } from '@/lib/coordinatorService';
import { normalizeSafeExternalUrl } from '@/lib/urlSafety';
import { adjustMaterialCounts } from '@/lib/serverCounters';

export const dynamic = 'force-dynamic';

function resolveClient(req: NextRequest, isAdmin = false) {
  const customUrl = isAdmin ? (req.headers.get('x-supabase-url') || undefined) : undefined;
  const customKey = isAdmin
    ? (req.headers.get('x-supabase-key') || req.headers.get('x-supabase-anon-key') || undefined)
    : undefined;
  return getSupabaseClient(customUrl, customKey);
}

/**
 * GET /api/lectures
 * Public read for Students, Coordinators, and Admin.
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const year = searchParams.get('year');
    const branch = searchParams.get('branch');
    const semester = searchParams.get('semester');
    const subject = searchParams.get('subject');
    const limitParam = searchParams.get('limit');
    const offsetParam = searchParams.get('offset');
    const limit = limitParam ? Math.min(100, Math.max(1, parseInt(limitParam, 10) || 20)) : null;
    const offset = offsetParam ? Math.max(0, parseInt(offsetParam, 10) || 0) : 0;

    const isAdmin = Boolean(await verifyActiveAdminSession(req));
    const client = resolveClient(req, isAdmin);
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Supabase database is not configured.' },
        { status: 503 }
      );
    }

    const buildQuery = () => {
      let query = client
        .from('lectures')
        .select('id, title, subject, semester, year, branch, faculty, link, date, created_at')
        .order('date', { ascending: false });

      if (year && year !== 'All') query = query.eq('year', year);
      if (branch && branch !== 'All') query = query.eq('branch', branch);
      if (semester && semester !== 'All') query = query.eq('semester', semester);
      if (subject && subject !== 'All') query = query.eq('subject', subject);
      return query;
    };

    const { data, error } =
      limit !== null
        ? await fetchRangeChunked(buildQuery, offset, offset + limit)
        : await fetchAllRowsPaginated(buildQuery);

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    if (limit !== null) {
      const rows = data || [];
      return NextResponse.json({
        success: true,
        lectures: rows.slice(0, limit),
        hasMore: rows.length > limit,
      });
    }

    return NextResponse.json({ success: true, lectures: data || [] });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error fetching lectures.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/lectures
 * Authenticated Staff (Admin or Coordinator for their own Year & Branch).
 */
export async function POST(req: NextRequest) {
  try {
    const adminSession = await verifyActiveAdminSession(req);
    const coordSession = adminSession ? null : await verifyActiveCoordinatorSession(req);
    if (!adminSession && !coordSession) {
      return NextResponse.json({ success: false, error: 'Unauthorized.' }, { status: 401 });
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const body = parsed.body;
    const rawId = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : '';
    const id = rawId || `lec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    const semester = typeof body.semester === 'string' ? body.semester.trim() : '';
    const year = typeof body.year === 'string' ? body.year.trim() : '';
    const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
    const date = typeof body.date === 'string' && body.date.trim() ? body.date.trim() : new Date().toISOString().split('T')[0];
    const rawLink = typeof body.link === 'string' ? body.link.trim() : '';

    if (!title || !subject || !semester || !year || !branch) {
      return NextResponse.json(
        { success: false, error: 'Title, Subject, Semester, Year, and Branch are required.' },
        { status: 400 }
      );
    }

    const safeLink = rawLink ? normalizeSafeExternalUrl(rawLink) : null;
    if (rawLink && !safeLink) {
      return NextResponse.json(
        { success: false, error: 'Invalid lecture URL. Only http:// and https:// links are allowed.' },
        { status: 400 }
      );
    }

    if (!adminSession && coordSession) {
      if (year !== coordSession.year || !coordSession.branch || !isBranchMatch(branch, coordSession.branch)) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. Cannot publish lectures outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }
    }

    const client = resolveClient(req, Boolean(adminSession));
    if (!client) {
      return NextResponse.json({ success: false, error: 'Supabase database is not configured.' }, { status: 503 });
    }

    const { data: existingLec } = await client
      .from('lectures')
      .select('id, year, branch, created_at')
      .eq('id', id)
      .limit(1)
      .maybeSingle();

    if (!adminSession && coordSession && existingLec) {
      if (
        existingLec.year !== coordSession.year ||
        !coordSession.branch ||
        !existingLec.branch ||
        !isBranchMatch(existingLec.branch, coordSession.branch)
      ) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. You cannot overwrite lectures belonging to another Year & Branch.' },
          { status: 403 }
        );
      }
    }

    const { error } = await client.from('lectures').upsert({
      id,
      title,
      subject,
      semester,
      year,
      branch,
      link: safeLink,
      date,
      created_at: existingLec?.created_at || new Date().toISOString(),
    });

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    if (!existingLec) {
      await adjustMaterialCounts(client, { lectures: 1, year, yearDelta: 1 });
    } else if (existingLec.year && existingLec.year !== year) {
      await adjustMaterialCounts(client, {
        prevYear: existingLec.year,
        prevYearDelta: -1,
        year,
        yearDelta: 1,
      });
    }

    return NextResponse.json({ success: true, id });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error saving lecture.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/lectures
 * Authenticated Staff (Admin or Coordinator for their own Year & Branch).
 */
export async function PATCH(req: NextRequest) {
  try {
    const adminSession = await verifyActiveAdminSession(req);
    const coordSession = adminSession ? null : await verifyActiveCoordinatorSession(req);
    if (!adminSession && !coordSession) {
      return NextResponse.json({ success: false, error: 'Unauthorized.' }, { status: 401 });
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const body = parsed.body;
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const rawLink = body.link === null ? '' : typeof body.link === 'string' ? body.link.trim() : undefined;

    if (!id || !title) {
      return NextResponse.json({ success: false, error: 'Lecture ID and Title are required.' }, { status: 400 });
    }

    const safeLink = rawLink ? normalizeSafeExternalUrl(rawLink) : null;
    if (rawLink && !safeLink) {
      return NextResponse.json(
        { success: false, error: 'Invalid lecture URL. Only http:// and https:// links are allowed.' },
        { status: 400 }
      );
    }

    const client = resolveClient(req, Boolean(adminSession));
    if (!client) {
      return NextResponse.json({ success: false, error: 'Supabase database is not configured.' }, { status: 503 });
    }

    if (!adminSession && coordSession) {
      const { data: row } = await client
        .from('lectures')
        .select('year, branch')
        .eq('id', id)
        .limit(1)
        .maybeSingle();

      if (
        !row ||
        row.year !== coordSession.year ||
        !coordSession.branch ||
        !isBranchMatch(row.branch, coordSession.branch)
      ) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. Cannot edit lectures outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }
    }

    const updatePayload: Record<string, any> = { title };
    if (rawLink !== undefined) updatePayload.link = safeLink;

    const { data: updatedRows, error } = await client.from('lectures').update(updatePayload).eq('id', id).select('id');
    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }
    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json({ success: false, error: 'Lecture not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error updating lecture.' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/lectures
 * Authenticated Staff (Admin or Coordinator for their own Year & Branch).
 */
export async function DELETE(req: NextRequest) {
  try {
    const adminSession = await verifyActiveAdminSession(req);
    const coordSession = adminSession ? null : await verifyActiveCoordinatorSession(req);
    if (!adminSession && !coordSession) {
      return NextResponse.json({ success: false, error: 'Unauthorized.' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const id = String(searchParams.get('id') || '').trim();
    if (!id) {
      return NextResponse.json({ success: false, error: 'Lecture ID is required.' }, { status: 400 });
    }

    const client = resolveClient(req, Boolean(adminSession));
    if (!client) {
      return NextResponse.json({ success: false, error: 'Supabase database is not configured.' }, { status: 503 });
    }

    if (!adminSession && coordSession) {
      const { data: existingRow } = await client
        .from('lectures')
        .select('year, branch')
        .eq('id', id)
        .limit(1)
        .maybeSingle();

      if (
        !existingRow ||
        existingRow.year !== coordSession.year ||
        !coordSession.branch ||
        !isBranchMatch(existingRow.branch, coordSession.branch)
      ) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. Cannot delete lectures outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }
    }

    let delQuery = client.from('lectures').delete().eq('id', id);
    if (!adminSession && coordSession?.year) {
      delQuery = delQuery.eq('year', coordSession.year);
    }
    const { data: deletedRows, error } = await delQuery.select('id, year');
    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    if (deletedRows && deletedRows.length > 0) {
      await adjustMaterialCounts(client, {
        lectures: -deletedRows.length,
        year: deletedRows[0]?.year || null,
        yearDelta: -deletedRows.length,
      });
    }

    return NextResponse.json({ success: true, deletedId: id });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error deleting lecture.' },
      { status: 500 }
    );
  }
}
