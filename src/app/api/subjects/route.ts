import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, getSupabaseClient } from '@/lib/supabase';
import { safeReadJsonBody, verifyActiveAdminSession, verifyActiveCoordinatorSession } from '@/lib/serverAuth';
import { isBranchMatch } from '@/lib/coordinatorService';

export const dynamic = 'force-dynamic';

function resolveClient(req: NextRequest, isAdmin = false) {
  const customUrl = isAdmin ? (req.headers.get('x-supabase-url') || undefined) : undefined;
  const customKey = isAdmin
    ? (req.headers.get('x-supabase-key') || req.headers.get('x-supabase-anon-key') || undefined)
    : undefined;
  return getSupabaseClient(customUrl, customKey);
}

/**
 * GET /api/subjects
 * Public curriculum read for Students, Coordinators, and Admin.
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const year = searchParams.get('year');
    const branch = searchParams.get('branch');
    const semester = searchParams.get('semester');

    const isAdmin = Boolean(await verifyActiveAdminSession(req));
    const client = resolveClient(req, isAdmin);
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Supabase database is not configured.' },
        { status: 503 }
      );
    }

    const { data, error } = await fetchAllRowsPaginated(() => {
      let query = client
        .from('subjects')
        .select('id, title, code, year, branch, semester, unit_snippets, pyq_snippets, created_at')
        .order('created_at', { ascending: true });

      if (year && year !== 'All') query = query.eq('year', year);
      if (branch && branch !== 'All') query = query.eq('branch', branch);
      if (semester && semester !== 'All') query = query.eq('semester', semester);
      return query;
    });
    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, subjects: data || [] });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error fetching subjects.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/subjects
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
    const year = typeof body.year === 'string' ? body.year.trim() : '';
    const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
    const semester = typeof body.semester === 'string' ? body.semester.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const code = typeof body.code === 'string' && body.code.trim() ? body.code.trim() : 'SUB101';

    if (!year || !branch || !semester || !title) {
      return NextResponse.json(
        { success: false, error: 'Year, Branch, Semester, and Subject Title are required.' },
        { status: 400 }
      );
    }

    if (!adminSession && coordSession) {
      if (year !== coordSession.year || !coordSession.branch || !isBranchMatch(branch, coordSession.branch)) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. Cannot add subjects outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }
    }

    const client = resolveClient(req, Boolean(adminSession));
    if (!client) {
      return NextResponse.json({ success: false, error: 'Supabase database is not configured.' }, { status: 503 });
    }

    const { data: existingSubjects, error: dupCheckErr } = await client
      .from('subjects')
      .select('id, title, code')
      .eq('year', year)
      .eq('branch', branch)
      .eq('semester', semester);

    if (dupCheckErr) {
      return NextResponse.json({ success: false, error: dupCheckErr.message }, { status: 500 });
    }

    const normalizedTitle = title.toLowerCase();
    const duplicate = (existingSubjects || []).find(
      (s: any) => String(s.title || '').trim().toLowerCase() === normalizedTitle
    );
    if (duplicate) {
      return NextResponse.json(
        { success: false, error: `Subject "${duplicate.title}" already exists for ${year} • ${branch} • ${semester}.` },
        { status: 409 }
      );
    }

    const { error } = await client.from('subjects').insert([
      {
        title,
        code,
        year,
        branch,
        semester,
        unit_snippets: Array.isArray(body?.unitSnippets)
          ? body.unitSnippets
          : [`${title} Unit 1 concepts.`, `${title} Unit 2 examples.`],
        pyq_snippets: Array.isArray(body?.pyqSnippets)
          ? body.pyqSnippets
          : [`Important University Question Paper for ${title}.`],
      },
    ]);

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error adding subject.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/subjects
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
    const year = typeof body.year === 'string' ? body.year.trim() : '';
    const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
    const semester = typeof body.semester === 'string' ? body.semester.trim() : '';
    const oldTitle = typeof body.oldTitle === 'string' ? body.oldTitle.trim() : '';
    const newTitle = typeof body.newTitle === 'string' ? body.newTitle.trim() : '';
    const newCode = typeof body.newCode === 'string' ? body.newCode.trim() : '';

    if (!year || !branch || !semester || !oldTitle || !newTitle || !newCode) {
      return NextResponse.json(
        { success: false, error: 'Missing required subject update fields.' },
        { status: 400 }
      );
    }

    if (!adminSession && coordSession) {
      if (year !== coordSession.year || !coordSession.branch || !isBranchMatch(branch, coordSession.branch)) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. Cannot modify subjects outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }
    }

    const client = resolveClient(req, Boolean(adminSession));
    if (!client) {
      return NextResponse.json({ success: false, error: 'Supabase database is not configured.' }, { status: 503 });
    }

    const { data: existingSubj } = await client
      .from('subjects')
      .select('id, code')
      .eq('year', year)
      .eq('branch', branch)
      .eq('semester', semester)
      .eq('title', oldTitle)
      .limit(1)
      .maybeSingle();

    if (!existingSubj) {
      return NextResponse.json({ success: false, error: 'Subject not found.' }, { status: 404 });
    }

    if (oldTitle !== newTitle) {
      const { data: duplicateRows } = await client
        .from('subjects')
        .select('id')
        .eq('year', year)
        .eq('branch', branch)
        .eq('semester', semester)
        .eq('title', newTitle)
        .neq('id', existingSubj.id)
        .limit(1);

      if (duplicateRows && duplicateRows.length > 0) {
        return NextResponse.json(
          { success: false, error: `Subject "${newTitle}" already exists for ${year} / ${branch} / ${semester}.` },
          { status: 409 }
        );
      }
    }

    const { data: updatedRows, error } = await client
      .from('subjects')
      .update({ title: newTitle, code: newCode })
      .eq('id', existingSubj.id)
      .select('id');

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }
    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json({ success: false, error: 'Subject not found.' }, { status: 404 });
    }

    if (oldTitle !== newTitle) {
      const [nUpd, pUpd, lUpd] = await Promise.all([
        client.from('notes').update({ subject: newTitle }).eq('year', year).eq('branch', branch).eq('semester', semester).eq('subject', oldTitle),
        client.from('pyqs').update({ subject: newTitle }).eq('year', year).eq('branch', branch).eq('semester', semester).eq('subject', oldTitle),
        client.from('lectures').update({ subject: newTitle }).eq('year', year).eq('branch', branch).eq('semester', semester).eq('subject', oldTitle),
      ]);
      const cascadeErr = nUpd.error || pUpd.error || lUpd.error;
      if (cascadeErr) {
        // Best-effort rollback so curriculum and materials stay consistent
        await client
          .from('subjects')
          .update({ title: oldTitle, code: existingSubj.code })
          .eq('id', existingSubj.id);
        return NextResponse.json({ success: false, error: cascadeErr.message }, { status: 500 });
      }
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error updating subject.' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/subjects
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
    const year = String(searchParams.get('year') || '').trim();
    const branch = String(searchParams.get('branch') || '').trim();
    const semester = String(searchParams.get('semester') || '').trim();
    const title = String(searchParams.get('title') || '').trim();

    if (!year || !branch || !semester || !title) {
      return NextResponse.json({ success: false, error: 'Missing required subject delete parameters.' }, { status: 400 });
    }

    if (!adminSession && coordSession) {
      if (year !== coordSession.year || !coordSession.branch || !isBranchMatch(branch, coordSession.branch)) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. Cannot delete subjects outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }
    }

    const client = resolveClient(req, Boolean(adminSession));
    if (!client) {
      return NextResponse.json({ success: false, error: 'Supabase database is not configured.' }, { status: 503 });
    }

    const { data: deletedRows, error } = await client
      .from('subjects')
      .delete()
      .eq('year', year)
      .eq('branch', branch)
      .eq('semester', semester)
      .eq('title', title)
      .select('id');

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }
    if (!deletedRows || deletedRows.length === 0) {
      return NextResponse.json({ success: false, error: 'Subject not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error deleting subject.' },
      { status: 500 }
    );
  }
}
