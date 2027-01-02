import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/supabase';
import {
  consumePersistentRateLimitSlot,
  getClientIp,
} from '@/lib/serverAuth';
import { extractGoogleDriveFileId } from '@/lib/serverDrive';
import { detectPreviewFileCategory, getFileExtension, isAllowedExtension } from '@/lib/fileValidation';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_RELAY_BYTES = 25 * 1024 * 1024; // 25 MB cap per cached browser file
const MAX_REDIRECTS = 6;
const RELAY_RATE_WINDOW_MS = 5 * 60 * 1000;
const RELAY_MAX_REQUESTS = 80;

function getConfiguredSupabaseHost(): string | null {
  try {
    const raw = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
    if (!raw) return null;
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isAllowedUpstreamUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    const h = parsed.hostname.toLowerCase();
    const configuredSupabaseHost = getConfiguredSupabaseHost();
    return (
      h === 'drive.google.com' ||
      h === 'drive.usercontent.google.com' ||
      h === 'docs.google.com' ||
      h === 'docs.googleusercontent.com' ||
      /^lh\d+\.googleusercontent\.com$/.test(h) ||
      /^doc-[a-z0-9-]+\.googleusercontent\.com$/.test(h) ||
      Boolean(configuredSupabaseHost && h === configuredSupabaseHost)
    );
  } catch {
    return false;
  }
}

