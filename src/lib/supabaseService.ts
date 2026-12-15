import { fetchAllRowsPaginated, getSupabaseClient, getSupabaseCredentials, isSupabaseConfigured } from './supabase';
import { NoteDocument, SubjectMeta, YearOption, BranchOption, SemesterOption } from '../types';
import { getBranchFilterAliases } from './coordinatorService';

function getClientApiHeaders(includeJson = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  return headers;
}

// Supabase storage bucket is disabled; all PDFs are stored exclusively in Google Drive.
// Supabase is used strictly for PostgreSQL database metadata (tables: documents, coordinators, lectures, subjects).
export const SUPABASE_BUCKET_NAME = '';

export interface LectureRecord {
  id: string;
  title: string;
  subject: string;
  semester: string;
  faculty?: string;
  link?: string;
  video_file_url?: string;
  year?: string;
  branch?: string;
  date: string;
}

/**
 * Supabase Storage is disabled per requirement:
 * No PDFs are stored in Supabase buckets. All PDFs are uploaded exclusively to Google Drive,
 * and only their public URLs and metadata are stored in Supabase PostgreSQL tables.
 */
export async function uploadPdfToSupabase(
  _file: File,
  _folderPath: string
): Promise<{ publicUrl: string; filePath: string } | null> {
  console.info('Supabase bucket storage is disabled. PDFs are stored exclusively in Google Drive.');
  return null;
}

/**
 * Helper to fetch Notes or PYQs from their dedicated Supabase table (`notes` or `pyqs`).
 */
async function fetchFromDedicatedTable(
  tableName: 'notes' | 'pyqs' | 'lab_manuals',
  docType: 'Notes' | 'PYQ' | 'Lab Manual',
  year?: YearOption | string,
  branch?: BranchOption | string,
  semester?: SemesterOption | string,
  subject?: string
): Promise<NoteDocument[]> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Supabase client is not configured');
  }

  const METADATA_FIELDS = 'id, title, year, branch, semester, subject, code, pages, size, owner, file_url, file_path, created_at';
  const buildQuery = () => {
    let query = client.from(tableName).select(METADATA_FIELDS);
    if (year && year !== 'All') {
      query = query.eq('year', year);
    }
    if (branch && branch !== 'All') {
      const branchAliases = getBranchFilterAliases(branch);
      query = branchAliases.length > 1 ? query.in('branch', branchAliases) : query.eq('branch', branch);
    }
    if (semester && semester !== 'All') {
      query = query.eq('semester', semester);
    }
    if (subject && subject !== 'All') {
      query = query.eq('subject', subject);
    }
    return query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });
  };

  const { data, error } = await fetchAllRowsPaginated(buildQuery);

  if (error) {
    console.warn(`Supabase fetch ${tableName} warning:`, error.message);
    throw new Error(error.message || `Failed to fetch ${tableName}`);
  }

  return ((data || []) as any[]).map((row) => ({
    id: row.id,
    title: row.title,
    subject: row.subject,
    code: row.code || (docType === 'PYQ' ? 'PYQ101' : docType === 'Lab Manual' ? 'LAB101' : 'DOC101'),
    year: row.year,
    branch: row.branch,
    semester: row.semester,
    type: docType,
    pages: typeof row.pages === 'number' && row.pages > 0 ? row.pages : 0,
    size: typeof row.size === 'string' && row.size.trim() ? row.size.trim() : '',
    owner: row.owner || 'Department Faculty',
    file_url: row.file_url || undefined,
    file_path: row.file_path || undefined,
    created_at: row.created_at || undefined,
    preview: row.preview || [
      `Verified academic ${docType === 'PYQ' ? 'question paper' : docType === 'Lab Manual' ? 'lab manual' : 'notes'} for ${row.subject}`,
      `Uploaded by: ${row.owner || 'Department Faculty'}`
    ]
  }));
}

/**
 * Fetches Notes strictly from Supabase `notes` table.
 */
export async function fetchNotesFromSupabase(
  year?: YearOption | string,
  branch?: BranchOption | string,
  semester?: SemesterOption | string,
  subject?: string
): Promise<NoteDocument[]> {
  return fetchFromDedicatedTable('notes', 'Notes', year, branch, semester, subject);
}

