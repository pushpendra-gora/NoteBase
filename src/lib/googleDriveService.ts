/**
 * Google Drive Cloud Storage Service
 * Handles direct browser-to-Google-Drive resumable uploads (up to 500 MB) without routing file binaries through Vercel.
 * Only validated PDF, Image, HTML, PowerPoint, Excel, and TXT files are permitted.
 * NOTE: Files are stored ONLY in Google Drive; Supabase stores only table metadata & public URLs.
 */

import { validateUploadFileClient } from './fileValidation';

const RESUMABLE_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB (32 * 256 KB, required multiple of 256 KB)

export type UploadProgressStage =
  | 'validating'
  | 'initializing'
  | 'uploading'
  | 'finalizing'
  | 'complete';

export interface UploadProgressDetail {
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  stage: UploadProgressStage;
  stageLabel: string;
}

// Updated Google Apps Script template supporting direct 500 MB browser-to-Drive resumable uploads + delete + legacy fallback
export const GOOGLE_APPS_SCRIPT_TEMPLATE = `// ====================================================================
// NoteBase - Google Drive PDF Upload Web App (Direct 500MB Support)
// ====================================================================
// Instructions:
// 1. Open Google Drive -> Click New -> More -> Google Apps Script
// 2. Paste this entire code into the editor (replace existing code)
// 3. Project Settings -> Script Properties -> Add:
//    Property: NOTEBASE_SCRIPT_SECRET   Value: <random 32+ char secret matching Vercel GOOGLE_DRIVE_SCRIPT_SECRET>
// 4. Click "Deploy" (top right) -> "Manage deployments" -> Edit (pencil) -> New version (or "New deployment")
// 5. Select type: "Web app"
// 6. Execute as: "Me" (your Google account)
// 7. Who has access: "Anyone"
// 8. Click "Deploy" -> Authorize access
// 9. Copy the "Web app URL" (/exec) and add it in Vercel Env Vars or Admin Statistics!
// ====================================================================

function verifyCallerSecret(providedSecret) {
  var expected = PropertiesService.getScriptProperties().getProperty('NOTEBASE_SCRIPT_SECRET');
  if (!expected || String(expected).trim() === '') {
    return false;
  }
  var a = String(providedSecret || '');
  var b = String(expected);
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function resolveTargetFolder(folderId) {
  if (folderId && String(folderId).trim() !== "") {
    var raw = String(folderId).trim();
    var folderMatch = raw.match(/\\/folders\\/([a-zA-Z0-9_-]+)/) || raw.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    var cleanId = folderMatch && folderMatch[1] ? folderMatch[1] : raw;
    return DriveApp.getFolderById(cleanId);
  }
  var folderName = "NoteBase Uploads";
  var folders = DriveApp.getFoldersByName(folderName);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(folderName);
}

function doPost(e) {
  try {
    var rawData = e.postData.contents;
    var data = JSON.parse(rawData);

    if (!verifyCallerSecret(data && data.secret)) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: "Unauthorized caller"
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 1. Issue short-lived Drive OAuth token + resolved Folder ID strictly to NoteBase Server (for direct 500MB browser upload)
    if (data.action === 'getTokenAndFolder') {
      var targetFolder = resolveTargetFolder(data.folderId);
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        accessToken: ScriptApp.getOAuthToken(),
        folderId: targetFolder.getId()
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 1b. Read Google Drive storage quota (fallback if Drive REST v3 about endpoint is unavailable)
    if (data.action === 'getStorageQuota') {
      var limitBytes = Number(DriveApp.getStorageLimit() || 0);
      var usedBytes = Number(DriveApp.getStorageUsed() || 0);
      var freeBytes = limitBytes > 0 ? Math.max(0, limitBytes - usedBytes) : 0;
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        limitBytes: limitBytes,
        usedBytes: usedBytes,
        freeBytes: freeBytes
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 2. Finalize directly-uploaded file permissions so Students can view & download
    if (data.action === 'finalizeFile') {
      if (!data.fileId || String(data.fileId).trim() === "") {
        return ContentService.createTextOutput(JSON.stringify({
          success: false,
          error: "Missing fileId for finalizeFile"
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var fId = String(data.fileId).trim();
      var uploadedFile = DriveApp.getFileById(fId);
      try {
        uploadedFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      } catch (shareErr) {
        // Ignore if domain policy blocks individual file sharing
      }
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        fileId: fId,
        fileName: uploadedFile.getName(),
        fileUrl: "https://drive.google.com/file/d/" + fId + "/view?usp=sharing",
        downloadUrl: "https://drive.google.com/uc?export=download&id=" + fId,
        created_at: new Date().toISOString()
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 3. Handle Delete Request from NoteBase Admin / Coordinator
    if (data.action === 'delete') {
      if (!data.fileId || String(data.fileId).trim() === "") {
        return ContentService.createTextOutput(JSON.stringify({
          success: false,
          error: "Missing fileId for deletion"
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var targetId = String(data.fileId).trim();
      var targetFile = DriveApp.getFileById(targetId);
      try {
        targetFile.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
      } catch (shareErr) {}
      try {
        var parents = targetFile.getParents();
        while (parents.hasNext()) {
          parents.next().removeFile(targetFile);
        }
      } catch (parentErr) {}
      targetFile.setTrashed(true);
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        deleted: true,
        deletedFileId: targetId
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 4. Legacy Small-File Base64 Upload Fallback
    var decoded = Utilities.base64Decode(data.base64);
    var blob = Utilities.newBlob(decoded, data.mimeType || 'application/pdf', data.fileName || 'document.pdf');
    var folder = resolveTargetFolder(data.folderId);
    var file = folder.createFile(blob);
    var fileId = file.getId();
    var fileName = file.getName();

    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (shareErr) {}

    return ContentService.createTextOutput(JSON.stringify({
      success: true,
      fileId: fileId,
      fileName: fileName,
      fileUrl: "https://drive.google.com/file/d/" + fileId + "/view?usp=sharing",
      downloadUrl: "https://drive.google.com/uc?export=download&id=" + fileId,
      created_at: new Date().toISOString()
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      success: false,
      error: err.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

function doGet(e) {
  return ContentService.createTextOutput(JSON.stringify({
    status: "online",
    message: "Google Drive Upload Web App (Direct 500MB Ready) is active."
  })).setMimeType(ContentService.MimeType.JSON);
}
`;

