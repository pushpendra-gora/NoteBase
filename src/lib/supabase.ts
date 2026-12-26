import { createClient, SupabaseClient } from '@supabase/supabase-js';

let warnedMissingServiceRole = false;

export function getSupabaseCredentials() {
  const envUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();

  if (typeof window === 'undefined') {
    const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (serviceRoleKey) {
      return { url: envUrl, key: serviceRoleKey };
    }
    if (process.env.NODE_ENV === 'production') {
      if (!warnedMissingServiceRole) {
        warnedMissingServiceRole = true;
        console.error(
          'Security Error: SUPABASE_SERVICE_ROLE_KEY is required on the server in production.'
        );
      }
      return { url: envUrl, key: '' };
    }
    if (!warnedMissingServiceRole) {
      warnedMissingServiceRole = true;
      console.warn(
        '[NoteBase DB] Using anon key in development. Set SUPABASE_SERVICE_ROLE_KEY for production.'
      );
    }
    const devKey = (
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_KEY ||
      process.env.SUPABASE_KEY ||
      ''
    ).trim();
    return { url: envUrl, key: devKey };
  }

  // Client-side browser environment strictly uses public read-only anon key (never localStorage overrides)
  const publicKey = (
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_KEY ||
    ''
  ).trim();
  return { url: envUrl, key: publicKey };
}

function isAllowedSupabaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname.endsWith('.supabase.co') || parsed.hostname.endsWith('.supabase.in'))
    );
  } catch {
    return false;
  }
}

export function isSupabaseConfigured(): boolean {
  const { url, key } = getSupabaseCredentials();
  return Boolean(
    url &&
    key &&
    isAllowedSupabaseUrl(url) &&
    key.length > 20
  );
}

let cachedClient: SupabaseClient | null = null;
let lastUsedUrl = '';
let lastUsedKey = '';

export function getSupabaseClient(): SupabaseClient | null {
  const { url, key } = getSupabaseCredentials();
  if (!url || !key || !isAllowedSupabaseUrl(url)) {
    return null;
  }

  if (cachedClient && lastUsedUrl === url && lastUsedKey === key) {
    return cachedClient;
  }

  try {
    const client = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      }
    });
    cachedClient = client;
    lastUsedUrl = url;
    lastUsedKey = key;
    return client;
  } catch (err) {
    console.error('Error creating Supabase client:', err);
    return null;
  }
}

export const supabase = getSupabaseClient();

export const SUPABASE_PAGE_SIZE = 1000;

export interface SupabaseQueryError {
  message?: string;
  code?: string;
  details?: string;
  hint?: string;
}

export interface SupabaseRangeQueryBuilder<T> {
  range: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: SupabaseQueryError | null }>;
}

/**
 * Fetches an inclusive row range `[start, end]` from a Supabase query builder factory
 * in chunks of at most 1,000 rows so PostgREST's 1,000-row cap never truncates large offsets.
 */
export async function fetchRangeChunked<T = Record<string, unknown>>(
  buildQuery: () => SupabaseRangeQueryBuilder<T>,
  start: number,
  end: number,
  pageSize = SUPABASE_PAGE_SIZE,
  maxRows = 20000
): Promise<{ data: T[]; error: SupabaseQueryError | null }> {
  if (end < start) return { data: [], error: null };
  const results: T[] = [];
  let cursor = Math.max(0, start);
  const effectiveEnd = Math.min(end, cursor + Math.max(1, maxRows) - 1);

  while (cursor <= effectiveEnd && results.length < maxRows) {
    const chunkEnd = Math.min(effectiveEnd, cursor + pageSize - 1);
    const { data, error } = await buildQuery().range(cursor, chunkEnd);
    if (error) return { data: results, error };
    if (!Array.isArray(data) || data.length === 0) break;
    results.push(...data);
    if (data.length < chunkEnd - cursor + 1) break;
    cursor = chunkEnd + 1;
  }

  return { data: results.slice(0, maxRows), error: null };
}

/**
 * Fetches all rows matching a Supabase query builder factory in 1,000-row pages
 * so tables with >1,000 records are never silently truncated.
 */
export async function fetchAllRowsPaginated<T = Record<string, unknown>>(
  buildQuery: () => SupabaseRangeQueryBuilder<T>,
  pageSize = SUPABASE_PAGE_SIZE,
  maxRows = 20000
): Promise<{ data: T[]; error: SupabaseQueryError | null }> {
  const results: T[] = [];
  let offset = 0;

  while (offset < maxRows) {
    const end = Math.min(maxRows - 1, offset + pageSize - 1);
    const { data, error } = await buildQuery().range(offset, end);
    if (error) return { data: results, error };
    if (!Array.isArray(data) || data.length === 0) break;
    results.push(...data);
    if (data.length < end - offset + 1) break;
    offset = end + 1;
  }

  return { data: results, error: null };
}

/**
 * Escapes SQL LIKE/ILIKE wildcards (`\`, `%`, `_`) so user or Drive ID inputs
 * are matched literally rather than acting as pattern wildcards.
 */
export function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Updates rows matching a potentially large list of IDs in fixed-size chunks
 * to avoid PostgREST URL length limits (414 URI Too Long) on `.in('id', ids)`.
 */
export async function updateRowsByIdsChunked(
  client: SupabaseClient,
  table: string,
  ids: string[],
  payload: Record<string, unknown>,
  chunkSize = 150
): Promise<{ updatedCount: number; error: SupabaseQueryError | null }> {
  if (!Array.isArray(ids) || ids.length === 0) {
    return { updatedCount: 0, error: null };
  }

  const safeChunkSize = Math.max(1, Math.min(500, Math.floor(chunkSize)));
  let updatedCount = 0;

  for (let i = 0; i < ids.length; i += safeChunkSize) {
    const chunk = ids.slice(i, i + safeChunkSize);
    const { data, error } = await client
      .from(table)
      .update(payload)
      .in('id', chunk)
      .select('id');

    if (error) {
      return { updatedCount, error };
    }
    updatedCount += Array.isArray(data) ? data.length : chunk.length;
  }

  return { updatedCount, error: null };
}
