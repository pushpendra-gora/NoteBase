import { NextRequest, NextResponse } from 'next/server';
import { escapeIlikePattern, fetchAllRowsPaginated, fetchRangeChunked, getSupabaseClient } from '@/lib/supabase';
import {
  safeReadJsonBody,
  verifyActiveAdminSession,
  verifyActiveCoordinatorSession,
  verifyActiveStaffSession,
} from '@/lib/serverAuth';
import { getBranchFilterAliases, isBranchMatch } from '@/lib/coordinatorService';
import { extractGoogleDriveFileId } from '@/lib/serverDrive';
import { normalizeSafeExternalUrl } from '@/lib/urlSafety';
import { adjustMaterialCounts } from '@/lib/serverCounters';

export const dynamic = 'force-dynamic';

const ALLOWED_YEARS = new Set(['1st Year', '2nd Year', '3rd Year', '4th Year']);

async function isDriveLinkBlockedForCoordinator(
  client: NonNullable<ReturnType<typeof getSupabaseClient>>,
  driveId: string,
  coordYear: string,
  coordBranch: string,
  excludeLectureId?: string
): Promise<{ blocked: boolean; error?: boolean }> {
  const escId = escapeIlikePattern(driveId);
  const [nRes, pRes, lmRes, lRes] = await Promise.all([
    fetchAllRowsPaginated<{ id: string; year: string; branch: string; file_url: string | null; file_path: string | null }>(() =>
      client
        .from('notes')
        .select('id, year, branch, file_url, file_path')
        .or(`file_url.ilike.%${escId}%,file_path.ilike.%${escId}%`)
        .order('id', { ascending: true })
    ),
    fetchAllRowsPaginated<{ id: string; year: string; branch: string; file_url: string | null; file_path: string | null }>(() =>
      client
        .from('pyqs')
        .select('id, year, branch, file_url, file_path')
        .or(`file_url.ilike.%${escId}%,file_path.ilike.%${escId}%`)
        .order('id', { ascending: true })
    ),
    fetchAllRowsPaginated<{ id: string; year: string; branch: string; file_url: string | null; file_path: string | null }>(() =>
      client
        .from('lab_manuals')
        .select('id, year, branch, file_url, file_path')
        .or(`file_url.ilike.%${escId}%,file_path.ilike.%${escId}%`)
        .order('id', { ascending: true })
    ),
    fetchAllRowsPaginated<{ id: string; year: string; branch: string; link: string | null }>(() =>
      client
        .from('lectures')
        .select('id, year, branch, link')
        .ilike('link', `%${escId}%`)
        .order('id', { ascending: true })
    ),
  ]);

  const lmMissing =
    lmRes.error &&
    (String((lmRes.error as { code?: unknown }).code || '').toUpperCase() === '42P01' ||
      String((lmRes.error as { code?: unknown }).code || '').toUpperCase() === 'PGRST205' ||
      String((lmRes.error as { message?: unknown }).message || '').toLowerCase().includes('lab_manuals'));

  if (nRes.error || pRes.error || (lmRes.error && !lmMissing) || lRes.error) {
    return { blocked: true, error: true };
  }

  const docRows = [
    ...(nRes.data || []),
    ...(pRes.data || []),
    ...(lmMissing ? [] : lmRes.data || []),
  ].filter(
    (r) => extractGoogleDriveFileId(r.file_url) === driveId || extractGoogleDriveFileId(r.file_path) === driveId
  );

  // Never allow a Coordinator lecture link to hijack/block an existing Drive file owned by documents
  if (docRows.length > 0) {
    return { blocked: true };
  }

  const otherLectures = (lRes.data || []).filter(
    (r) => r.id !== excludeLectureId && extractGoogleDriveFileId(r.link) === driveId
  );
  if (
    otherLectures.some(
      (r) => r.year !== coordYear || !coordBranch || !isBranchMatch(r.branch || '', coordBranch)
    )
  ) {
    return { blocked: true };
  }
  return { blocked: false };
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

    const isStaff = Boolean(await verifyActiveStaffSession(req));
    const isScopedCatalog = Boolean(
      year && year !== 'All' && branch && branch !== 'All' && semester && semester !== 'All'
    );
    const maxAllowedLimit = isStaff ? 200 : isScopedCatalog ? 150 : 100;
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

    const buildQuery = () => {
      let query = client
        .from('lectures')
        .select('id, title, subject, semester, year, branch, faculty, link, date, created_at')
        .order('date', { ascending: false })
        .order('id', { ascending: false });

      if (year && year !== 'All') query = query.eq('year', year);
      if (branch && branch !== 'All') {
        const aliases = getBranchFilterAliases(branch);
        query = aliases.length === 1 ? query.eq('branch', aliases[0]) : query.in('branch', aliases);
      }
      if (semester && semester !== 'All') query = query.eq('semester', semester);
      if (subject && subject !== 'All') query = query.eq('subject', subject);
      return query;
    };

    const { data, error } =
      limit !== null
        ? await fetchRangeChunked(buildQuery, offset, offset + limit)
        : await fetchAllRowsPaginated(buildQuery);

    if (error) {
      console.error('Lectures GET error:', error);
      return NextResponse.json({ success: false, error: 'Failed to load lectures.' }, { status: 500 });
    }

    const cacheHeaders = isStaff
      ? { 'Cache-Control': 'private, no-store', Vary: 'Cookie' }
      : { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=60', Vary: 'Cookie' };

    if (limit !== null) {
      const rows = data || [];
      return NextResponse.json(
        {
          success: true,
          lectures: rows.slice(0, limit),
          hasMore: rows.length > limit,
        },
        { headers: cacheHeaders }
      );
    }

    return NextResponse.json({ success: true, lectures: data || [] }, { headers: cacheHeaders });
  } catch (err: unknown) {
    console.error('Lectures GET exception:', err);
    return NextResponse.json(
      { success: false, error: 'Error fetching lectures.' },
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
    if (rawId && !/^[a-zA-Z0-9._-]{1,120}$/.test(rawId)) {
      return NextResponse.json(
        { success: false, error: 'Invalid lecture ID format.' },
        { status: 400 }
      );
    }
    const id = rawId || `lec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    const semester = typeof body.semester === 'string' ? body.semester.trim() : '';
    const year = typeof body.year === 'string' ? body.year.trim() : '';
    const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
    const rawDate = typeof body.date === 'string' && body.date.trim() ? body.date.trim() : '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date().toISOString().split('T')[0];
    const faculty = typeof body.faculty === 'string' ? body.faculty.trim().slice(0, 120) : '';
    const rawLink = typeof body.link === 'string' ? body.link.trim() : '';

    if (!title || !subject || !semester || !year || !branch) {
      return NextResponse.json(
        { success: false, error: 'Title, Subject, Semester, Year, and Branch are required.' },
        { status: 400 }
      );
    }

    if (!ALLOWED_YEARS.has(year)) {
      return NextResponse.json(
        { success: false, error: 'Invalid academic year. Must be 1st Year, 2nd Year, 3rd Year, or 4th Year.' },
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

    if (title.length > 200 || subject.length > 150 || branch.length > 80 || semester.length > 32) {
      return NextResponse.json(
        { success: false, error: 'Title, Subject, Branch, or Semester exceeds length limit.' },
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

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json({ success: false, error: 'Database service is unavailable.' }, { status: 503 });
    }

    const { data: existingLec, error: existingLecErr } = await client
      .from('lectures')
      .select('id, year, branch, link, created_at')
      .eq('id', id)
      .limit(1)
      .maybeSingle();

    if (existingLecErr) {
      console.error('Lectures POST lookup error:', existingLecErr);
      return NextResponse.json(
        { success: false, error: 'Failed to verify existing lecture.' },
        { status: 500 }
      );
    }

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

    const existingDriveId = extractGoogleDriveFileId(existingLec?.link || '');
    const nextDriveId = extractGoogleDriveFileId(safeLink || '');
    if (!adminSession && coordSession && nextDriveId && nextDriveId !== existingDriveId) {
      const check = await isDriveLinkBlockedForCoordinator(
        client,
        nextDriveId,
        coordSession.year || '',
        coordSession.branch || '',
        existingLec ? id : undefined
      );
      if (check.error) {
        return NextResponse.json(
          { success: false, error: 'Failed to verify Drive link ownership.' },
          { status: 500 }
        );
      }
      if (check.blocked) {
        return NextResponse.json(
          {
            success: false,
            error: 'Forbidden. This Google Drive link is already attached to a document or another Year & Branch.',
          },
          { status: 403 }
        );
      }
    }

    const lecturePayload = {
      id,
      title,
      subject,
      semester,
      year,
      branch,
      link: safeLink,
      date,
      faculty: faculty || 'Department Faculty',
      created_at: existingLec?.created_at || new Date().toISOString(),
    };

    let error: { code?: string; message?: string } | null = null;
    if (!existingLec) {
      const insertRes = await client.from('lectures').insert(lecturePayload);
      error = insertRes.error;
      if (error && error.code === '23505') {
        return NextResponse.json({ success: false, error: 'Lecture ID already exists.' }, { status: 409 });
      }
    } else {
      let updateQuery = client.from('lectures').update(lecturePayload).eq('id', id);
      if (!adminSession && coordSession) {
        updateQuery = updateQuery.eq('year', coordSession.year);
      }
      const updateRes = await updateQuery.select('id');
      error = updateRes.error;
      if (!error && (!updateRes.data || updateRes.data.length === 0)) {
        return NextResponse.json(
          { success: false, error: 'Lecture could not be updated in your assigned scope.' },
          { status: 403 }
        );
      }
    }

    if (error) {
      console.error('Lectures POST error:', error);
      return NextResponse.json({ success: false, error: 'Failed to save lecture.' }, { status: 500 });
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
  } catch (err: unknown) {
    console.error('Lectures POST exception:', err);
    return NextResponse.json(
      { success: false, error: 'Error saving lecture.' },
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
    if (title.length > 200) {
      return NextResponse.json({ success: false, error: 'Lecture title cannot exceed 200 characters.' }, { status: 400 });
    }

    const safeLink = rawLink ? normalizeSafeExternalUrl(rawLink) : null;
    if (rawLink && !safeLink) {
      return NextResponse.json(
        { success: false, error: 'Invalid lecture URL. Only http:// and https:// links are allowed.' },
        { status: 400 }
      );
    }

    if (title.length > 200) {
      return NextResponse.json({ success: false, error: 'Lecture title cannot exceed 200 characters.' }, { status: 400 });
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json({ success: false, error: 'Database service is unavailable.' }, { status: 503 });
    }

    let existingPatchLink = '';
    if (!adminSession && coordSession) {
      const { data: row, error: lookupErr } = await client
        .from('lectures')
        .select('year, branch, link')
        .eq('id', id)
        .limit(1)
        .maybeSingle();

      if (lookupErr) {
        console.error('Lectures PATCH lookup error:', lookupErr);
        return NextResponse.json({ success: false, error: 'Failed to verify lecture ownership.' }, { status: 500 });
      }
      if (!row) {
        return NextResponse.json({ success: false, error: 'Lecture not found.' }, { status: 404 });
      }
      if (
        row.year !== coordSession.year ||
        !coordSession.branch ||
        !isBranchMatch(row.branch, coordSession.branch)
      ) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. Cannot edit lectures outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }
      existingPatchLink = row.link || '';
      const nextDriveId = extractGoogleDriveFileId(safeLink || '');
      const prevDriveId = extractGoogleDriveFileId(existingPatchLink);
      if (rawLink !== undefined && nextDriveId && nextDriveId !== prevDriveId) {
        const check = await isDriveLinkBlockedForCoordinator(
          client,
          nextDriveId,
          coordSession.year || '',
          coordSession.branch || '',
          id
        );
        if (check.error) {
          return NextResponse.json({ success: false, error: 'Failed to verify Drive link ownership.' }, { status: 500 });
        }
        if (check.blocked) {
          return NextResponse.json(
            {
              success: false,
              error: 'Forbidden. This Google Drive link is already attached to a document or another Year & Branch.',
            },
            { status: 403 }
          );
        }
      }
    }

    const updatePayload: Record<string, string | null> = { title };
    if (rawLink !== undefined) updatePayload.link = safeLink;
    if (typeof body.faculty === 'string') {
      updatePayload.faculty = body.faculty.trim().slice(0, 120) || 'Department Faculty';
    }

    let updateQuery = client.from('lectures').update(updatePayload).eq('id', id);
    if (!adminSession && coordSession) {
      const coordBranchAliases = getBranchFilterAliases(coordSession.branch || '');
      updateQuery = updateQuery.eq('year', coordSession.year);
      if (coordBranchAliases.length === 1) {
        updateQuery = updateQuery.eq('branch', coordBranchAliases[0]);
      } else if (coordBranchAliases.length > 1) {
        updateQuery = updateQuery.in('branch', coordBranchAliases);
      }
    }

    const { data: updatedRows, error } = await updateQuery.select('id');
    if (error) {
      console.error('Lectures PATCH error:', error);
      return NextResponse.json({ success: false, error: 'Failed to update lecture.' }, { status: 500 });
    }
    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json({ success: false, error: 'Lecture not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('Lectures PATCH exception:', err);
    return NextResponse.json(
      { success: false, error: 'Error updating lecture.' },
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

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json({ success: false, error: 'Database service is unavailable.' }, { status: 503 });
    }

    if (!adminSession && coordSession) {
      const { data: existingRow, error: lookupErr } = await client
        .from('lectures')
        .select('year, branch')
        .eq('id', id)
        .limit(1)
        .maybeSingle();

      if (lookupErr) {
        console.error('Lectures DELETE lookup error:', lookupErr);
        return NextResponse.json({ success: false, error: 'Failed to verify lecture ownership.' }, { status: 500 });
      }
      if (!existingRow) {
        return NextResponse.json({ success: false, error: 'Lecture not found.' }, { status: 404 });
      }
      if (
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
      console.error('Lectures DELETE error:', error);
      return NextResponse.json({ success: false, error: 'Failed to delete lecture.' }, { status: 500 });
    }

    if (deletedRows && deletedRows.length > 0) {
      await adjustMaterialCounts(client, {
        lectures: -deletedRows.length,
        year: deletedRows[0]?.year || null,
        yearDelta: -deletedRows.length,
      });
    }

    return NextResponse.json({ success: true, deletedId: id });
  } catch (err: unknown) {
    console.error('Lectures DELETE exception:', err);
    return NextResponse.json(
      { success: false, error: 'Error deleting lecture.' },
      { status: 500 }
    );
  }
}