export function isGoogleDriveConfigured(): boolean {
  if (typeof window === 'undefined') {
    return Boolean(
      process.env.GOOGLE_DRIVE_WEBHOOK_URL ||
      process.env.GDRIVE_WEBHOOK_URL
    );
  }
  try {
    return localStorage.getItem('notebase_gdrive_server_configured') === 'true';
  } catch {
    return false;
  }
}

function uploadChunkWithProgress(
  uploadUrl: string,
  chunk: Blob,
  start: number,
  end: number,
  totalSize: number,
  mimeType: string,
  onChunkProgress: (loadedInChunk: number) => void
): Promise<{ status: number; responseText: string; rangeHeader: string | null }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.timeout = 120_000;
    xhr.setRequestHeader('Content-Type', mimeType || 'application/pdf');
    xhr.setRequestHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        onChunkProgress(Math.min(chunk.size, evt.loaded));
      }
    };

    xhr.onload = () => {
      let rangeHeader: string | null = null;
      try {
        rangeHeader = xhr.getResponseHeader('Range');
      } catch {}
      resolve({ status: xhr.status, responseText: xhr.responseText || '', rangeHeader });
    };

    xhr.onerror = () => {
      reject(new Error('Network/CORS error while uploading directly to Google Drive.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Upload chunk timed out while transferring to Google Drive. Please check your connection and retry.'));
    };

    xhr.onabort = () => {
      reject(new Error('Google Drive upload was aborted.'));
    };

    xhr.send(chunk);
  });
}

export let lastGoogleDriveError: string = '';

/**
 * Uploads a validated file directly from the browser to Google Drive (up to 500 MB, zero file bytes sent to Vercel):
 * 1. Requests a short-lived Google Drive resumable upload session URI from `/api/upload-drive` (`action: 'init'`, metadata only).
 * 2. Streams the file bytes directly from browser -> Google Drive (`googleapis.com`) in 8 MB chunks via XHR.
 * 3. Calls `/api/upload-drive` (`action: 'finalize'`) to apply share permissions and return public view/download links.
 */
