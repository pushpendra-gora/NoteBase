import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, getSupabaseClient } from '@/lib/supabase';
import {
  consumePersistentRateLimitSlot,
  formatRetryDuration,
  safeReadJsonBody,
  verifyActiveAdminSession,
  verifyActiveCoordinatorSession,
  verifyActiveStaffSession,
} from '@/lib/serverAuth';
import { isBranchMatch } from '@/lib/coordinatorService';
import { adjustMaterialCounts } from '@/lib/serverCounters';
import { notifyCoordinatorIssueSubmitted } from '@/lib/telegramAlert';

export const dynamic = 'force-dynamic';

function isMissingIssuesTableError(error: unknown): boolean {
  const errObj = error as { message?: unknown; code?: unknown } | null;
  const msg = String(errObj?.message || '').toLowerCase();
  const code = String(errObj?.code || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    (msg.includes('coordinator_issues') && (msg.includes('does not exist') || msg.includes('schema cache')))
  );
}

/**
 * GET /api/issues
 * Admin sees all coordinator issues; Coordinator sees only their own year/branch issues.
 */
export async function GET(req: NextRequest) {
  try {
    const portalHint = new URL(req.url).searchParams.get('portal');
    const adminSession = portalHint === 'coordinator' ? null : await verifyActiveAdminSession(req);
    const coordSession =
      portalHint === 'admin'
        ? null
        : adminSession
        ? null
        : await verifyActiveCoordinatorSession(req);
    if (!adminSession && !coordSession) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Staff sign-in required.' },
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
        .from('coordinator_issues')
        .select('id, coordinator_id, coordinator_name, year, branch, subject, description, status, admin_reply, created_at, updated_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });

      if (statusFilter === 'Open' || statusFilter === 'Resolved') {
        query = query.eq('status', statusFilter);
      }

      if (!adminSession && coordSession?.year) {
        query = query.eq('year', coordSession.year);
      }
      return query;
    });

    if (error) {
      if (isMissingIssuesTableError(error)) {
        return NextResponse.json(
          {
            success: false,
            tableMissing: true,
            error: 'Table "coordinator_issues" does not exist in Supabase yet. Run supabase-schema.sql in Supabase SQL Editor.',
          },
          { status: 503 }
        );
      }
      console.error('Issues GET DB error:', error);
      return NextResponse.json({ success: false, error: 'Failed to load issues.' }, { status: 500 });
    }

    let issues = data || [];
    if (!adminSession && coordSession) {
      issues = issues.filter(
        (item) =>
          (coordSession.id && item.coordinator_id === coordSession.id) ||
          (item.year === coordSession.year &&
            coordSession.branch &&
            isBranchMatch(item.branch, coordSession.branch))
      );
    }

    return NextResponse.json({
      success: true,
      issues,
    });
  } catch (err: unknown) {
    console.error('API /api/issues GET error:', err);
    return NextResponse.json(
      { success: false, error: 'Error fetching issues.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/issues
 * Allows Coordinator (or Staff) to submit an issue to Admin and store it in Supabase.
 */
export async function POST(req: NextRequest) {
  try {
    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const body = parsed.body;
    const portalHint =
      typeof body?.portal === 'string'
        ? body.portal
        : new URL(req.url).searchParams.get('portal');
    const staff =
      portalHint === 'coordinator'
        ? await verifyActiveCoordinatorSession(req)
        : portalHint === 'admin'
        ? await verifyActiveAdminSession(req)
        : await verifyActiveStaffSession(req);
    if (!staff) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Staff sign-in required.' },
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

    const rateKey = `coord-issue:${staff.id}`;
    const limit = await consumePersistentRateLimitSlot(client, rateKey, 15, 10 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many issue submissions. Please try again after ${formatRetryDuration(limit.retryAfterSec)}.`,
        },
        { status: 429 }
      );
    }

    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';

    if (!subject || subject.length > 160) {
      return NextResponse.json(
        { success: false, error: 'Please enter an Issue Subject / Title (1–160 characters).' },
        { status: 400 }
      );
    }
    if (!description || description.length > 2000) {
      return NextResponse.json(
        { success: false, error: 'Please write the issue details (1–2000 characters) before sending.' },
        { status: 400 }
      );
    }

    const coordSession = staff.role === 'coordinator' ? staff : null;
    const coordinatorName = (
      (coordSession?.name && coordSession.name.trim()) ||
      String(body?.coordinator_name || '').trim() ||
      'Coordinator'
    ).slice(0, 100);
    const year = (
      (coordSession?.year && coordSession.year.trim()) ||
      String(body?.year || '').trim() ||
      'All Years'
    ).slice(0, 32);
    const branch = (
      (coordSession?.branch && coordSession.branch.trim()) ||
      String(body?.branch || '').trim() ||
      'All Branches'
    ).slice(0, 80);
    const coordinatorId = coordSession?.id || String(body?.coordinator_id || '').trim().slice(0, 80) || null;

    const now = new Date().toISOString();
    const payload = {
      id: `issue-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      coordinator_id: coordinatorId,
      coordinator_name: coordinatorName,
      year,
      branch,
      subject,
      description,
      status: 'Open',
      admin_reply: null,
      created_at: now,
      updated_at: now,
    };

    const { data, error } = await client
      .from('coordinator_issues')
      .insert(payload)
      .select()
      .single();

    if (error) {
      if (isMissingIssuesTableError(error)) {
        return NextResponse.json(
          {
            success: false,
            tableMissing: true,
            error: 'Issues table is not created in Supabase yet. Please ask Admin to run the updated SQL schema.',
          },
          { status: 503 }
        );
      }
      console.error('Issues POST DB error:', error);
      return NextResponse.json({ success: false, error: 'Failed to submit issue.' }, { status: 500 });
    }

    await adjustMaterialCounts(client, { openIssues: 1 });
    await notifyCoordinatorIssueSubmitted(req, {
      id: payload.id,
      coordinatorName,
      coordinatorId,
      year,
      branch,
      subject,
      description,
    });

    return NextResponse.json({
      success: true,
      issue: data || payload,
    });
  } catch (err: unknown) {
    console.error('API /api/issues POST error:', err);
    return NextResponse.json(
      { success: false, error: 'Error submitting issue.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/issues
 * Admin only: Solve/Resolve (or Reopen) an issue and optionally save an Admin reply.
 */
export async function PATCH(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Only Admin can resolve or update issues.' },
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
      .from('coordinator_issues')
      .select('id, status')
      .eq('id', id)
      .limit(1)
      .maybeSingle();

    if (lookupErr) {
      if (isMissingIssuesTableError(lookupErr)) {
        return NextResponse.json(
          { success: false, tableMissing: true, error: 'Table coordinator_issues is missing.' },
          { status: 503 }
        );
      }
      console.error('Issues PATCH lookup error:', lookupErr);
      return NextResponse.json({ success: false, error: 'Failed to look up issue.' }, { status: 500 });
    }
    if (!existingIssue) {
      return NextResponse.json({ success: false, error: 'Issue not found.' }, { status: 404 });
    }

    const isStatusTransition = Boolean(status && existingIssue.status !== status);
    const updatePayload: Record<string, string | null> = {
      updated_at: new Date().toISOString(),
    };
    if (status) updatePayload.status = status;
    if (adminReply !== undefined) updatePayload.admin_reply = adminReply;

    let query = client
      .from('coordinator_issues')
      .update(updatePayload)
      .eq('id', id);
    if (isStatusTransition) {
      query = query.eq('status', existingIssue.status);
    }
    const { data: updatedRows, error } = await query.select();

    if (error) {
      if (isMissingIssuesTableError(error)) {
        return NextResponse.json(
          { success: false, tableMissing: true, error: 'Table coordinator_issues is missing.' },
          { status: 503 }
        );
      }
      console.error('Issues PATCH update error:', error);
      return NextResponse.json({ success: false, error: 'Failed to update issue.' }, { status: 500 });
    }

    if (!updatedRows || updatedRows.length === 0) {
      const { data: currentRow } = await client
        .from('coordinator_issues')
        .select('*')
        .eq('id', id)
        .limit(1)
        .maybeSingle();
      if (!currentRow) {
        return NextResponse.json({ success: false, error: 'Issue not found.' }, { status: 404 });
      }
      if (isStatusTransition) {
        return NextResponse.json(
          { success: false, error: 'Issue status changed concurrently. Please refresh and try again.', issue: currentRow },
          { status: 409 }
        );
      }
      return NextResponse.json({ success: true, issue: currentRow });
    }

    if (isStatusTransition && status) {
      await adjustMaterialCounts(client, {
        openIssues: status === 'Resolved' ? -1 : 1,
      });
    }

    return NextResponse.json({ success: true, issue: updatedRows[0] });
  } catch (err: unknown) {
    console.error('API /api/issues PATCH error:', err);
    return NextResponse.json(
      { success: false, error: 'Error updating issue.' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/issues
 * Admin only: Permanently delete a single issue (?id=...), all resolved (?mode=resolved), or all (?mode=all) from database.
 */
export async function DELETE(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Only Admin can delete issues.' },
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
        .from('coordinator_issues')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'Open');
      if (!cntErr && typeof count === 'number') {
        preAllOpenCount = count;
      }
    }

    let query = client.from('coordinator_issues').delete();
    if (id) {
      query = query.eq('id', id);
    } else if (mode === 'resolved') {
      query = query.eq('status', 'Resolved');
    } else if (mode === 'all') {
      query = query.neq('id', '');
    }

    const { data: deletedRows, error } = await query.select('id, status');

    if (error) {
      if (isMissingIssuesTableError(error)) {
        return NextResponse.json(
          { success: false, tableMissing: true, error: 'Table coordinator_issues is missing.' },
          { status: 503 }
        );
      }
      console.error('Issues DELETE DB error:', error);
      return NextResponse.json({ success: false, error: 'Failed to delete issue.' }, { status: 500 });
    }

    const deletedOpenCount =
      !id && mode === 'all' && preAllOpenCount !== null
        ? preAllOpenCount
        : (deletedRows || []).filter((r: { status?: string }) => r.status === 'Open').length;
    if (deletedOpenCount > 0) {
      await adjustMaterialCounts(client, { openIssues: -deletedOpenCount });
    }

    return NextResponse.json({
      success: true,
      deletedId: id || null,
      mode: mode || 'single',
    });
  } catch (err: unknown) {
    console.error('API /api/issues DELETE error:', err);
    return NextResponse.json(
      { success: false, error: 'Error deleting issue.' },
      { status: 500 }
    );
  }
}