/**
 * Fetches PYQs strictly from Supabase `pyqs` table.
 */
export async function fetchPyqsFromSupabase(
  year?: YearOption | string,
  branch?: BranchOption | string,
  semester?: SemesterOption | string,
  subject?: string
): Promise<NoteDocument[]> {
  return fetchFromDedicatedTable('pyqs', 'PYQ', year, branch, semester, subject);
}

/**
 * Fetches Lab Manuals strictly from Supabase `lab_manuals` table.
 */
export async function fetchLabManualsFromSupabase(
  year?: YearOption | string,
  branch?: BranchOption | string,
  semester?: SemesterOption | string,
  subject?: string
): Promise<NoteDocument[]> {
  return fetchFromDedicatedTable('lab_manuals', 'Lab Manual', year, branch, semester, subject);
}

/**
 * Fetches documents from dedicated `notes`, `pyqs`, and `lab_manuals` tables in Supabase.
 * Supports filtering by Year, Branch, Semester, and optional Type ('Notes' | 'PYQ' | 'Lab Manual').
 */
export async function fetchDocumentsFromSupabase(
  year?: YearOption | string,
  branch?: BranchOption | string,
  semester?: SemesterOption | string,
  type?: 'Notes' | 'PYQ' | 'Lab Manual',
  subject?: string
): Promise<NoteDocument[]> {
  if (type === 'Notes') {
    return fetchNotesFromSupabase(year, branch, semester, subject);
  }
  if (type === 'PYQ') {
    return fetchPyqsFromSupabase(year, branch, semester, subject);
  }
  if (type === 'Lab Manual') {
    return fetchLabManualsFromSupabase(year, branch, semester, subject);
  }

  const [notesList, pyqsList, labManualsList] = await Promise.all([
    fetchNotesFromSupabase(year, branch, semester, subject),
    fetchPyqsFromSupabase(year, branch, semester, subject),
    fetchLabManualsFromSupabase(year, branch, semester, subject).catch((err) => {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('lab_manuals') || msg.includes('does not exist') || msg.includes('could not find')) {
        return [] as NoteDocument[];
      }
      throw err;
    }),
  ]);

  return [...notesList, ...pyqsList, ...labManualsList];
}

/**
 * Fetches all Notes and PYQs across all years and branches from Supabase.
 */
export async function fetchAllDocumentsFromSupabase(): Promise<NoteDocument[]> {
  return fetchDocumentsFromSupabase();
}

/**
 * Inserts or updates a document in its dedicated Supabase table (`notes` or `pyqs`).
 */
export async function insertDocumentToSupabase(doc: NoteDocument): Promise<boolean> {
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch('/api/documents', {
        method: 'POST',
        headers: getClientApiHeaders(true),
        body: JSON.stringify(doc),
      });
      const json = await res.json();
      return Boolean(res.ok && json?.success);
    } catch {
      return false;
    }
  }

  const client = getSupabaseClient();
  if (!client) return false;

  const isPyq = doc.type === 'PYQ' || (doc.type as string) === 'PYQs';
  const isLabManual = doc.type === 'Lab Manual';
  const targetTable = isPyq ? 'pyqs' : isLabManual ? 'lab_manuals' : 'notes';

  try {
    const otherTables = (['notes', 'pyqs', 'lab_manuals'] as const).filter((t) => t !== targetTable);
    const [existingRes, ...otherChecks] = await Promise.all([
      client.from(targetTable).select('id, year, created_at').eq('id', doc.id).limit(1).maybeSingle(),
      ...otherTables.map((t) =>
        client
          .from(t)
          .select('id')
          .eq('id', doc.id)
          .limit(1)
          .maybeSingle()
          .then((res) => ({ table: t, ...res }))
      ),
    ]);
    if (existingRes.error) {
      console.error(`Error checking ${targetTable}:`, existingRes.error.message);
      return false;
    }
    const crossTableCollision = otherChecks.some((res) => !res.error && Boolean(res.data));
    if (crossTableCollision) {
      console.error(`Document ID "${doc.id}" already exists in another table.`);
      return false;
    }
    const existingDoc = existingRes.data;

    const { error } = await client.from(targetTable).upsert({
      id: doc.id,
      title: doc.title,
      year: doc.year,
      branch: doc.branch,
      semester: doc.semester,
      subject: doc.subject,
      code: doc.code || (isPyq ? 'PYQ101' : isLabManual ? 'LAB101' : 'DOC101'),
      pages: typeof doc.pages === 'number' && doc.pages > 0 ? doc.pages : 0,
      size: typeof doc.size === 'string' ? doc.size : '',
      owner: doc.owner || 'Department Faculty',
      file_url: doc.file_url,
      file_path: doc.file_path,
      created_at: existingDoc?.created_at || doc.created_at || new Date().toISOString(),
    });

    if (error) {
      console.error(`Error inserting into ${targetTable}:`, error.message);
      return false;
    }

    const { adjustMaterialCounts } = await import('./serverCounters');
    if (!existingDoc) {
      await adjustMaterialCounts(client, {
        notes: targetTable === 'notes' ? 1 : 0,
        pyqs: targetTable === 'pyqs' ? 1 : 0,
        labManuals: targetTable === 'lab_manuals' ? 1 : 0,
        year: doc.year,
        yearDelta: 1,
      });
    } else if (existingDoc.year !== doc.year) {
      await adjustMaterialCounts(client, {
        prevYear: existingDoc.year,
        prevYearDelta: -1,
        year: doc.year,
        yearDelta: 1,
      });
    }
    return true;
  } catch (err) {
    console.error(`Failed to insert into ${targetTable}:`, err);
    return false;
  }
}

