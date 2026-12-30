import { SupabaseClient } from '@supabase/supabase-js';
import { isValidGoogleScriptUrl } from './serverAuth';

export interface ServerDriveEntry {
  id: string;
  name: string;
  webhookUrl: string;
  folderId?: string;
  source: 'env' | 'database';
}

export interface PublicDriveSummary {
  id: string;
  name: string;
  source: 'env' | 'database';
  hasCustomFolder: boolean;
  isActive: boolean;
}

export interface PublicDriveStorageQuota {
  id: string;
  name: string;
  source: 'env' | 'database';
  isActive: boolean;
  limitBytes: number | null;
  usedBytes: number | null;
  usageInDriveBytes: number | null;
  usageInDriveTrashBytes: number | null;
  freeBytes: number | null;
  usedPercent: number | null;
  unlimited: boolean;
  error?: string;
}

export interface MultiDriveState {
  drives: ServerDriveEntry[];
  activeDrive: ServerDriveEntry | null;
  activeDriveId: string | null;
  nextEnvSlotNumber: number;
  schemaNeedsMigration: boolean;
  resolvedAdminRowId: string | null;
  rowUpdatedAt?: string | null;
}

export function extractGoogleDriveFileId(rawUrl?: string | null): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();

  const gdriveMatch = trimmed.match(/^gdrive:\/\/([a-zA-Z0-9_-]{10,})/);
  if (gdriveMatch?.[1]) return gdriveMatch[1];

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isDriveHost =
      host === 'drive.google.com' ||
      host === 'drive.usercontent.google.com' ||
      host === 'docs.google.com' ||
      host === 'lh3.googleusercontent.com';
    if (!isDriveHost) return null;

    const fileDMatch = parsed.pathname.match(/(?:\/file)?\/d\/([a-zA-Z0-9_-]{10,})/);
    if (fileDMatch?.[1]) return fileDMatch[1];

    for (const [key, val] of parsed.searchParams.entries()) {
      if (key.toLowerCase() === 'id' && /^[a-zA-Z0-9_-]{10,}$/.test(val)) {
        return val;
      }
    }
  } catch {
    return null;
  }

  return null;
}

export function normalizeValidWebhook(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !isValidGoogleScriptUrl(trimmed) || trimmed.includes('/edit') || trimmed.endsWith('/dev')) {
    return null;
  }
  return trimmed;
}

/**
 * Extracts a clean Google Drive Folder ID whether the admin passed a raw ID
 * or pasted a full `https://drive.google.com/drive/folders/...` link.
 */
export function normalizeDriveFolderId(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      if (host === 'drive.google.com' || host === 'docs.google.com') {
        const folderMatch = parsed.pathname.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
        if (folderMatch?.[1]) return folderMatch[1];
        const idParam = parsed.searchParams.get('id');
        if (idParam && /^[a-zA-Z0-9_-]{10,}$/.test(idParam)) return idParam;
      }
      return undefined;
    }
  } catch {
    return undefined;
  }

  const inlineMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (inlineMatch?.[1]) return inlineMatch[1];

  return /^[a-zA-Z0-9_-]{10,120}$/.test(trimmed) ? trimmed : undefined;
}

/**
 * Discovers all Google Drives configured via Vercel/server environment variables.
 * Supports primary unnumbered vars (`GOOGLE_DRIVE_WEBHOOK_URL`) and unlimited numbered slots (`GOOGLE_DRIVE_2_WEBHOOK_URL`, `GOOGLE_DRIVE_3_WEBHOOK_URL`, ...).
 */
export function getConfiguredEnvDrives(): { drives: ServerDriveEntry[]; maxSlotNumber: number } {
  const drives: ServerDriveEntry[] = [];
  let maxSlotNumber = 1;

  // Slot 1 (Primary): unnumbered or _1_ server-only env vars
  const primaryWebhook = normalizeValidWebhook(
    process.env.GOOGLE_DRIVE_WEBHOOK_URL ||
      process.env.GDRIVE_WEBHOOK_URL ||
      process.env.GOOGLE_DRIVE_1_WEBHOOK_URL
  );
  if (primaryWebhook) {
    const primaryFolder = normalizeDriveFolderId(
      process.env.GOOGLE_DRIVE_FOLDER_ID || process.env.GOOGLE_DRIVE_1_FOLDER_ID
    );
    drives.push({
      id: 'drive_1',
      name: (process.env.GOOGLE_DRIVE_1_NAME || '').trim() || 'Drive 1 (Primary)',
      webhookUrl: primaryWebhook,
      folderId: primaryFolder,
      source: 'env',
    });
  }

  // Additional numbered drives: GOOGLE_DRIVE_2_WEBHOOK_URL, GOOGLE_DRIVE_3_WEBHOOK_URL, ...
  const numberedSlots: number[] = [];
  for (const key of Object.keys(process.env)) {
    const match = key.match(/^GOOGLE_DRIVE_(\d+)_WEBHOOK_URL$/);
    if (match?.[1]) {
      const slot = parseInt(match[1], 10);
      if (Number.isFinite(slot) && slot >= 2) {
        numberedSlots.push(slot);
      }
    }
  }
  numberedSlots.sort((a, b) => a - b);

  for (const slot of numberedSlots) {
    if (slot > maxSlotNumber) maxSlotNumber = slot;
    const url = normalizeValidWebhook(process.env[`GOOGLE_DRIVE_${slot}_WEBHOOK_URL`]);
    if (!url) continue;
    const folderId = normalizeDriveFolderId(process.env[`GOOGLE_DRIVE_${slot}_FOLDER_ID`]);
    const customName = (process.env[`GOOGLE_DRIVE_${slot}_NAME`] || '').trim() || `Drive ${slot}`;
    drives.push({
      id: `drive_${slot}`,
      name: customName,
      webhookUrl: url,
      folderId,
      source: 'env',
    });
  }

  return { drives, maxSlotNumber };
}

