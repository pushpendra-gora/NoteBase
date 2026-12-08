import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, fetchRangeChunked, getSupabaseClient } from '@/lib/supabase';
import {
  safeReadJsonBody,
  verifyActiveAdminSession,
  verifyActiveCoordinatorSession,
  verifyActiveStaffSession,
} from '@/lib/serverAuth';
import { getBranchFilterAliases, isBranchMatch } from '@/lib/coordinatorService';
import { deleteFileFromGoogleDriveServer, extractGoogleDriveFileId } from '@/lib/serverDrive';
import { adjustMaterialCounts } from '@/lib/serverCounters';
import { normalizeSafeExternalUrl } from '@/lib/urlSafety';

export const dynamic = 'force-dynamic';

const TRUSTED_DOCUMENT_HOSTS = new Set([
  'drive.google.com',
  'drive.usercontent.google.com',
  'docs.google.com',
  'lh3.googleusercontent.com',
]);

function normalizeTrustedDocumentUrl(raw: string): string | null {
  const safe = normalizeSafeExternalUrl(raw);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    if (parsed.protocol !== 'https:') return null;
    return TRUSTED_DOCUMENT_HOSTS.has(parsed.hostname.toLowerCase()) ? safe : null;
  } catch {
    return null;
  }
}

/**
 * GET /api/documents
 * Fetches notes or pyqs from Supabase
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const year = searchParams.get('year');
    const branch = searchParams.get('branch');
    const semester = searchParams.get('semester');
    const subject = searchParams.get('subject');
    const type = searchParams.get('type'); // 'Notes' or 'PYQ' or 'All'
    const search = (searchParams.get('search')?.trim() || '').slice(0, 120);
    const limitParam = searchParams.get('limit');
    const offsetParam = searchParams.get('offset');
    const countsOnly = searchParams.get('countsOnly') === '1';

    const isStaff = Boolean(await verifyActiveStaffSession(req));
    const isScopedCatalog = Boolean(
      year && year !== 'All' && branch && branch !== 'All' && semester && semester !== 'All'
    );
    const maxAllowedLimit = isStaff ? 200 : isScopedCatalog ? 150 : 100;
    const limit = limitParam
      ? Math.min(maxAllowedLimit, Math.max(1, parseInt(limitParam, 10) || 10))
      : isStaff
      ? null
      : maxAllowedLimit;
    const offset = offsetParam ? Math.max(0, parseInt(offsetParam, 10) || 0) : 0;

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unreachable on the server.' },
        { status: 503 }
      );
    }

    const branchAliases = branch && branch !== 'All' ? getBranchFilterAliases(branch) : null;
    const applyFilters = (q: any) => {
      if (year && year !== 'All') q = q.eq('year', year);
      if (branchAliases && branchAliases.length > 0) {
        q = branchAliases.length === 1 ? q.eq('branch', branchAliases[0]) : q.in('branch', branchAliases);
      }
      if (semester && semester !== 'All') q = q.eq('semester', semester);
      if (subject && subject !== 'All') q = q.eq('subject', subject);
      if (search) {
        const clean = search.replace(/[%_,().:*\\"]/g, ' ').replace(/\s+/g, ' ').trim();
        if (clean) {
          q = q.or(`title.ilike.%${clean}%,subject.ilike.%${clean}%,owner.ilike.%${clean}%`);
        }
      }
      return q;
    };

    if (countsOnly) {
      const [notesRes, pyqsRes] = await Promise.all([
        applyFilters(client.from('notes').select('id', { count: 'exact', head: true })),
        applyFilters(client.from('pyqs').select('id', { count: 'exact', head: true })),
      ]);
      if (notesRes.error || pyqsRes.error) {
        console.error('Documents count query error:', notesRes.error || pyqsRes.error);
        return NextResponse.json(
          { success: false, error: 'Failed to load document counts.' },
          { status: 500 }
        );
      }
      const notesCount = notesRes.count ?? 0;
      const pyqsCount = pyqsRes.count ?? 0;
      return NextResponse.json({
        success: true,
        notesCount,
        pyqsCount,
        totalFilesCount: notesCount + pyqsCount,
      });
    }

    const METADATA_COLUMNS = 'id, title, year, branch, semester, subject, code, pages, size, owner, file_url, file_path, created_at';
    const allDocs: any[] = [];
    const perTableFetchEnd = limit !== null ? offset + limit : null;

    if (type !== 'PYQ' && type !== 'PYQs') {
      const buildNotesQuery = () =>
        applyFilters(
          client
            .from('notes')
            .select(METADATA_COLUMNS)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
        );

      const { data, error } =
        perTableFetchEnd !== null
          ? type === 'Notes'
            ? await fetchRangeChunked(buildNotesQuery, offset, offset + limit!)
            : await fetchRangeChunked(buildNotesQuery, 0, perTableFetchEnd)
          : await fetchAllRowsPaginated(buildNotesQuery);

      if (error) {
        console.error('Error fetching notes:', error);
        return NextResponse.json({ success: false, error: 'Failed to load documents.' }, { status: 500 });
      }
      if (data) {
        allDocs.push(...data.map((d: any) => ({ ...d, type: 'Notes' })));
      }
    }

    if (type !== 'Notes') {
      const isOnlyPyq = type === 'PYQ' || type === 'PYQs';
      const buildPyqsQuery = () =>
        applyFilters(
          client
            .from('pyqs')
            .select(METADATA_COLUMNS)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
        );

      const { data, error } =
        perTableFetchEnd !== null
          ? isOnlyPyq
            ? await fetchRangeChunked(buildPyqsQuery, offset, offset + limit!)
            : await fetchRangeChunked(buildPyqsQuery, 0, perTableFetchEnd)
          : await fetchAllRowsPaginated(buildPyqsQuery);

      if (error) {
        console.error('Error fetching pyqs:', error);
        return NextResponse.json({ success: false, error: 'Failed to load documents.' }, { status: 500 });
      }
      if (data) {
        allDocs.push(...data.map((d: any) => ({ ...d, type: 'PYQ' })));
      }
    }

    allDocs.sort((a, b) => {
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      if (tb !== ta) return tb - ta;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });

    if (limit !== null) {
      const isSingleTable = type === 'Notes' || type === 'PYQ' || type === 'PYQs';
      if (isSingleTable) {
        const hasMore = allDocs.length > limit;
        return NextResponse.json({
          success: true,
          documents: allDocs.slice(0, limit),
          hasMore,
        });
      }
      const sliced = allDocs.slice(offset, offset + limit);
      const hasMore = allDocs.length > offset + limit;
      return NextResponse.json({
        success: true,
        documents: sliced,
        hasMore,
      });
    }

    return NextResponse.json({
      success: true,
      documents: allDocs,
    });
  } catch (err: any) {
    console.error('API /api/documents GET error:', err);
    return NextResponse.json(
      { success: false, error: 'Error fetching documents.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/documents
 * Inserts or updates a document (note or pyq) in Supabase
 */