function extractDriveConfirmUrl(html: string, driveId: string): string | null {
  const inputRegex = /<input\b([^>]*)>/gi;
  const nameRegex = /\bname\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i;
  const valRegex = /\bvalue\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i;
  let confirm = '';
  let uuid = '';
  let atToken = '';
  let m: RegExpExecArray | null;
  while ((m = inputRegex.exec(html)) !== null) {
    const attrs = m[1] || '';
    const nm = nameRegex.exec(attrs);
    const vm = valRegex.exec(attrs);
    if (!nm || !vm) continue;
    const name = (nm[1] || nm[2] || '').trim().toLowerCase();
    const val = (vm[1] || vm[2] || '').trim();
    if (name === 'confirm') confirm = val;
    else if (name === 'uuid') uuid = val;
    else if (name === 'at') atToken = val;
  }
  if (!confirm) {
    const linkMatch = html.match(/href\s*=\s*["']([^"']*confirm=[^"']+)["']/i);
    if (linkMatch?.[1]) {
      const decodedHref = linkMatch[1].replace(/&amp;/g, '&');
      try {
        const resolved = new URL(decodedHref, 'https://drive.usercontent.google.com');
        const resolvedHost = resolved.hostname.toLowerCase();
        if (resolvedHost === 'google.com' || resolvedHost.endsWith('.google.com')) {
          return resolved.toString();
        }
      } catch {}
    }
    return null;
  }
  let url = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=${encodeURIComponent(confirm)}`;
  if (uuid) url += `&uuid=${encodeURIComponent(uuid)}`;
  if (atToken) url += `&at=${encodeURIComponent(atToken)}`;
  return url;
}

function looksLikeDriveErrorHtml(text: string, isHtmlDoc = false): boolean {
  const lower = text.toLowerCase();
  const hasGoogleAuthOrPortalMarker =
    lower.includes('accounts.google.com/servicelogin') ||
    lower.includes('sign in - google accounts') ||
    lower.includes('<title>google drive') ||
    lower.includes('drive.google.com');
  if (isHtmlDoc) {
    return (
      hasGoogleAuthOrPortalMarker &&
      (lower.includes('servicelogin') ||
        lower.includes('sign in - google accounts') ||
        lower.includes('virus scan warning') ||
        lower.includes('quota exceeded') ||
        lower.includes('you need access') ||
        lower.includes('request access') ||
        lower.includes('file you have requested does not exist'))
    );
  }
  return (
    lower.includes('accounts.google.com') ||
    lower.includes('servicelogin') ||
    lower.includes('sign in - google accounts') ||
    lower.includes('virus scan warning') ||
    lower.includes('quota exceeded') ||
    lower.includes('you need access') ||
    lower.includes('request access') ||
    lower.includes('file you have requested does not exist')
  );
}

/**
 * Verified browser cache relay: fetches ONLY registered Supabase document files
 * (never arbitrary URLs) up to 25 MB so Web browsers can save TXT, CSV, Excel,
 * PPTX, HTML, Image, and PDF files offline in IndexedDB when Drive blocks CORS.
 */
export async function GET(req: NextRequest) {
  try {
    const client = getSupabaseClient();
    const rateKey = `preview-relay:${getClientIp(req)}`;
    const rateCheck = await consumePersistentRateLimitSlot(
      client,
      rateKey,
      RELAY_MAX_REQUESTS,
      RELAY_RATE_WINDOW_MS
    );
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many cache requests. Please wait a few minutes.' },
        { status: 429, headers: { 'Retry-After': String(rateCheck.retryAfterSec) } }
      );
    }

    const { searchParams } = new URL(req.url);
    const docId = (searchParams.get('docId') || '').trim();
    const queryExpected = (searchParams.get('expected') || '').trim().toLowerCase();

    if (!docId || !/^[a-zA-Z0-9._-]{1,120}$/.test(docId)) {
      return NextResponse.json({ success: false, error: 'Valid docId is required.' }, { status: 400 });
    }

    if (!client) {
      return NextResponse.json({ success: false, error: 'Database unavailable.' }, { status: 503 });
    }

    let sourceUrl = '';
    let docTitle = '';
    let docPath = '';
    for (const table of ['notes', 'pyqs', 'lab_manuals'] as const) {
      const { data, error } = await client
        .from(table)
        .select('id, title, file_url, file_path')
        .eq('id', docId)
        .limit(1)
        .maybeSingle();
      if (!error && data) {
        sourceUrl = String(data.file_url || data.file_path || '').trim();
        docPath = String(data.file_path || '').trim();
        docTitle = String(data.title || '').trim();
        break;
      }
    }

    if (!sourceUrl) {
      return NextResponse.json({ success: false, error: 'Document not found.' }, { status: 404 });
    }

    const dbCategory = detectPreviewFileCategory(docTitle, sourceUrl, docPath);
    const titleExt = getFileExtension(docTitle);
    const urlExt = getFileExtension(sourceUrl);
    const pathExt = getFileExtension(docPath);
    const dbExt =
      (titleExt && isAllowedExtension(titleExt) ? titleExt : '') ||
      (urlExt && isAllowedExtension(urlExt) ? urlExt : '') ||
      (pathExt && isAllowedExtension(pathExt) ? pathExt : '');
    const safeQueryFallback =
      queryExpected && queryExpected !== 'csv' && queryExpected !== 'excel'
        ? queryExpected
        : dbCategory;
    const expectedCategory =
      dbCategory === 'excel' && dbExt === 'csv'
        ? 'csv'
        : dbExt || dbCategory !== 'pdf'
        ? dbCategory
        : safeQueryFallback;

    const workspaceExportUrl = (() => {
      try {
        const parsed = new URL(sourceUrl);
        if (parsed.hostname.toLowerCase() !== 'docs.google.com') return null;
        const sheetMatch = parsed.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
        if (sheetMatch?.[1]) {
          return `https://docs.google.com/spreadsheets/d/${sheetMatch[1]}/export?format=xlsx`;
        }
        const slideMatch = parsed.pathname.match(/\/presentation\/d\/([a-zA-Z0-9_-]+)/);
        if (slideMatch?.[1]) {
          return `https://docs.google.com/presentation/d/${slideMatch[1]}/export?format=pptx`;
        }
        const docMatch = parsed.pathname.match(/\/document\/d\/([a-zA-Z0-9_-]+)/);
        if (docMatch?.[1]) {
          return `https://docs.google.com/document/d/${docMatch[1]}/export?format=pdf`;
        }
      } catch {}
      return null;
    })();

    const driveId = workspaceExportUrl ? null : extractGoogleDriveFileId(sourceUrl);
    const candidates: string[] = workspaceExportUrl
      ? [workspaceExportUrl]
      : driveId
      ? [
          `https://drive.usercontent.google.com/download?id=${driveId}&export=download&confirm=t`,
          `https://drive.google.com/uc?export=download&id=${driveId}&confirm=t`,
        ]
      : isAllowedUpstreamUrl(sourceUrl)
      ? [sourceUrl]
      : [];

    if (candidates.length === 0) {
      return NextResponse.json({ success: false, error: 'Unsupported document host.' }, { status: 400 });
    }

    for (const startUrl of candidates) {
      let currentUrl = startUrl;
      for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
        if (!isAllowedUpstreamUrl(currentUrl)) break;
        try {
          const upstream = await fetch(currentUrl, {
            method: 'GET',
            redirect: 'manual',
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
            },
            signal: AbortSignal.timeout(20_000),
          });

          if (
            upstream.status === 301 ||
            upstream.status === 302 ||
            upstream.status === 303 ||
            upstream.status === 307 ||
            upstream.status === 308
          ) {
            const loc = upstream.headers.get('location');
            await upstream.body?.cancel().catch(() => {});
            if (!loc) break;
            const nextUrl = new URL(loc, currentUrl).toString();
            if (!isAllowedUpstreamUrl(nextUrl)) break;
            currentUrl = nextUrl;
            continue;
          }

          if (!upstream.ok) {
            await upstream.body?.cancel().catch(() => {});
            break;
          }

          const declaredLen = Number(upstream.headers.get('content-length') || 0);
          if (Number.isFinite(declaredLen) && declaredLen > MAX_RELAY_BYTES) {
            await upstream.body?.cancel().catch(() => {});
            return NextResponse.json(
              { success: false, error: 'File exceeds 25 MB browser cache relay limit.' },
              { status: 413 }
            );
          }

          const reader = upstream.body?.getReader();
          if (!reader) break;
          const chunks: Uint8Array[] = [];
          let totalBytes = 0;
          let tooLarge = false;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                totalBytes += value.byteLength;
                if (totalBytes > MAX_RELAY_BYTES) {
                  tooLarge = true;
                  await reader.cancel().catch(() => {});
                  break;
                }
                chunks.push(value);
              }
            }
          } catch (readErr) {
            await reader.cancel().catch(() => {});
            throw readErr;
          } finally {
            try {
              reader.releaseLock();
            } catch {}
          }
          if (tooLarge) {
            return NextResponse.json(
              { success: false, error: 'File exceeds 25 MB browser cache relay limit.' },
              { status: 413 }
            );
          }
          if (totalBytes === 0) break;

          const merged = new Uint8Array(totalBytes);
          let offset = 0;
          for (const c of chunks) {
            merged.set(c, offset);
            offset += c.byteLength;
          }

          const rawCt = (upstream.headers.get('content-type') || 'application/octet-stream')
            .split(';')[0]
            .trim()
            .toLowerCase();
          const headSlice = merged.slice(0, 4096);
          const headStr = new TextDecoder('utf-8', { fatal: false }).decode(headSlice);
          const headAsciiStart = new TextDecoder('latin1')
            .decode(merged.slice(0, 128))
            .replace(/^\xef\xbb\xbf/, '')
            .trimStart();
          const trimmedLower = headStr.replace(/^\ufeff/, '').trimStart().slice(0, 128).toLowerCase();
          const looksHtml =
            rawCt.includes('html') ||
            trimmedLower.startsWith('<!doctype html') ||
            trimmedLower.startsWith('<html');

          if (looksHtml && (driveId || workspaceExportUrl)) {
            const fullHtml =
              merged.byteLength <= 2 * 1024 * 1024
                ? new TextDecoder('utf-8', { fatal: false }).decode(merged)
                : headStr;
            if (driveId) {
              const confirmUrl = extractDriveConfirmUrl(fullHtml, driveId);
              if (
                confirmUrl &&
                confirmUrl !== currentUrl &&
                isAllowedUpstreamUrl(confirmUrl) &&
                (dbCategory !== 'html' || fullHtml.toLowerCase().includes('virus scan warning') || fullHtml.toLowerCase().includes('uc-download-link'))
              ) {
                currentUrl = confirmUrl;
                continue;
              }
            }
            if (looksLikeDriveErrorHtml(fullHtml, dbCategory === 'html')) {
              break;
            }
          }

          if (looksHtml && dbCategory !== 'html' && dbCategory !== 'text') {
            break;
          }
          const isUtf16Bom =
            merged.byteLength >= 2 &&
            ((merged[0] === 0xff && merged[1] === 0xfe) || (merged[0] === 0xfe && merged[1] === 0xff));
          const isCsvRequest =
            dbExt === 'csv' ||
            docTitle.toLowerCase().endsWith('.csv') ||
            sourceUrl.split(/[?#]/)[0].toLowerCase().endsWith('.csv');
          const hasPeHeader = (() => {
            if (merged.byteLength < 64 || merged[0] !== 0x4d || merged[1] !== 0x5a) return false;
            const peOffset =
              (merged[60] | (merged[61] << 8) | (merged[62] << 16) | (merged[63] << 24)) >>> 0;
            return (
              peOffset >= 0 &&
              peOffset + 4 <= merged.byteLength &&
              merged[peOffset] === 0x50 &&
              merged[peOffset + 1] === 0x45 &&
              merged[peOffset + 2] === 0x00 &&
              merged[peOffset + 3] === 0x00
            );
          })();
          const isMachO =
            merged.byteLength >= 4 &&
            ((merged[0] === 0xfe && merged[1] === 0xed && merged[2] === 0xfa && (merged[3] === 0xce || merged[3] === 0xcf)) ||
              ((merged[0] === 0xce || merged[0] === 0xcf) && merged[1] === 0xfa && merged[2] === 0xed && merged[3] === 0xfe) ||
              (merged[0] === 0xca && merged[1] === 0xfe && merged[2] === 0xba && merged[3] === 0xbe));
          const isOleBinary =
            merged.byteLength >= 8 &&
            merged[0] === 0xd0 &&
            merged[1] === 0xcf &&
            merged[2] === 0x11 &&
            merged[3] === 0xe0;
          const hasTextNulByte =
            (expectedCategory === 'text' || expectedCategory === 'html' || isCsvRequest) &&
            !isUtf16Bom &&
            merged.some((b) => b === 0x00);
          // Reject Windows/Linux/macOS executables or raw RAR/7z archives disguised as documents
          const hasExeHeader =
            hasPeHeader ||
            isMachO ||
            hasTextNulByte ||
            ((expectedCategory === 'text' || expectedCategory === 'html') && isOleBinary) ||
            ((expectedCategory !== 'text' && !isCsvRequest) &&
              merged.byteLength >= 2 &&
              merged[0] === 0x4d &&
              merged[1] === 0x5a) || // MZ
            (merged.byteLength >= 4 && merged[0] === 0x7f && merged[1] === 0x45 && merged[2] === 0x4c && merged[3] === 0x46) || // ELF
            (merged.byteLength >= 4 && merged[0] === 0x52 && merged[1] === 0x61 && merged[2] === 0x72 && merged[3] === 0x21) || // Rar!
            (merged.byteLength >= 6 && merged[0] === 0x37 && merged[1] === 0x7a && merged[2] === 0xbc && merged[3] === 0xaf && merged[4] === 0x27 && merged[5] === 0x1c); // 7z
          if (hasExeHeader) {
            break;
          }

          const isPdfSignature = headAsciiStart.startsWith('%PDF-');
          const isPng = merged.byteLength >= 8 && merged[0] === 0x89 && merged[1] === 0x50 && merged[2] === 0x4e && merged[3] === 0x47;
          const isJpg = merged.byteLength >= 3 && merged[0] === 0xff && merged[1] === 0xd8 && merged[2] === 0xff;
          const isGif = headAsciiStart.startsWith('GIF87a') || headAsciiStart.startsWith('GIF89a');
          const isWebp =
            merged.byteLength >= 12 &&
            merged[0] === 0x52 &&
            merged[1] === 0x49 &&
            merged[2] === 0x46 &&
            merged[3] === 0x46 &&
            merged[8] === 0x57 &&
            merged[9] === 0x45 &&
            merged[10] === 0x42 &&
            merged[11] === 0x50;
          const isZipPkg = merged.byteLength >= 4 && merged[0] === 0x50 && merged[1] === 0x4b && merged[2] === 0x03 && merged[3] === 0x04;
          const isOlePkg = merged.byteLength >= 8 && merged[0] === 0xd0 && merged[1] === 0xcf && merged[2] === 0x11 && merged[3] === 0xe0;
          const isWorkspaceDocPdfExport = Boolean(workspaceExportUrl?.includes('docs.google.com/document/d/') && isPdfSignature);
          const isRtfOrXml = headStr.trimStart().startsWith('{\\rtf') || headStr.trimStart().toLowerCase().startsWith('<?xml');

          // When no extension or ?expected= signal exists on legacy rows, infer safely from magic bytes instead of forcing PDF-only
          const explicitPdfExpected = dbExt === 'pdf' || queryExpected === 'pdf';
          if (expectedCategory === 'pdf' && !isPdfSignature) {
            if (explicitPdfExpected || !(isPng || isJpg || isGif || isWebp || isZipPkg || isOlePkg || isRtfOrXml)) {
              break;
            }
          }
          if (expectedCategory === 'image' && !isPng && !isJpg && !isGif && !isWebp) {
            break;
          }
          if (expectedCategory === 'pptx' && !isZipPkg && !isOlePkg) {
            break;
          }
          if (
            expectedCategory === 'excel' &&
            !isCsvRequest &&
            !isZipPkg &&
            !isOlePkg &&
            !headStr.trimStart().toLowerCase().startsWith('<?xml')
          ) {
            break;
          }
          if (
            expectedCategory === 'word' &&
            !isZipPkg &&
            !isOlePkg &&
            !isWorkspaceDocPdfExport &&
            !headStr.trimStart().startsWith('{\\rtf') &&
            !headStr.trimStart().toLowerCase().startsWith('<?xml')
          ) {
            break;
          }
          if ((expectedCategory === 'text' || expectedCategory === 'html') && (isZipPkg || isPdfSignature)) {
            break;
          }

          let finalCt = rawCt || 'application/octet-stream';
          if (expectedCategory === 'pptx') {
            finalCt = isOlePkg
              ? 'application/vnd.ms-powerpoint'
              : 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
          } else if (expectedCategory !== 'text' && expectedCategory !== 'html' && isPdfSignature) {
            finalCt = 'application/pdf';
          } else if (isPng) {
            finalCt = 'image/png';
          } else if (isJpg) {
            finalCt = 'image/jpeg';
          } else if (isGif) {
            finalCt = 'image/gif';
          } else if (isWebp) {
            finalCt = 'image/webp';
          } else if (finalCt === 'application/octet-stream' || finalCt === 'binary/octet-stream') {
            if (expectedCategory === 'html') finalCt = 'text/html; charset=utf-8';
            else if (expectedCategory === 'text') finalCt = isUtf16Bom ? 'text/plain' : 'text/plain; charset=utf-8';
            else if (isCsvRequest) finalCt = isUtf16Bom ? 'text/csv' : 'text/csv; charset=utf-8';
            else if (expectedCategory === 'excel') {
              const lowerXmlHead = headStr.toLowerCase();
              const isSpreadsheetXml =
                lowerXmlHead.trimStart().startsWith('<?xml') && lowerXmlHead.includes('workbook');
              if (isOlePkg || isSpreadsheetXml) {
                finalCt = 'application/vnd.ms-excel';
              } else {
                finalCt = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
              }
            } else if (expectedCategory === 'word') {
              finalCt = isOlePkg
                ? 'application/msword'
                : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
            }
          }

          const responseHeaders: Record<string, string> = {
            'Content-Type': finalCt,
            'Content-Length': String(merged.byteLength),
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "sandbox; default-src 'none'; script-src 'none'",
            'Cache-Control': 'private, max-age=3600',
          };
          if (finalCt.includes('html') || finalCt.includes('svg') || finalCt.includes('xml')) {
            responseHeaders['Content-Disposition'] = 'attachment';
          }

          return new NextResponse(merged, {
            status: 200,
            headers: responseHeaders,
          });
        } catch {
          break;
        }
      }
    }

    return NextResponse.json(
      { success: false, error: 'Unable to fetch document file for offline cache.' },
      { status: 502 }
    );
  } catch {
    return NextResponse.json({ success: false, error: 'Cache relay error.' }, { status: 500 });
  }
}