async function queryAdminDriveRow(
  client: SupabaseClient,
  columns: string,
  preferredId: string
): Promise<{ data: Record<string, unknown> | null; error: { message?: string; code?: string } | null }> {
  const { data, error } = await client
    .from('admin_credentials')
    .select(columns)
    .eq('id', preferredId)
    .limit(1)
    .maybeSingle();

  if (error || data) {
    return { data: (data as unknown as Record<string, unknown> | null) ?? null, error };
  }

  // Fallback when admin_credentials row uses a custom ID
  const fallback = await client.from('admin_credentials').select(columns).order('id', { ascending: true }).limit(1).maybeSingle();
  return {
    data: (fallback.data as unknown as Record<string, unknown> | null) ?? null,
    error: fallback.error,
  };
}

/**
 * Loads full multi-drive state strictly on the server (Vercel Env Drives + Database Drives + Active Drive ID).
 */
export async function loadMultiDriveState(
  client?: SupabaseClient | null,
  adminId?: string
): Promise<MultiDriveState> {
  const targetAdminId = (adminId || process.env.ADMIN_DEFAULT_ID || 'admin').trim();
  const { drives: envDrives, maxSlotNumber } = getConfiguredEnvDrives();
  const drives: ServerDriveEntry[] = [...envDrives];
  let activeDriveId: string | null = null;
  let schemaNeedsMigration = false;
  let resolvedAdminRowId: string | null = null;
  let rowUpdatedAt: string | null = null;

  if (client) {
    try {
      const { data, error } = await queryAdminDriveRow(
        client,
        'id, active_drive_id, gdrive_drives, gdrive_webhook, gdrive_folder_id, updated_at',
        targetAdminId
      );

      if (error) {
        const msg = String(error.message || '').toLowerCase();
        if (msg.includes('active_drive_id') || msg.includes('gdrive_drives') || error.code === '42703') {
          schemaNeedsMigration = true;
        }
        // Fallback read of legacy columns only
        const legacy = await queryAdminDriveRow(
          client,
          'id, gdrive_webhook, gdrive_folder_id, updated_at',
          targetAdminId
        );
        if (legacy.data?.id) {
          resolvedAdminRowId = String(legacy.data.id);
        }
        if (typeof legacy.data?.updated_at === 'string') {
          rowUpdatedAt = legacy.data.updated_at;
        }
        const legacyUrl = normalizeValidWebhook(
          typeof legacy.data?.gdrive_webhook === 'string' ? legacy.data.gdrive_webhook : null
        );
        if (legacyUrl && !drives.some((d) => d.id === 'drive_1' || d.webhookUrl === legacyUrl)) {
          drives.unshift({
            id: 'drive_1',
            name: 'Drive 1 (Primary)',
            webhookUrl: legacyUrl,
            folderId:
              typeof legacy.data?.gdrive_folder_id === 'string' && legacy.data.gdrive_folder_id
                ? legacy.data.gdrive_folder_id
                : undefined,
            source: 'database',
          });
        }
      } else if (data) {
        if (data.id) {
          resolvedAdminRowId = String(data.id);
        }
        if (typeof data.updated_at === 'string') {
          rowUpdatedAt = data.updated_at;
        }
        if (typeof data.active_drive_id === 'string' && data.active_drive_id.trim()) {
          activeDriveId = data.active_drive_id.trim();
        }
        const legacyUrl = normalizeValidWebhook(
          typeof data.gdrive_webhook === 'string' ? data.gdrive_webhook : null
        );
        if (legacyUrl && !drives.some((d) => d.id === 'drive_1' || d.webhookUrl === legacyUrl)) {
          drives.unshift({
            id: 'drive_1',
            name: 'Drive 1 (Primary)',
            webhookUrl: legacyUrl,
            folderId:
              typeof data.gdrive_folder_id === 'string' && data.gdrive_folder_id
                ? data.gdrive_folder_id
                : undefined,
            source: 'database',
          });
        }

        if (Array.isArray(data.gdrive_drives)) {
          for (const item of data.gdrive_drives) {
            if (!item || typeof item !== 'object') continue;
            const validUrl = normalizeValidWebhook(item.webhookUrl);
            if (!validUrl) continue;
            const id = String(item.id || '').trim();
            if (!id || drives.some((d) => d.id === id)) continue;
            drives.push({
              id,
              name: String(item.name || '').trim() || 'Additional Drive',
              webhookUrl: validUrl,
              folderId: normalizeDriveFolderId(item.folderId ? String(item.folderId) : undefined),
              source: 'database',
            });
          }
        }
      }
    } catch {
      // Optional lookup error ignored safely
    }
  }

  const activeDrive =
    (activeDriveId ? drives.find((d) => d.id === activeDriveId) : null) ||
    drives[0] ||
    null;

  return {
    drives,
    activeDrive,
    activeDriveId: activeDrive?.id || null,
    nextEnvSlotNumber: Math.max(maxSlotNumber + 1, drives.length + 1),
    schemaNeedsMigration,
    resolvedAdminRowId,
    rowUpdatedAt,
  };
}

