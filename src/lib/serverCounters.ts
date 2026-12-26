import { SupabaseClient } from '@supabase/supabase-js';

export interface MaterialCountsSnapshot {
  notes: number;
  pyqs: number;
  labManuals?: number;
  lectures: number;
  totalFiles: number;
  coordinators: number;
  openIssues: number;
  openStudentIssues?: number;
  years: {
    '1st Year': number;
    '2nd Year': number;
    '3rd Year': number;
    '4th Year': number;
  };
  updatedAt: string;
}

const YEAR_KEYS = ['1st Year', '2nd Year', '3rd Year', '4th Year'] as const;

// In-process async mutex to serialize concurrent read-modify-write counter updates
let counterMutexChain: Promise<void> = Promise.resolve();

function resolveAdminRowId(adminId?: string): string {
  return (adminId || process.env.ADMIN_DEFAULT_ID || 'admin').trim() || 'admin';
}

async function resolveTargetAdminRow(
  client: SupabaseClient,
  adminId?: string
): Promise<{ id: string; material_counts: unknown; error: unknown }> {
  const preferredId = resolveAdminRowId(adminId);
  const { data, error } = await client
    .from('admin_credentials')
    .select('id, material_counts')
    .eq('id', preferredId)
    .limit(1)
    .maybeSingle();

  if (error || data) {
    return { id: data?.id || preferredId, material_counts: data?.material_counts, error };
  }

  // Fallback if admin ID in DB was customized
  const fallback = await client
    .from('admin_credentials')
    .select('id, material_counts')
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle();

  return {
    id: fallback.data?.id || preferredId,
    material_counts: fallback.data?.material_counts,
    error: fallback.error,
  };
}

export function normalizeYearBucket(year?: string | null): keyof MaterialCountsSnapshot['years'] | null {
  if (!year) return null;
  const y = year.toLowerCase();
  if (y.includes('1st')) return '1st Year';
  if (y.includes('2nd')) return '2nd Year';
  if (y.includes('3rd')) return '3rd Year';
  if (y.includes('4th')) return '4th Year';
  return null;
}

function isValidSnapshot(raw: unknown): raw is MaterialCountsSnapshot {
  const candidate = raw as Partial<MaterialCountsSnapshot> | null;
  return Boolean(
    candidate &&
      typeof candidate === 'object' &&
      typeof candidate.notes === 'number' &&
      typeof candidate.pyqs === 'number' &&
      typeof candidate.labManuals === 'number' &&
      typeof candidate.lectures === 'number' &&
      typeof candidate.totalFiles === 'number' &&
      typeof candidate.coordinators === 'number' &&
      typeof candidate.openIssues === 'number' &&
      typeof candidate.openStudentIssues === 'number' &&
      typeof candidate.updatedAt === 'string' &&
      candidate.years &&
      typeof candidate.years === 'object'
  );
}

/**
 * Computes live counts using count-only (`head: true`) queries and saves them
 * inside `admin_credentials.material_counts` so subsequent Dashboard loads read just 1 column.
 */
