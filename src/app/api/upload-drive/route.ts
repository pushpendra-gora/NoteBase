import { inflateRawSync } from 'zlib';
import { NextRequest, NextResponse } from 'next/server';
import { escapeIlikePattern, fetchAllRowsPaginated, getSupabaseClient } from '@/lib/supabase';
import {
  consumeSingleUseTokenPersistent,
  createSignedSessionToken,
  isValidGoogleScriptUrl,
  releaseSingleUseTokenPersistent,
  safeReadJsonBody,
  verifyActiveAdminSession,
  verifyActiveCoordinatorSession,
  verifyActiveStaffSession,
  verifySignedSessionToken,
} from '@/lib/serverAuth';
import { isBranchMatch } from '@/lib/coordinatorService';
import { deleteFileFromGoogleDriveServer, extractGoogleDriveFileId, loadMultiDriveState } from '@/lib/serverDrive';
import {
  collectOle2DirectoryBytes,
  extractZipCentralDirectoryEntries,
  inspectFileSignatureAndContent,
  inspectImageSafetyBytes,
  inspectOle2DirectoryBytes,
  inspectOoxmlEntries,
  inspectOoxmlXmlPartSafety,
  inspectPdfSafetyBytes,
  MAX_HTML_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  parseOle2HeaderInfo,
  parseZipEocdMeta,
  resolveDocumentFilename,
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
  if (isFolderAccessError(lower)) return false;
  return (
    lower.includes('base64') ||
    lower.includes('cannot read properties') ||
    lower.includes('missing data')
  );
}

