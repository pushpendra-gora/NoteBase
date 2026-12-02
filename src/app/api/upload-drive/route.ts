import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, getSupabaseClient } from '@/lib/supabase';
import {
  createSignedSessionToken,
  isValidGoogleScriptUrl,
  revokeSessionToken,
  safeReadJsonBody,
  verifyActiveAdminSession,
  verifyActiveCoordinatorSession,
  verifySignedSessionToken,
} from '@/lib/serverAuth';
import { isBranchMatch } from '@/lib/coordinatorService';
import { deleteFileFromGoogleDriveServer, extractGoogleDriveFileId, loadMultiDriveState } from '@/lib/serverDrive';
import {
  MAX_UPLOAD_BYTES,
  validateFileMetadataOnly,
} from '@/lib/fileValidation';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function isGoogleLoginHtml(text: string): boolean {
  return (
    text.includes('accounts.google.com') ||
    text.includes('ServiceLogin') ||
    text.includes('Sign in - Google Accounts') ||
    text.includes('ppConfig') ||
    text.includes('<!DOCTYPE') ||
    text.includes('<html')
  );
}

function isOldScriptError(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('base64') ||
    lower.includes('invalid argument') ||
    lower.includes('cannot read properties') ||
    lower.includes('missing data')
  );
}

export async function POST(req: NextRequest) {
  try {
    const adminSession = await verifyActiveAdminSession(req);
    const coordSession = adminSession ? null : await verifyActiveCoordinatorSession(req);
    if (!adminSession && !coordSession) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Please log in as Admin or Coordinator.' },
        { status: 401 }
      );
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const {
      action,
      scriptUrl,
      driveId,
      fileName,
      mimeType,
      fileSize,
      folderId,
      fileId,
      origin,
      uploadInitToken,
    } = parsed.body;

    const client = getSupabaseClient();
    const multiState = await loadMultiDriveState(client);

    // For finalize (both Admin & Coordinator), honor server-registered driveId so mid-upload drive switches never break permissions
    const canPickRegisteredDrive = Boolean(driveId && (adminSession || action === 'finalize'));
    const selectedDrive =
      canPickRegisteredDrive
        ? multiState.drives.find((d) => d.id === String(driveId).trim()) || multiState.activeDrive
        : multiState.activeDrive;

    if (adminSession && driveId && !multiState.drives.some((d) => d.id === String(driveId).trim())) {
      return NextResponse.json(
        { success: false, error: 'Selected Google Drive slot is not configured on the server.' },
        { status: 404 }
      );
    }

    const targetScriptUrl = selectedDrive?.webhookUrl || (adminSession ? scriptUrl : undefined);
    const targetFolderId =
      (adminSession && folderId ? String(folderId).trim() : undefined) || selectedDrive?.folderId;

    if (!targetScriptUrl) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Google Drive Web App URL is not configured. Please set GOOGLE_DRIVE_WEBHOOK_URL in Vercel or add a Drive in Admin -> Statistics.',
        },
        { status: 400 }
      );
    }

    if (targetScriptUrl.includes('/edit') || targetScriptUrl.endsWith('/dev') || !isValidGoogleScriptUrl(targetScriptUrl)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Invalid Google Apps Script Web App URL configured on server (must be https://script.google.com/.../exec).',
        },
        { status: 400 }
      );
    }

    // -----------------------------------------------------------------------
    // MODE 1: INIT DIRECT BROWSER-TO-DRIVE RESUMABLE UPLOAD (500 MB, 0 bytes through Vercel)
    // -----------------------------------------------------------------------
    if (action === 'init') {
      const cleanName = String(fileName || '').trim();
      const sizeBytes = Number(fileSize);
      const rawMime = String(mimeType || '').trim();

      const metaCheck = validateFileMetadataOnly(cleanName, rawMime, sizeBytes);
      if (!metaCheck.valid) {
        return NextResponse.json(
          { success: false, error: metaCheck.error || 'Only PDF, Image, and HTML files up to 500 MB are allowed.' },
          { status: Number.isFinite(sizeBytes) && sizeBytes > MAX_UPLOAD_BYTES ? 413 : 400 }
        );
      }

      const cleanMime = metaCheck.canonicalMime || 'application/pdf';

      // Ask Apps Script (server-to-server) for short-lived OAuth token + destination folder ID
      const tokenRes = await fetch(targetScriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'getTokenAndFolder',
          folderId: targetFolderId || '',
        }),
        redirect: 'follow',
      });
      const tokenText = await tokenRes.text();

      if (isGoogleLoginHtml(tokenText)) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Google Apps Script requires authorization: set "Who has access" to "Anyone" and deploy.',
          },
          { status: 403 }
        );
      }

      let tokenJson: any = null;
      try {
        tokenJson = JSON.parse(tokenText);
      } catch {}

      if (!tokenJson?.success || !tokenJson?.accessToken) {
        const errStr = String(tokenJson?.error || tokenText.slice(0, 200));
        if (isOldScriptError(errStr) || !tokenJson) {
          return NextResponse.json(
            {
              success: false,
              needsScriptUpdate: true,
              error:
                'Deployed Google Apps Script needs to be updated (copy latest script from Admin -> Statistics -> View / Copy Setup Script) to support direct 500 MB uploads.',
            },
            { status: 422 }
          );
        }
        return NextResponse.json(
          { success: false, error: `Google Apps Script Error: ${errStr}` },
          { status: 502 }
        );
      }

      // Initiate Resumable Upload Session with Google Drive v3 API, passing browser Origin so CORS is bound cleanly
      const reqOrigin =
        (typeof origin === 'string' && /^https?:\/\/[^/]+$/.test(origin.trim()) ? origin.trim() : null) ||
        req.headers.get('origin') ||
        new URL(req.url).origin;

      const resolvedFolderId = String(tokenJson.folderId || targetFolderId || '').trim();
      const driveInitRes = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenJson.accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': cleanMime,
            'X-Upload-Content-Length': String(sizeBytes),
            Origin: reqOrigin,
          },
          body: JSON.stringify({
            name: cleanName,
            mimeType: cleanMime,
            ...(resolvedFolderId ? { parents: [resolvedFolderId] } : {}),
          }),
        }
      );

      if (!driveInitRes.ok) {
        const errBody = await driveInitRes.text().catch(() => '');
        return NextResponse.json(
          {
            success: false,
            error: `Google Drive refused upload session (${driveInitRes.status}): ${errBody.slice(0, 200)}`,
          },
          { status: 502 }
        );
      }

      const uploadUrl = driveInitRes.headers.get('location') || driveInitRes.headers.get('Location');
      if (!uploadUrl) {
        return NextResponse.json(
          { success: false, error: 'Google Drive did not return a resumable upload session URL.' },
          { status: 502 }
        );
      }

      const uploadInitToken =
        !adminSession && coordSession
          ? createSignedSessionToken(
              'coordinator',
              { id: `upload-init:${coordSession.id}:${selectedDrive?.id || ''}` },
              3600
            )
          : undefined;

      // Return ONLY the single-use resumable session URI (never accessToken or webhookUrl!)
      return NextResponse.json({
        success: true,
        uploadUrl,
        driveUsedId: selectedDrive?.id || null,
        driveUsedName: selectedDrive?.name || 'Active Drive',
        ...(uploadInitToken ? { uploadInitToken } : {}),
      });
    }

    // -----------------------------------------------------------------------
    // MODE 2: FINALIZE FILE PERMISSIONS AFTER DIRECT BROWSER UPLOAD
    // -----------------------------------------------------------------------
    if (action === 'finalize') {
      const cleanFileId = String(fileId || '').trim();
      if (!/^[a-zA-Z0-9_-]+$/.test(cleanFileId)) {
        return NextResponse.json(
          { success: false, error: 'Invalid Google Drive File ID.' },
          { status: 400 }
        );
      }

      // Coordinators can only finalize brand-new files they just initiated via action === 'init'
      if (!adminSession && coordSession) {
        const initPayload =
          typeof uploadInitToken === 'string' && uploadInitToken.trim()
            ? verifySignedSessionToken(uploadInitToken.trim(), 'coordinator')
            : null;
        if (
          !initPayload ||
          initPayload.id !== `upload-init:${coordSession.id}:${selectedDrive?.id || ''}`
        ) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Invalid or expired upload initialization token.' },
            { status: 403 }
          );
        }

        if (!client) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Unable to verify file ownership on database.' },
            { status: 403 }
          );
        }

        const [existingNotes, existingPyqs, existingLectures] = await Promise.all([
          client
            .from('notes')
            .select('id')
            .or(`file_url.ilike.%${cleanFileId}%,file_path.ilike.%${cleanFileId}%`)
            .limit(1),
          client
            .from('pyqs')
            .select('id')
            .or(`file_url.ilike.%${cleanFileId}%,file_path.ilike.%${cleanFileId}%`)
            .limit(1),
          client
            .from('lectures')
            .select('id')
            .ilike('link', `%${cleanFileId}%`)
            .limit(1),
        ]);

        if (
          existingNotes.error ||
          existingPyqs.error ||
          existingLectures.error ||
          (existingNotes.data && existingNotes.data.length > 0) ||
          (existingPyqs.data && existingPyqs.data.length > 0) ||
          (existingLectures.data && existingLectures.data.length > 0)
        ) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Cannot finalize an already registered Google Drive file.' },
            { status: 403 }
          );
        }

        // Verify via Drive API metadata that the file was created after this upload session initialized
        const metaTokenRes = await fetch(targetScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'getTokenAndFolder',
            folderId: targetFolderId || '',
          }),
          redirect: 'follow',
        });
        const metaTokenText = await metaTokenRes.text();
        let metaTokenJson: any = null;
        try {
          metaTokenJson = JSON.parse(metaTokenText);
        } catch {}

        if (!metaTokenJson?.success || !metaTokenJson?.accessToken) {
          return NextResponse.json(
            { success: false, error: 'Unable to verify Google Drive file ownership during finalize.' },
            { status: 502 }
          );
        }

        const driveMetaRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanFileId)}?fields=id,createdTime`,
          {
            headers: {
              Authorization: `Bearer ${metaTokenJson.accessToken}`,
            },
          }
        );
        if (!driveMetaRes.ok) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Unable to verify uploaded Google Drive file metadata.' },
            { status: 403 }
          );
        }
        const driveMeta = await driveMetaRes.json().catch(() => null);
        const createdMs = driveMeta?.createdTime ? Date.parse(driveMeta.createdTime) : NaN;
        const initMs = typeof initPayload.iat === 'number' ? initPayload.iat * 1000 : NaN;
        if (!Number.isFinite(createdMs) || !Number.isFinite(initMs) || createdMs < initMs - 30_000) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Cannot finalize a Google Drive file created outside this upload session.' },
            { status: 403 }
          );
        }

        if (initPayload.jti) {
          revokeSessionToken(initPayload.jti, initPayload.exp);
        }
      }

      const finRes = await fetch(targetScriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'finalizeFile',
          fileId: cleanFileId,
        }),
        redirect: 'follow',
      });
      const finText = await finRes.text();
      if (isGoogleLoginHtml(finText)) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Google Apps Script requires authorization: set "Who has access" to "Anyone" and deploy.',
          },
          { status: 403 }
        );
      }

      let finJson: any = null;
      try {
        finJson = JSON.parse(finText);
      } catch {}

      if (!finRes.ok || !finJson || finJson.success !== true) {
        const errDetail = String(finJson?.error || finText.slice(0, 200) || `HTTP ${finRes.status}`);
        return NextResponse.json(
          {
            success: false,
            error: `Google Drive finalize failed: ${errDetail}`,
          },
          { status: 502 }
        );
      }

      const rollbackToken =
        !adminSession && coordSession
          ? createSignedSessionToken(
              'coordinator',
              { id: `rollback:${coordSession.id}:${cleanFileId}` },
              600
            )
          : undefined;

      return NextResponse.json({
        success: true,
        fileId: finJson.fileId || cleanFileId,
        fileName: finJson.fileName,
        fileUrl: finJson.fileUrl || `https://drive.google.com/file/d/${cleanFileId}/view?usp=sharing`,
        downloadUrl: finJson.downloadUrl || `https://drive.google.com/uc?export=download&id=${cleanFileId}`,
        driveUsedId: selectedDrive?.id || null,
        driveUsedName: selectedDrive?.name || 'Active Drive',
        ...(rollbackToken ? { rollbackToken } : {}),
      });
    }

    return NextResponse.json(
      {
        success: false,
        error: 'Direct browser-to-Google-Drive upload is required (`action: "init"` or `"finalize"`). File binaries cannot be routed through Vercel.',
      },
      { status: 400 }
    );
  } catch (error: any) {
    console.error('API /upload-drive error:', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Internal server error while connecting to Google Drive Web App',
      },
      { status: 500 }
    );
  }
}