export async function resolveGoogleDriveWebhookCandidates(
  client?: SupabaseClient | null,
  fallbackScriptUrl?: string | null
): Promise<string[]> {
  const candidates: string[] = [];
  const add = (url?: string | null) => {
    const valid = normalizeValidWebhook(url);
    if (valid && !candidates.includes(valid)) {
      candidates.push(valid);
    }
  };

  add(fallbackScriptUrl);

  const state = await loadMultiDriveState(client);
  if (state.activeDrive) {
    add(state.activeDrive.webhookUrl);
  }
  for (const d of state.drives) {
    add(d.webhookUrl);
  }

  return candidates;
}

export async function deleteFileFromGoogleDriveServer(
  fileUrlOrPath?: string | null,
  client?: SupabaseClient | null,
  customWebhookUrl?: string | null,
  strictWebhookOnly = false
): Promise<{
  attempted: boolean;
  deleted: boolean;
  needsScriptUpdate?: boolean;
  error?: string;
}> {
  const fileId = extractGoogleDriveFileId(fileUrlOrPath);
  if (!fileId) {
    return { attempted: false, deleted: false };
  }

  let webhookUrls: string[];
  if (strictWebhookOnly) {
    const validCustom = normalizeValidWebhook(customWebhookUrl);
    webhookUrls = validCustom ? [validCustom] : [];
  } else {
    webhookUrls = await resolveGoogleDriveWebhookCandidates(client, customWebhookUrl);
  }
  if (webhookUrls.length === 0) {
    return {
      attempted: false,
      deleted: false,
      error: 'Google Drive Web App URL is not configured.',
    };
  }

  let lastError = 'Google Drive delete did not succeed.';
  let lastNeedsUpdate = false;

  for (const webhookUrl of webhookUrls) {
    try {
      const scriptSecret = (process.env.GOOGLE_DRIVE_SCRIPT_SECRET || '').trim();
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'delete',
          fileId,
          ...(scriptSecret ? { secret: scriptSecret } : {}),
        }),
        redirect: 'follow',
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      let parsed: { success?: boolean; deleted?: boolean; deletedFileId?: string; error?: unknown } | null = null;
      try {
        parsed = JSON.parse(text) as { success?: boolean; deleted?: boolean; deletedFileId?: string; error?: unknown };
      } catch {}

      if (parsed?.success && (parsed.deleted || parsed.deletedFileId)) {
        return { attempted: true, deleted: true };
      }

      const rawErr = parsed?.error ? String(parsed.error) : text.slice(0, 150);
      const lowerErr = rawErr.toLowerCase();
      lastNeedsUpdate =
        lowerErr.includes('base64') ||
        lowerErr.includes('missing data') ||
        lowerErr.includes('cannot read properties') ||
        text.includes('<!DOCTYPE') ||
        text.includes('<html') ||
        !parsed;
      lastError = 'Google Drive delete failed or file was not found in registered Drives.';
    } catch {
      lastError = 'Network timeout or error calling Google Drive Web App.';
    }
  }

  return {
    attempted: true,
    deleted: false,
    needsScriptUpdate: lastNeedsUpdate,
    error: lastError,
  };
}

function parseNonNegativeInt(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? Math.floor(val) : null;
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val.trim());
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  }
  return null;
}

