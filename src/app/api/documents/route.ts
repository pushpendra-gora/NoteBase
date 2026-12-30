import { NextRequest, NextResponse } from 'next/server';
import { escapeIlikePattern, fetchAllRowsPaginated, fetchRangeChunked, getSupabaseClient } from '@/lib/supabase';
import {
  consumePersistentRateLimitSlot,
  consumeSingleUseTokenPersistent,
  getClientIp,
  releaseSingleUseTokenPersistent,
  safeReadJsonBody,
  verifyActiveAdminSession,
  verifyActiveCoordinatorSession,
  verifyActiveStaffSession,
  verifySignedSessionToken,
} from '@/lib/serverAuth';
import { getBranchFilterAliases, isBranchMatch } from '@/lib/coordinatorService';
import { deleteFileFromGoogleDriveServer, extractGoogleDriveFileId } from '@/lib/serverDrive';
import { adjustMaterialCounts } from '@/lib/serverCounters';
import { normalizeSafeExternalUrl } from '@/lib/urlSafety';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const TRUSTED_DOCUMENT_HOSTS = new Set([
  'drive.google.com',
  'drive.usercontent.google.com',
  'docs.google.com',
  'lh3.googleusercontent.com',
]);

type DocTableName = 'notes' | 'pyqs' | 'lab_manuals';

const ALLOWED_YEARS = new Set(['1st Year', '2nd Year', '3rd Year', '4th Year']);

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

function normalizeDocType(raw: unknown): 'Notes' | 'PYQ' | 'Lab Manual' {
  if (raw === 'PYQ' || raw === 'PYQs') return 'PYQ';
  if (raw === 'Lab Manual') return 'Lab Manual';
  return 'Notes';
}

