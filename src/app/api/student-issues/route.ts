import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, getSupabaseClient } from '@/lib/supabase';
import {
  consumePersistentRateLimitSlot,
  formatRetryDuration,
  getClientIp,
  safeReadJsonBody,
  verifyActiveAdminSession,
} from '@/lib/serverAuth';
import { FIRST_YEAR_GROUPS, STANDARD_BRANCHES, YEARS } from '@/data/notesData';
import { adjustMaterialCounts } from '@/lib/serverCounters';
import { notifyStudentIssueSubmitted } from '@/lib/telegramAlert';

export const dynamic = 'force-dynamic';

function isMissingStudentIssuesTableError(error: unknown): boolean {
  const errObj = error as { message?: unknown; code?: unknown } | null;
  const msg = String(errObj?.message || '').toLowerCase();
  const code = String(errObj?.code || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    (msg.includes('student_issues') && (msg.includes('does not exist') || msg.includes('schema cache')))
  );
}

/**
 * GET /api/student-issues
 * STRICTLY Admin only: students can never fetch any student issues.
 */
export async function GET(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Only Admin can view student issues.' },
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

    const { searchParams } = new URL(req.url);
    const statusFilter = searchParams.get('status');

    const { data, error } = await fetchAllRowsPaginated(() => {
      let query = client
        .from('student_issues')
        .select('id, student_name, year, branch, subject, description, status, admin_reply, created_at, updated_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });

      if (statusFilter === 'Open' || statusFilter === 'Resolved') {
        query = query.eq('status', statusFilter);
      }
      return query;
    });

    if (error) {
      if (isMissingStudentIssuesTableError(error)) {
        return NextResponse.json(
          {
            success: false,
            tableMissing: true,
            error: 'Table "student_issues" does not exist in Supabase yet. Run the SQL in Admin -> Students Issues or supabase-schema.sql.',
          },
          { status: 503 }
        );
      }
      console.error('Student issues GET DB error:', error);
      return NextResponse.json({ success: false, error: 'Failed to load student issues.' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      issues: data || [],
    });
  } catch (err: unknown) {
    console.error('API /api/student-issues GET error:', err);
    return NextResponse.json(
      { success: false, error: 'Error fetching student issues.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/student-issues
 * Public student write-only submission: saves student name, year, branch, title, and issue details for Admin.
 * Returns only `{ success: true, id }` and never exposes stored issues.
 */
export async function POST(req: NextRequest) {
  try {
    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Server database is currently unavailable.' },
        { status: 503 }
      );
    }

    const rateKey = `student-issue:${getClientIp(req)}`;
    const limit = await consumePersistentRateLimitSlot(client, rateKey, 5, 10 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many issue submissions. Please try again after ${formatRetryDuration(limit.retryAfterSec)}.`,
        },
        { status: 429 }
      );
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON request payload.' },
        { status: 400 }
      );
    }
    const body = parsed.body;
    const studentName = String(body?.student_name || '').trim();
    const year = String(body?.year || '').trim();
    const branch = String(body?.branch || '').trim();
    const subject = String(body?.subject || '').trim();
    const description = String(body?.description || '').trim();

    if (studentName.length < 2 || studentName.length > 100) {
      return NextResponse.json(
        { success: false, error: 'Please enter your Name (2–100 characters).' },
        { status: 400 }
      );
    }

    if (!(YEARS as readonly string[]).includes(year)) {
      return NextResponse.json(
        { success: false, error: 'Please select a valid Year.' },
        { status: 400 }
      );
    }

    const allowedBranches: readonly string[] =
      year === '1st Year' ? FIRST_YEAR_GROUPS : STANDARD_BRANCHES;
    if (!allowedBranches.includes(branch)) {
      return NextResponse.json(
        { success: false, error: 'Please select a valid Branch / Group for your Year.' },
        { status: 400 }
      );
    }

    if (subject.length < 2 || subject.length > 160) {
      return NextResponse.json(
        { success: false, error: 'Please enter an Issue Title (2–160 characters).' },
        { status: 400 }
      );
    }

    if (description.length < 4 || description.length > 2000) {
      return NextResponse.json(
        { success: false, error: 'Please describe your issue (4–2000 characters).' },
        { status: 400 }
      );
    }

    const now = new Date().toISOString();
    const payload = {
      id: `st-issue-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      student_name: studentName,
      year,
      branch,
      subject,
      description,
      status: 'Open',
      admin_reply: null,
      created_at: now,
      updated_at: now,
    };

    const { error } = await client.from('student_issues').insert(payload);

    if (error) {
      if (isMissingStudentIssuesTableError(error)) {
        return NextResponse.json(
          {
            success: false,
            tableMissing: true,
            error: 'Student issues service is not initialized in the database yet. Please inform Admin.',
          },
          { status: 503 }
        );
      }
      console.error('Student issues POST DB error:', error);
      return NextResponse.json({ success: false, error: 'Unable to submit issue right now.' }, { status: 500 });
    }

    await adjustMaterialCounts(client, { openStudentIssues: 1 });
    await notifyStudentIssueSubmitted(req, {
      id: payload.id,
      studentName,
      year,
      branch,
      subject,
      description,
    });

    return NextResponse.json({
      success: true,
      id: payload.id,
    });
  } catch (err: unknown) {
    console.error('API /api/student-issues POST error:', err);
    return NextResponse.json(
      { success: false, error: 'Unable to submit issue right now.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/student-issues
 * Admin only: Solve/Resolve or Reopen a student issue and optionally store an Admin resolution note.
 */
export async function PATCH(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Only Admin can resolve student issues.' },
        { status: 401 }
      );
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const body = parsed.body;
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const hasStatusField = body.status !== undefined && body.status !== null;
    const status = body.status === 'Resolved' ? 'Resolved' : body.status === 'Open' ? 'Open' : null;
    if (hasStatusField && status === null) {
      return NextResponse.json(
        { success: false, error: 'Invalid issue status. Must be "Open" or "Resolved".' },
        { status: 400 }
      );
    }
    const adminReply =
      typeof body.admin_reply === 'string' ? body.admin_reply.trim().slice(0, 2000) || null : undefined;

    if (!id) {
      return NextResponse.json({ success: false, error: 'Issue ID is required.' }, { status: 400 });
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const { data: existingIssue, error: lookupErr } = await client
      .from('student_issues')
      .select('id, status')
      .eq('id', id)
      .limit(1)
      .maybeSingle();

    if (lookupErr) {
      if (isMissingStudentIssuesTableError(lookupErr)) {
        return NextResponse.json(
          { success: false, tableMissing: true, error: 'Table student_issues is missing.' },
          { status: 503 }
        );
      }
      console.error('Student issues PATCH lookup error:', lookupErr);
      return NextResponse.json({ success: false, error: 'Failed to look up student issue.' }, { status: 500 });
    }
    if (!existingIssue) {
      return NextResponse.json({ success: false, error: 'Student issue not found.' }, { status: 404 });
    }

    const isStatusTransition = Boolean(status && existingIssue.status !== status);
    const updatePayload: Record<string, string | null> = {
      updated_at: new Date().toISOString(),
    };
    if (status) updatePayload.status = status;
    if (adminReply !== undefined) updatePayload.admin_reply = adminReply;

    let query = client
      .from('student_issues')
      .update(updatePayload)
      .eq('id', id);
    if (isStatusTransition) {
      query = query.eq('status', existingIssue.status);
    }
    const { data: updatedRows, error } = await query.select();

    if (error) {
      if (isMissingStudentIssuesTableError(error)) {
        return NextResponse.json(
          { success: false, tableMissing: true, error: 'Table student_issues is missing.' },
          { status: 503 }
        );
      }
      console.error('Student issues PATCH update error:', error);
      return NextResponse.json({ success: false, error: 'Failed to update student issue.' }, { status: 500 });
    }

    if (!updatedRows || updatedRows.length === 0) {
      const { data: currentRow } = await client
        .from('student_issues')
        .select('*')
        .eq('id', id)
        .limit(1)
        .maybeSingle();
      if (!currentRow) {
        return NextResponse.json({ success: false, error: 'Student issue not found.' }, { status: 404 });
      }
      if (isStatusTransition) {
        return NextResponse.json(
          { success: false, error: 'Student issue status changed concurrently. Please refresh and try again.', issue: currentRow },
          { status: 409 }
        );
      }
      return NextResponse.json({ success: true, issue: currentRow });
    }

    if (isStatusTransition && status) {
      await adjustMaterialCounts(client, {
        openStudentIssues: status === 'Resolved' ? -1 : 1,
      });
    }

    return NextResponse.json({ success: true, issue: updatedRows[0] });
  } catch (err: unknown) {
    console.error('API /api/student-issues PATCH error:', err);
    return NextResponse.json(
      { success: false, error: 'Error updating student issue.' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/student-issues
 * Admin only: Permanently delete a single issue (?id=...), all solved (?mode=resolved), or all (?mode=all) from database.
 */
export async function DELETE(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Only Admin can delete student issues.' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const mode = searchParams.get('mode');

    if (!id && mode !== 'resolved' && mode !== 'all') {
      return NextResponse.json(
        { success: false, error: 'Issue ID or delete mode (resolved/all) is required.' },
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

    let preAllOpenCount: number | null = null;
    if (!id && mode === 'all') {
      const { count, error: cntErr } = await client
        .from('student_issues')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'Open');
      if (!cntErr && typeof count === 'number') {
        preAllOpenCount = count;
      }
    }

    let query = client.from('student_issues').delete();
    if (id) {
      query = query.eq('id', id);
    } else if (mode === 'resolved') {
      query = query.eq('status', 'Resolved');
    } else if (mode === 'all') {
      query = query.neq('id', '');
    }

    const { data: deletedRows, error } = await query.select('id, status');

    if (error) {
      if (isMissingStudentIssuesTableError(error)) {
        return NextResponse.json(
          { success: false, tableMissing: true, error: 'Table student_issues is missing.' },
          { status: 503 }
        );
      }
      console.error('Student issues DELETE DB error:', error);
      return NextResponse.json({ success: false, error: 'Failed to delete student issue.' }, { status: 500 });
    }

    const deletedOpenCount =
      !id && mode === 'all' && preAllOpenCount !== null
        ? preAllOpenCount
        : (deletedRows || []).filter((r: { status?: string }) => r.status === 'Open').length;
    if (deletedOpenCount > 0) {
      await adjustMaterialCounts(client, { openStudentIssues: -deletedOpenCount });
    }

    return NextResponse.json({
      success: true,
      deletedId: id || null,
      mode: mode || 'single',
    });
  } catch (err: unknown) {
    console.error('API /api/student-issues DELETE error:', err);
    return NextResponse.json(
      { success: false, error: 'Error deleting student issue.' },
      { status: 500 }
    );
  }
}