export async function recomputeAndSaveMaterialCounts(
  client: SupabaseClient,
  adminId?: string
): Promise<{ snapshot: MaterialCountsSnapshot; columnMissing: boolean; savedToColumn: boolean; error?: string }> {
  const targetRow = await resolveTargetAdminRow(client, adminId);
  const targetAdminId = targetRow.id;

  const [notesTotal, pyqsTotal, labManualsTotal, lecsTotal, coordsTotal, openIssuesTotal, openStudentIssuesTotal, ...yearResults] =
    await Promise.all([
      client.from('notes').select('id', { count: 'exact', head: true }),
      client.from('pyqs').select('id', { count: 'exact', head: true }),
      client.from('lab_manuals').select('id', { count: 'exact', head: true }),
      client.from('lectures').select('id', { count: 'exact', head: true }),
      client.from('coordinators').select('id', { count: 'exact', head: true }),
      client.from('coordinator_issues').select('id', { count: 'exact', head: true }).eq('status', 'Open'),
      client.from('student_issues').select('id', { count: 'exact', head: true }).eq('status', 'Open'),
      ...YEAR_KEYS.flatMap((yr) => [
        client.from('notes').select('id', { count: 'exact', head: true }).eq('year', yr),
        client.from('pyqs').select('id', { count: 'exact', head: true }).eq('year', yr),
        client.from('lab_manuals').select('id', { count: 'exact', head: true }).eq('year', yr),
        client.from('lectures').select('id', { count: 'exact', head: true }).eq('year', yr),
      ]),
    ]);

  const isMissingOptionalTable = (err: { code?: string; message?: string } | null | undefined) => {
    if (!err) return false;
    const msg = (err.message || '').toLowerCase();
    return (
      err.code === '42P01' ||
      err.code === 'PGRST205' ||
      msg.includes('does not exist') ||
      msg.includes('schema cache')
    );
  };

  const yearError = yearResults.find((r, i) => {
    const isLabYearSlot = i % 4 === 2;
    return r.error && !(isLabYearSlot && isMissingOptionalTable(r.error));
  })?.error;
  const labManualsError = isMissingOptionalTable(labManualsTotal.error) ? null : labManualsTotal.error;
  const issuesError = isMissingOptionalTable(openIssuesTotal.error) ? null : openIssuesTotal.error;
  const studentIssuesError = isMissingOptionalTable(openStudentIssuesTotal.error)
    ? null
    : openStudentIssuesTotal.error;
  const coreError =
    notesTotal.error ||
    pyqsTotal.error ||
    labManualsError ||
    lecsTotal.error ||
    coordsTotal.error ||
    issuesError ||
    studentIssuesError ||
    yearError;

  const notes = notesTotal.count ?? 0;
  const pyqs = pyqsTotal.count ?? 0;
  const labManuals = labManualsTotal.error ? 0 : (labManualsTotal.count ?? 0);
  const lectures = lecsTotal.count ?? 0;

  const years: MaterialCountsSnapshot['years'] = {
    '1st Year': 0,
    '2nd Year': 0,
    '3rd Year': 0,
    '4th Year': 0,
  };

  YEAR_KEYS.forEach((yr, idx) => {
    const n = yearResults[idx * 4]?.count ?? 0;
    const p = yearResults[idx * 4 + 1]?.count ?? 0;
    const lm = yearResults[idx * 4 + 2]?.error ? 0 : (yearResults[idx * 4 + 2]?.count ?? 0);
    const l = yearResults[idx * 4 + 3]?.count ?? 0;
    years[yr] = n + p + lm + l;
  });

  const snapshot: MaterialCountsSnapshot = {
    notes,
    pyqs,
    labManuals,
    lectures,
    totalFiles: notes + pyqs + labManuals + lectures,
    coordinators: coordsTotal.count ?? 0,
    openIssues: openIssuesTotal.error ? 0 : (openIssuesTotal.count ?? 0),
    openStudentIssues: openStudentIssuesTotal.error ? 0 : (openStudentIssuesTotal.count ?? 0),
    years,
    updatedAt: new Date().toISOString(),
  };

  if (coreError) {
    return {
      snapshot,
      columnMissing: false,
      savedToColumn: false,
      error: coreError.message,
    };
  }

  let columnMissing = false;
  let savedToColumn = false;
  let saveErrorMsg: string | undefined;
  try {
    const { data: updateRows, error: saveErr } = await client
      .from('admin_credentials')
      .update({ material_counts: snapshot })
      .eq('id', targetAdminId)
      .select('id');
    if (saveErr) {
      const msg = String(saveErr.message || '').toLowerCase();
      if (msg.includes('material_counts') || saveErr.code === '42703' || saveErr.code === 'PGRST204') {
        columnMissing = true;
      } else {
        saveErrorMsg = saveErr.message;
        console.error('[serverCounters] Failed to persist material_counts:', saveErr.message);
      }
    } else if (Array.isArray(updateRows) && updateRows.length > 0) {
      savedToColumn = true;
    }
  } catch (err) {
    columnMissing = true;
    console.warn('[serverCounters] material_counts column unavailable:', err);
  }

  return {
    snapshot,
    columnMissing,
    savedToColumn,
    ...(saveErrorMsg ? { error: saveErrorMsg } : {}),
  };
}

/**
 * Reads ONLY the single `material_counts` column from `admin_credentials` (1 row, 0 table scans).
 * Automatically initializes or recomputes only when missing or explicitly requested.
 */
export async function readMaterialCounts(
  client: SupabaseClient,
  forceRecompute = false,
  adminId?: string
): Promise<{
  snapshot: MaterialCountsSnapshot;
  fromCounterColumn: boolean;
  columnMissing: boolean;
  error?: string;
}> {
  if (!forceRecompute) {
    try {
      const targetRow = await resolveTargetAdminRow(client, adminId);
      if (!targetRow.error && isValidSnapshot(targetRow.material_counts)) {
        return {
          snapshot: targetRow.material_counts,
          fromCounterColumn: true,
          columnMissing: false,
        };
      }
    } catch {
      // Fall through to one-time initialization
    }
  }

  const computed = await recomputeAndSaveMaterialCounts(client, adminId);
  return {
    snapshot: computed.snapshot,
    fromCounterColumn: !computed.columnMissing && computed.savedToColumn,
    columnMissing: computed.columnMissing,
    error: computed.error,
  };
}