/**
 * Deletes a record from `notes` / `pyqs` table in Supabase.
 */
export async function deleteDocumentFromSupabase(
  id: string,
  _filePath?: string,
  docType?: 'Notes' | 'PYQ' | 'Lab Manual'
): Promise<boolean> {
  if (typeof window !== 'undefined') {
    try {
      const q = new URLSearchParams({ id });
      if (docType) q.set('type', docType);
      const res = await fetch(`/api/documents?${q.toString()}`, {
        method: 'DELETE',
        headers: getClientApiHeaders(),
      });
      const json = await res.json();
      return Boolean(res.ok && json?.success);
    } catch {
      return false;
    }
  }

  const client = getSupabaseClient();
  if (!client) return false;

  try {
    let deletedNotesRows: Array<{ id: string; year?: string | null }> = [];
    let deletedPyqsRows: Array<{ id: string; year?: string | null }> = [];
    let deletedLabRows: Array<{ id: string; year?: string | null }> = [];

    if (docType === 'Notes') {
      const { data, error } = await client.from('notes').delete().eq('id', id).select('id, year');
      if (error) return false;
      deletedNotesRows = data || [];
    } else if (docType === 'PYQ') {
      const { data, error } = await client.from('pyqs').delete().eq('id', id).select('id, year');
      if (error) return false;
      deletedPyqsRows = data || [];
    } else if (docType === 'Lab Manual') {
      const { data, error } = await client.from('lab_manuals').delete().eq('id', id).select('id, year');
      if (error) return false;
      deletedLabRows = data || [];
    } else {
      const [resNotes, resPyqs, resLab] = await Promise.all([
        client.from('notes').delete().eq('id', id).select('id, year'),
        client.from('pyqs').delete().eq('id', id).select('id, year'),
        client.from('lab_manuals').delete().eq('id', id).select('id, year'),
      ]);
      const isMissingLabTable =
        resLab.error &&
        (String(resLab.error.code || '').toUpperCase() === '42P01' ||
          String(resLab.error.code || '').toUpperCase() === 'PGRST205' ||
          String(resLab.error.message || '').toLowerCase().includes('lab_manuals'));
      if (resNotes.error || resPyqs.error || (resLab.error && !isMissingLabTable)) return false;
      deletedNotesRows = resNotes.data || [];
      deletedPyqsRows = resPyqs.data || [];
      deletedLabRows = resLab.error ? [] : (resLab.data || []);
    }

    const hasDeletedRows =
      deletedNotesRows.length > 0 || deletedPyqsRows.length > 0 || deletedLabRows.length > 0;
    if (hasDeletedRows) {
      const { adjustMaterialCounts } = await import('./serverCounters');
      await adjustMaterialCounts(client, {
        notes: -deletedNotesRows.length,
        pyqs: -deletedPyqsRows.length,
        labManuals: -deletedLabRows.length,
        yearAdjustments: [
          ...deletedNotesRows.map((r) => ({ year: r.year || null, delta: -1 })),
          ...deletedPyqsRows.map((r) => ({ year: r.year || null, delta: -1 })),
          ...deletedLabRows.map((r) => ({ year: r.year || null, delta: -1 })),
        ],
      });
    }
    return hasDeletedRows;
  } catch (err) {
    console.error('Failed to delete document from Supabase:', err);
    return false;
  }
}