async function callDriveAppsScriptJson(
  webhookUrl: string,
  payload: Record<string, unknown>,
  timeoutMs = 9_000
): Promise<Record<string, unknown> | null> {
  const safeWebhook = normalizeValidWebhook(webhookUrl);
  if (!safeWebhook) return null;

  const scriptSecret = (process.env.GOOGLE_DRIVE_SCRIPT_SECRET || '').trim();
  try {
    const res = await fetch(safeWebhook, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        ...payload,
        ...(scriptSecret ? { secret: scriptSecret } : {}),
      }),
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function buildQuotaResult(
  drive: ServerDriveEntry,
  isActive: boolean,
  usedBytes: number,
  limitBytes: number | null,
  usageInDriveBytes: number | null,
  usageInDriveTrashBytes: number | null
): PublicDriveStorageQuota {
  const safeUsed = Math.max(0, usedBytes);
  const unlimited = limitBytes === null || limitBytes <= 0;
  const safeLimit = unlimited ? null : limitBytes;
  const freeBytes = safeLimit !== null ? Math.max(0, safeLimit - safeUsed) : null;
  const usedPercent =
    safeLimit !== null && safeLimit > 0
      ? Math.min(100, Math.round((safeUsed / safeLimit) * 1000) / 10)
      : null;

  return {
    id: drive.id,
    name: drive.name,
    source: drive.source,
    isActive,
    limitBytes: safeLimit,
    usedBytes: safeUsed,
    usageInDriveBytes,
    usageInDriveTrashBytes,
    freeBytes,
    usedPercent,
    unlimited,
  };
}

/**
 * Fetches live Google Drive storage quota for a single registered Drive entry.
 * Uses the Apps Script OAuth token -> Drive v3 about API first (works with zero script redeployment),
 * and falls back to Apps Script `getStorageQuota` if needed.
 */
async function fetchSingleDriveStorageQuota(
  drive: ServerDriveEntry,
  activeDriveId: string | null
): Promise<PublicDriveStorageQuota> {
  const isActive = drive.id === activeDriveId;

  const tokenRes = await callDriveAppsScriptJson(drive.webhookUrl, {
    action: 'getTokenAndFolder',
    ...(drive.folderId ? { folderId: drive.folderId } : {}),
  });

  const accessToken =
    tokenRes?.success === true && typeof tokenRes.accessToken === 'string'
      ? tokenRes.accessToken.trim()
      : '';

  if (accessToken) {
    try {
      const aboutRes = await fetch(
        'https://www.googleapis.com/drive/v3/about?fields=storageQuota',
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
          signal: AbortSignal.timeout(8_000),
        }
      );
      if (aboutRes.ok) {
        const aboutJson = (await aboutRes.json()) as {
          storageQuota?: {
            limit?: string | number;
            usage?: string | number;
            usageInDrive?: string | number;
            usageInDriveTrash?: string | number;
          };
        };
        const q = aboutJson?.storageQuota;
        if (q) {
          const usedBytes = parseNonNegativeInt(q.usage) ?? 0;
          const limitBytes = parseNonNegativeInt(q.limit);
          const usageInDriveBytes = parseNonNegativeInt(q.usageInDrive);
          const usageInDriveTrashBytes = parseNonNegativeInt(q.usageInDriveTrash);
          return buildQuotaResult(
            drive,
            isActive,
            usedBytes,
            limitBytes,
            usageInDriveBytes,
            usageInDriveTrashBytes
          );
        }
      }
    } catch {
      // Fall through to Apps Script getStorageQuota fallback
    }
  }

  const fallbackRes = await callDriveAppsScriptJson(drive.webhookUrl, {
    action: 'getStorageQuota',
  });
  if (fallbackRes?.success === true) {
    const usedBytes = parseNonNegativeInt(fallbackRes.usedBytes);
    if (usedBytes !== null) {
      const limitBytes = parseNonNegativeInt(fallbackRes.limitBytes);
      return buildQuotaResult(drive, isActive, usedBytes, limitBytes, null, null);
    }
  }

  return {
    id: drive.id,
    name: drive.name,
    source: drive.source,
    isActive,
    limitBytes: null,
    usedBytes: null,
    usageInDriveBytes: null,
    usageInDriveTrashBytes: null,
    freeBytes: null,
    usedPercent: null,
    unlimited: false,
    error: 'Unable to fetch storage quota. Verify Drive script deployment & permissions.',
  };
}

/**
 * Queries storage quota in parallel across all registered Google Drives.
 */
export async function fetchAllDriveStorageQuotas(
  state: MultiDriveState
): Promise<PublicDriveStorageQuota[]> {
  if (!state.drives.length) return [];
  return Promise.all(
    state.drives.map((drive) => fetchSingleDriveStorageQuota(drive, state.activeDriveId))
  );
}