export async function POST(req: NextRequest) {
  try {
    const adminSession = await verifyActiveAdminSession(req);
    const coordSession = adminSession ? null : await verifyActiveCoordinatorSession(req);
    if (!adminSession && !coordSession) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Staff sign-in required.' },
        { status: 401 }
      );
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const { id, title, subject, code, year, branch, semester, type, pages, size, owner, file_url, file_path } = parsed.body;

    if (
      typeof title !== 'string' || !title.trim() ||
      typeof subject !== 'string' || !subject.trim() ||
      typeof year !== 'string' || !year.trim() ||
      typeof branch !== 'string' || !branch.trim() ||
      typeof semester !== 'string' || !semester.trim()
    ) {
      return NextResponse.json(
        { success: false, error: 'Valid Title, Subject, Year, Branch, and Semester are required.' },
        { status: 400 }
      );
    }

    const rawFileUrl = typeof file_url === 'string' ? file_url.trim() : '';
    const safeFileUrl = rawFileUrl ? normalizeTrustedDocumentUrl(rawFileUrl) : null;
    if (rawFileUrl && !safeFileUrl) {
      return NextResponse.json(
        { success: false, error: 'Invalid file URL. Only https:// Google Drive links are allowed.' },
        { status: 400 }
      );
    }

    const rawFilePath = typeof file_path === 'string' ? file_path.trim() : '';
    const isValidDriveScheme = /^gdrive:\/\/[a-zA-Z0-9_-]+$/.test(rawFilePath);
    const safeFilePath = rawFilePath
      ? (isValidDriveScheme ? rawFilePath : normalizeTrustedDocumentUrl(rawFilePath))
      : null;
    if (rawFilePath && !safeFilePath) {
      return NextResponse.json(
        { success: false, error: 'Invalid file path reference.' },
        { status: 400 }
      );
    }

    if (title.trim().length > 200 || subject.trim().length > 150) {
      return NextResponse.json(
        { success: false, error: 'Title (max 200 chars) or Subject (max 150 chars) exceeds length limit.' },
        { status: 400 }
      );
    }

    // Coordinators can only upload within their own assigned Year & Branch
    if (!adminSession && coordSession) {
      if (
        year.trim() !== coordSession.year ||
        !coordSession.branch ||
        !isBranchMatch(branch.trim(), coordSession.branch)
      ) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. You can only manage materials for your assigned Year & Branch.' },
          { status: 403 }
        );
      }
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const isPyqType = type === 'PYQ' || type === 'PYQs';
    const targetTable = isPyqType ? 'pyqs' : 'notes';
    const otherTable = isPyqType ? 'notes' : 'pyqs';
    const targetId =
      typeof id === 'string' && id.trim()
        ? id.trim().slice(0, 120)
        : `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    // Check BOTH tables for ID collision and Coordinator Drive ID cross-tenant reuse
    const [existingRes, otherRes] = await Promise.all([
      client.from(targetTable).select('id, year, branch, created_at').eq('id', targetId).limit(1).maybeSingle(),
      client.from(otherTable).select('id').eq('id', targetId).limit(1).maybeSingle(),
    ]);
    if (existingRes.error || otherRes.error) {
      console.error('Documents POST lookup error:', existingRes.error || otherRes.error);
      return NextResponse.json(
        { success: false, error: 'Failed to verify existing document state.' },
        { status: 500 }
      );
    }
    const existingDoc = existingRes.data;
    const otherTableCollision = otherRes.data;

    if (otherTableCollision) {
      return NextResponse.json(
        { success: false, error: 'Document ID collision across tables.' },
        { status: 409 }
      );
    }

    if (!adminSession && coordSession && existingDoc) {
      if (
        existingDoc.year !== coordSession.year ||
        !coordSession.branch ||
        !existingDoc.branch ||
        !isBranchMatch(existingDoc.branch, coordSession.branch)
      ) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. You cannot overwrite documents belonging to another Year & Branch.' },
          { status: 403 }
        );
      }
    }

    if (!adminSession && coordSession) {
      const candidateDriveIds = Array.from(
        new Set(
          [safeFileUrl, safeFilePath]
            .map((val) => extractGoogleDriveFileId(val || ''))
            .filter((val): val is string => Boolean(val))
        )
      );
      if (safeFileUrl?.includes('lh3.googleusercontent.com') && candidateDriveIds.length === 0) {
        return NextResponse.json(
          { success: false, error: 'Unsupported lh3 image URL format. Use standard Google Drive share URL.' },
          { status: 400 }
        );
      }
      for (const candidateDriveId of candidateDriveIds) {
        const [nDrive, pDrive] = await Promise.all([
          client
            .from('notes')
            .select('id, year, branch, file_url, file_path')
            .or(`file_url.ilike.%${candidateDriveId}%,file_path.ilike.%${candidateDriveId}%`),
          client
            .from('pyqs')
            .select('id, year, branch, file_url, file_path')
            .or(`file_url.ilike.%${candidateDriveId}%,file_path.ilike.%${candidateDriveId}%`),
        ]);
        if (nDrive.error || pDrive.error) {
          console.error('Documents POST Drive-ID uniqueness lookup error:', nDrive.error || pDrive.error);
          return NextResponse.json(
            { success: false, error: 'Failed to verify Drive file ownership.' },
            { status: 500 }
          );
        }
        const otherBranchRef = [...(nDrive.data || []), ...(pDrive.data || [])].some((r: any) => {
          const sameId = r.id === targetId;
          if (sameId) return false;
          const matchesTargetDrive =
            extractGoogleDriveFileId(r.file_url) === candidateDriveId ||
            extractGoogleDriveFileId(r.file_path) === candidateDriveId;
          return matchesTargetDrive;
        });
        if (otherBranchRef) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. That Google Drive file is already linked to another document.' },
            { status: 403 }
          );
        }
      }
    }

    const payload = {
      id: targetId,
      title: title.trim(),
      year: year.trim(),
      branch: branch.trim(),
      semester: semester.trim(),
      subject: subject.trim(),
      code: (typeof code === 'string' && code.trim()) ? code.trim().slice(0, 32) : (isPyqType ? 'PYQ101' : 'DOC101'),
      pages: typeof pages === 'number' && pages > 0 ? Math.min(10000, Math.floor(pages)) : 0,
      size: typeof size === 'string' && size.trim() ? size.trim().slice(0, 32) : '',
      owner: (typeof owner === 'string' && owner.trim()) ? owner.trim().slice(0, 100) : 'Department Faculty',
      file_url: safeFileUrl,
      file_path: safeFilePath,
      created_at: existingDoc?.created_at || new Date().toISOString(),
    };

    let { data, error } = await client
      .from(targetTable)
      .upsert(payload, { onConflict: 'id' })
      .select();

    if (error) {
      const insertFallback = await client
        .from(targetTable)
        .insert(payload)
        .select();
      if (!insertFallback.error) {
        data = insertFallback.data;
        error = null;
      }
    }

    if (error) {
      console.error(`Error saving document to ${targetTable}:`, error);
      return NextResponse.json(
        { success: false, error: 'Failed to save document metadata to database.' },
        { status: 500 }
      );
    }

    if (!existingDoc) {
      await adjustMaterialCounts(client, {
        notes: targetTable === 'notes' ? 1 : 0,
        pyqs: targetTable === 'pyqs' ? 1 : 0,
        year: payload.year,
        yearDelta: 1,
      });
    } else if (existingDoc.year !== payload.year) {
      await adjustMaterialCounts(client, {
        prevYear: existingDoc.year,
        prevYearDelta: -1,
        year: payload.year,
        yearDelta: 1,
      });
    }

    return NextResponse.json({
      success: true,
      document: payload,
      data,
    });
  } catch (err: any) {
    console.error('API /api/documents POST error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Internal server error while saving document.' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/documents
 * Deletes a document from Supabase
 */
export async function PATCH(req: NextRequest) {
  try {
    const adminSession = await verifyActiveAdminSession(req);
    const coordSession = adminSession ? null : await verifyActiveCoordinatorSession(req);
    if (!adminSession && !coordSession) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Staff sign-in required.' },
        { status: 401 }
      );
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const { id, title, type } = parsed.body;

    if (typeof id !== 'string' || !id.trim() || typeof title !== 'string' || !title.trim()) {
      return NextResponse.json(
        { success: false, error: 'Document ID and Title are required.' },
        { status: 400 }
      );
    }

    if (title.trim().length > 200) {
      return NextResponse.json(
        { success: false, error: 'Document title cannot exceed 200 characters.' },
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

    const cleanId = id.trim();
    const cleanTitle = title.trim();
    let updatedCount = 0;

    // Verify per-table ownership strictly so a same-id row in the other table is never mutated
    if (!adminSession && coordSession) {
      const [nRes, pRes] = await Promise.all([
        type !== 'PYQ' && type !== 'PYQs'
          ? client.from('notes').select('year, branch').eq('id', cleanId).limit(1).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        type !== 'Notes'
          ? client.from('pyqs').select('year, branch').eq('id', cleanId).limit(1).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);
      if (nRes.error || pRes.error) {
        console.error('Documents PATCH ownership lookup error:', nRes.error || pRes.error);
        return NextResponse.json(
          { success: false, error: 'Failed to verify document ownership.' },
          { status: 500 }
        );
      }
      const ownsNotes = Boolean(
        nRes.data &&
          nRes.data.year === coordSession.year &&
          coordSession.branch &&
          isBranchMatch(nRes.data.branch, coordSession.branch)
      );
      const ownsPyqs = Boolean(
        pRes.data &&
          pRes.data.year === coordSession.year &&
          coordSession.branch &&
          isBranchMatch(pRes.data.branch, coordSession.branch)
      );

      if (!ownsNotes && !ownsPyqs) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. You cannot modify documents outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }

      if (ownsNotes) {
        const { data: rows, error } = await client.from('notes').update({ title: cleanTitle }).eq('id', cleanId).select('id');
        if (error) {
          console.error('Documents PATCH notes error:', error);
          return NextResponse.json({ success: false, error: 'Failed to update document.' }, { status: 500 });
        }
        updatedCount += rows?.length || 0;
      }
      if (ownsPyqs) {
        const { data: rows, error } = await client.from('pyqs').update({ title: cleanTitle }).eq('id', cleanId).select('id');
        if (error) {
          console.error('Documents PATCH pyqs error:', error);
          return NextResponse.json({ success: false, error: 'Failed to update document.' }, { status: 500 });
        }
        updatedCount += rows?.length || 0;
      }
    } else if (type === 'PYQ' || type === 'PYQs') {
      const { data: rows, error } = await client.from('pyqs').update({ title: cleanTitle }).eq('id', cleanId).select('id');
      if (error) {
        console.error('Documents PATCH pyqs error:', error);
        return NextResponse.json({ success: false, error: 'Failed to update document.' }, { status: 500 });
      }
      updatedCount = rows?.length || 0;
    } else if (type === 'Notes') {
      const { data: rows, error } = await client.from('notes').update({ title: cleanTitle }).eq('id', cleanId).select('id');
      if (error) {
        console.error('Documents PATCH notes error:', error);
        return NextResponse.json({ success: false, error: 'Failed to update document.' }, { status: 500 });
      }
      updatedCount = rows?.length || 0;
    } else {
      const [nUpd, pUpd] = await Promise.all([
        client.from('notes').update({ title: cleanTitle }).eq('id', cleanId).select('id'),
        client.from('pyqs').update({ title: cleanTitle }).eq('id', cleanId).select('id'),
      ]);
      if (nUpd.error || pUpd.error) {
        console.error('Documents PATCH multi-table error:', nUpd.error || pUpd.error);
        return NextResponse.json(
          { success: false, error: 'Failed to update document.' },
          { status: 500 }
        );
      }
      updatedCount = (nUpd.data?.length || 0) + (pUpd.data?.length || 0);
    }

    if (updatedCount === 0) {
      return NextResponse.json({ success: false, error: 'Document not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true, id: cleanId, title: cleanTitle });
  } catch (err: any) {
    console.error('API /api/documents PATCH error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error while updating document.' },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const adminSession = await verifyActiveAdminSession(req);
    const coordSession = adminSession ? null : await verifyActiveCoordinatorSession(req);
    if (!adminSession && !coordSession) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Staff sign-in required.' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const type = searchParams.get('type');
    const paramFileUrl = searchParams.get('fileUrl');
    const paramFilePath = searchParams.get('filePath');

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Document ID is required.' },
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

    // Look up existing DB row for authorization, Drive cleanup, and counter decrement
    let dbRow: { year?: string; branch?: string; file_url?: string | null; file_path?: string | null; _table?: 'notes' | 'pyqs' } | null = null;
    try {
      if (type === 'PYQ' || type === 'PYQs') {
        const { data, error } = await client.from('pyqs').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle();
        if (error) {
          console.error('Documents DELETE pyqs lookup error:', error);
          return NextResponse.json({ success: false, error: 'Failed to look up document.' }, { status: 500 });
        }
        if (data) dbRow = { ...data, _table: 'pyqs' };
      } else if (type === 'Notes') {
        const { data, error } = await client.from('notes').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle();
        if (error) {
          console.error('Documents DELETE notes lookup error:', error);
          return NextResponse.json({ success: false, error: 'Failed to look up document.' }, { status: 500 });
        }
        if (data) dbRow = { ...data, _table: 'notes' };
      } else {
        const [nRes, pRes] = await Promise.all([
          client.from('notes').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle(),
          client.from('pyqs').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle(),
        ]);
        if (nRes.error || pRes.error) {
          console.error('Documents DELETE lookup error:', nRes.error || pRes.error);
          return NextResponse.json({ success: false, error: 'Failed to look up document.' }, { status: 500 });
        }
        if (nRes.data) dbRow = { ...nRes.data, _table: 'notes' };
        else if (pRes.data) dbRow = { ...pRes.data, _table: 'pyqs' };
      }
    } catch (lookupErr) {
      console.error('Documents DELETE lookup exception:', lookupErr);
      return NextResponse.json({ success: false, error: 'Failed to verify document ownership.' }, { status: 500 });
    }

    if (!adminSession && coordSession) {
      if (
        !dbRow ||
        dbRow.year !== coordSession.year ||
        !coordSession.branch ||
        !dbRow.branch ||
        !isBranchMatch(dbRow.branch, coordSession.branch)
      ) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. You cannot delete documents outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }
    }

    const fileRefToDelete: string | null =
      dbRow?.file_url ||
      dbRow?.file_path ||
      (adminSession ? paramFileUrl || paramFilePath || null : null);

    const skipCount = Boolean(adminSession && searchParams.get('skipCount') === '1');

    // Delete from DB FIRST so a Supabase error never leaves an orphan row pointing to a trashed Drive file
    let deletedNotesRows: Array<{ id: string; year?: string | null }> = [];
    let deletedPyqsRows: Array<{ id: string; year?: string | null }> = [];

    if (type === 'PYQ' || type === 'PYQs') {
      const { data: delData, error } = await client.from('pyqs').delete().eq('id', id).select('id, year');
      if (error) {
        console.error('Documents DELETE pyqs error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedPyqsRows = delData || [];
    } else if (type === 'Notes') {
      const { data: delData, error } = await client.from('notes').delete().eq('id', id).select('id, year');
      if (error) {
        console.error('Documents DELETE notes error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedNotesRows = delData || [];
    } else if (dbRow?._table === 'notes') {
      const { data: delData, error } = await client.from('notes').delete().eq('id', id).select('id, year');
      if (error) {
        console.error('Documents DELETE notes error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedNotesRows = delData || [];
    } else if (dbRow?._table === 'pyqs') {
      const { data: delData, error } = await client.from('pyqs').delete().eq('id', id).select('id, year');
      if (error) {
        console.error('Documents DELETE pyqs error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedPyqsRows = delData || [];
    } else {
      const [nDel, pDel] = await Promise.all([
        client.from('notes').delete().eq('id', id).select('id, year'),
        client.from('pyqs').delete().eq('id', id).select('id, year'),
      ]);
      if (nDel.error || pDel.error) {
        console.error('Documents DELETE multi error:', nDel.error || pDel.error);
        return NextResponse.json(
          { success: false, error: 'Failed to delete document.' },
          { status: 500 }
        );
      }
      deletedNotesRows = nDel.data || [];
      deletedPyqsRows = pDel.data || [];
    }

    let canTrashDriveFile =
      deletedNotesRows.length > 0 || deletedPyqsRows.length > 0 || Boolean(adminSession && (paramFileUrl || paramFilePath));
    if (canTrashDriveFile && !adminSession && coordSession && fileRefToDelete) {
      const targetDriveId = extractGoogleDriveFileId(fileRefToDelete);
      if (targetDriveId) {
        const [remNotes, remPyqs, remLectures] = await Promise.all([
          client
            .from('notes')
            .select('id, file_url, file_path')
            .or(`file_url.ilike.%${targetDriveId}%,file_path.ilike.%${targetDriveId}%`),
          client
            .from('pyqs')
            .select('id, file_url, file_path')
            .or(`file_url.ilike.%${targetDriveId}%,file_path.ilike.%${targetDriveId}%`),
          client
            .from('lectures')
            .select('id, link')
            .ilike('link', `%${targetDriveId}%`),
        ]);
        if (remNotes.error || remPyqs.error || remLectures.error) {
          console.error(
            'Documents DELETE reference lookup error:',
            remNotes.error || remPyqs.error || remLectures.error
          );
          canTrashDriveFile = false;
        } else {
          const stillReferencedElsewhere =
            [...(remNotes.data || []), ...(remPyqs.data || [])].some(
              (r: any) =>
                extractGoogleDriveFileId(r.file_url) === targetDriveId ||
                extractGoogleDriveFileId(r.file_path) === targetDriveId
            ) ||
            (remLectures.data || []).some(
              (r: any) => extractGoogleDriveFileId(r.link) === targetDriveId
            );
          if (stillReferencedElsewhere) {
            canTrashDriveFile = false;
          }
        }
      }
    }

    const driveResult: Awaited<ReturnType<typeof deleteFileFromGoogleDriveServer>> =
      canTrashDriveFile
        ? await deleteFileFromGoogleDriveServer(fileRefToDelete, client)
        : { attempted: false, deleted: false };

    if (!skipCount && (deletedNotesRows.length > 0 || deletedPyqsRows.length > 0)) {
      const yearAdjustments = [
        ...deletedNotesRows.map((r) => ({ year: r.year || null, delta: -1 })),
        ...deletedPyqsRows.map((r) => ({ year: r.year || null, delta: -1 })),
      ];
      await adjustMaterialCounts(client, {
        notes: -deletedNotesRows.length,
        pyqs: -deletedPyqsRows.length,
        yearAdjustments,
      });
    }

    return NextResponse.json({
      success: true,
      deletedId: id,
      driveAttempted: driveResult.attempted,
      driveDeleted: driveResult.deleted,
      driveNeedsScriptUpdate: driveResult.needsScriptUpdate,
      driveError: driveResult.error,
    });
  } catch (err: any) {
    console.error('API /api/documents DELETE error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error while deleting document.' },
      { status: 500 }
    );
  }
}
