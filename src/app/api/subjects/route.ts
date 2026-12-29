import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, fetchRangeChunked, getSupabaseClient, updateRowsByIdsChunked } from '@/lib/supabase';
import {
  safeReadJsonBody,
  verifyActiveAdminSession,
  verifyActiveCoordinatorSession,
  verifyActiveStaffSession,
} from '@/lib/serverAuth';
import { getBranchFilterAliases, isBranchMatch } from '@/lib/coordinatorService';

export const dynamic = 'force-dynamic';

const ALLOWED_YEARS = new Set(['1st Year', '2nd Year', '3rd Year', '4th Year']);

function sanitizeSnippetArray(raw: unknown, fallback: string[]): string[] {
  if (!Array.isArray(raw)) return fallback;
  const cleaned = raw
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 500))
    .slice(0, 20);
  return cleaned.length > 0 ? cleaned : fallback;
}

function normalizeSubjectCategory(raw: unknown): 'Subject' | 'Lab' {
  return raw === 'Lab' ? 'Lab' : 'Subject';
}

function isMissingColumnError(err: unknown, columnName: string): boolean {
  const errObj = err as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown } | null;
  if (!errObj) return false;
  const code = String(errObj.code || '').toUpperCase();
  const msg = String(errObj.message || errObj.details || errObj.hint || '').toLowerCase();
  return (
    msg.includes(columnName.toLowerCase()) &&
    (code === '42703' || code === 'PGRST204' || msg.includes('column') || msg.includes('schema cache'))
  );
}