const SUBJECT_SELECT_WITH_CAT = 'id, title, code, year, branch, semester, category, unit_snippets, pyq_snippets, created_at';
const SUBJECT_SELECT_LEGACY = 'id, title, code, year, branch, semester, unit_snippets, pyq_snippets, created_at';
const LECTURE_SELECT_COLUMNS = 'id, title, subject, semester, year, branch, faculty, link, date, created_at';

/**
 * Fetches curriculum subjects directly from Supabase (read-only anon SELECT via RLS, 0 Vercel invocations).
 * Falls back to `/api/subjects` in the browser only when direct Supabase client is unavailable.
 */
export async function fetchSubjectsFromSupabase(
  year: YearOption,
  branch: BranchOption,
  semester: SemesterOption
): Promise<SubjectMeta[] | null> {
  try {
    const client = getSupabaseClient();
    if (client) {
      const branchAliases = getBranchFilterAliases(branch);
      const runQuery = (columns: string) =>
        fetchAllRowsPaginated(() => {
          let query = client
            .from('subjects')
            .select(columns)
            .eq('year', year);
          query = branchAliases.length > 1 ? query.in('branch', branchAliases) : query.eq('branch', branch);
          return query
            .eq('semester', semester)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true });
        });

      let { data, error } = await runQuery(SUBJECT_SELECT_WITH_CAT);
      if (error && String(error.message || '').toLowerCase().includes('category')) {
        const retry = await runQuery(SUBJECT_SELECT_LEGACY);
        data = retry.data;
        error = retry.error;
      }

      if (!error && Array.isArray(data)) {
        return (data as any[]).map((row) => ({
          title: row.title,
          code: row.code,
          category: row.category === 'Lab' ? 'Lab' : 'Subject',
          unitSnippets: row.unit_snippets || [
            `${row.title} Unit 1 fundamental concepts.`,
            `${row.title} Unit 2 problem solving.`,
            `${row.title} Unit 3 practical implementations.`,
          ],
          pyqSnippets: row.pyq_snippets || [
            `Explain the core mechanism of ${row.title}.`,
            `Solve standard university numerical problem for ${row.title}.`,
          ],
        }));
      }
    }

    if (typeof window !== 'undefined') {
      const q = new URLSearchParams({ year, branch, semester });
      const res = await fetch(`/api/subjects?${q.toString()}`, {
        cache: 'no-store',
        headers: getClientApiHeaders(),
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (!json?.success || !Array.isArray(json.subjects)) return null;
      return json.subjects.map((row: any) => ({
        title: row.title,
        code: row.code,
        category: row.category === 'Lab' ? 'Lab' : 'Subject',
        unitSnippets: row.unit_snippets || [
          `${row.title} Unit 1 fundamental concepts.`,
          `${row.title} Unit 2 problem solving.`,
          `${row.title} Unit 3 practical implementations.`,
        ],
        pyqSnippets: row.pyq_snippets || [
          `Explain the core mechanism of ${row.title}.`,
          `Solve standard university numerical problem for ${row.title}.`,
        ],
      }));
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Fetches all custom subjects directly from Supabase across all years and branches (0 Vercel invocations).
 */
export async function fetchAllSubjectsFromSupabase(): Promise<{ year: YearOption; branch: BranchOption; semester: SemesterOption; subject: SubjectMeta }[] | null> {
  try {
    const client = getSupabaseClient();
    if (client) {
      const runQuery = (columns: string) =>
        fetchAllRowsPaginated(() =>
          client
            .from('subjects')
            .select(columns)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
        );

      let { data, error } = await runQuery(SUBJECT_SELECT_WITH_CAT);
      if (error && String(error.message || '').toLowerCase().includes('category')) {
        const retry = await runQuery(SUBJECT_SELECT_LEGACY);
        data = retry.data;
        error = retry.error;
      }

      if (!error && Array.isArray(data)) {
        return (data as any[]).map((row) => ({
          year: row.year as YearOption,
          branch: row.branch as BranchOption,
          semester: row.semester as SemesterOption,
          subject: {
            title: row.title,
            code: row.code,
            category: row.category === 'Lab' ? 'Lab' : 'Subject',
            unitSnippets: row.unit_snippets || [],
            pyqSnippets: row.pyq_snippets || [],
          },
        }));
      }
    }

    if (typeof window !== 'undefined') {
      const res = await fetch('/api/subjects', {
        cache: 'no-store',
        headers: getClientApiHeaders(),
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (!json?.success || !Array.isArray(json.subjects)) return null;
      return json.subjects.map((row: any) => ({
        year: row.year as YearOption,
        branch: row.branch as BranchOption,
        semester: row.semester as SemesterOption,
        subject: {
          title: row.title,
          code: row.code,
          category: row.category === 'Lab' ? 'Lab' : 'Subject',
          unitSnippets: row.unit_snippets || [],
          pyqSnippets: row.pyq_snippets || [],
        },
      }));
    }

    return null;
  } catch {
    return null;
  }
}

export let lastSubjectServiceError = '';

/**
 * Inserts a new subject via authenticated server /api/subjects route.
 */
export async function insertSubjectToSupabase(
  year: YearOption,
  branch: BranchOption,
  semester: SemesterOption,
  subj: SubjectMeta
): Promise<boolean> {
  lastSubjectServiceError = '';
  if (typeof window === 'undefined') {
    lastSubjectServiceError = 'Client environment required.';
    return false;
  }
  try {
    const res = await fetch('/api/subjects', {
      method: 'POST',
      headers: getClientApiHeaders(true),
      body: JSON.stringify({
        year,
        branch,
        semester,
        title: subj.title,
        code: subj.code,
        category: subj.category === 'Lab' ? 'Lab' : 'Subject',
        unitSnippets: subj.unitSnippets,
        pyqSnippets: subj.pyqSnippets,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      lastSubjectServiceError = data?.error || `Failed to save subject (HTTP ${res.status}).`;
      return false;
    }
    return true;
  } catch (err: any) {
    lastSubjectServiceError = err?.message || 'Network error while saving subject.';
    return false;
  }
}

/**
 * Updates a subject via authenticated server /api/subjects route.
 */
export async function updateSubjectInSupabase(
  year: YearOption,
  branch: BranchOption,
  semester: SemesterOption,
  oldTitle: string,
  newTitle: string,
  newCode: string,
  newCategory?: 'Subject' | 'Lab'
): Promise<boolean> {
  lastSubjectServiceError = '';
  if (typeof window === 'undefined') {
    lastSubjectServiceError = 'Client environment required.';
    return false;
  }
  try {
    const res = await fetch('/api/subjects', {
      method: 'PATCH',
      headers: getClientApiHeaders(true),
      body: JSON.stringify({
        year,
        branch,
        semester,
        oldTitle,
        newTitle,
        newCode,
        ...(newCategory ? { newCategory } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      lastSubjectServiceError = data?.error || `Failed to update subject (HTTP ${res.status}).`;
      return false;
    }
    return true;
  } catch (err: any) {
    console.error('Failed to update subject:', err);
    lastSubjectServiceError = err?.message || 'Network error while updating subject.';
    return false;
  }
}

/**
 * Deletes a custom subject via authenticated server /api/subjects route.
 */
export async function deleteSubjectFromSupabase(
  year: YearOption,
  branch: BranchOption,
  semester: SemesterOption,
  title: string
): Promise<boolean> {
  lastSubjectServiceError = '';
  if (typeof window === 'undefined') {
    lastSubjectServiceError = 'Client environment required.';
    return false;
  }
  try {
    const q = new URLSearchParams({ year, branch, semester, title });
    const res = await fetch(`/api/subjects?${q.toString()}`, {
      method: 'DELETE',
      headers: getClientApiHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      lastSubjectServiceError = data?.error || `Failed to delete subject (HTTP ${res.status}).`;
      return false;
    }
    return true;
  } catch (err: any) {
    lastSubjectServiceError = err?.message || 'Network error while deleting subject.';
    return false;
  }
}

/**
 * Fetches lectures directly from Supabase (read-only anon SELECT via RLS, 0 Vercel invocations).
 * Falls back to `/api/lectures` in the browser only when direct Supabase client is unavailable.
 */
export async function fetchLecturesFromSupabase(
  year?: YearOption | string,
  branch?: BranchOption | string,
  semester?: SemesterOption | string,
  subject?: string
): Promise<LectureRecord[] | null> {
  try {
    const client = getSupabaseClient();
    if (client) {
      const branchAliases = branch && branch !== 'All' ? getBranchFilterAliases(branch) : [];
      const { data, error } = await fetchAllRowsPaginated(() => {
        let query = client.from('lectures').select(LECTURE_SELECT_COLUMNS);
        if (year && year !== 'All') query = query.eq('year', year);
        if (branch && branch !== 'All') {
          query = branchAliases.length > 1 ? query.in('branch', branchAliases) : query.eq('branch', branch);
        }
        if (semester && semester !== 'All') query = query.eq('semester', semester);
        if (subject && subject !== 'All') query = query.eq('subject', subject);
        return query.order('date', { ascending: false }).order('id', { ascending: false });
      });
      if (!error && Array.isArray(data)) {
        return data as LectureRecord[];
      }
    }

    if (typeof window !== 'undefined') {
      const q = new URLSearchParams();
      if (year && year !== 'All') q.set('year', year);
      if (branch && branch !== 'All') q.set('branch', branch);
      if (semester && semester !== 'All') q.set('semester', semester);
      if (subject && subject !== 'All') q.set('subject', subject);
      const res = await fetch(`/api/lectures${q.toString() ? `?${q.toString()}` : ''}`, {
        cache: 'no-store',
        headers: getClientApiHeaders(),
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (!json?.success || !Array.isArray(json.lectures)) return null;
      return json.lectures as LectureRecord[];
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Fetches all lectures across all years and branches.
 */
export async function fetchAllLecturesFromSupabase(): Promise<LectureRecord[] | null> {
  return fetchLecturesFromSupabase();
}

/**
 * Inserts or updates a lecture record via authenticated server /api/lectures route.
 */
export async function insertLectureToSupabase(
  lec: { id: string; title: string; subject: string; semester: string; link?: string; date: string },
  year: YearOption | string,
  branch: BranchOption | string
): Promise<boolean> {
  try {
    const res = await fetch('/api/lectures', {
      method: 'POST',
      headers: getClientApiHeaders(true),
      body: JSON.stringify({ ...lec, year, branch }),
    });
    const data = await res.json();
    return Boolean(res.ok && data?.success);
  } catch {
    return false;
  }
}

/**
 * Deletes a lecture via authenticated server /api/lectures route.
 */
export async function deleteLectureFromSupabase(id: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/lectures?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: getClientApiHeaders(),
    });
    const data = await res.json();
    return Boolean(res.ok && data?.success);
  } catch {
    return false;
  }
}

/**
 * Updates a lecture title and link via authenticated server /api/lectures route.
 */
export async function updateLectureInSupabase(
  id: string,
  title: string,
  link?: string
): Promise<boolean> {
  try {
    const res = await fetch('/api/lectures', {
      method: 'PATCH',
      headers: getClientApiHeaders(true),
      body: JSON.stringify({ id, title, link }),
    });
    const data = await res.json();
    return Boolean(res.ok && data?.success);
  } catch {
    return false;
  }
}

export interface CoordinatorRecord {
  id: string;
  name: string;
  branch: string;
  year: string;
  password?: string;
  initials?: string;
  mobile_number?: string;
  status: 'Active' | 'Inactive';
}

/**
 * Fetches all coordinators via authenticated Admin API or server Supabase client.
 */
export async function fetchCoordinatorsFromSupabase(): Promise<CoordinatorRecord[]> {
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch('/api/coordinators', {
        cache: 'no-store',
        headers: getClientApiHeaders(),
      });
      if (!res.ok) return [];
      const json = await res.json();
      return Array.isArray(json?.coordinators) ? (json.coordinators as CoordinatorRecord[]) : [];
    } catch {
      return [];
    }
  }

  const client = getSupabaseClient();
  if (!client) return [];

  try {
    const { data, error } = await fetchAllRowsPaginated(() =>
      client
        .from('coordinators')
        .select('id, name, branch, year, initials, mobile_number, status')
        .order('name', { ascending: true })
        .order('id', { ascending: true })
    );

    if (error || !data) return [];
    return data as CoordinatorRecord[];
  } catch {
    return [];
  }
}

/**
 * Inserts or upserts a coordinator via authenticated Admin API (password hashed server-side).
 */
export async function insertCoordinatorToSupabase(coord: CoordinatorRecord): Promise<boolean> {
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch('/api/coordinators', {
        method: 'POST',
        headers: getClientApiHeaders(true),
        body: JSON.stringify(coord),
      });
      const json = await res.json();
      return Boolean(res.ok && json?.success);
    } catch {
      return false;
    }
  }

  const client = getSupabaseClient();
  if (!client) return false;

  try {
    const rawPass = typeof coord.password === 'string' && coord.password.trim() ? coord.password : '';
    const { hashPasswordAsync } = await import('./serverAuth');
    const hashedPassword = rawPass
      ? rawPass.startsWith('$scrypt$') || rawPass.startsWith('scrypt$')
        ? rawPass
        : await hashPasswordAsync(rawPass)
      : '';
    const { error } = await client.from('coordinators').upsert({
      id: coord.id,
      name: coord.name,
      branch: coord.branch,
      year: coord.year,
      password: hashedPassword,
      initials: coord.initials || '',
      mobile_number: coord.mobile_number || '',
      status: coord.status || 'Active',
    });
    return !error;
  } catch {
    return false;
  }
}

/**
 * Updates a coordinator via authenticated Admin API (password hashed server-side).
 */
export async function updateCoordinatorInSupabase(coord: CoordinatorRecord): Promise<boolean> {
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch('/api/coordinators', {
        method: 'PUT',
        headers: getClientApiHeaders(true),
        body: JSON.stringify(coord),
      });
      const json = await res.json();
      return Boolean(res.ok && json?.success);
    } catch {
      return false;
    }
  }

  const client = getSupabaseClient();
  if (!client) return false;

  try {
    const updateData: Record<string, any> = {
      name: coord.name,
      branch: coord.branch,
      year: coord.year,
      initials: coord.initials || '',
      status: coord.status || 'Active',
    };
    if (typeof coord.mobile_number === 'string' && coord.mobile_number.trim()) {
      updateData.mobile_number = coord.mobile_number.trim();
    }
    const shouldRevoke = Boolean(
      (coord.password && coord.password.trim()) ||
        updateData.status === 'Inactive' ||
        updateData.year ||
        updateData.branch
    );
    if (shouldRevoke) {
      updateData.active_session_id = null;
      updateData.session_expires_at = null;
    }
    if (coord.password && coord.password.trim()) {
      const cleanPass = coord.password;
      const { hashPasswordAsync } = await import('./serverAuth');
      updateData.password =
        cleanPass.startsWith('$scrypt$') || cleanPass.startsWith('scrypt$')
          ? cleanPass
          : await hashPasswordAsync(cleanPass);
    }
    const { error } = await client
      .from('coordinators')
      .update(updateData)
      .eq('id', coord.id);
    return !error;
  } catch {
    return false;
  }
}

/**
 * Deletes a coordinator via authenticated Admin API.
 */
export async function deleteCoordinatorFromSupabase(id: string): Promise<boolean> {
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch(`/api/coordinators?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getClientApiHeaders(),
      });
      const json = await res.json();
      return Boolean(res.ok && json?.success);
    } catch {
      return false;
    }
  }

  const client = getSupabaseClient();
  if (!client) return false;

  try {
    const { error } = await client.from('coordinators').delete().eq('id', id);
    return !error;
  } catch {
    return false;
  }
}

export interface AdminCredentials {
  id: string;
  password: string;
}