export async function uploadPdfToGoogleDrive(
  file: File,
  folderId?: string,
  driveId?: string,
  onProgress?: (percent: number) => void,
  onProgressDetail?: (detail: UploadProgressDetail) => void
): Promise<{
  success: boolean;
  fileUrl: string;
  downloadUrl: string;
  fileId: string;
  driveUsedId?: string | null;
  driveUsedName?: string;
  rollbackToken?: string;
  docProofToken?: string;
  error?: string;
}> {
  lastGoogleDriveError = '';
  const totalBytes = file?.size || 0;
  const emitProgress = (
    percent: number,
    loadedBytes: number,
    stage: UploadProgressStage,
    stageLabel: string
  ) => {
    const clampedPct = Math.max(0, Math.min(100, Math.round(percent)));
    onProgress?.(clampedPct);
    onProgressDetail?.({
      percent: clampedPct,
      loadedBytes: Math.min(totalBytes, Math.max(0, loadedBytes)),
      totalBytes,
      stage,
      stageLabel,
    });
  };

  let uploadedDriveFileId = '';
  try {
    emitProgress(1, 0, 'validating', 'Verifying file format & security signature...');
    const validation = await validateUploadFileClient(file);
    if (!validation.valid) {
      throw new Error(validation.error || 'Invalid file. Only PDF, Image, and HTML files are allowed.');
    }

    const resolvedMime = validation.canonicalMime || file.type || 'application/pdf';

    emitProgress(3, 0, 'initializing', 'Connecting directly to Google Drive...');

    // Step 1: Initialize Resumable Upload Session on server (metadata only, ZERO file bytes sent to Vercel)
    const initRes = await fetch('/api/upload-drive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'init',
        fileName: file.name,
        mimeType: resolvedMime,
        fileSize: file.size,
        folderId: folderId || undefined,
        driveId: driveId || undefined,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
      }),
    });

    const initData = await initRes.json().catch(() => ({}));

    if (initRes.ok && initData?.success && initData?.uploadUrl) {
      const uploadUrl = String(initData.uploadUrl);
      if (!uploadUrl.startsWith('https://www.googleapis.com/')) {
        throw new Error('Server returned an untrusted Google Drive upload URL.');
      }
      const mimeType = resolvedMime;
      const totalSize = file.size;

      // Step 2: Upload binary chunks directly to Google Drive (bypasses Vercel completely!)
      uploadedDriveFileId = '';
      let offset = 0;
      let stalled308Count = 0;

      while (offset < totalSize) {
        const end = Math.min(offset + RESUMABLE_CHUNK_BYTES - 1, totalSize - 1);
        const chunk = file.slice(offset, end + 1);
        const chunkBaseOffset = offset;

        const { status, responseText, rangeHeader } = await uploadChunkWithProgress(
          uploadUrl,
          chunk,
          offset,
          end,
          totalSize,
          mimeType,
          (loadedInChunk) => {
            const loaded = Math.min(totalSize, chunkBaseOffset + loadedInChunk);
            const pct = Math.min(96, Math.max(4, Math.round((loaded / totalSize) * 92) + 4));
            emitProgress(pct, loaded, 'uploading', 'Uploading directly to Google Drive...');
          }
        );

        if (status === 308) {
          const rangeMatch = rangeHeader?.match(/bytes=0-(\d+)/i);
          const committedEnd = rangeMatch?.[1] ? parseInt(rangeMatch[1], 10) : NaN;
          if (Number.isFinite(committedEnd) && committedEnd >= offset) {
            offset = committedEnd + 1;
            stalled308Count = 0;
            const pct = Math.min(96, Math.round((offset / totalSize) * 92) + 4);
            emitProgress(pct, offset, 'uploading', 'Uploading directly to Google Drive...');
            continue;
          }
          if (rangeHeader === null) {
            if (end < totalSize - 1) {
              // Browser CORS hides the Range header on 308 responses for intermediate chunks.
              // Advance once on HTTP 308 instead of re-uploading every chunk 3 times.
              offset = end + 1;
              stalled308Count = 0;
              const pct = Math.min(96, Math.round((offset / totalSize) * 92) + 4);
              emitProgress(pct, offset, 'uploading', 'Uploading directly to Google Drive...');
              continue;
            }
            if (stalled308Count < 2) {
              stalled308Count += 1;
              continue;
            }
            throw new Error('Google Drive did not finalize the final upload chunk. Please try again.');
          }
          throw new Error('Google Drive did not commit upload chunk cleanly. Please try again.');
        }

        if (status === 200 || status === 201) {
          let parsed: { id?: string } | null = null;
          try {
            parsed = JSON.parse(responseText) as { id?: string };
          } catch {}
          uploadedDriveFileId = String(parsed?.id || '');
          break;
        }

        let errDetail = `Google Drive upload failed (HTTP ${status})`;
        try {
          const parsedErr = JSON.parse(responseText);
          const errReason = String(parsedErr?.error?.errors?.[0]?.reason || '').toLowerCase();
          const errMsg = String(parsedErr?.error?.message || '');
          if (errReason.includes('storagequotaexceeded') || errMsg.toLowerCase().includes('quota')) {
            errDetail = 'This Google Drive storage quota is full! Add or switch to a New Drive in Admin -> Statistics.';
          } else if (errMsg) {
            errDetail = errMsg;
          }
        } catch {}
        throw new Error(errDetail);
      }

      if (!uploadedDriveFileId) {
        throw new Error('Google Drive did not return a valid File ID after upload.');
      }

      emitProgress(98, totalSize, 'finalizing', 'Finalizing Google Drive permissions...');

      // Step 3: Finalize file permissions (Anyone with link -> View) via Apps Script (with 1 automatic retry on transient errors)
      let finRes: Response | null = null;
      let finData: {
        success?: boolean;
        retryable?: boolean;
        error?: string;
        fileUrl?: string;
        downloadUrl?: string;
        fileId?: string;
        driveUsedId?: string | null;
        driveUsedName?: string;
        rollbackToken?: string;
        docProofToken?: string;
      } = {};
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          finRes = await fetch('/api/upload-drive', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'finalize',
              fileId: uploadedDriveFileId,
              driveId: initData.driveUsedId || driveId || undefined,
              uploadInitToken: initData.uploadInitToken || undefined,
            }),
          });
          finData = (await finRes.json().catch(() => ({}))) as typeof finData;
          if (finRes.ok && finData?.success) {
            break;
          }
          const canRetry = Boolean(finData?.retryable) || finRes.status >= 500 || finRes.status === 429;
          if (attempt === 0 && canRetry) {
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
          break;
        } catch (finNetErr: unknown) {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
          finRes = null;
          finData = {
            error:
              finNetErr instanceof Error && finNetErr.message
                ? finNetErr.message
                : 'Network error while finalizing Google Drive permissions.',
          };
        }
      }

      if (!finRes || !finRes.ok || !finData?.success) {
        if (uploadedDriveFileId) {
          await rollbackOrphanDriveUpload(
            undefined,
            `gdrive://${uploadedDriveFileId}`,
            finData?.rollbackToken,
            initData?.orphanRollbackToken,
            initData?.driveUsedId || driveId
          );
        }
        throw new Error(
          finData?.error || `Failed to finalize Google Drive sharing permissions${finRes ? ` (Status ${finRes.status})` : ''}.`
        );
      }

      emitProgress(100, totalSize, 'complete', 'Google Drive upload complete!');

      return {
        success: true,
        fileUrl: finData.fileUrl || `https://drive.google.com/file/d/${uploadedDriveFileId}/view?usp=sharing`,
        downloadUrl: finData.downloadUrl || `https://drive.google.com/uc?export=download&id=${uploadedDriveFileId}`,
        fileId: finData.fileId || uploadedDriveFileId,
        driveUsedId: finData.driveUsedId || initData.driveUsedId || null,
        driveUsedName: finData.driveUsedName || initData.driveUsedName || 'Active Drive',
        rollbackToken: finData.rollbackToken,
        docProofToken: finData.docProofToken,
      };
    }

    if (initData?.needsScriptUpdate) {
      throw new Error(
        'Please re-deploy the updated Google Apps Script (from Admin -> Statistics -> View / Copy Setup Script) so files upload directly to Google Drive.'
      );
    }

    throw new Error(initData?.error || `Failed to initialize Google Drive upload (Status ${initRes.status}).`);
  } catch (error: unknown) {
    const msg = error instanceof Error && error.message ? error.message : 'Failed to upload to Google Drive';
    lastGoogleDriveError = msg;
    console.error('Google Drive Upload Error:', msg);
    return {
      success: false,
      fileUrl: '',
      downloadUrl: '',
      fileId: uploadedDriveFileId || '',
      error: msg,
    };
  }
}