function isMissingOptionalTable(err: unknown): boolean {
  const errObj = err as { code?: unknown; message?: unknown; details?: unknown } | null;
  if (!errObj) return false;
  const code = String(errObj.code || '').toUpperCase();
  const msg = String(errObj.message || errObj.details || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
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
    const limitParam = searchParams.get('limit');
    const offsetParam = searchParams.get('offset');

    const isStaff = Boolean(await verifyActiveStaffSession(req));
    const isScopedCatalog = Boolean(
      year && year !== 'All' && branch && branch !== 'All' && semester && semester !== 'All'
    );
    const maxAllowedLimit = isStaff ? 500 : isScopedCatalog ? 150 : 100;
    const limit = limitParam
      ? Math.min(maxAllowedLimit, Math.max(1, parseInt(limitParam, 10) || 20))
      : isStaff
      ? null
      : maxAllowedLimit;
    const offset = offsetParam ? Math.min(20000, Math.max(0, parseInt(offsetParam, 10) || 0)) : 0;

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const buildQuery = (includeCategory: boolean) => {
      let query = client
        .from('subjects')
        .select(
          includeCategory
            ? 'id, title, code, year, branch, semester, category, unit_snippets, pyq_snippets, created_at'
            : 'id, title, code, year, branch, semester, unit_snippets, pyq_snippets, created_at'
        )
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });

      if (year && year !== 'All') query = query.eq('year', year);
      if (branch && branch !== 'All') {
        const aliases = getBranchFilterAliases(branch);
        query = aliases.length === 1 ? query.eq('branch', aliases[0]) : query.in('branch', aliases);
      }
      if (semester && semester !== 'All') query = query.eq('semester', semester);
      return query;
    };

    let { data, error } =
      limit !== null
        ? await fetchRangeChunked(() => buildQuery(true), offset, offset + limit - 1)
        : await fetchAllRowsPaginated(() => buildQuery(true));

    if (error && isMissingColumnError(error, 'category')) {
      const retry =
        limit !== null
          ? await fetchRangeChunked(() => buildQuery(false), offset, offset + limit - 1)
          : await fetchAllRowsPaginated(() => buildQuery(false));
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      console.error('Subjects GET error:', error);
      return NextResponse.json({ success: false, error: 'Failed to load subjects.' }, { status: 500 });
    }

    const normalizedSubjects = ((data || []) as unknown as Array<Record<string, unknown>>).map((row) => ({
      ...row,
      category: row?.category === 'Lab' ? 'Lab' : 'Subject',
    }));

    return NextResponse.json(
      { success: true, subjects: normalizedSubjects },
      {
        headers: isStaff
          ? { 'Cache-Control': 'private, no-store', Vary: 'Cookie' }
          : { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=60', Vary: 'Cookie' },
      }
    );
  } catch (err: unknown) {
    console.error('Subjects GET exception:', err);
    return NextResponse.json(
      { success: false, error: 'Error fetching subjects.' },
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
    const year = typeof body.year === 'string' ? body.year.trim().slice(0, 32) : '';
    const branch = typeof body.branch === 'string' ? body.branch.trim().slice(0, 80) : '';
    const semester = typeof body.semester === 'string' ? body.semester.trim().slice(0, 32) : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const category = normalizeSubjectCategory(body.category);
    const code =
      typeof body.code === 'string' && body.code.trim()
        ? body.code.trim().slice(0, 32)
        : category === 'Lab'
        ? 'LAB101'
        : 'SUB101';

    if (!year || !branch || !semester || !title) {
      return NextResponse.json(
        { success: false, error: 'Year, Branch, Semester, and Subject Title are required.' },
        { status: 400 }
      );
    }
    if (!ALLOWED_YEARS.has(year)) {
      return NextResponse.json(
        { success: false, error: 'Invalid academic year. Must be 1st Year, 2nd Year, 3rd Year, or 4th Year.' },
        { status: 400 }
      );
    }
    if (title.length > 150) {
      return NextResponse.json(
        { success: false, error: 'Subject Title cannot exceed 150 characters.' },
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

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json({ success: false, error: 'Database service is unavailable.' }, { status: 503 });
    }

    const postBranchAliases = getBranchFilterAliases(branch);
    const { data: existingSubjects, error: dupCheckErr } = await client
      .from('subjects')
      .select('id, title, code')
      .eq('year', year)
      .in('branch', postBranchAliases)
      .eq('semester', semester);

    if (dupCheckErr) {
      console.error('Subjects POST dup check error:', dupCheckErr);
      return NextResponse.json({ success: false, error: 'Failed to verify existing subjects.' }, { status: 500 });
    }

    const normalizedTitle = title.toLowerCase();
    const duplicate = (existingSubjects || []).find(
      (s) => String(s.title || '').trim().toLowerCase() === normalizedTitle
    );
    if (duplicate) {
      return NextResponse.json(
        { success: false, error: `Subject "${duplicate.title}" already exists for ${year} • ${branch} • ${semester}.` },
        { status: 409 }
      );
    }

    const baseSubjectRow = {
      title,
      code,
      year,
      branch,
      semester,
      unit_snippets: sanitizeSnippetArray(body?.unitSnippets, [
        `${title} Unit 1 concepts.`,
        `${title} Unit 2 examples.`,
      ]),
      pyq_snippets: sanitizeSnippetArray(body?.pyqSnippets, [
        `Important University Question Paper for ${title}.`,
      ]),
    };

    let { error } = await client.from('subjects').insert([
      {
        ...baseSubjectRow,
        category,
      },
    ]);

    if (error && isMissingColumnError(error, 'category')) {
      if (category === 'Lab') {
        return NextResponse.json(
          {
            success: false,
            error:
              'Database migration required: please run supabase-schema.sql in Supabase SQL Editor to add subjects.category for Labs.',
          },
          { status: 503 }
        );
      }
      const fallbackInsert = await client.from('subjects').insert([baseSubjectRow]);
      error = fallbackInsert.error;
    }

    if (error) {
      console.error('Subjects POST insert error:', error);
      return NextResponse.json({ success: false, error: 'Failed to save subject.' }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('Subjects POST exception:', err);
    return NextResponse.json(
      { success: false, error: 'Error adding subject.' },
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
    const hasNewCategory = body.newCategory === 'Subject' || body.newCategory === 'Lab';
    const newCategory = hasNewCategory ? normalizeSubjectCategory(body.newCategory) : undefined;

    if (!year || !branch || !semester || !oldTitle || !newTitle || !newCode) {
      return NextResponse.json(
        { success: false, error: 'Missing required subject update fields.' },
        { status: 400 }
      );
    }

    if (newTitle.length > 150 || newCode.length > 32) {
      return NextResponse.json(
        { success: false, error: 'Subject Title (max 150 chars) or Code (max 32 chars) exceeds limit.' },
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

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json({ success: false, error: 'Database service is unavailable.' }, { status: 503 });
    }

    const branchAliases = getBranchFilterAliases(branch);
    let existingSubj: { id: string; code: string; category?: 'Subject' | 'Lab' } | null = null;
    let existingSubjErr: { code?: string; message?: string } | null = null;
    {
      const resWithCat = await client
        .from('subjects')
        .select('id, code, category')
        .eq('year', year)
        .in('branch', branchAliases)
        .eq('semester', semester)
        .eq('title', oldTitle)
        .limit(1)
        .maybeSingle();

      if (resWithCat.error && isMissingColumnError(resWithCat.error, 'category')) {
        const resNoCat = await client
          .from('subjects')
          .select('id, code')
          .eq('year', year)
          .in('branch', branchAliases)
          .eq('semester', semester)
          .eq('title', oldTitle)
          .limit(1)
          .maybeSingle();
        existingSubj = resNoCat.data ? { ...resNoCat.data, category: 'Subject' } : null;
        existingSubjErr = resNoCat.error;
      } else {
        existingSubj = resWithCat.data
          ? {
              ...resWithCat.data,
              category: resWithCat.data.category === 'Lab' ? 'Lab' : 'Subject',
            }
          : null;
        existingSubjErr = resWithCat.error;
      }
    }

    if (existingSubjErr) {
      console.error('Subjects PATCH lookup error:', existingSubjErr);
      return NextResponse.json({ success: false, error: 'Failed to look up subject.' }, { status: 500 });
    }
    if (!existingSubj) {
      return NextResponse.json({ success: false, error: 'Subject not found.' }, { status: 404 });
    }

    if (oldTitle.toLowerCase() !== newTitle.toLowerCase()) {
      const { data: semSubjects, error: dupErr } = await client
        .from('subjects')
        .select('id, title')
        .eq('year', year)
        .in('branch', branchAliases)
        .eq('semester', semester);

      if (dupErr) {
        console.error('Subjects PATCH duplicate lookup error:', dupErr);
        return NextResponse.json({ success: false, error: 'Failed to verify subject title uniqueness.' }, { status: 500 });
      }
      const normalizedNew = newTitle.toLowerCase();
      const duplicateMatch = (semSubjects || []).find(
        (s) =>
          s.id !== existingSubj!.id &&
          String(s.title || '').trim().toLowerCase() === normalizedNew
      );
      if (duplicateMatch) {
        return NextResponse.json(
          { success: false, error: `Subject "${duplicateMatch.title}" already exists for ${year} / ${branch} / ${semester}.` },
          { status: 409 }
        );
      }
    }

    let prevNoteIds: string[] = [];
    let prevPyqIds: string[] = [];
    let prevLabManualIds: string[] = [];
    let prevLectureIds: string[] = [];
    if (oldTitle !== newTitle) {
      const [nSnap, pSnap, lmSnap, lSnap] = await Promise.all([
        fetchAllRowsPaginated<{ id: string }>(() =>
          client
            .from('notes')
            .select('id')
            .eq('year', year)
            .in('branch', branchAliases)
            .eq('semester', semester)
            .eq('subject', oldTitle)
            .order('id', { ascending: true })
        ),
        fetchAllRowsPaginated<{ id: string }>(() =>
          client
            .from('pyqs')
            .select('id')
            .eq('year', year)
            .in('branch', branchAliases)
            .eq('semester', semester)
            .eq('subject', oldTitle)
            .order('id', { ascending: true })
        ),
        fetchAllRowsPaginated<{ id: string }>(() =>
          client
            .from('lab_manuals')
            .select('id')
            .eq('year', year)
            .in('branch', branchAliases)
            .eq('semester', semester)
            .eq('subject', oldTitle)
            .order('id', { ascending: true })
        ),
        fetchAllRowsPaginated<{ id: string }>(() =>
          client
            .from('lectures')
            .select('id')
            .eq('year', year)
            .in('branch', branchAliases)
            .eq('semester', semester)
            .eq('subject', oldTitle)
            .order('id', { ascending: true })
        ),
      ]);
      const lmFatalErr = lmSnap.error && !isMissingOptionalTable(lmSnap.error) ? lmSnap.error : null;
      if (nSnap.error || pSnap.error || lmFatalErr || lSnap.error) {
        console.error('Subjects PATCH snapshot error:', nSnap.error || pSnap.error || lmFatalErr || lSnap.error);
        return NextResponse.json({ success: false, error: 'Failed to verify linked materials before rename.' }, { status: 500 });
      }
      prevNoteIds = (nSnap.data || []).map((r) => r.id).filter(Boolean);
      prevPyqIds = (pSnap.data || []).map((r) => r.id).filter(Boolean);
      prevLabManualIds = lmSnap.error ? [] : (lmSnap.data || []).map((r) => r.id).filter(Boolean);
      prevLectureIds = (lSnap.data || []).map((r) => r.id).filter(Boolean);
    }

    const updatePayload: { title: string; code: string; category?: 'Subject' | 'Lab' } = {
      title: newTitle,
      code: newCode,
      ...(newCategory ? { category: newCategory } : {}),
    };

    let { data: updatedRows, error } = await client
      .from('subjects')
      .update(updatePayload)
      .eq('id', existingSubj.id)
      .select('id');

    let categoryUpdated = Boolean(newCategory);
    if (error && newCategory && isMissingColumnError(error, 'category')) {
      if (newCategory === 'Lab') {
        return NextResponse.json(
          {
            success: false,
            error:
              'Database migration required: please run supabase-schema.sql in Supabase SQL Editor to add subjects.category for Labs.',
          },
          { status: 503 }
        );
      }
      categoryUpdated = false;
      const fallbackUpdate = await client
        .from('subjects')
        .update({ title: newTitle, code: newCode })
        .eq('id', existingSubj.id)
        .select('id');
      updatedRows = fallbackUpdate.data;
      error = fallbackUpdate.error;
    }

    if (error) {
      console.error('Subjects PATCH error:', error);
      return NextResponse.json({ success: false, error: 'Failed to update subject.' }, { status: 500 });
    }
    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json({ success: false, error: 'Subject not found.' }, { status: 404 });
    }

    if (oldTitle !== newTitle) {
      const [nUpd, pUpd, lmUpd, lUpd] = await Promise.all([
        prevNoteIds.length > 0
          ? updateRowsByIdsChunked(client, 'notes', prevNoteIds, { subject: newTitle })
          : Promise.resolve({ updatedCount: 0, error: null }),
        prevPyqIds.length > 0
          ? updateRowsByIdsChunked(client, 'pyqs', prevPyqIds, { subject: newTitle })
          : Promise.resolve({ updatedCount: 0, error: null }),
        prevLabManualIds.length > 0
          ? updateRowsByIdsChunked(client, 'lab_manuals', prevLabManualIds, { subject: newTitle })
          : Promise.resolve({ updatedCount: 0, error: null }),
        prevLectureIds.length > 0
          ? updateRowsByIdsChunked(client, 'lectures', prevLectureIds, { subject: newTitle })
          : Promise.resolve({ updatedCount: 0, error: null }),
      ]);
      const cascadeErr = nUpd.error || pUpd.error || lmUpd.error || lUpd.error;
      if (cascadeErr) {
        console.error('Subjects PATCH cascade error:', cascadeErr);
        // Roll back subject row AND any material tables (including partial chunks)
        await Promise.all([
          client
            .from('subjects')
            .update({
              title: oldTitle,
              code: existingSubj.code,
              ...(categoryUpdated && existingSubj.category ? { category: existingSubj.category } : {}),
            })
            .eq('id', existingSubj.id),
          prevNoteIds.length > 0
            ? updateRowsByIdsChunked(client, 'notes', prevNoteIds, { subject: oldTitle })
            : Promise.resolve({ updatedCount: 0, error: null }),
          prevPyqIds.length > 0
            ? updateRowsByIdsChunked(client, 'pyqs', prevPyqIds, { subject: oldTitle })
            : Promise.resolve({ updatedCount: 0, error: null }),
          prevLabManualIds.length > 0
            ? updateRowsByIdsChunked(client, 'lab_manuals', prevLabManualIds, { subject: oldTitle })
            : Promise.resolve({ updatedCount: 0, error: null }),
          prevLectureIds.length > 0
            ? updateRowsByIdsChunked(client, 'lectures', prevLectureIds, { subject: oldTitle })
            : Promise.resolve({ updatedCount: 0, error: null }),
        ]);
        return NextResponse.json({ success: false, error: 'Failed to rename linked materials.' }, { status: 500 });
      }
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('Subjects PATCH exception:', err);
    return NextResponse.json(
      { success: false, error: 'Error updating subject.' },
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

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json({ success: false, error: 'Database service is unavailable.' }, { status: 503 });
    }

    const branchAliases = getBranchFilterAliases(branch);
    const { data: deletedRows, error } = await client
      .from('subjects')
      .delete()
      .eq('year', year)
      .in('branch', branchAliases)
      .eq('semester', semester)
      .eq('title', title)
      .select('id');

    if (error) {
      console.error('Subjects DELETE error:', error);
      return NextResponse.json({ success: false, error: 'Failed to delete subject.' }, { status: 500 });
    }
    if (!deletedRows || deletedRows.length === 0) {
      return NextResponse.json({ success: false, error: 'Subject not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('Subjects DELETE exception:', err);
    return NextResponse.json(
      { success: false, error: 'Error deleting subject.' },
      { status: 500 }
    );
  }
}
