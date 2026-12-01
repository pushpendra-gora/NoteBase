import { createClient, SupabaseClient } from '@supabase/supabase-js';

export function getSupabaseCredentials(customUrl?: string, customKey?: string) {
  const envUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const serviceRoleKey = typeof window === 'undefined' ? (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim() : '';

  // 1. Explicitly provided credentials (e.g. from request headers or direct invocation)
  if (customUrl && customKey) {
    const cleanUrl = customUrl.trim();
    const cleanKey = customKey.trim();
    // On the server, never let a browser-forwarded anon key downgrade the configured project's service_role key
    if (serviceRoleKey && envUrl && cleanUrl.replace(/\/+$/, '') === envUrl.replace(/\/+$/, '')) {
      return { url: envUrl, key: serviceRoleKey };
    }
    return { url: cleanUrl, key: cleanKey };
  }

  // 2. Client-side browser storage (allows Admin to set/override credentials in dashboard UI)
  if (typeof window !== 'undefined') {
    try {
      const savedUrl = localStorage.getItem('notehub_supabase_url');
      const savedKey = localStorage.getItem('notehub_supabase_anon_key');
      if (savedUrl && savedKey && savedUrl.trim() && savedKey.trim()) {
        return { url: savedUrl.trim(), key: savedKey.trim() };
      }
    } catch {
      // LocalStorage access may fail in restricted iframe environments
    }
  }

  // 3. Server / Client Environment Variables
  const envKey = serviceRoleKey
    ? serviceRoleKey
    : (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 
       process.env.SUPABASE_ANON_KEY || 
       process.env.NEXT_PUBLIC_SUPABASE_KEY || 
       process.env.SUPABASE_KEY || 
       '');

  return { url: envUrl, key: envKey.trim() };
}

export function saveSupabaseCredentials(url: string, key: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem('notehub_supabase_url', url.trim());
    localStorage.setItem('notehub_supabase_anon_key', key.trim());
    // Invalidate client cache
    cachedClient = null;
    lastUsedUrl = '';
    lastUsedKey = '';
  } catch (err) {
    console.error('Failed to save Supabase credentials to localStorage:', err);
  }
}

export function clearSupabaseCredentials() {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem('notehub_supabase_url');
    localStorage.removeItem('notehub_supabase_anon_key');
    cachedClient = null;
    lastUsedUrl = '';
    lastUsedKey = '';
  } catch (err) {
    console.error('Failed to clear Supabase credentials from localStorage:', err);
  }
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

export function isSupabaseConfigured(customUrl?: string, customKey?: string): boolean {
  const { url, key } = getSupabaseCredentials(customUrl, customKey);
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

export function getSupabaseClient(customUrl?: string, customKey?: string): SupabaseClient | null {
  const { url, key } = getSupabaseCredentials(customUrl, customKey);
  if (!url || !key || !isAllowedSupabaseUrl(url)) {
    return null;
  }

  const isCustomOverride = Boolean(customUrl && customKey);
  if (!isCustomOverride && cachedClient && lastUsedUrl === url && lastUsedKey === key) {
    return cachedClient;
  }

  try {
    const client = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      }
    });
    if (!isCustomOverride) {
      cachedClient = client;
      lastUsedUrl = url;
      lastUsedKey = key;
    }
    return client;
  } catch (err) {
    console.error('Error creating Supabase client:', err);
    return null;
  }
}

export const supabase = getSupabaseClient();

export const SUPABASE_PAGE_SIZE = 1000;

/**
 * Fetches an inclusive row range `[start, end]` from a Supabase query builder factory
 * in chunks of at most 1,000 rows so PostgREST's 1,000-row cap never truncates large offsets.
 */
export async function fetchRangeChunked<T = any>(
  buildQuery: () => any,
  start: number,
  end: number,
  pageSize = SUPABASE_PAGE_SIZE
): Promise<{ data: T[]; error: any }> {
  if (end < start) return { data: [], error: null };
  const results: T[] = [];
  let cursor = Math.max(0, start);

  while (cursor <= end) {
    const chunkEnd = Math.min(end, cursor + pageSize - 1);
    const { data, error } = await buildQuery().range(cursor, chunkEnd);
    if (error) return { data: results, error };
    if (!Array.isArray(data) || data.length === 0) break;
    results.push(...data);
    if (data.length < chunkEnd - cursor + 1) break;
    cursor = chunkEnd + 1;
  }

  return { data: results, error: null };
}

/**
 * Fetches all rows matching a Supabase query builder factory in 1,000-row pages
 * so tables with >1,000 records are never silently truncated.
 */
export async function fetchAllRowsPaginated<T = any>(
  buildQuery: () => any,
  pageSize = SUPABASE_PAGE_SIZE,
  maxRows = 20000
): Promise<{ data: T[]; error: any }> {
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