/**
 * Uploads a PDF exclusively to Google Drive (up to 500 MB directly from browser).
 */
export async function uploadUnifiedPdf(
  file: File,
  _folderPath?: string,
  metadata?: {
    title?: string;
    year?: string;
    branch?: string;
    semester?: string;
    onProgress?: (percent: number) => void;
    onProgressDetail?: (detail: UploadProgressDetail) => void;
  }
): Promise<{
  publicUrl: string;
  filePath: string;
  storageType: 'gdrive';
  rollbackToken?: string;
  docProofToken?: string;
  error?: string;
} | null> {
  try {
    const gdriveResult = await uploadPdfToGoogleDrive(
      file,
      undefined,
      undefined,
      metadata?.onProgress,
      metadata?.onProgressDetail
    );
    if (gdriveResult.success && gdriveResult.fileUrl) {
      return {
        publicUrl: gdriveResult.fileUrl,
        filePath: `gdrive://${gdriveResult.fileId}`,
        storageType: 'gdrive',
        rollbackToken: gdriveResult.rollbackToken,
        docProofToken: gdriveResult.docProofToken,
      };
    }
    lastGoogleDriveError = gdriveResult.error || 'Failed to upload to Google Drive';
    console.error('Google Drive upload error:', lastGoogleDriveError);
  } catch (gdriveErr: unknown) {
    lastGoogleDriveError =
      gdriveErr instanceof Error && gdriveErr.message ? gdriveErr.message : 'Google Drive upload exception';
    console.error('Google Drive upload exception:', lastGoogleDriveError);
  }

  return null;
}