function isFolderAccessError(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('getfolderbyid') ||
    lower.includes('no item with the given id') ||
    lower.includes('invalid argument: id') ||
    (lower.includes('folder') && lower.includes('permission'))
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
      uploadInitToken,
    } = parsed.body;

    const client = getSupabaseClient();
    const multiState = await loadMultiDriveState(client, adminSession?.id);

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

    const customScriptUrl = typeof scriptUrl === 'string' ? scriptUrl.trim() : '';
    const isRegisteredDriveWebhook = Boolean(selectedDrive?.webhookUrl);
    const targetScriptUrl = selectedDrive?.webhookUrl || (adminSession ? customScriptUrl : undefined);
    const isKnownServerWebhook =
      isRegisteredDriveWebhook ||
      Boolean(targetScriptUrl && multiState.drives.some((d) => d.webhookUrl === targetScriptUrl));
    const customFolderId = typeof folderId === 'string' ? folderId.trim() : '';
    const targetFolderId = (adminSession && customFolderId ? customFolderId : undefined) || selectedDrive?.folderId;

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
          {
            success: false,
            error:
              metaCheck.error ||
              'Only PDF, Image, HTML, Word, PowerPoint, Excel, and TXT files up to 500 MB are allowed.',
          },
          { status: Number.isFinite(sizeBytes) && sizeBytes > MAX_UPLOAD_BYTES ? 413 : 400 }
        );
      }

      const cleanMime = metaCheck.canonicalMime || 'application/pdf';
      const canonicalFileName =
        metaCheck.extension && !cleanName.toLowerCase().endsWith(`.${metaCheck.extension}`)
          ? resolveDocumentFilename(cleanName, undefined, cleanMime)
          : cleanName;

      // Ask Apps Script (server-to-server) for short-lived OAuth token + destination folder ID
      const scriptSecret = isKnownServerWebhook ? (process.env.GOOGLE_DRIVE_SCRIPT_SECRET || '').trim() : '';
      let tokenText = '';
      try {
        const tokenRes = await fetch(targetScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'getTokenAndFolder',
            folderId: targetFolderId || '',
            ...(scriptSecret ? { secret: scriptSecret } : {}),
          }),
          redirect: 'follow',
          signal: AbortSignal.timeout(12_000),
        });
        tokenText = await tokenRes.text();
      } catch {
        return NextResponse.json(
          { success: false, error: 'Timed out contacting Google Drive Web App. Please retry.' },
          { status: 502 }
        );
      }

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

      let tokenJson: { success?: boolean; accessToken?: string; error?: string; needsScriptUpdate?: boolean; folderId?: string | null } | null = null;
      try {
        tokenJson = JSON.parse(tokenText) as { success?: boolean; accessToken?: string; error?: string; needsScriptUpdate?: boolean; folderId?: string | null };
      } catch {}

      if (!tokenJson?.success || !tokenJson?.accessToken) {
        const errStr = String(tokenJson?.error || tokenText.slice(0, 200));
        if (isFolderAccessError(errStr)) {
          return NextResponse.json(
            {
              success: false,
              error:
                'Invalid or inaccessible Google Drive Folder ID for this Drive account. Leave Folder ID blank for auto-folder or use a folder owned by this Drive account.',
            },
            { status: 400 }
          );
        }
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
          {
            success: false,
            error: tokenJson?.error
              ? `Google Apps Script error: ${String(tokenJson.error).slice(0, 180)}`
              : 'Google Apps Script initialization failed.',
          },
          { status: 502 }
        );
      }

      // Derive browser Origin from verified forwarded/request origin only behind a trusted proxy
      const requestUrlOrigin = new URL(req.url).origin;
      const trustForwardedOrigin =
        process.env.VERCEL === '1' || process.env.TRUST_PROXY_HEADERS === '1';
      let expectedOrigin = requestUrlOrigin;
      if (trustForwardedOrigin) {
        const forwardedProto = (req.headers.get('x-forwarded-proto') || '')
          .split(',')[0]
          .trim()
          .replace(/[^a-zA-Z]/g, '');
        const forwardedHost = (req.headers.get('x-forwarded-host') || req.headers.get('host') || '')
          .split(',')
          .pop()
          ?.trim() || '';
        if (forwardedHost && /^[a-z0-9.-]+(?::\d+)?$/i.test(forwardedHost)) {
          const proto = forwardedProto === 'http' || forwardedProto === 'https'
            ? forwardedProto
            : requestUrlOrigin.startsWith('http://')
              ? 'http'
              : 'https';
          expectedOrigin = `${proto}://${forwardedHost}`;
        }
      }
      const headerOrigin = (req.headers.get('origin') || '').trim();
      let reqOrigin = expectedOrigin;
      if (headerOrigin && !/[\r\n]/.test(headerOrigin)) {
        try {
          const parsedHeaderOrigin = new URL(headerOrigin);
          if (parsedHeaderOrigin.origin === expectedOrigin || parsedHeaderOrigin.origin === requestUrlOrigin) {
            reqOrigin = parsedHeaderOrigin.origin;
          }
        } catch {}
      }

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
            name: canonicalFileName,
            mimeType: cleanMime,
            ...(resolvedFolderId ? { parents: [resolvedFolderId] } : {}),
          }),
          signal: AbortSignal.timeout(12_000),
        }
      );

      if (!driveInitRes.ok) {
        const driveErrJson = await driveInitRes.json().catch(() => null);
        const driveReason = String(
          driveErrJson?.error?.errors?.[0]?.reason || driveErrJson?.error?.message || ''
        ).toLowerCase();
        if (driveReason.includes('storagequotaexceeded') || driveReason.includes('quota')) {
          return NextResponse.json(
            {
              success: false,
              error:
                'This Google Drive storage quota is full! Add or switch to a New Drive in Admin -> Statistics.',
            },
            { status: 507 }
          );
        }
        return NextResponse.json(
          {
            success: false,
            error: `Google Drive refused upload session (HTTP ${driveInitRes.status}).`,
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
              { id: `upload-init:${coordSession.id}:${selectedDrive?.id || ''}:${resolvedFolderId}` },
              3600
            )
          : undefined;
      const orphanRollbackToken =
        !adminSession && coordSession
          ? createSignedSessionToken(
              'coordinator',
              { id: `orphan-rollback:${coordSession.id}:${selectedDrive?.id || ''}:${resolvedFolderId}` },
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
        ...(orphanRollbackToken ? { orphanRollbackToken } : {}),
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

      // Verify uploaded file metadata & server-side magic bytes BEFORE making the file public
      let initPayload: ReturnType<typeof verifySignedSessionToken> = null;
      let reservedJti: string | null = null;
      const releaseReservedJti = async () => {
        if (reservedJti && client) {
          const jtiToRelease = reservedJti;
          reservedJti = null;
          await releaseSingleUseTokenPersistent(client, jtiToRelease);
        }
      };

      let expectedInitFolderId = '';
      if (!adminSession && coordSession) {
        initPayload =
          typeof uploadInitToken === 'string' && uploadInitToken.trim()
            ? verifySignedSessionToken(uploadInitToken.trim(), 'coordinator')
            : null;
        const expectedPrefix = `upload-init:${coordSession.id}:${selectedDrive?.id || ''}:`;
        const initIdStr = typeof initPayload?.id === 'string' ? initPayload.id : '';
        if (!initPayload || !initIdStr.startsWith(expectedPrefix)) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Invalid or expired upload initialization token.' },
            { status: 403 }
          );
        }
        expectedInitFolderId = initIdStr.slice(expectedPrefix.length);

        if (!client) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Unable to verify file ownership on database.' },
            { status: 403 }
          );
        }

        const escapedFileId = escapeIlikePattern(cleanFileId);
        const [existingNotes, existingPyqs, existingLabManuals, existingLectures] = await Promise.all([
          client
            .from('notes')
            .select('id, file_url, file_path')
            .or(`file_url.ilike.%${escapedFileId}%,file_path.ilike.%${escapedFileId}%`)
            .limit(20),
          client
            .from('pyqs')
            .select('id, file_url, file_path')
            .or(`file_url.ilike.%${escapedFileId}%,file_path.ilike.%${escapedFileId}%`)
            .limit(20),
          client
            .from('lab_manuals')
            .select('id, file_url, file_path')
            .or(`file_url.ilike.%${escapedFileId}%,file_path.ilike.%${escapedFileId}%`)
            .limit(20),
          client
            .from('lectures')
            .select('id, link')
            .ilike('link', `%${escapedFileId}%`)
            .limit(20),
        ]);

        const isMissingLabTable =
          existingLabManuals.error &&
          (String(existingLabManuals.error.code || '').toUpperCase() === '42P01' ||
            String(existingLabManuals.error.code || '').toUpperCase() === 'PGRST205' ||
            String(existingLabManuals.error.message || '').toLowerCase().includes('lab_manuals'));

        const matchesExactId = (rows: Array<{ file_url?: string | null; file_path?: string | null; link?: string | null }> | null | undefined) =>
          Array.isArray(rows) &&
          rows.some(
            (r) =>
              extractGoogleDriveFileId(r.file_url) === cleanFileId ||
              extractGoogleDriveFileId(r.file_path) === cleanFileId ||
              extractGoogleDriveFileId(r.link) === cleanFileId
          );

        if (
          existingNotes.error ||
          existingPyqs.error ||
          (existingLabManuals.error && !isMissingLabTable) ||
          existingLectures.error ||
          matchesExactId(existingNotes.data) ||
          matchesExactId(existingPyqs.data) ||
          (!existingLabManuals.error && matchesExactId(existingLabManuals.data)) ||
          matchesExactId(existingLectures.data)
        ) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Cannot finalize an already registered Google Drive file.' },
            { status: 403 }
          );
        }

        // Consume single-use init token BEFORE calling Drive Apps Script or deleteOrphanDriveFile to stop cross-instance replays
        if (initPayload.jti) {
          const jtiFresh = await consumeSingleUseTokenPersistent(client, initPayload.jti, initPayload.exp);
          if (!jtiFresh) {
            return NextResponse.json(
              { success: false, error: 'Upload session token has already been used.' },
              { status: 403 }
            );
          }
          reservedJti = initPayload.jti;
        }
      }

      const scriptSecret = isKnownServerWebhook ? (process.env.GOOGLE_DRIVE_SCRIPT_SECRET || '').trim() : '';
      let metaTokenText = '';
      try {
        const metaTokenRes = await fetch(targetScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'getTokenAndFolder',
            folderId: targetFolderId || '',
            ...(scriptSecret ? { secret: scriptSecret } : {}),
          }),
          redirect: 'follow',
          signal: AbortSignal.timeout(12_000),
        });
        metaTokenText = await metaTokenRes.text();
      } catch {
        await releaseReservedJti();
        return NextResponse.json(
          { success: false, error: 'Timed out contacting Google Drive Web App. Please retry.' },
          { status: 502 }
        );
      }
      let metaTokenJson: { success?: boolean; accessToken?: string; error?: string } | null = null;
      try {
        metaTokenJson = JSON.parse(metaTokenText) as { success?: boolean; accessToken?: string; error?: string };
      } catch {}

      if (!metaTokenJson?.success || !metaTokenJson?.accessToken) {
        await releaseReservedJti();
        return NextResponse.json(
          { success: false, error: 'Unable to obtain verification token from Google Drive Web App.' },
          { status: 502 }
        );
      }

      let driveMetaRes: Response;
      try {
        driveMetaRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanFileId)}?fields=id,name,mimeType,size,createdTime,parents`,
          {
            headers: {
              Authorization: `Bearer ${metaTokenJson.accessToken}`,
            },
            signal: AbortSignal.timeout(10_000),
          }
        );
      } catch {
        await releaseReservedJti();
        return NextResponse.json(
          { success: false, error: 'Timed out verifying Google Drive file metadata. Please retry.' },
          { status: 502 }
        );
      }
      if (!driveMetaRes.ok) {
        if (driveMetaRes.status >= 500 || driveMetaRes.status === 429) {
          await releaseReservedJti();
          return NextResponse.json(
            { success: false, error: 'Google Drive metadata check temporarily unavailable. Please retry.' },
            { status: 502 }
          );
        }
        return NextResponse.json(
          { success: false, error: 'Forbidden. Unable to verify uploaded Google Drive file metadata.' },
          { status: 403 }
        );
      }
      const driveMeta = await driveMetaRes.json().catch(() => null);

      if (!adminSession && coordSession && initPayload) {
        const createdMs = driveMeta?.createdTime ? Date.parse(driveMeta.createdTime) : NaN;
        const initMs = typeof initPayload.iat === 'number' ? initPayload.iat * 1000 : NaN;
        const metaParents: string[] = Array.isArray(driveMeta?.parents) ? driveMeta.parents : [];
        const folderMatches =
          !expectedInitFolderId || metaParents.includes(expectedInitFolderId);
        if (
          !Number.isFinite(createdMs) ||
          !Number.isFinite(initMs) ||
          createdMs < initMs - 30_000 ||
          !folderMatches
        ) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Cannot finalize a Google Drive file created outside this upload session.' },
            { status: 403 }
          );
        }
      }

      const deleteOrphanDriveFile = async () => {
        await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanFileId)}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${metaTokenJson.accessToken}` },
            signal: AbortSignal.timeout(8_000),
          }
        ).catch(() => null);
      };

      try {
        // Validate strictly via Google Drive JSON metadata (0 file bytes transferred through Vercel)
        const resolvedDriveName = String(driveMeta?.name || fileName || 'document.pdf');
        const isHtmlUpload =
          Boolean(driveMeta?.mimeType && driveMeta.mimeType.toLowerCase().includes('html')) ||
          /\.(?:html|htm)$/i.test(resolvedDriveName);
        const driveSize =
          driveMeta?.size !== undefined && driveMeta?.size !== null && driveMeta?.size !== ''
            ? Number(driveMeta.size)
            : undefined;

        if (isHtmlUpload && typeof driveSize === 'number' && driveSize > MAX_HTML_UPLOAD_BYTES) {
          await deleteOrphanDriveFile();
          return NextResponse.json(
            { success: false, error: 'HTML study notes must be 25 MB or smaller.' },
            { status: 400 }
          );
        }

        const metaCheck = validateFileMetadataOnly(
          resolvedDriveName,
          driveMeta?.mimeType || undefined,
          driveSize
        );
        if (!metaCheck.valid) {
          await deleteOrphanDriveFile();
          return NextResponse.json(
            {
              success: false,
              error: metaCheck.error || 'Uploaded file failed metadata validation and was removed.',
            },
            { status: 400 }
          );
        }

        // Fetch header & structural directory/tail bytes from Google Drive to verify actual file type & block disguised malware/scripts
        const headRangeEnd = 65535;
        const headSliceLimit = 65536;
        const readBoundedBody = async (res: Response, maxBytes: number): Promise<Uint8Array | null> => {
          const reader = res.body?.getReader();
          if (!reader) {
            const buf = await res.arrayBuffer();
            return new Uint8Array(buf.slice(0, maxBytes));
          }
          const chunks: Uint8Array[] = [];
          let total = 0;
          try {
            while (total < maxBytes) {
              const { done, value } = await reader.read();
              if (done || !value) break;
              const remaining = maxBytes - total;
              const take = value.byteLength > remaining ? value.subarray(0, remaining) : value;
              chunks.push(take);
              total += take.byteLength;
              if (value.byteLength > remaining) break;
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
          const out = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) {
            out.set(c, off);
            off += c.byteLength;
          }
          return out;
        };

        const fetchDriveRange = async (
          start: number,
          endInclusive: number,
          maxCap = 262144
        ): Promise<Uint8Array | null> => {
          if (start < 0 || endInclusive < start) return null;
          const maxBytes = Math.min(maxCap, endInclusive - start + 1);
          const rangeRes = await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanFileId)}?alt=media`,
            {
              headers: {
                Authorization: `Bearer ${metaTokenJson.accessToken}`,
                Range: `bytes=${start}-${start + maxBytes - 1}`,
              },
              signal: AbortSignal.timeout(10_000),
            }
          );
          if (rangeRes.status >= 500 || rangeRes.status === 429) {
            throw new Error('RETRYABLE_DRIVE_RANGE');
          }
          if (!rangeRes.ok && rangeRes.status !== 206) {
            return null;
          }
          if (start > 0 && rangeRes.status === 200) {
            await rangeRes.body?.cancel().catch(() => {});
            return null;
          }
          if (rangeRes.status === 206) {
            const cr = rangeRes.headers.get('content-range') || '';
            const m = cr.match(/bytes\s+(\d+)-(\d+)\//i);
            if (m && Number(m[1]) !== start) {
              await rangeRes.body?.cancel().catch(() => {});
              return null;
            }
          }
          return await readBoundedBody(rangeRes, maxBytes);
        };

        try {
          const headRes = await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanFileId)}?alt=media`,
            {
              headers: {
                Authorization: `Bearer ${metaTokenJson.accessToken}`,
                Range: `bytes=0-${headRangeEnd}`,
              },
              signal: AbortSignal.timeout(10_000),
            }
          );
          if (headRes.ok || headRes.status === 206) {
            const headBytes = await readBoundedBody(headRes, headSliceLimit);
            if (!headBytes || headBytes.length === 0) {
              await deleteOrphanDriveFile();
              return NextResponse.json(
                {
                  success: false,
                  error: 'Uploaded file is empty or unreadable on Google Drive.',
                },
                { status: 400 }
              );
            }
            const sigCheck = inspectFileSignatureAndContent(
              resolvedDriveName,
              driveMeta?.mimeType || undefined,
              headBytes,
              driveSize
            );
            if (!sigCheck.valid) {
              await deleteOrphanDriveFile();
              return NextResponse.json(
                {
                  success: false,
                  error: sigCheck.error || 'Uploaded file content failed security inspection and was removed.',
                },
                { status: 400 }
              );
            }

            const ext = sigCheck.extension || '';
            // Deep OOXML structure & [Content_Types].xml verification (.docx / .xlsx / .pptx)
            if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx') {
              let tailBytes: Uint8Array | undefined = undefined;
              let tailStartOffset = 0;
              if (typeof driveSize === 'number' && driveSize > headBytes.length) {
                tailStartOffset = Math.max(0, driveSize - 131072);
                const fetchedTail = await fetchDriveRange(tailStartOffset, driveSize - 1);
                if (fetchedTail) tailBytes = fetchedTail;
              }
              const tailOrHead = tailBytes && tailBytes.length > 0 ? tailBytes : headBytes;
              const sliceBaseOffset = tailBytes && tailBytes.length > 0 ? tailStartOffset : 0;
              const eocd = parseZipEocdMeta(tailOrHead);
              if (!eocd || eocd.cdSize > 2 * 1024 * 1024) {
                await deleteOrphanDriveFile();
                return NextResponse.json(
                  {
                    success: false,
                    error: `Corrupted or oversized .${ext.toUpperCase()} ZIP directory rejected.`,
                  },
                  { status: 400 }
                );
              }
              const expectedCdStartInSlice = sliceBaseOffset + eocd.eocdOffsetInTail - eocd.cdSize;
              let cdBytes: Uint8Array | null = null;
              if (eocd.cdSize <= eocd.eocdOffsetInTail && eocd.cdOffset === expectedCdStartInSlice) {
                cdBytes = tailOrHead.subarray(eocd.eocdOffsetInTail - eocd.cdSize, eocd.eocdOffsetInTail);
              } else if (
                typeof driveSize === 'number' &&
                eocd.cdOffset >= 0 &&
                eocd.cdOffset + eocd.cdSize <= driveSize
              ) {
                cdBytes = await fetchDriveRange(
                  eocd.cdOffset,
                  eocd.cdOffset + eocd.cdSize - 1,
                  2 * 1024 * 1024
                );
              }
              const cdEntries = cdBytes ? extractZipCentralDirectoryEntries(cdBytes, eocd.totalEntries) : null;
              if (!cdEntries) {
                await deleteOrphanDriveFile();
                return NextResponse.json(
                  {
                    success: false,
                    error: `Corrupted or invalid .${ext.toUpperCase()} ZIP package rejected.`,
                  },
                  { status: 400 }
                );
              }

              let contentTypesXml: string | undefined = undefined;
              const ctEntry = cdEntries.find(
                (entry) =>
                  entry.name.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === '[content_types].xml'
              );
              if (ctEntry && ctEntry.compressedSize <= 131072 && ctEntry.uncompressedSize <= 524288) {
                const canFitMinEntry =
                  typeof driveSize === 'number' &&
                  ctEntry.localHeaderOffset >= 0 &&
                  ctEntry.localHeaderOffset + 30 + ctEntry.compressedSize <= driveSize;
                const lfhEnd = canFitMinEntry
                  ? Math.min(
                      driveSize - 1,
                      ctEntry.localHeaderOffset + 30 + 512 + ctEntry.compressedSize - 1
                    )
                  : -1;
                const ctSlice = canFitMinEntry
                  ? lfhEnd + 1 <= headBytes.length
                    ? headBytes.subarray(ctEntry.localHeaderOffset, lfhEnd + 1)
                    : await fetchDriveRange(ctEntry.localHeaderOffset, lfhEnd)
                  : null;
                if (
                  ctSlice &&
                  ctSlice.length >= 30 &&
                  ctSlice[0] === 0x50 &&
                  ctSlice[1] === 0x4b &&
                  ctSlice[2] === 0x03 &&
                  ctSlice[3] === 0x04
                ) {
                  const localFnLen = ctSlice[26] | (ctSlice[27] << 8);
                  const localExLen = ctSlice[28] | (ctSlice[29] << 8);
                  const payloadStart = 30 + localFnLen + localExLen;
                  const payloadEnd = payloadStart + ctEntry.compressedSize;
                  let compressedPayload: Uint8Array | null = null;
                  if (payloadEnd <= ctSlice.length) {
                    compressedPayload = ctSlice.subarray(payloadStart, payloadEnd);
                  } else if (
                    typeof driveSize === 'number' &&
                    ctEntry.localHeaderOffset + payloadEnd <= driveSize
                  ) {
                    compressedPayload = await fetchDriveRange(
                      ctEntry.localHeaderOffset + payloadStart,
                      ctEntry.localHeaderOffset + payloadEnd - 1
                    );
                  }
                  if (compressedPayload && compressedPayload.length === ctEntry.compressedSize) {
                    try {
                      const rawXmlBytes =
                        ctEntry.method === 0
                          ? compressedPayload
                          : ctEntry.method === 8
                          ? inflateRawSync(compressedPayload, { maxOutputLength: 524288 })
                          : null;
                      if (rawXmlBytes) {
                        contentTypesXml = new TextDecoder('utf-8', { fatal: false }).decode(rawXmlBytes);
                      }
                    } catch {
                      contentTypesXml = undefined;
                    }
                  }
                }
              }

              if (!contentTypesXml) {
                await deleteOrphanDriveFile();
                return NextResponse.json(
                  {
                    success: false,
                    error: `Corrupted .${ext.toUpperCase()} rejected: unreadable [Content_Types].xml.`,
                  },
                  { status: 400 }
                );
              }
              const ooxmlErr = inspectOoxmlEntries(
                cdEntries.map((entry) => entry.name),
                ext,
                contentTypesXml
              );
              if (ooxmlErr) {
                await deleteOrphanDriveFile();
                return NextResponse.json(
                  {
                    success: false,
                    error: ooxmlErr.error || 'Uploaded Office document failed structural verification.',
                  },
                  { status: 400 }
                );
              }
              const criticalXmlEntries = cdEntries
                .filter((entry) => {
                  const n = entry.name.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
                  return (
                    (n.endsWith('.rels') || n === 'word/document.xml' || n === 'xl/workbook.xml' || n === 'ppt/presentation.xml') &&
                    entry.compressedSize <= 131072 &&
                    entry.uncompressedSize <= 524288
                  );
                })
                .slice(0, 12);
              for (const xmlEntry of criticalXmlEntries) {
                const canReadEntry =
                  typeof driveSize === 'number' &&
                  xmlEntry.localHeaderOffset >= 0 &&
                  xmlEntry.localHeaderOffset + 30 + xmlEntry.compressedSize <= driveSize;
                if (!canReadEntry) continue;
                const endByte = Math.min(driveSize - 1, xmlEntry.localHeaderOffset + 30 + 512 + xmlEntry.compressedSize - 1);
                const partSlice =
                  endByte + 1 <= headBytes.length
                    ? headBytes.subarray(xmlEntry.localHeaderOffset, endByte + 1)
                    : await fetchDriveRange(xmlEntry.localHeaderOffset, endByte);
                if (
                  partSlice &&
                  partSlice.length >= 30 &&
                  partSlice[0] === 0x50 &&
                  partSlice[1] === 0x4b &&
                  partSlice[2] === 0x03 &&
                  partSlice[3] === 0x04
                ) {
                  const lFnLen = partSlice[26] | (partSlice[27] << 8);
                  const lExLen = partSlice[28] | (partSlice[29] << 8);
                  const pStart = 30 + lFnLen + lExLen;
                  const pEnd = pStart + xmlEntry.compressedSize;
                  if (pEnd <= partSlice.length) {
                    const comp = partSlice.subarray(pStart, pEnd);
                    try {
                      const rawPart =
                        xmlEntry.method === 0
                          ? comp
                          : xmlEntry.method === 8
                          ? inflateRawSync(comp, { maxOutputLength: 524288 })
                          : null;
                      if (rawPart) {
                        const partErr = inspectOoxmlXmlPartSafety(
                          xmlEntry.name,
                          new TextDecoder('utf-8', { fatal: false }).decode(rawPart),
                          ext
                        );
                        if (partErr) {
                          await deleteOrphanDriveFile();
                          return NextResponse.json(
                            {
                              success: false,
                              error: partErr.error || 'Uploaded Office XML failed safety inspection.',
                            },
                            { status: 400 }
                          );
                        }
                      }
                    } catch {}
                  }
                }
              }
            }

            // Deep OLE2 directory verification (.doc / .xls / .ppt) following FAT sector chain
            if (ext === 'doc' || ext === 'xls' || ext === 'ppt') {
              const hasOle2Magic =
                headBytes.length >= 8 &&
                headBytes[0] === 0xd0 &&
                headBytes[1] === 0xcf &&
                headBytes[2] === 0x11 &&
                headBytes[3] === 0xe0 &&
                headBytes[4] === 0xa1 &&
                headBytes[5] === 0xb1 &&
                headBytes[6] === 0x1a &&
                headBytes[7] === 0xe1;
              if (hasOle2Magic) {
                const oleInfo = parseOle2HeaderInfo(headBytes);
                if (!oleInfo) {
                  await deleteOrphanDriveFile();
                  return NextResponse.json(
                    {
                      success: false,
                      error: `Corrupted .${ext.toUpperCase()} OLE2 header rejected.`,
                    },
                    { status: 400 }
                  );
                }
                const dirSlice = await collectOle2DirectoryBytes(
                  headBytes,
                  fetchDriveRange,
                  driveSize
                );
                if (!dirSlice) {
                  await deleteOrphanDriveFile();
                  return NextResponse.json(
                    {
                      success: false,
                      error: `Corrupted .${ext.toUpperCase()} OLE2 structure rejected.`,
                    },
                    { status: 400 }
                  );
                }
                const oleErr = inspectOle2DirectoryBytes(dirSlice, ext);
                if (oleErr) {
                  await deleteOrphanDriveFile();
                  return NextResponse.json(
                    {
                      success: false,
                      error: oleErr.error || 'Uploaded legacy Office document failed security verification.',
                    },
                    { status: 400 }
                  );
                }
              }
            }

            // Deep middle & tail inspection for PDF / Image / HTML / TXT / CSV (> 64 KB)
            if (
              (ext === 'pdf' ||
                sigCheck.category === 'image' ||
                ext === 'html' ||
                ext === 'htm' ||
                ext === 'txt' ||
                ext === 'csv') &&
              typeof driveSize === 'number' &&
              driveSize > headBytes.length
            ) {
              if (ext === 'html' || ext === 'htm') {
                const chunkSize = 4 * 1024 * 1024;
                for (let offset = headBytes.length; offset < driveSize && offset < MAX_HTML_UPLOAD_BYTES; offset += chunkSize) {
                  const chunk = await fetchDriveRange(offset, Math.min(driveSize - 1, offset + chunkSize - 1), chunkSize);
                  if (!chunk || chunk.some((b) => b === 0x00)) {
                    await deleteOrphanDriveFile();
                    return NextResponse.json(
                      {
                        success: false,
                        error: 'Uploaded HTML file failed full-stream integrity verification.',
                      },
                      { status: 400 }
                    );
                  }
                }
              } else {
                const sampleRanges: Array<[number, number]> = [
                  [Math.max(headBytes.length, driveSize - 65536), driveSize - 1],
                ];
                if (driveSize > headBytes.length * 3) {
                  for (const frac of [0.25, 0.5, 0.75]) {
                    const winStart = Math.max(headBytes.length, Math.floor(driveSize * frac) - 32768);
                    const winEnd = Math.min(driveSize - 65537, winStart + 65535);
                    if (winEnd > winStart) {
                      sampleRanges.push([winStart, winEnd]);
                    }
                  }
                }
                const isUtf16Text =
                  (ext === 'txt' || ext === 'csv') &&
                  headBytes.length >= 2 &&
                  ((headBytes[0] === 0xff && headBytes[1] === 0xfe) ||
                    (headBytes[0] === 0xfe && headBytes[1] === 0xff));
                for (const [sStart, sEnd] of sampleRanges) {
                  const sampleBytes = await fetchDriveRange(sStart, sEnd);
                  if (!sampleBytes) continue;
                  const sampleErr =
                    ext === 'pdf'
                      ? inspectPdfSafetyBytes(sampleBytes)
                      : sigCheck.category === 'image'
                      ? inspectImageSafetyBytes(headBytes, sampleBytes)
                      : !isUtf16Text && sampleBytes.some((b) => b === 0x00)
                      ? { valid: false, error: `Invalid .${ext.toUpperCase()} file rejected: binary NUL bytes detected.` }
                      : null;
                  if (sampleErr && !sampleErr.valid) {
                    await deleteOrphanDriveFile();
                    return NextResponse.json(
                      {
                        success: false,
                        error: sampleErr.error || 'Uploaded file failed security inspection and was removed.',
                      },
                      { status: 400 }
                    );
                  }
                }
              }
            }
          } else if (headRes.status >= 500 || headRes.status === 429) {
            await releaseReservedJti();
            return NextResponse.json(
              {
                success: false,
                error: 'Google Drive temporarily failed content verification. Please retry finalization.',
              },
              { status: 502 }
            );
          } else {
            await deleteOrphanDriveFile();
            return NextResponse.json(
              {
                success: false,
                error: 'Unable to verify uploaded file content on Google Drive.',
              },
              { status: headRes.status === 403 || headRes.status === 404 ? 403 : 400 }
            );
          }
        } catch {
          await releaseReservedJti();
          return NextResponse.json(
            {
              success: false,
              error: 'Google Drive content verification timed out or could not be reached. Please retry.',
            },
            { status: 502 }
          );
        }

        let finRes: Response;
        try {
          finRes = await fetch(targetScriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              action: 'finalizeFile',
              fileId: cleanFileId,
              ...(scriptSecret ? { secret: scriptSecret } : {}),
            }),
            redirect: 'follow',
            signal: AbortSignal.timeout(12_000),
          });
        } catch {
          await releaseReservedJti();
          return NextResponse.json(
            {
              success: false,
              retryable: true,
              error: 'Google Apps Script timed out during finalization. Please retry.',
            },
            { status: 502 }
          );
        }
        const finText = await finRes.text();
        if (isGoogleLoginHtml(finText)) {
          await deleteOrphanDriveFile();
          return NextResponse.json(
            {
              success: false,
              error:
                'Google Apps Script requires authorization: set "Who has access" to "Anyone" and deploy.',
            },
            { status: 403 }
          );
        }

        let finJson: { success?: boolean; error?: string; retryable?: boolean; fileUrl?: string; downloadUrl?: string; fileId?: string; fileName?: string } | null = null;
        try {
          finJson = JSON.parse(finText) as { success?: boolean; error?: string; retryable?: boolean; fileUrl?: string; downloadUrl?: string; fileId?: string; fileName?: string };
        } catch {}

        if (!finRes.ok || !finJson || finJson.success !== true) {
          const finErrLower = String(finJson?.error || '').toLowerCase();
          const isTransientAppsScript =
            finRes.status >= 500 ||
            finRes.status === 429 ||
            !finRes.ok ||
            Boolean(finJson?.retryable) ||
            finErrLower.includes('too many times') ||
            finErrLower.includes('timed out') ||
            finErrLower.includes('quota') ||
            finErrLower.includes('rate limit') ||
            finErrLower.includes('service unavailable') ||
            finErrLower.includes('internal error') ||
            finErrLower.includes('temporarily');
          if (isTransientAppsScript) {
            await releaseReservedJti();
            return NextResponse.json(
              {
                success: false,
                retryable: true,
                error: 'Google Drive finalize temporarily failed on Apps Script. Please retry.',
              },
              { status: 502 }
            );
          }
          await deleteOrphanDriveFile();
          return NextResponse.json(
            {
              success: false,
              error: 'Google Drive finalize failed on Apps Script.',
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
        const docProofToken =
          !adminSession && coordSession
            ? createSignedSessionToken(
                'coordinator',
                { id: `docproof:${coordSession.id}:${cleanFileId}` },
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
          ...(docProofToken ? { docProofToken } : {}),
        });
      } catch (finalizeErr) {
        await deleteOrphanDriveFile();
        throw finalizeErr;
      }
    }

    return NextResponse.json(
      {
        success: false,
        error: 'Direct browser-to-Google-Drive upload is required (`action: "init"` or `"finalize"`). File binaries cannot be routed through Vercel.',
      },
      { status: 400 }
    );
  } catch (error: unknown) {
    console.error('API /upload-drive error:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error while connecting to Google Drive.',
      },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  const isStaff = Boolean(await verifyActiveStaffSession(req));
  if (!isStaff) {
    return NextResponse.json({
      status: 'online',
      maxUploadMb: 500,
      service: 'Google Drive Direct PDF Upload Gateway',
    });
  }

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
    const { fileUrl, filePath, fileId, scriptUrl, driveId, rollbackToken, orphanRollbackToken } = parsed.body;
    const candidate =
      typeof fileUrl === 'string' && fileUrl.trim()
        ? fileUrl
        : typeof filePath === 'string' && filePath.trim()
          ? filePath
          : typeof fileId === 'string' && fileId.trim()
            ? `gdrive://${fileId.trim()}`
            : '';
    const client = getSupabaseClient();
    const adminCustomScript = adminSession && typeof scriptUrl === 'string' ? scriptUrl.trim() : '';
    const multiStateAll = adminCustomScript ? await loadMultiDriveState(client, adminSession?.id) : null;
    const isAdminRegisteredCustom = Boolean(
      adminCustomScript && multiStateAll?.drives.some((d) => d.webhookUrl === adminCustomScript)
    );
    let preferredWebhook: string | null = isAdminRegisteredCustom ? adminCustomScript : null;
    if (adminSession && !preferredWebhook && typeof driveId === 'string' && driveId.trim()) {
      const multiState = multiStateAll || (await loadMultiDriveState(client, adminSession.id));
      preferredWebhook = multiState.drives.find((d) => d.id === driveId.trim())?.webhookUrl ?? null;
    }

    let strictWebhookOnly = false;
    if (!adminSession && coordSession) {
      const targetId = extractGoogleDriveFileId(candidate);
      const rollbackPayload =
        typeof rollbackToken === 'string' && rollbackToken
          ? verifySignedSessionToken(rollbackToken, 'coordinator')
          : null;
      const orphanPayload =
        typeof orphanRollbackToken === 'string' && orphanRollbackToken
          ? verifySignedSessionToken(orphanRollbackToken, 'coordinator')
          : null;
      const hasValidRollback = Boolean(
        rollbackPayload && targetId && rollbackPayload.id === `rollback:${coordSession.id}:${targetId}`
      );
      const orphanPrefix = `orphan-rollback:${coordSession.id}:`;
      const orphanIdStr = typeof orphanPayload?.id === 'string' ? orphanPayload.id : '';
      const hasValidOrphanRollback = Boolean(
        orphanPayload && targetId && orphanIdStr.startsWith(orphanPrefix)
      );
      const activeRollbackPayload = hasValidRollback
        ? rollbackPayload
        : hasValidOrphanRollback
        ? orphanPayload
        : null;
      let bypassDbOwnershipWithRollback = false;
      if (activeRollbackPayload?.jti) {
        const freshRollback = await consumeSingleUseTokenPersistent(
          client,
          activeRollbackPayload.jti,
          activeRollbackPayload.exp
        );
        if (!freshRollback) {
          return NextResponse.json(
            { success: false, error: 'Rollback token has already been used.' },
            { status: 403 }
          );
        }
        if (targetId && client) {
          const escId = escapeIlikePattern(targetId);
          const [nExist, pExist, lmExist, lExist] = await Promise.all([
            client.from('notes').select('id').or(`file_url.ilike.%${escId}%,file_path.ilike.%${escId}%`).limit(1),
            client.from('pyqs').select('id').or(`file_url.ilike.%${escId}%,file_path.ilike.%${escId}%`).limit(1),
            client.from('lab_manuals').select('id').or(`file_url.ilike.%${escId}%,file_path.ilike.%${escId}%`).limit(1),
            client.from('lectures').select('id').ilike('link', `%${escId}%`).limit(1),
          ]);
          const isMissingLabRollbackTable =
            lmExist.error &&
            (String(lmExist.error.code || '').toUpperCase() === '42P01' ||
              String(lmExist.error.code || '').toUpperCase() === 'PGRST205' ||
              String(lmExist.error.message || '').toLowerCase().includes('lab_manuals'));
          if (nExist.error || pExist.error || (lmExist.error && !isMissingLabRollbackTable) || lExist.error) {
            return NextResponse.json(
              { success: false, error: 'Database verification failed during rollback check.' },
              { status: 500 }
            );
          }
          const alreadyCommitted =
            (nExist.data?.length || 0) > 0 ||
            (pExist.data?.length || 0) > 0 ||
            (!lmExist.error && (lmExist.data?.length || 0) > 0) ||
            (lExist.data?.length || 0) > 0;
          bypassDbOwnershipWithRollback = !alreadyCommitted;
        }
        // Scope orphan rollback strictly to the Drive slot, folder, and session window from `init`
        if (bypassDbOwnershipWithRollback && !hasValidRollback && hasValidOrphanRollback && targetId) {
          const tailMeta = orphanIdStr.slice(orphanPrefix.length);
          const sepIdx = tailMeta.indexOf(':');
          const boundDriveId = sepIdx >= 0 ? tailMeta.slice(0, sepIdx) : tailMeta;
          const boundFolderId = sepIdx >= 0 ? tailMeta.slice(sepIdx + 1) : '';
          const multiState = await loadMultiDriveState(client);
          const boundDrive = boundDriveId
            ? multiState.drives.find((d) => d.id === boundDriveId) || null
            : null;
          if (!boundDrive) {
            return NextResponse.json(
              { success: false, error: 'Forbidden. Unable to resolve bound Google Drive for rollback.' },
              { status: 403 }
            );
          }
          preferredWebhook = boundDrive.webhookUrl;
          strictWebhookOnly = true;

          // Fail closed: require verified Drive metadata (created inside upload window + inside target folder) before deleting
          let metadataVerified = false;
          try {
            const scriptSecret = (process.env.GOOGLE_DRIVE_SCRIPT_SECRET || '').trim();
            const tokRes = await fetch(boundDrive.webhookUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'text/plain;charset=utf-8' },
              body: JSON.stringify({
                action: 'getTokenAndFolder',
                folderId: boundFolderId || boundDrive.folderId || '',
                ...(scriptSecret ? { secret: scriptSecret } : {}),
              }),
              redirect: 'follow',
              signal: AbortSignal.timeout(8_000),
            });
            const tokJson = (await tokRes.json().catch(() => null)) as {
              success?: boolean;
              accessToken?: string;
            } | null;
            if (tokJson?.success && tokJson.accessToken) {
              const metaRes = await fetch(
                `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(targetId)}?fields=id,createdTime,parents`,
                {
                  headers: { Authorization: `Bearer ${tokJson.accessToken}` },
                  signal: AbortSignal.timeout(8_000),
                }
              );
              if (metaRes.ok) {
                const fMeta = (await metaRes.json().catch(() => null)) as {
                  createdTime?: string;
                  parents?: string[];
                } | null;
                const cMs = fMeta?.createdTime ? Date.parse(fMeta.createdTime) : NaN;
                const tokMs = typeof orphanPayload?.iat === 'number' ? orphanPayload.iat * 1000 : NaN;
                const fParents = Array.isArray(fMeta?.parents) ? fMeta.parents : [];
                const folderOk = !boundFolderId || fParents.includes(boundFolderId);
                if (Number.isFinite(cMs) && Number.isFinite(tokMs) && cMs >= tokMs - 30_000 && folderOk) {
                  metadataVerified = true;
                }
              }
            }
          } catch {}
          if (!metadataVerified) {
            return NextResponse.json(
              { success: false, error: 'Forbidden. Unable to verify file metadata within this upload session.' },
              { status: 403 }
            );
          }
        }
      }

      if (!bypassDbOwnershipWithRollback) {
        if (!targetId || !client) {
          return NextResponse.json(
            { success: false, error: 'Forbidden. Cannot verify document ownership for Drive deletion.' },
            { status: 403 }
          );
        }

        const escapedTargetId = escapeIlikePattern(targetId);
        const [notesAll, pyqsAll, labManualsAll, lecturesAll] = await Promise.all([
          fetchAllRowsPaginated(() =>
            client
              .from('notes')
              .select('id, year, branch, file_url, file_path')
              .or(`file_url.ilike.%${escapedTargetId}%,file_path.ilike.%${escapedTargetId}%`)
              .order('id', { ascending: true })
          ),
          fetchAllRowsPaginated(() =>
            client
              .from('pyqs')
              .select('id, year, branch, file_url, file_path')
              .or(`file_url.ilike.%${escapedTargetId}%,file_path.ilike.%${escapedTargetId}%`)
              .order('id', { ascending: true })
          ),
          fetchAllRowsPaginated(() =>
            client
              .from('lab_manuals')
              .select('id, year, branch, file_url, file_path')
              .or(`file_url.ilike.%${escapedTargetId}%,file_path.ilike.%${escapedTargetId}%`)
              .order('id', { ascending: true })
          ),
          fetchAllRowsPaginated(() =>
            client
              .from('lectures')
              .select('id, year, branch, link')
              .ilike('link', `%${escapedTargetId}%`)
              .order('id', { ascending: true })
          ),
        ]);

        const isMissingLabTable =
          labManualsAll.error &&
          (String(labManualsAll.error.code || '').toUpperCase() === '42P01' ||
            String(labManualsAll.error.code || '').toUpperCase() === 'PGRST205' ||
            String(labManualsAll.error.message || '').toLowerCase().includes('lab_manuals'));

        if (notesAll.error || pyqsAll.error || (labManualsAll.error && !isMissingLabTable) || lecturesAll.error) {
          console.error(
            'Upload-drive DELETE reference lookup error:',
            notesAll.error || pyqsAll.error || labManualsAll.error || lecturesAll.error
          );
          return NextResponse.json(
            { success: false, error: 'Failed to verify document ownership for Drive deletion.' },
            { status: 500 }
          );
        }

        const matchingRows = [
          ...(notesAll.data || []),
          ...(pyqsAll.data || []),
          ...(labManualsAll.error ? [] : labManualsAll.data || []),
          ...(lecturesAll.data || []).map((l) => ({
            year: l.year as string | undefined,
            branch: l.branch as string | undefined,
            file_url: l.link as string | null | undefined,
            file_path: null as string | null,
          })),
        ].filter(
          (r) =>
            extractGoogleDriveFileId(r.file_url) === targetId ||
            extractGoogleDriveFileId(r.file_path) === targetId
        );

        const ownsFile = matchingRows.some(
          (r) =>
            r.year === coordSession.year &&
            coordSession.branch &&
            isBranchMatch(r.branch || '', coordSession.branch)
        );
        const sharedElsewhere = matchingRows.some(
          (r) =>
            r.year !== coordSession.year ||
            !coordSession.branch ||
            !isBranchMatch(r.branch || '', coordSession.branch)
        );

        if (!ownsFile || sharedElsewhere) {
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
      preferredWebhook,
      strictWebhookOnly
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
  } catch {
    return NextResponse.json(
      { success: false, error: 'Error deleting file from Google Drive.' },
      { status: 500 }
    );
  }
}