/**
 * Incrementally updates `admin_credentials.material_counts` on upload, delete, coordinator, or issue change
 * inside an async mutex so parallel operations in the same runtime never clobber one another.
 */
export async function adjustMaterialCounts(
  client: SupabaseClient | null,
  delta: {
    notes?: number;
    pyqs?: number;
    labManuals?: number;
    lectures?: number;
    coordinators?: number;
    openIssues?: number;
    openStudentIssues?: number;
    year?: string | null;
    yearDelta?: number;
    prevYear?: string | null;
    prevYearDelta?: number;
    yearAdjustments?: Array<{ year?: string | null; delta: number }>;
  },
  adminId?: string
): Promise<void> {
  if (!client) return;

  const run = async () => {
    try {
      const MAX_RETRIES = 3;
      for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        const targetRow = await resolveTargetAdminRow(client, adminId);
        const targetAdminId = targetRow.id;

        if (targetRow.error) {
          return;
        }

        if (!isValidSnapshot(targetRow.material_counts)) {
          await recomputeAndSaveMaterialCounts(client, targetAdminId);
          return;
        }

        const curr = targetRow.material_counts;
        const notes = Math.max(0, (curr.notes || 0) + (delta.notes || 0));
        const pyqs = Math.max(0, (curr.pyqs || 0) + (delta.pyqs || 0));
        const labManuals = Math.max(0, (curr.labManuals || 0) + (delta.labManuals || 0));
        const lectures = Math.max(0, (curr.lectures || 0) + (delta.lectures || 0));
        const coordinators = Math.max(0, (curr.coordinators || 0) + (delta.coordinators || 0));
        const openIssues = Math.max(0, (curr.openIssues || 0) + (delta.openIssues || 0));
        const openStudentIssues = Math.max(0, (curr.openStudentIssues || 0) + (delta.openStudentIssues || 0));

        const years: MaterialCountsSnapshot['years'] = {
          '1st Year': curr.years?.['1st Year'] || 0,
          '2nd Year': curr.years?.['2nd Year'] || 0,
          '3rd Year': curr.years?.['3rd Year'] || 0,
          '4th Year': curr.years?.['4th Year'] || 0,
        };

        const bucket = normalizeYearBucket(delta.year);
        if (bucket && delta.yearDelta) {
          years[bucket] = Math.max(0, years[bucket] + delta.yearDelta);
        }

        const prevBucket = normalizeYearBucket(delta.prevYear);
        if (prevBucket && delta.prevYearDelta) {
          years[prevBucket] = Math.max(0, years[prevBucket] + delta.prevYearDelta);
        }

        if (Array.isArray(delta.yearAdjustments)) {
          for (const adj of delta.yearAdjustments) {
            const b = normalizeYearBucket(adj.year);
            if (b && adj.delta) {
              years[b] = Math.max(0, years[b] + adj.delta);
            }
          }
        }

        const updated: MaterialCountsSnapshot = {
          notes,
          pyqs,
          labManuals,
          lectures,
          totalFiles: notes + pyqs + labManuals + lectures,
          coordinators,
          openIssues,
          openStudentIssues,
          years,
          updatedAt: new Date().toISOString(),
        };

        // Optimistic compare-and-swap via updatedAt so concurrent serverless writes never drop deltas
        let updateQuery = client
          .from('admin_credentials')
          .update({ material_counts: updated })
          .eq('id', targetAdminId);
        if (curr.updatedAt) {
          updateQuery = updateQuery.eq('material_counts->>updatedAt', curr.updatedAt);
        }
        const { data: casRows, error: casErr } = await updateQuery.select('id');
        if (casErr) {
          const msg = String(casErr.message || '').toLowerCase();
          if (msg.includes('material_counts') || casErr.code === '42703' || casErr.code === 'PGRST204') {
            return;
          }
          break;
        }
        if (Array.isArray(casRows) && casRows.length > 0) {
          return;
        }
      }

      // If concurrent contention exhausted retries, recompute exact totals from DB
      await recomputeAndSaveMaterialCounts(client, adminId);
    } catch {
      // Non-fatal counter update
    }
  };

  counterMutexChain = counterMutexChain.then(run, run);
  await counterMutexChain;
}