export async function GET() {
  const client = getSupabaseClient();
  const state = await loadMultiDriveState(client);

  return NextResponse.json({
    status: 'online',
    configured: state.drives.length > 0,
    totalDrives: state.drives.length,
    maxUploadMb: 500,
    service: 'Google Drive Direct PDF Upload Gateway',
  });
}

export async function DELETE(req: NextRequest) {
  try {
    const adminSession = await verifyActiveAdminSession(req);
    const coordSession = adminSession ? null : await verifyActiveCoordinatorSession(req);
    if (!adminSession && !coordSession) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Please log in as Admin or Coordinator.' },
        { status: 401 }
      );
    }

    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON request payload.' },
        { status: 400 }
      );
    }
    const { fileUrl, filePath, fileId, scriptUrl, rollbackToken } = parsed.body;
    const candidate = fileUrl || filePath || (fileId ? `gdrive://${fileId}` : '');
    const client = getSupabaseClient();

    if (!adminSession && coordSession) {
      const targetId = extractGoogleDriveFileId(candidate);
      const rollbackPayload =
        typeof rollbackToken === 'string' && rollbackToken
          ? verifySignedSessionToken(rollbackToken, 'coordinator')
          : null;
      const hasValidRollback = Boolean(
        rollbackPayload && targetId && rollbackPayload.id === `rollback:${coordSession.id}:${targetId}`
      );
      if (hasValidRollback && rollbackPayload?.jti) {
        revokeSessionToken(rollbackPayload.jti, rollbackPayload.exp);
      }

      if (!hasValidRollback) {
        if (!targetId || !client) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Cannot verify document ownership for Drive deletion.' },
            { status: 403 }
          );
        }

        const [notesMatch, pyqsMatch] = await Promise.all([
          fetchAllRowsPaginated(() =>
            client.from('notes').select('year, branch, file_url, file_path').eq('year', coordSession.year)
          ),
          fetchAllRowsPaginated(() =>
            client.from('pyqs').select('year, branch, file_url, file_path').eq('year', coordSession.year)
          ),
        ]);

        const rows = [...(notesMatch.data || []), ...(pyqsMatch.data || [])];
        const ownsFile = rows.some((r: any) => {
          if (!coordSession.branch || !isBranchMatch(r.branch || '', coordSession.branch)) return false;
          return (
            extractGoogleDriveFileId(r.file_url) === targetId ||
            extractGoogleDriveFileId(r.file_path) === targetId
          );
        });

        if (!ownsFile) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. You cannot delete Google Drive files outside your assigned Year & Branch.' },
            { status: 403 }
          );
        }
      }
    }

    const result = await deleteFileFromGoogleDriveServer(
      candidate,
      client,
      adminSession ? scriptUrl : undefined
    );
    if (!result.attempted && !result.deleted) {
      return NextResponse.json(
        { success: false, error: result.error || 'No valid Google Drive file ID provided.' },
        { status: 400 }
      );
    }
    if (!result.deleted) {
      return NextResponse.json(
        {
          success: false,
          needsScriptUpdate: result.needsScriptUpdate,
          error: result.error || 'Failed to delete file from Google Drive.',
        },
        { status: 502 }
      );
    }

    return NextResponse.json({ success: true, deleted: true });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Error deleting file from Google Drive.' },
      { status: 500 }
    );
  }
}
