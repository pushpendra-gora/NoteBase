import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/supabase';
import { safeReadJsonBody, verifyActiveAdminSession } from '@/lib/serverAuth';
import {
  fetchAllDriveStorageQuotas,
  loadMultiDriveState,
  normalizeDriveFolderId,
  normalizeValidWebhook,
  PublicDriveSummary,
} from '@/lib/serverDrive';

export const dynamic = 'force-dynamic';

function isMissingMultiDriveColumnError(error: unknown): boolean {
  const errObj = error as { message?: unknown; code?: unknown } | null;
  const msg = String(errObj?.message || '').toLowerCase();
  const code = String(errObj?.code || '');
  return (
    (msg.includes('active_drive_id') || msg.includes('gdrive_drives')) &&
    (code === '42703' || code === 'PGRST204' || msg.includes('column') || msg.includes('schema cache'))
  );
}

/**
 * GET /api/admin/config
 * Admin-only: Returns safe multi-drive summary (NEVER exposes secret webhook URLs or Folder IDs).
 */
export async function GET(req: NextRequest) {
  const adminSession = await verifyActiveAdminSession(req);
  if (!adminSession) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized. Admin sign-in required.' },
      { status: 401 }
    );
  }

  const client = getSupabaseClient();
  const state = await loadMultiDriveState(client, adminSession.id);

  const drives: PublicDriveSummary[] = state.drives.map((d) => ({
    id: d.id,
    name: d.name,
    source: d.source,
    hasCustomFolder: Boolean(d.folderId),
    isActive: d.id === state.activeDriveId,
  }));

  const includeQuota = req.nextUrl.searchParams.get('includeQuota') === '1';
  const driveQuotas = includeQuota ? await fetchAllDriveStorageQuotas(state) : undefined;

  return NextResponse.json({
    success: true,
    configured: drives.length > 0,
    activeDriveId: state.activeDriveId,
    drives,
    nextEnvSlotNumber: state.nextEnvSlotNumber,
    schemaNeedsMigration: state.schemaNeedsMigration,
    ...(driveQuotas !== undefined ? { driveQuotas } : {}),
  });
}

/**
 * POST /api/admin/config
 * Admin-only: Switch active upload drive, add a new drive to server vault, or remove a DB drive.
 */