function getTableForDocType(docType: 'Notes' | 'PYQ' | 'Lab Manual'): DocTableName {
  if (docType === 'PYQ') return 'pyqs';
  if (docType === 'Lab Manual') return 'lab_manuals';
  return 'notes';
}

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
    const maxAllowedOffset = isStaff ? 20000 : 2000;
    const offset = offsetParam
      ? Math.min(maxAllowedOffset, Math.max(0, parseInt(offsetParam, 10) || 0))
      : 0;

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unreachable on the server.' },
        { status: 503 }
      );
    }

    if (!isStaff) {
      const rl = await consumePersistentRateLimitSlot(client, `docs-read:${getClientIp(req)}`, 240, 5 * 60 * 1000);
      if (!rl.allowed) {
        return NextResponse.json(
          { success: false, error: 'Too many document requests. Please wait a moment.' },
          { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
        );
      }
    }

    const branchAliases = branch && branch !== 'All' ? getBranchFilterAliases(branch) : null;
    interface SupabaseFilterOps {
      eq: (col: string, val: string) => unknown;
      in: (col: string, vals: string[]) => unknown;
      or: (expr: string) => unknown;
    }
    const applyFilters = <T,>(q: T): T => {
      let cur = q as unknown as SupabaseFilterOps;
      if (year && year !== 'All') cur = cur.eq('year', year) as SupabaseFilterOps;
      if (branchAliases && branchAliases.length > 0) {
        cur = (branchAliases.length === 1 ? cur.eq('branch', branchAliases[0]) : cur.in('branch', branchAliases)) as SupabaseFilterOps;
      }
      if (semester && semester !== 'All') cur = cur.eq('semester', semester) as SupabaseFilterOps;
      if (subject && subject !== 'All') cur = cur.eq('subject', subject) as SupabaseFilterOps;
      if (search) {
        const clean = search
          .replace(/["\\\x00-\x1f]/g, ' ')
          .replace(/[%_*]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
        if (clean) {
          const quotedPattern = `"%${clean}%"`;
          cur = cur.or(`title.ilike.${quotedPattern},subject.ilike.${quotedPattern},owner.ilike.${quotedPattern}`) as SupabaseFilterOps;
        }
      }
      return cur as unknown as T;
    };

    if (countsOnly) {
      const [notesRes, pyqsRes, labManualsRes] = await Promise.all([
        applyFilters(client.from('notes').select('id', { count: 'exact', head: true })),
        applyFilters(client.from('pyqs').select('id', { count: 'exact', head: true })),
        applyFilters(client.from('lab_manuals').select('id', { count: 'exact', head: true })),
      ]);
      const labFatalErr =
        labManualsRes.error && !isMissingOptionalTable(labManualsRes.error) ? labManualsRes.error : null;
      if (notesRes.error || pyqsRes.error || labFatalErr) {
        console.error('Documents count query error:', notesRes.error || pyqsRes.error || labFatalErr);
        return NextResponse.json(
          { success: false, error: 'Failed to load document counts.' },
          { status: 500 }
        );
      }
      const notesCount = notesRes.count ?? 0;
      const pyqsCount = pyqsRes.count ?? 0;
      const labManualsCount = labManualsRes.error ? 0 : (labManualsRes.count ?? 0);
      return NextResponse.json({
        success: true,
        notesCount,
        pyqsCount,
        labManualsCount,
        totalFilesCount: notesCount + pyqsCount + labManualsCount,
      });
    }

    const METADATA_COLUMNS = 'id, title, year, branch, semester, subject, code, pages, size, owner, file_url, file_path, created_at';
    const allDocs: Array<Record<string, unknown> & { created_at?: string; id?: string }> = [];
    const perTableFetchEnd = limit !== null ? offset + limit : null;
    const includeNotes = !type || type === 'All' || type === 'Notes';
    const includePyqs = !type || type === 'All' || type === 'PYQ' || type === 'PYQs';
    const includeLabManuals = !type || type === 'All' || type === 'Lab Manual';

    if (includeNotes) {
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
        allDocs.push(...data.map((d) => ({ ...d, type: 'Notes' })));
      }
    }

    if (includePyqs) {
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
        allDocs.push(...data.map((d) => ({ ...d, type: 'PYQ' })));
      }
    }

    if (includeLabManuals) {
      const isOnlyLabManual = type === 'Lab Manual';
      const buildLabManualsQuery = () =>
        applyFilters(
          client
            .from('lab_manuals')
            .select(METADATA_COLUMNS)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
        );

      const { data, error } =
        perTableFetchEnd !== null
          ? isOnlyLabManual
            ? await fetchRangeChunked(buildLabManualsQuery, offset, offset + limit!)
            : await fetchRangeChunked(buildLabManualsQuery, 0, perTableFetchEnd)
          : await fetchAllRowsPaginated(buildLabManualsQuery);

      if (error) {
        if (isMissingOptionalTable(error)) {
          if (isOnlyLabManual) {
            return NextResponse.json(
              {
                success: false,
                error:
                  'Database migration required: please run supabase-schema.sql in Supabase SQL Editor to create lab_manuals.',
              },
              { status: 503 }
            );
          }
        } else {
          console.error('Error fetching lab_manuals:', error);
          return NextResponse.json({ success: false, error: 'Failed to load documents.' }, { status: 500 });
        }
      } else if (data) {
        allDocs.push(...data.map((d) => ({ ...d, type: 'Lab Manual' })));
      }
    }

    allDocs.sort((a, b) => {
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      if (tb !== ta) return tb - ta;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });

    const publicCacheHeaders = isStaff
      ? { 'Cache-Control': 'private, no-store', Vary: 'Cookie' }
      : { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=60', Vary: 'Cookie' };

    if (limit !== null) {
      const isSingleTable =
        type === 'Notes' || type === 'PYQ' || type === 'PYQs' || type === 'Lab Manual';
      if (isSingleTable) {
        const hasMore = allDocs.length > limit;
        return NextResponse.json(
          {
            success: true,
            documents: allDocs.slice(0, limit),
            hasMore,
          },
          { headers: publicCacheHeaders }
        );
      }
      const sliced = allDocs.slice(offset, offset + limit);
      const hasMore = allDocs.length > offset + limit;
      return NextResponse.json(
        {
          success: true,
          documents: sliced,
          hasMore,
        },
        { headers: publicCacheHeaders }
      );
    }

    return NextResponse.json(
      {
        success: true,
        documents: allDocs,
      },
      { headers: publicCacheHeaders }
    );
  } catch (err: unknown) {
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
  let releaseConsumedProofs: () => Promise<void> = async () => {};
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
    const { id, title, subject, code, year, branch, semester, type, pages, size, owner, file_url, file_path, driveProofToken } = parsed.body;

    if (
      typeof title !== 'string' || !title.trim() ||
      typeof subject !== 'string' || !subject.trim() ||
      typeof year !== 'string' || !ALLOWED_YEARS.has(year.trim()) ||
      typeof branch !== 'string' || !branch.trim() ||
      typeof semester !== 'string' || !semester.trim()
    ) {
      return NextResponse.json(
        { success: false, error: 'Valid Title, Subject, Year (1st–4th Year), Branch, and Semester are required.' },
        { status: 400 }
      );
    }

    if (typeof id === 'string' && id.trim() && !/^[a-zA-Z0-9._-]{1,120}$/.test(id.trim())) {
      return NextResponse.json(
        { success: false, error: 'Invalid document ID format.' },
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
    if (branch.trim().length > 80 || semester.trim().length > 32) {
      return NextResponse.json(
        { success: false, error: 'Branch (max 80 chars) or Semester (max 32 chars) exceeds length limit.' },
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

    if (
      type !== undefined &&
      type !== null &&
      type !== '' &&
      !['Notes', 'PYQ', 'PYQs', 'Lab Manual'].includes(String(type))
    ) {
      return NextResponse.json(
        { success: false, error: 'Invalid document type. Expected Notes, PYQ, or Lab Manual.' },
        { status: 400 }
      );
    }

    const normalizedType = normalizeDocType(type);
    const targetTable = getTableForDocType(normalizedType);
    const otherTables: DocTableName[] = (['notes', 'pyqs', 'lab_manuals'] as DocTableName[]).filter(
      (t) => t !== targetTable
    );
    const targetId =
      typeof id === 'string' && id.trim()
        ? id.trim().slice(0, 120)
        : `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    // Check ALL tables for ID collision and Coordinator Drive ID cross-tenant reuse
    const [existingRes, ...otherResList] = await Promise.all([
      client.from(targetTable).select('id, year, branch, file_url, file_path, created_at').eq('id', targetId).limit(1).maybeSingle(),
      ...otherTables.map((t) =>
        client.from(t).select('id').eq('id', targetId).limit(1).maybeSingle().then((res) => ({ table: t, ...res }))
      ),
    ]);
    if (existingRes.error) {
      if (targetTable === 'lab_manuals' && isMissingOptionalTable(existingRes.error)) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Database migration required: please run supabase-schema.sql in Supabase SQL Editor to create lab_manuals.',
          },
          { status: 503 }
        );
      }
      console.error('Documents POST lookup error:', existingRes.error);
      return NextResponse.json(
        { success: false, error: 'Failed to verify existing document state.' },
        { status: 500 }
      );
    }
    const otherLookupError = otherResList.find(
      (res) => res.error && !(res.table === 'lab_manuals' && isMissingOptionalTable(res.error))
    );
    if (otherLookupError) {
      console.error('Documents POST lookup error:', otherLookupError.error);
      return NextResponse.json(
        { success: false, error: 'Failed to verify existing document state.' },
        { status: 500 }
      );
    }
    const existingDoc = existingRes.data;
    const otherTableCollision = otherResList.some((res) => !res.error && Boolean(res.data));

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
      for (const rawVal of [safeFileUrl, safeFilePath]) {
        if (rawVal && !extractGoogleDriveFileId(rawVal)) {
          return NextResponse.json(
            {
              success: false,
              error: 'Unsupported Google Drive/Docs URL format. Use a standard Google Drive file link or upload directly through NoteBase.',
            },
            { status: 400 }
          );
        }
      }
      const candidateDriveIds = Array.from(
        new Set(
          [safeFileUrl, safeFilePath]
            .map((val) => extractGoogleDriveFileId(val || ''))
            .filter((val): val is string => Boolean(val))
        )
      );
      const existingDocDriveIds = new Set(
        [existingDoc?.file_url, existingDoc?.file_path]
          .map((val) => extractGoogleDriveFileId(val || ''))
          .filter((val): val is string => Boolean(val))
      );
      const proofPayload =
        typeof driveProofToken === 'string' && driveProofToken.trim()
          ? verifySignedSessionToken(driveProofToken.trim(), 'coordinator')
          : null;
      const consumedProofJtis: string[] = [];
      releaseConsumedProofs = async () => {
        for (const jti of consumedProofJtis) {
          await releaseSingleUseTokenPersistent(client, jti);
        }
      };
      for (const candidateDriveId of candidateDriveIds) {
        if (!existingDocDriveIds.has(candidateDriveId)) {
          const validProofId =
            proofPayload?.id === `docproof:${coordSession.id}:${candidateDriveId}` ||
            proofPayload?.id === `rollback:${coordSession.id}:${candidateDriveId}`;
          if (!proofPayload || !validProofId || !proofPayload.jti) {
            await releaseConsumedProofs();
            return NextResponse.json(
              { success: false, error: 'Forbidden. Missing verified upload proof for that Google Drive file.' },
              { status: 403 }
            );
          }
          if (!consumedProofJtis.includes(proofPayload.jti)) {
            const consumed = await consumeSingleUseTokenPersistent(
              client,
              proofPayload.jti,
              proofPayload.exp
            );
            if (!consumed) {
              await releaseConsumedProofs();
              return NextResponse.json(
                { success: false, error: 'Forbidden. Upload proof token has already been used.' },
                { status: 403 }
              );
            }
            consumedProofJtis.push(proofPayload.jti);
          }
        }
        const escapedDriveId = escapeIlikePattern(candidateDriveId);
        const [nDrive, pDrive, lmDrive, lDrive] = await Promise.all([
          fetchAllRowsPaginated<{ id: string; year: string; branch: string; file_url: string | null; file_path: string | null }>(() =>
            client
              .from('notes')
              .select('id, year, branch, file_url, file_path')
              .or(`file_url.ilike.%${escapedDriveId}%,file_path.ilike.%${escapedDriveId}%`)
              .order('id', { ascending: true })
          ),
          fetchAllRowsPaginated<{ id: string; year: string; branch: string; file_url: string | null; file_path: string | null }>(() =>
            client
              .from('pyqs')
              .select('id, year, branch, file_url, file_path')
              .or(`file_url.ilike.%${escapedDriveId}%,file_path.ilike.%${escapedDriveId}%`)
              .order('id', { ascending: true })
          ),
          fetchAllRowsPaginated<{ id: string; year: string; branch: string; file_url: string | null; file_path: string | null }>(() =>
            client
              .from('lab_manuals')
              .select('id, year, branch, file_url, file_path')
              .or(`file_url.ilike.%${escapedDriveId}%,file_path.ilike.%${escapedDriveId}%`)
              .order('id', { ascending: true })
          ),
          fetchAllRowsPaginated<{ id: string; year: string; branch: string; link: string | null }>(() =>
            client
              .from('lectures')
              .select('id, year, branch, link')
              .ilike('link', `%${escapedDriveId}%`)
              .order('id', { ascending: true })
          ),
        ]);
        const lmDriveErr = lmDrive.error && !isMissingOptionalTable(lmDrive.error) ? lmDrive.error : null;
          if (nDrive.error || pDrive.error || lmDriveErr || lDrive.error) {
          await releaseConsumedProofs();
          console.error(
            'Documents POST Drive-ID uniqueness lookup error:',
            nDrive.error || pDrive.error || lmDriveErr || lDrive.error
          );
          return NextResponse.json(
            { success: false, error: 'Failed to verify Drive file ownership.' },
            { status: 500 }
          );
        }
        const combinedDriveRows = [
          ...(nDrive.data || []),
          ...(pDrive.data || []),
          ...(lmDrive.error ? [] : lmDrive.data || []),
        ];
        const otherBranchRef =
          combinedDriveRows.some((r) => {
            if (r.id === targetId) return false;
            return (
              extractGoogleDriveFileId(r.file_url) === candidateDriveId ||
              extractGoogleDriveFileId(r.file_path) === candidateDriveId
            );
          }) ||
          (lDrive.data || []).some((r) => extractGoogleDriveFileId(r.link) === candidateDriveId);
        if (otherBranchRef) {
          await releaseConsumedProofs();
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
      code:
        typeof code === 'string' && code.trim()
          ? code.trim().slice(0, 32)
          : normalizedType === 'PYQ'
          ? 'PYQ101'
          : normalizedType === 'Lab Manual'
          ? 'LAB101'
          : 'DOC101',
      pages: typeof pages === 'number' && pages > 0 ? Math.min(10000, Math.floor(pages)) : 0,
      size: typeof size === 'string' && size.trim() ? size.trim().slice(0, 32) : '',
      owner: (typeof owner === 'string' && owner.trim()) ? owner.trim().slice(0, 100) : 'Department Faculty',
      file_url: safeFileUrl,
      file_path: safeFilePath,
      created_at: existingDoc?.created_at || new Date().toISOString(),
    };

    let data: Array<Record<string, unknown>> | null = null;
    let error: { code?: string; message?: string } | null = null;
    if (!existingDoc) {
      const insertRes = await client
        .from(targetTable)
        .insert(payload)
        .select();
      data = insertRes.data;
      error = insertRes.error;
      if (error && error.code === '23505') {
        await releaseConsumedProofs();
        return NextResponse.json(
          { success: false, error: 'Document ID already exists.' },
          { status: 409 }
        );
      }
    } else {
      let updateQuery = client
        .from(targetTable)
        .update(payload)
        .eq('id', targetId);
      if (!adminSession && coordSession) {
        updateQuery = updateQuery.eq('year', coordSession.year);
      }
      const updateRes = await updateQuery.select();
      data = updateRes.data;
      error = updateRes.error;
      if (!error && (!data || data.length === 0)) {
        await releaseConsumedProofs();
        return NextResponse.json(
          { success: false, error: 'Document could not be updated in your assigned scope.' },
          { status: 403 }
        );
      }
    }

    if (error) {
      await releaseConsumedProofs();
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
        labManuals: targetTable === 'lab_manuals' ? 1 : 0,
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
  } catch (err: unknown) {
    await releaseConsumedProofs();
    console.error('API /api/documents POST error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error while saving document.' },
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

    // Verify per-table ownership strictly so a same-id row in another table is never mutated
    if (!adminSession && coordSession) {
      const checkNotes = !type || type === 'All' || type === 'Notes';
      const checkPyqs = !type || type === 'All' || type === 'PYQ' || type === 'PYQs';
      const checkLabManuals = !type || type === 'All' || type === 'Lab Manual';

      const [nRes, pRes, lmRes] = await Promise.all([
        checkNotes
          ? client.from('notes').select('year, branch').eq('id', cleanId).limit(1).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        checkPyqs
          ? client.from('pyqs').select('year, branch').eq('id', cleanId).limit(1).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        checkLabManuals
          ? client.from('lab_manuals').select('year, branch').eq('id', cleanId).limit(1).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);
      if (type === 'Lab Manual' && lmRes.error && isMissingOptionalTable(lmRes.error)) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Database migration required: please run supabase-schema.sql in Supabase SQL Editor to create lab_manuals.',
          },
          { status: 503 }
        );
      }
      const lmFatalErr = lmRes.error && !isMissingOptionalTable(lmRes.error) ? lmRes.error : null;
      if (nRes.error || pRes.error || lmFatalErr) {
        console.error('Documents PATCH ownership lookup error:', nRes.error || pRes.error || lmFatalErr);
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
      const ownsLabManuals = Boolean(
        !lmRes.error &&
          lmRes.data &&
          lmRes.data.year === coordSession.year &&
          coordSession.branch &&
          isBranchMatch(lmRes.data.branch, coordSession.branch)
      );

      if (!ownsNotes && !ownsPyqs && !ownsLabManuals) {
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
      if (ownsLabManuals) {
        const { data: rows, error } = await client.from('lab_manuals').update({ title: cleanTitle }).eq('id', cleanId).select('id');
        if (error) {
          console.error('Documents PATCH lab_manuals error:', error);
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
    } else if (type === 'Lab Manual') {
      const { data: rows, error } = await client.from('lab_manuals').update({ title: cleanTitle }).eq('id', cleanId).select('id');
      if (error) {
        if (isMissingOptionalTable(error)) {
          return NextResponse.json(
            {
              success: false,
              error:
                'Database migration required: please run supabase-schema.sql in Supabase SQL Editor to create lab_manuals.',
            },
            { status: 503 }
          );
        }
        console.error('Documents PATCH lab_manuals error:', error);
        return NextResponse.json({ success: false, error: 'Failed to update document.' }, { status: 500 });
      }
      updatedCount = rows?.length || 0;
    } else {
      const [nUpd, pUpd, lmUpd] = await Promise.all([
        client.from('notes').update({ title: cleanTitle }).eq('id', cleanId).select('id'),
        client.from('pyqs').update({ title: cleanTitle }).eq('id', cleanId).select('id'),
        client.from('lab_manuals').update({ title: cleanTitle }).eq('id', cleanId).select('id'),
      ]);
      const lmUpdErr = lmUpd.error && !isMissingOptionalTable(lmUpd.error) ? lmUpd.error : null;
      if (nUpd.error || pUpd.error || lmUpdErr) {
        console.error('Documents PATCH multi-table error:', nUpd.error || pUpd.error || lmUpdErr);
        return NextResponse.json(
          { success: false, error: 'Failed to update document.' },
          { status: 500 }
        );
      }
      updatedCount =
        (nUpd.data?.length || 0) +
        (pUpd.data?.length || 0) +
        (lmUpd.error ? 0 : lmUpd.data?.length || 0);
    }

    if (updatedCount === 0) {
      return NextResponse.json({ success: false, error: 'Document not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true, id: cleanId, title: cleanTitle });
  } catch (err: unknown) {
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

    // Look up existing DB row(s) for authorization, Drive cleanup, and counter decrement
    type MatchedDeleteRow = {
      year?: string;
      branch?: string;
      file_url?: string | null;
      file_path?: string | null;
      _table: DocTableName;
    };
    const matchedRows: MatchedDeleteRow[] = [];
    try {
      if (type === 'PYQ' || type === 'PYQs') {
        const { data, error } = await client.from('pyqs').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle();
        if (error) {
          console.error('Documents DELETE pyqs lookup error:', error);
          return NextResponse.json({ success: false, error: 'Failed to look up document.' }, { status: 500 });
        }
        if (data) matchedRows.push({ ...data, _table: 'pyqs' });
      } else if (type === 'Notes') {
        const { data, error } = await client.from('notes').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle();
        if (error) {
          console.error('Documents DELETE notes lookup error:', error);
          return NextResponse.json({ success: false, error: 'Failed to look up document.' }, { status: 500 });
        }
        if (data) matchedRows.push({ ...data, _table: 'notes' });
      } else if (type === 'Lab Manual') {
        const { data, error } = await client.from('lab_manuals').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle();
        if (error) {
          if (isMissingOptionalTable(error)) {
            return NextResponse.json(
              { success: false, error: 'Database migration required: lab_manuals table missing.' },
              { status: 503 }
            );
          }
          console.error('Documents DELETE lab_manuals lookup error:', error);
          return NextResponse.json({ success: false, error: 'Failed to look up document.' }, { status: 500 });
        }
        if (data) matchedRows.push({ ...data, _table: 'lab_manuals' });
      } else {
        const [nRes, pRes, lmRes] = await Promise.all([
          client.from('notes').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle(),
          client.from('pyqs').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle(),
          client.from('lab_manuals').select('year, branch, file_url, file_path').eq('id', id).limit(1).maybeSingle(),
        ]);
        const lmFatalErr = lmRes.error && !isMissingOptionalTable(lmRes.error) ? lmRes.error : null;
        if (nRes.error || pRes.error || lmFatalErr) {
          console.error('Documents DELETE lookup error:', nRes.error || pRes.error || lmFatalErr);
          return NextResponse.json({ success: false, error: 'Failed to look up document.' }, { status: 500 });
        }
        if (nRes.data) matchedRows.push({ ...nRes.data, _table: 'notes' });
        if (pRes.data) matchedRows.push({ ...pRes.data, _table: 'pyqs' });
        if (!lmRes.error && lmRes.data) matchedRows.push({ ...lmRes.data, _table: 'lab_manuals' });
      }
    } catch (lookupErr) {
      console.error('Documents DELETE lookup exception:', lookupErr);
      return NextResponse.json({ success: false, error: 'Failed to verify document ownership.' }, { status: 500 });
    }

    const dbRow = matchedRows[0] || null;

    if (!adminSession && coordSession) {
      const ownsAllMatched =
        matchedRows.length > 0 &&
        matchedRows.every(
          (r) =>
            r.year === coordSession.year &&
            coordSession.branch &&
            r.branch &&
            isBranchMatch(r.branch, coordSession.branch)
        );
      if (!ownsAllMatched) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. You cannot delete documents outside your assigned Year & Branch.' },
          { status: 403 }
        );
      }
    }

    const rawFileRefs = Array.from(
      new Set(
        [
          ...matchedRows.flatMap((r) => [r.file_url, r.file_path]),
          ...(adminSession ? [paramFileUrl, paramFilePath] : []),
        ]
          .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
          .map((v) => v.trim())
      )
    );
    const dedupedFileRefs: string[] = [];
    const seenDriveIds = new Set<string>();
    for (const ref of rawFileRefs) {
      const did = extractGoogleDriveFileId(ref);
      if (did) {
        if (seenDriveIds.has(did)) continue;
        seenDriveIds.add(did);
      }
      dedupedFileRefs.push(ref);
    }

    const skipCount = Boolean(adminSession && searchParams.get('skipCount') === '1');

    // Delete from DB FIRST so a Supabase error never leaves an orphan row pointing to a trashed Drive file
    let deletedNotesRows: Array<{ id: string; year?: string | null }> = [];
    let deletedPyqsRows: Array<{ id: string; year?: string | null }> = [];
    let deletedLabManualsRows: Array<{ id: string; year?: string | null }> = [];

    const scopeYearFilter = !adminSession && coordSession ? coordSession.year : null;
    const scopeDelete = <T extends { eq: (col: string, val: string) => T }>(q: T): T =>
      scopeYearFilter ? q.eq('year', scopeYearFilter) : q;

    if (type === 'PYQ' || type === 'PYQs') {
      const { data: delData, error } = await scopeDelete(client.from('pyqs').delete().eq('id', id)).select('id, year');
      if (error) {
        console.error('Documents DELETE pyqs error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedPyqsRows = delData || [];
    } else if (type === 'Notes') {
      const { data: delData, error } = await scopeDelete(client.from('notes').delete().eq('id', id)).select('id, year');
      if (error) {
        console.error('Documents DELETE notes error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedNotesRows = delData || [];
    } else if (type === 'Lab Manual') {
      const { data: delData, error } = await scopeDelete(client.from('lab_manuals').delete().eq('id', id)).select('id, year');
      if (error) {
        if (isMissingOptionalTable(error)) {
          return NextResponse.json(
            { success: false, error: 'Database migration required: lab_manuals table missing.' },
            { status: 503 }
          );
        }
        console.error('Documents DELETE lab_manuals error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedLabManualsRows = delData || [];
    } else if (matchedRows.length === 1 && dbRow?._table === 'notes') {
      const { data: delData, error } = await scopeDelete(client.from('notes').delete().eq('id', id)).select('id, year');
      if (error) {
        console.error('Documents DELETE notes error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedNotesRows = delData || [];
    } else if (matchedRows.length === 1 && dbRow?._table === 'pyqs') {
      const { data: delData, error } = await scopeDelete(client.from('pyqs').delete().eq('id', id)).select('id, year');
      if (error) {
        console.error('Documents DELETE pyqs error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedPyqsRows = delData || [];
    } else if (matchedRows.length === 1 && dbRow?._table === 'lab_manuals') {
      const { data: delData, error } = await scopeDelete(client.from('lab_manuals').delete().eq('id', id)).select('id, year');
      if (error) {
        console.error('Documents DELETE lab_manuals error:', error);
        return NextResponse.json({ success: false, error: 'Failed to delete document.' }, { status: 500 });
      }
      deletedLabManualsRows = delData || [];
    } else {
      const [nDel, pDel, lmDel] = await Promise.all([
        scopeDelete(client.from('notes').delete().eq('id', id)).select('id, year'),
        scopeDelete(client.from('pyqs').delete().eq('id', id)).select('id, year'),
        scopeDelete(client.from('lab_manuals').delete().eq('id', id)).select('id, year'),
      ]);
      const lmDelErr = lmDel.error && !isMissingOptionalTable(lmDel.error) ? lmDel.error : null;
      if (nDel.error || pDel.error || lmDelErr) {
        console.error('Documents DELETE multi error:', nDel.error || pDel.error || lmDelErr);
        return NextResponse.json(
          { success: false, error: 'Failed to delete document.' },
          { status: 500 }
        );
      }
      deletedNotesRows = nDel.data || [];
      deletedPyqsRows = pDel.data || [];
      deletedLabManualsRows = lmDel.error ? [] : lmDel.data || [];
    }

    const hasDeletedRows =
      deletedNotesRows.length > 0 ||
      deletedPyqsRows.length > 0 ||
      deletedLabManualsRows.length > 0 ||
      Boolean(adminSession && (paramFileUrl || paramFilePath));
    let driveResult: Awaited<ReturnType<typeof deleteFileFromGoogleDriveServer>> = {
      attempted: false,
      deleted: false,
    };
    if (hasDeletedRows && dedupedFileRefs.length > 0) {
      for (const fileRefToDelete of dedupedFileRefs) {
        let canTrashThisFile = true;
        const targetDriveId = extractGoogleDriveFileId(fileRefToDelete);
        if (targetDriveId) {
          const escapedDriveId = escapeIlikePattern(targetDriveId);
          const [remNotes, remPyqs, remLabManuals, remLectures] = await Promise.all([
            fetchAllRowsPaginated<{ id: string; file_url: string | null; file_path: string | null }>(() =>
              client
                .from('notes')
                .select('id, file_url, file_path')
                .or(`file_url.ilike.%${escapedDriveId}%,file_path.ilike.%${escapedDriveId}%`)
                .order('id', { ascending: true })
            ),
            fetchAllRowsPaginated<{ id: string; file_url: string | null; file_path: string | null }>(() =>
              client
                .from('pyqs')
                .select('id, file_url, file_path')
                .or(`file_url.ilike.%${escapedDriveId}%,file_path.ilike.%${escapedDriveId}%`)
                .order('id', { ascending: true })
            ),
            fetchAllRowsPaginated<{ id: string; file_url: string | null; file_path: string | null }>(() =>
              client
                .from('lab_manuals')
                .select('id, file_url, file_path')
                .or(`file_url.ilike.%${escapedDriveId}%,file_path.ilike.%${escapedDriveId}%`)
                .order('id', { ascending: true })
            ),
            fetchAllRowsPaginated<{ id: string; link: string | null }>(() =>
              client
                .from('lectures')
                .select('id, link')
                .ilike('link', `%${escapedDriveId}%`)
                .order('id', { ascending: true })
            ),
          ]);
          const remLmErr =
            remLabManuals.error && !isMissingOptionalTable(remLabManuals.error) ? remLabManuals.error : null;
          if (remNotes.error || remPyqs.error || remLmErr || remLectures.error) {
            console.error(
              'Documents DELETE reference lookup error:',
              remNotes.error || remPyqs.error || remLmErr || remLectures.error
            );
            canTrashThisFile = false;
          } else {
            const remainingDocRows = [
              ...(remNotes.data || []),
              ...(remPyqs.data || []),
              ...(remLabManuals.error ? [] : remLabManuals.data || []),
            ];
            const stillReferencedElsewhere =
              remainingDocRows.some(
                (r) =>
                  extractGoogleDriveFileId(r.file_url) === targetDriveId ||
                  extractGoogleDriveFileId(r.file_path) === targetDriveId
              ) ||
              (remLectures.data || []).some(
                (r) => extractGoogleDriveFileId(r.link) === targetDriveId
              );
            if (stillReferencedElsewhere) {
              canTrashThisFile = false;
            }
          }
        }
        if (canTrashThisFile) {
          const singleDriveRes = await deleteFileFromGoogleDriveServer(fileRefToDelete, client);
          driveResult = {
            attempted: driveResult.attempted || singleDriveRes.attempted,
            deleted: driveResult.deleted || singleDriveRes.deleted,
            ...(singleDriveRes.error ? { error: singleDriveRes.error } : {}),
            ...(singleDriveRes.needsScriptUpdate ? { needsScriptUpdate: true } : {}),
          };
        }
      }
    }

    if (!skipCount && (deletedNotesRows.length > 0 || deletedPyqsRows.length > 0 || deletedLabManualsRows.length > 0)) {
      const yearAdjustments = [
        ...deletedNotesRows.map((r) => ({ year: r.year || null, delta: -1 })),
        ...deletedPyqsRows.map((r) => ({ year: r.year || null, delta: -1 })),
        ...deletedLabManualsRows.map((r) => ({ year: r.year || null, delta: -1 })),
      ];
      await adjustMaterialCounts(client, {
        notes: -deletedNotesRows.length,
        pyqs: -deletedPyqsRows.length,
        labManuals: -deletedLabManualsRows.length,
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
  } catch (err: unknown) {
    console.error('API /api/documents DELETE error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error while deleting document.' },
      { status: 500 }
    );
  }
}