export async function rollbackOrphanDriveUpload(
  fileUrl?: string,
  filePath?: string,
  rollbackToken?: string,
  orphanRollbackToken?: string,
  driveId?: string | null
): Promise<void> {
  if (!fileUrl && !filePath) return;
  try {
    await fetch('/api/upload-drive', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileUrl,
        filePath,
        rollbackToken,
        ...(orphanRollbackToken ? { orphanRollbackToken } : {}),
        ...(driveId ? { driveId } : {}),
      }),
    });
  } catch {
    // Best-effort cleanup
  }
}

export async function deleteDocumentEverywhere(params: {
  id: string;
  type?: 'Notes' | 'PYQ' | 'PYQs' | 'Lab Manual';
  fileUrl?: string;
  filePath?: string;
  skipCount?: boolean;
  supabaseCreds?: { url?: string; key?: string };
  supabaseFallback?: () => Promise<boolean>;
}): Promise<{
  success: boolean;
  driveDeleted: boolean;
  driveAttempted: boolean;
  driveNeedsScriptUpdate?: boolean;
  driveError?: string;
  error?: string;
}> {
  const { id, type, fileUrl, filePath, skipCount } = params;
  const query = new URLSearchParams({ id });
  if (type) query.set('type', type);
  if (fileUrl) query.set('fileUrl', fileUrl);
  if (filePath) query.set('filePath', filePath);
  if (skipCount) query.set('skipCount', '1');

  try {
    const res = await fetch(`/api/documents?${query.toString()}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (res.ok && data?.success) {
      return {
        success: true,
        driveDeleted: Boolean(data.driveDeleted),
        driveAttempted: Boolean(data.driveAttempted),
        driveNeedsScriptUpdate: Boolean(data.driveNeedsScriptUpdate),
        driveError: data.driveError,
      };
    }
    return {
      success: false,
      driveDeleted: false,
      driveAttempted: false,
      error: data?.error || `Server delete failed (${res.status})`,
    };
  } catch (err: unknown) {
    return {
      success: false,
      driveDeleted: false,
      driveAttempted: false,
      error: err instanceof Error && err.message ? err.message : 'Network error while deleting document.',
    };
  }
}