export async function POST(req: NextRequest) {
  const adminSession = await verifyActiveAdminSession(req);
  if (!adminSession) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized. Admin sign-in required.' },
      { status: 401 }
    );
  }

  const client = getSupabaseClient();
  if (!client) {
    return NextResponse.json(
      { success: false, error: 'Supabase database is not configured.' },
      { status: 503 }
    );
  }

  try {
    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const body = parsed.body;
    const action = String(body?.action || '').trim();
    const state = await loadMultiDriveState(client, adminSession.id);
    const targetAdminRowId = state.resolvedAdminRowId;

    if (!targetAdminRowId) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Admin credentials row not found in Supabase. Please sign out, sign back in, or run supabase-schema.sql.',
        },
        { status: 404 }
      );
    }

    // 1. Switch which Drive receives all new uploads
    if (action === 'set-active') {
      const driveId = String(body?.driveId || '').trim();
      const target = state.drives.find((d) => d.id === driveId);
      if (!target) {
        return NextResponse.json(
          { success: false, error: 'Selected Drive was not found on server.' },
          { status: 404 }
        );
      }

      let setActiveQuery = client
        .from('admin_credentials')
        .update({
          active_drive_id: target.id,
          updated_at: new Date().toISOString(),
        })
        .eq('id', targetAdminRowId);
      if (state.rowUpdatedAt) {
        setActiveQuery = setActiveQuery.eq('updated_at', state.rowUpdatedAt);
      }
      const { data: updatedRows, error } = await setActiveQuery.select('id');

      if (error) {
        if (isMissingMultiDriveColumnError(error)) {
          return NextResponse.json(
            {
              success: false,
              schemaNeedsMigration: true,
              error: 'Run the Multi-Drive SQL update in Supabase SQL Editor first to switch active drives.',
            },
            { status: 400 }
          );
        }
        console.error('Admin config set-active error:', error);
        return NextResponse.json({ success: false, error: 'Failed to update active drive.' }, { status: 500 });
      }
      if (!updatedRows || updatedRows.length === 0) {
        return NextResponse.json(
          {
            success: false,
            error: state.rowUpdatedAt
              ? 'Drives were modified concurrently. Refresh and try again.'
              : 'Could not update active drive in admin_credentials.',
          },
          { status: state.rowUpdatedAt ? 409 : 404 }
        );
      }

      return NextResponse.json({
        success: true,
        activeDriveId: target.id,
        activeDriveName: target.name,
      });
    }

    // 2. Add a new Google Drive directly into server database (hidden from browser inspect)
    if (action === 'add-drive') {
      const name = String(body?.name || '').trim().slice(0, 60);
      const validUrl = normalizeValidWebhook(typeof body?.webhookUrl === 'string' ? body.webhookUrl : null);
      const rawFolderInput = String(body?.folderId || '').trim();
      const folderId = rawFolderInput ? normalizeDriveFolderId(rawFolderInput) || '' : '';
      const setActive = body?.setActive !== false;

      if (!name) {
        return NextResponse.json(
          { success: false, error: 'Please enter a Drive Name (e.g. Drive 2).' },
          { status: 400 }
        );
      }
      if (!validUrl) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Invalid Google Apps Script Web App URL. Make sure it starts with https://script.google.com/ and ends with /exec.',
          },
          { status: 400 }
        );
      }
      if (rawFolderInput && !folderId) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Invalid Google Drive Folder ID or URL. Paste a valid Google Drive Folder ID, folder link, or leave it blank for auto-folder.',
          },
          { status: 400 }
        );
      }

      const duplicateDrive = state.drives.find(
        (d) => d.webhookUrl === validUrl && (d.folderId || '') === folderId
      );
      if (duplicateDrive) {
        return NextResponse.json(
          {
            success: false,
            error: `This Google Apps Script URL and Folder combination is already registered as "${duplicateDrive.name}".`,
          },
          { status: 409 }
        );
      }

      const existingDbDrives = state.drives
        .filter((d) => d.source === 'database' && d.id !== 'drive_1')
        .map((d) => ({
          id: d.id,
          name: d.name,
          webhookUrl: d.webhookUrl,
          folderId: d.folderId || null,
        }));

      const newId = `custom_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
      const nextDbDrives = [
        ...existingDbDrives,
        {
          id: newId,
          name,
          webhookUrl: validUrl,
          folderId: folderId || null,
        },
      ];

      const updatePayload: Record<string, unknown> = {
        gdrive_drives: nextDbDrives,
        updated_at: new Date().toISOString(),
      };
      if (setActive) {
        updatePayload.active_drive_id = newId;
      }

      const prevUpdatedAt = state.rowUpdatedAt ?? null;

      let updateQuery = client
        .from('admin_credentials')
        .update(updatePayload)
        .eq('id', targetAdminRowId);
      if (prevUpdatedAt) {
        updateQuery = updateQuery.eq('updated_at', prevUpdatedAt);
      }
      const { data: updatedRows, error } = await updateQuery.select('id');

      if (error) {
        if (isMissingMultiDriveColumnError(error)) {
          return NextResponse.json(
            {
              success: false,
              schemaNeedsMigration: true,
              error: 'Run the Multi-Drive SQL update in Supabase SQL Editor first to save additional drives.',
            },
            { status: 400 }
          );
        }
        console.error('Admin config add-drive error:', error);
        return NextResponse.json({ success: false, error: 'Failed to save new drive.' }, { status: 500 });
      }
      if (!updatedRows || updatedRows.length === 0) {
        return NextResponse.json(
          {
            success: false,
            error: prevUpdatedAt
              ? 'Drives were modified concurrently. Refresh and try again.'
              : 'Could not save new drive to admin_credentials.',
          },
          { status: prevUpdatedAt ? 409 : 404 }
        );
      }

      return NextResponse.json({
        success: true,
        addedDriveId: newId,
        activeDriveId: setActive ? newId : state.activeDriveId,
      });
    }

    // 3. Remove a database-stored extra Drive (Env drives are managed on Vercel)
    if (action === 'remove-drive') {
      const driveId = String(body?.driveId || '').trim();
      const target = state.drives.find((d) => d.id === driveId);
      if (!target) {
        return NextResponse.json({ success: false, error: 'Drive not found.' }, { status: 404 });
      }
      if (target.source === 'env') {
        return NextResponse.json(
          {
            success: false,
            error: 'Vercel Environment Variable drives can only be removed from Vercel Project Settings.',
          },
          { status: 400 }
        );
      }

      const remainingDbDrives = state.drives
        .filter((d) => d.source === 'database' && d.id !== 'drive_1' && d.id !== driveId)
        .map((d) => ({
          id: d.id,
          name: d.name,
          webhookUrl: d.webhookUrl,
          folderId: d.folderId || null,
        }));

      const remainingAll = state.drives.filter((d) => d.id !== driveId);
      const nextActiveId =
        state.activeDriveId === driveId ? remainingAll[0]?.id || null : state.activeDriveId;

      const updatePayload: Record<string, unknown> = {
        gdrive_drives: remainingDbDrives,
        active_drive_id: nextActiveId,
        updated_at: new Date().toISOString(),
      };
      if (driveId === 'drive_1') {
        updatePayload.gdrive_webhook = null;
        updatePayload.gdrive_folder_id = null;
      }

      const prevUpdatedAt = state.rowUpdatedAt ?? null;

      let updateQuery = client
        .from('admin_credentials')
        .update(updatePayload)
        .eq('id', targetAdminRowId);
      if (prevUpdatedAt) {
        updateQuery = updateQuery.eq('updated_at', prevUpdatedAt);
      }
      const { data: updatedRows, error } = await updateQuery.select('id');

      if (error) {
        if (isMissingMultiDriveColumnError(error)) {
          return NextResponse.json(
            {
              success: false,
              schemaNeedsMigration: true,
              error: 'Run the Multi-Drive SQL update in Supabase SQL Editor first to remove custom drives.',
            },
            { status: 400 }
          );
        }
        console.error('Admin config remove-drive error:', error);
        return NextResponse.json({ success: false, error: 'Failed to remove drive.' }, { status: 500 });
      }
      if (!updatedRows || updatedRows.length === 0) {
        return NextResponse.json(
          {
            success: false,
            error: prevUpdatedAt
              ? 'Drives were modified concurrently. Refresh and try again.'
              : 'Could not update drives in admin_credentials.',
          },
          { status: prevUpdatedAt ? 409 : 404 }
        );
      }

      return NextResponse.json({
        success: true,
        activeDriveId: nextActiveId,
      });
    }

    return NextResponse.json({ success: false, error: 'Unknown config action.' }, { status: 400 });
  } catch (err: unknown) {
    console.error('Admin config POST error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to update admin config.' },
      { status: 500 }
    );
  }
}
