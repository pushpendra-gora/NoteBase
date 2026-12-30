'use client';

import { NoteDocument } from '../types';

const DB_NAME = 'notebase_offline_files_db';
const DB_VERSION = 2;
const STORE_NAME = 'files';
const ANNOTATIONS_STORE_NAME = 'annotations';
const DESKTOP_BRIDGE_STORAGE_KEY = 'notebase_desktop_cache_bridge_v1';

export interface PdfAnnotationPoint {
  x: number;
  y: number;
}

export type PdfAnnotationToolType =
  | 'highlighter'
  | 'pen'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'circle'
  | 'text';

export type PdfReadingTheme =
  | 'default'
  | 'white'
  | 'sepia'
  | 'cream'
  | 'sage'
  | 'midnight'
  | 'dim'
  | 'amber'
  | 'slate'
  | 'amoled';

export interface PdfViewerCustomPrefs {
  theme?: PdfReadingTheme;
  brightness?: number;
  contrast?: number;
  rotation?: 0 | 90 | 180 | 270;
}

export interface PdfInkStroke {
  id: string;
  pageNumber: number;
  tool: PdfAnnotationToolType;
  color: string;
  widthNorm: number;
  opacity: number;
  points: PdfAnnotationPoint[];
  text?: string;
  createdAt: number;
}

export interface PdfWorkspaceData {
  strokes: PdfInkStroke[];
  prefs?: PdfViewerCustomPrefs;
}

interface StoredAnnotationRecord {
  id: string;
  strokes: PdfInkStroke[];
  prefs?: PdfViewerCustomPrefs;
  updatedAt: number;
}

export interface DesktopCacheBridgeConfig {
  port: number;
  token: string;
  portal?: string;
}

let bridgeInitPromise: Promise<DesktopCacheBridgeConfig | null> | null = null;

function readSavedDesktopBridgeConfig(): DesktopCacheBridgeConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = sessionStorage.getItem(DESKTOP_BRIDGE_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (
      parsed &&
      Number.isInteger(parsed.port) &&
      parsed.port > 0 &&
      parsed.port <= 65535 &&
      typeof parsed.token === 'string' &&
      parsed.token.length >= 16
    ) {
      const savedPortal = typeof parsed.portal === 'string' ? parsed.portal.trim().toLowerCase() : '';
      return savedPortal === 'student' || savedPortal === 'coordinator' || savedPortal === 'admin'
        ? { port: parsed.port, token: parsed.token, portal: savedPortal }
        : { port: parsed.port, token: parsed.token };
    }
  } catch {}
  return null;
}

export async function initDesktopBridgeFromHashAsync(): Promise<DesktopCacheBridgeConfig | null> {
  if (typeof window === 'undefined') return null;
  const rawHash = window.location.hash || '';
  if (!rawHash.includes('nbDesktopPort=') || !rawHash.includes('nbDesktopCode=')) {
    return readSavedDesktopBridgeConfig();
  }
  if (bridgeInitPromise) return bridgeInitPromise;

  const origin = window.location.origin;
  const isOfficialHost =
    origin === 'https://notebase-sigma.vercel.app' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1';
  if (!isOfficialHost) return null;

  let port = 0;
  let code = '';
  let portal: string | undefined;
  try {
    const hashBody = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
    const params = new URLSearchParams(hashBody);
    port = Number(params.get('nbDesktopPort'));
    code = (params.get('nbDesktopCode') || '').trim();
    const rawPortal = (params.get('nbDesktopPortal') || '').trim().toLowerCase();
    portal =
      rawPortal === 'student' || rawPortal === 'coordinator' || rawPortal === 'admin'
        ? rawPortal
        : undefined;
    params.delete('nbDesktopPort');
    params.delete('nbDesktopCode');
    params.delete('nbDesktopToken');
    params.delete('nbDesktopPortal');
    if (Number.isInteger(port) && port > 0 && port <= 65535 && /^[a-fA-F0-9]{16,128}$/.test(code)) {
      try {
        sessionStorage.setItem('notebase_desktop_platform_flag', '1');
      } catch {}
    }
    const nextHash = params.toString();
    const cleanUrl = `${window.location.pathname}${window.location.search}${nextHash ? `#${nextHash}` : ''}`;
    window.history.replaceState(window.history.state, '', cleanUrl);
  } catch {
    return null;
  }

  if (!Number.isInteger(port) || port <= 0 || port > 65535 || !/^[a-fA-F0-9]{16,128}$/.test(code)) {
    return null;
  }

  bridgeInitPromise = (async () => {
    try {
      const res = await fetch(
        `http://127.0.0.1:${port}/bridge/exchange`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
          signal: AbortSignal.timeout(3000),
        }
      );
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (
        !data ||
        data.ok !== true ||
        data.app !== 'NoteBaseDesktop' ||
        typeof data.token !== 'string' ||
        data.token.length < 16
      ) {
        return null;
      }
      const verifiedPortal =
        typeof data.portal === 'string' &&
        (data.portal === 'student' || data.portal === 'coordinator' || data.portal === 'admin')
          ? data.portal
          : portal;
      const cfg: DesktopCacheBridgeConfig = verifiedPortal
        ? { port, token: data.token, portal: verifiedPortal }
        : { port, token: data.token };
      sessionStorage.setItem(DESKTOP_BRIDGE_STORAGE_KEY, JSON.stringify(cfg));
      try {
        window.dispatchEvent(new Event('notebase-desktop-bridge-ready'));
      } catch {}
      return cfg;
    } catch {
      return null;
    } finally {
      bridgeInitPromise = null;
    }
  })();

  return bridgeInitPromise;
}

export function getDesktopCacheConfig(): DesktopCacheBridgeConfig | null {
  return readSavedDesktopBridgeConfig();
}

export function isDesktopCacheBridgeActive(): boolean {
  return Boolean(getDesktopCacheConfig());
}

export async function fetchViaDesktopCache(
  docId: string,
  sourceUrl: string,
  options?: { cacheOnly?: boolean; expectedCategory?: string; signal?: AbortSignal }
): Promise<{ blob: Blob; mimeType: string } | null> {
  const cfg = getDesktopCacheConfig() || (await initDesktopBridgeFromHashAsync());
  if (!cfg || !docId) return null;
  try {
    const qs = new URLSearchParams({
      docId,
      ...(sourceUrl ? { url: sourceUrl } : {}),
      ...(options?.cacheOnly ? { cacheOnly: '1' } : {}),
      ...(options?.expectedCategory ? { expected: options.expectedCategory } : {}),
    });
    const res = await fetch(`http://127.0.0.1:${cfg.port}/cache/fetch?${qs.toString()}`, {
      method: 'GET',
      headers: { 'X-NoteBase-Token': cfg.token },
      signal: options?.signal,
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const rawBlob = await res.blob();
    if (!rawBlob || rawBlob.size <= 0) return null;
    const usableCt =
      ct && ct !== 'application/zip' && ct !== 'application/octet-stream' && ct !== 'binary/octet-stream'
        ? ct
        : '';
    const expectedMimeHint =
      options?.expectedCategory === 'pdf'
        ? 'application/pdf'
        : options?.expectedCategory === 'html'
        ? 'text/html'
        : options?.expectedCategory === 'text'
        ? 'text/plain'
        : options?.expectedCategory === 'excel'
        ? usableCt || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : options?.expectedCategory === 'pptx'
        ? usableCt || 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
        : options?.expectedCategory === 'word'
        ? usableCt || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : usableCt || ct;
    const normalized = await sanitizeAndNormalizeBlob(rawBlob, expectedMimeHint);
    if (!normalized) return null;
    return normalized;
  } catch {
    return null;
  }
}

export async function getDesktopCachedDocIds(): Promise<string[]> {
  const cfg = getDesktopCacheConfig() || (await initDesktopBridgeFromHashAsync());
  if (!cfg) return [];
  try {
    const res = await fetch(`http://127.0.0.1:${cfg.port}/cache/list`, {
      method: 'GET',
      headers: { 'X-NoteBase-Token': cfg.token },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    return Array.isArray(data?.ids) ? data.ids.map((id: unknown) => String(id)) : [];
  } catch {
    return [];
  }
}

export async function removeDesktopCachedFile(docId: string): Promise<void> {
  const cfg = getDesktopCacheConfig();
  if (!cfg || !docId) return;
  try {
    await fetch(`http://127.0.0.1:${cfg.port}/cache/remove?docId=${encodeURIComponent(docId)}`, {
      method: 'POST',
      headers: { 'X-NoteBase-Token': cfg.token },
      signal: AbortSignal.timeout(2500),
    });
  } catch {}
}

export async function openGeminiViaDesktopBridge(geminiUrl: string): Promise<boolean> {
  const cfg = getDesktopCacheConfig();
  if (!cfg || !geminiUrl) return false;
  try {
    const parsed = new URL(geminiUrl);
    if (
      parsed.protocol !== 'https:' ||
      (parsed.hostname !== 'gemini.google.com' && parsed.hostname !== 'aistudio.google.com')
    ) {
      return false;
    }
    const res = await fetch(
      `http://127.0.0.1:${cfg.port}/open-gemini-split?url=${encodeURIComponent(parsed.toString())}`,
      {
        method: 'POST',
        headers: { 'X-NoteBase-Token': cfg.token },
        signal: AbortSignal.timeout(4500),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

interface StoredOfflineFileRecord {
  id: string;
  blob: Blob;
  mimeType: string;
  title?: string;
  cachedAt: number;
}

export interface NoteBaseAndroidBridge {
  requiresBridgeTokenWrapper?: () => boolean;
  __nbWrapped?: boolean;
  needsStoragePermission?: () => boolean;
  isNetworkConnected?: () => boolean;
  isPdfCachedOnDisk?: (docId: string) => boolean;
  getCachedPdfMeta?: (docId: string) => string | null;
  removeCachedPdf?: (docId: string) => void;
  closeNativePdf?: () => void;
  openNativePdf?: (docId: string, url: string, left: number, top: number, width: number, height: number) => void;
  updatePdfBounds?: (left: number, top: number, width: number, height: number) => void;
  setPdfDarkMode?: (dark: boolean) => void;
  openYouTubeVideo?: (url: string) => void;
  saveBase64ToDownloads?: (base64: string, filename: string, mimeType: string) => boolean;
  downloadPdf?: (docId: string, url: string, filename: string) => void;
  fetchDirectDriveBase64?: (requestId: string, url: string) => void;
}

export interface NoteBaseWindow extends Window {
  NoteBaseAndroid?: NoteBaseAndroidBridge;
  __closeNoteBaseModalIfOpen?: () => boolean;
  __closeNoteBasePdfIfOpen?: () => boolean;
  onNativePinchZoom?: (scaleFactor: number) => void;
  __directDriveChunks?: Record<string, (b64Chunk: string, idx: number, total: number, mime: string) => void>;
  __directDriveReady?: Record<string, (b64: string, mime: string) => void>;
  __directDriveError?: Record<string, () => void>;
  __onDirectDriveHookInstalled?: boolean;
  onDirectDriveFileChunk?: (id: string, b64Chunk: string, idx: number, total: number, mime: string) => void;
  onDirectDriveFileReady?: (id: string, b64: string, mime: string) => void;
  onDirectDriveFileError?: (id: string) => void;
  onNativePdfProgress?: (docId: string, pct: number) => void;
  onNativePdfReady?: (docId: string, fromCache?: boolean, pageCount?: number, fileSizeBytes?: number) => void;
  onNativePdfFallback?: (docId: string) => void;
}

function getRawAndroidBridge(): NoteBaseAndroidBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as NoteBaseWindow).NoteBaseAndroid || null;
}

/**
 * Returns true ONLY when running inside the NoteBase Student Android App WebView
 * (where `window.NoteBaseAndroid` interface is injected). Normal desktop/mobile
 * web browsers return false so local offline file caching stays app-only.
 */
export function isAndroidStudentApp(): boolean {
  return Boolean(getRawAndroidBridge());
}

/**
 * Returns true when `window.NoteBaseAndroid` is safe to invoke with standard arity.
 * Older APKs without `requiresBridgeTokenWrapper` are immediately ready; newer APKs
 * wait briefly until `installBridgeWrapper` sets `__nbWrapped = true`.
 */
export function isAndroidBridgeReady(): boolean {
  const bridge = getRawAndroidBridge();
  if (!bridge) return false;
  if (typeof bridge.requiresBridgeTokenWrapper === 'function') {
    try {
      if (bridge.requiresBridgeTokenWrapper()) {
        return Boolean(bridge.__nbWrapped);
      }
    } catch {}
  }
  return true;
}

export function waitForAndroidBridgeReady(timeoutMs = 1500): Promise<NoteBaseAndroidBridge | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const current = getRawAndroidBridge();
  if (!current) return Promise.resolve(null);
  if (isAndroidBridgeReady()) return Promise.resolve(current);

  return new Promise((resolve) => {
    let settled = false;
    let pollId: ReturnType<typeof setInterval> | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('notebase-bridge-ready', onReady);
      if (pollId) clearInterval(pollId);
      if (timeoutId) clearTimeout(timeoutId);
      resolve(isAndroidBridgeReady() ? getRawAndroidBridge() : null);
    };

    const onReady = () => finish();
    window.addEventListener('notebase-bridge-ready', onReady);
    pollId = setInterval(() => {
      if (isAndroidBridgeReady()) finish();
    }, 30);
    timeoutId = setTimeout(finish, timeoutMs);
  });
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(ANNOTATIONS_STORE_NAME)) {
          db.createObjectStore(ANNOTATIONS_STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function cleanMimeType(raw?: string): string {
  const cleaned = (raw || '').split(';')[0].trim().toLowerCase();
  if (!cleaned || cleaned === 'application/octet-stream' || cleaned === 'binary/octet-stream') {
    return '';
  }
  return cleaned;
}

async function sanitizeAndNormalizeBlob(
  blob: Blob,
  expectedMime?: string
): Promise<{ blob: Blob; mimeType: string } | null> {
  if (!blob || blob.size <= 0) return null;
  const normalizedExpected = cleanMimeType(expectedMime);
  const currentBlobType = cleanMimeType(blob.type);

  let sniffedMime = '';
  let looksHtml = false;
  try {
    const headLen = Math.min(blob.size, 1024);
    const bytes = new Uint8Array(await blob.slice(0, headLen).arrayBuffer());
    const asciiHead = new TextDecoder('latin1').decode(bytes);

    // Reject disguised binary executables or unsupported raw archives immediately
    const hasBlockedBinaryHeader =
      (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) || // MZ PE/EXE
      (bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) || // ELF
      (bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21) || // Rar!
      (bytes.length >= 6 && bytes[0] === 0x37 && bytes[1] === 0x7a && bytes[2] === 0xbc && bytes[3] === 0xaf && bytes[4] === 0x27 && bytes[5] === 0x1c); // 7z
    if (hasBlockedBinaryHeader) {
      return null;
    }

    if (currentBlobType === 'image/svg+xml') {
      return null;
    }
    const lowerPrefix = asciiHead.toLowerCase();
    const looksSvg =
      /<svg(?:\s|>|\/)/i.test(lowerPrefix) || lowerPrefix.includes('<!doctype svg');
    if (looksSvg) {
      return null;
    }
    const hasPdfBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    const pdfCandidate = (hasPdfBom ? asciiHead.slice(3) : asciiHead).trimStart();
    const startsPdf = pdfCandidate.startsWith('%PDF-');
    if (
      startsPdf &&
      normalizedExpected !== 'text/plain' &&
      normalizedExpected !== 'text/csv' &&
      normalizedExpected !== 'text/html' &&
      normalizedExpected !== 'application/xhtml+xml'
    ) {
      sniffedMime = 'application/pdf';
    } else if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      sniffedMime = 'image/png';
    } else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      sniffedMime = 'image/jpeg';
    } else if (asciiHead.startsWith('GIF87a') || asciiHead.startsWith('GIF89a')) {
      sniffedMime = 'image/gif';
    } else if (
      bytes.length >= 12 &&
      asciiHead.startsWith('RIFF') &&
      asciiHead.slice(8, 12) === 'WEBP'
    ) {
      sniffedMime = 'image/webp';
    } else if (normalizedExpected.startsWith('image/')) {
      return null;
    } else if (
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04
    ) {
      if (normalizedExpected.includes('presentation') || normalizedExpected.includes('powerpoint')) {
        sniffedMime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
      } else if (normalizedExpected.includes('spreadsheet') || normalizedExpected.includes('excel')) {
        sniffedMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      } else if (normalizedExpected.includes('wordprocessingml') || normalizedExpected.includes('msword') || normalizedExpected.includes('word')) {
        sniffedMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      }
    } else if (
      bytes.length >= 8 &&
      bytes[0] === 0xd0 &&
      bytes[1] === 0xcf &&
      bytes[2] === 0x11 &&
      bytes[3] === 0xe0 &&
      bytes[4] === 0xa1 &&
      bytes[5] === 0xb1 &&
      bytes[6] === 0x1a &&
      bytes[7] === 0xe1
    ) {
      if (normalizedExpected.includes('presentation') || normalizedExpected.includes('powerpoint')) {
        sniffedMime = 'application/vnd.ms-powerpoint';
      } else if (normalizedExpected.includes('spreadsheet') || normalizedExpected.includes('excel')) {
        sniffedMime = 'application/vnd.ms-excel';
      } else if (normalizedExpected.includes('wordprocessingml') || normalizedExpected.includes('msword') || normalizedExpected.includes('word')) {
        sniffedMime = 'application/msword';
      }
    }

    const trimmedLower = asciiHead.trimStart().slice(0, 128).toLowerCase();
    looksHtml = trimmedLower.startsWith('<!doctype html') || trimmedLower.startsWith('<html');
    const lowerHeadFull = asciiHead.toLowerCase();
    const isDriveInterstitial =
      looksHtml &&
      (lowerHeadFull.includes('accounts.google.com') ||
        lowerHeadFull.includes('servicelogin') ||
        lowerHeadFull.includes('virus scan warning') ||
        lowerHeadFull.includes('quota exceeded') ||
        lowerHeadFull.includes('you need access') ||
        lowerHeadFull.includes('sign in - google accounts'));

    if (normalizedExpected === 'application/pdf' && sniffedMime !== 'application/pdf') {
      return null;
    }
    if (
      (isDriveInterstitial ||
        (looksHtml &&
          normalizedExpected &&
          normalizedExpected !== 'text/html' &&
          normalizedExpected !== 'application/xhtml+xml' &&
          normalizedExpected !== 'text/plain' &&
          normalizedExpected !== 'text/csv'))
    ) {
      return null;
    }
  } catch {}

  const finalMime =
    sniffedMime ||
    (normalizedExpected && normalizedExpected !== 'application/octet-stream' && normalizedExpected !== 'binary/octet-stream'
      ? normalizedExpected
      : '') ||
    (currentBlobType && currentBlobType !== 'application/octet-stream' && currentBlobType !== 'binary/octet-stream'
      ? currentBlobType
      : '') ||
    'application/octet-stream';
  const typedBlob =
    blob.type.toLowerCase() === finalMime ? blob : new Blob([blob], { type: finalMime });

  return { blob: typedBlob, mimeType: finalMime };
}

export async function peekOfflineFileMime(docId: string): Promise<string | null> {
  if (!docId) return null;
  const db = await openOfflineDb();
  if (!db) return null;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (mime: string | null) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch {}
      resolve(mime);
    };
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(docId);
      let mime: string | null = null;
      req.onsuccess = () => {
        const res = req.result as StoredOfflineFileRecord | undefined;
        if (res && res.blob instanceof Blob && res.blob.size > 0) {
          mime = cleanMimeType(res.mimeType || res.blob.type) || null;
        }
      };
      req.onerror = () => finish(null);
      tx.oncomplete = () => finish(mime);
      tx.onerror = () => finish(null);
      tx.onabort = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

export async function saveOfflineFileBlob(
  docId: string,
  blob: Blob,
  mimeType: string,
  title?: string
): Promise<boolean> {
  if (!docId || !blob || blob.size <= 0) return false;
  const normalized = await sanitizeAndNormalizeBlob(blob, mimeType);
  if (!normalized) return false;

  const db = await openOfflineDb();
  if (!db) return false;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch {}
      resolve(ok);
    };
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: StoredOfflineFileRecord = {
        id: docId,
        blob: normalized.blob,
        mimeType: normalized.mimeType,
        title,
        cachedAt: Date.now(),
      };
      store.put(record);
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
    } catch {
      finish(false);
    }
  });
}

export async function getOfflineFileBlob(
  docId: string,
  expectedMime?: string
): Promise<{ blob: Blob; mimeType: string; cachedAt: number } | null> {
  if (!docId) return null;
  const db = await openOfflineDb();
  if (!db) return null;

  const rawRecord = await new Promise<StoredOfflineFileRecord | null>((resolve) => {
    let settled = false;
    const finish = (res: StoredOfflineFileRecord | null) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch {}
      resolve(res);
    };
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(docId);
      let found: StoredOfflineFileRecord | null = null;
      req.onsuccess = () => {
        const res = req.result as StoredOfflineFileRecord | undefined;
        if (res && res.blob instanceof Blob && res.blob.size > 0) {
          found = res;
        }
      };
      req.onerror = () => finish(null);
      tx.oncomplete = () => finish(found);
      tx.onerror = () => finish(null);
      tx.onabort = () => finish(null);
    } catch {
      finish(null);
    }
  });

  if (!rawRecord) return null;

  const normalized = await sanitizeAndNormalizeBlob(
    rawRecord.blob,
    expectedMime || rawRecord.mimeType
  );
  if (!normalized) {
    unmarkDocCachedOffline(docId);
    return null;
  }

  if (
    normalized.mimeType !== rawRecord.mimeType ||
    normalized.blob.type !== rawRecord.blob.type
  ) {
    saveOfflineFileBlob(docId, normalized.blob, normalized.mimeType, rawRecord.title).catch(() => {});
  }

  return {
    blob: normalized.blob,
    mimeType: normalized.mimeType,
    cachedAt: rawRecord.cachedAt,
  };
}

export async function getAllOfflineBlobIdsSafe(): Promise<{ ok: boolean; ids: string[] }> {
  const db = await openOfflineDb();
  if (!db) return { ok: false, ids: [] };

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, ids: string[]) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch {}
      resolve({ ok, ids });
    };
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAllKeys();
      let keys: string[] = [];
      req.onsuccess = () => {
        keys = Array.isArray(req.result) ? req.result.map((k) => String(k)) : [];
      };
      req.onerror = () => finish(false, []);
      tx.oncomplete = () => finish(true, keys);
      tx.onerror = () => finish(false, []);
      tx.onabort = () => finish(false, []);
    } catch {
      finish(false, []);
    }
  });
}

export async function getAllOfflineBlobIds(): Promise<string[]> {
  const { ids } = await getAllOfflineBlobIdsSafe();
  return ids;
}

export async function getAllOfflineFileMimes(): Promise<Record<string, string>> {
  const db = await openOfflineDb();
  if (!db) return {};

  return new Promise((resolve) => {
    let settled = false;
    const mimes: Record<string, string> = {};
    const finish = () => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch {}
      resolve(mimes);
    };
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const rec = cursor.value as StoredOfflineFileRecord | undefined;
        if (rec && rec.id) {
          const mime = cleanMimeType(rec.mimeType || rec.blob?.type);
          if (mime && mime !== 'application/octet-stream' && mime !== 'binary/octet-stream') {
            mimes[String(rec.id)] = mime;
          }
        }
        cursor.continue();
      };
      req.onerror = finish;
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
}

export async function removeOfflineFileBlob(docId: string): Promise<void> {
  if (!docId) return;
  const db = await openOfflineDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch {}
      resolve();
    };
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(docId);
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
}

/**
 * Returns all document metadata entries that were previously opened
 * and saved in `notebase_cached_pdf_docs`.
 */
export function getSavedOfflineDocsMap(): Record<string, NoteDocument> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem('notebase_cached_pdf_docs');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, NoteDocument>) : {};
  } catch {
    return {};
  }
}

export function getSavedCachedIdSet(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem('notebase_cached_pdf_ids');
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map((id) => String(id))) : new Set();
  } catch {
    return new Set();
  }
}

export function markDocAsCachedOffline(docId: string) {
  if (typeof window === 'undefined' || !docId) return;
  try {
    const ids = getSavedCachedIdSet();
    if (!ids.has(docId)) {
      ids.add(docId);
      localStorage.setItem('notebase_cached_pdf_ids', JSON.stringify(Array.from(ids)));
    }
  } catch {}
}

export function unmarkDocCachedOffline(docId: string) {
  if (typeof window === 'undefined' || !docId) return;
  try {
    const ids = getSavedCachedIdSet();
    if (ids.delete(docId)) {
      localStorage.setItem('notebase_cached_pdf_ids', JSON.stringify(Array.from(ids)));
    }
  } catch {}
  try {
    const docsRaw = localStorage.getItem('notebase_cached_pdf_docs');
    if (docsRaw) {
      const docsMap = JSON.parse(docsRaw);
      if (docsMap && typeof docsMap === 'object' && docId in docsMap) {
        delete docsMap[docId];
        localStorage.setItem('notebase_cached_pdf_docs', JSON.stringify(docsMap));
      }
    }
  } catch {}
  removeOfflineFileBlob(docId).catch(() => {});
  removeDesktopCachedFile(docId).catch(() => {});
}

export function isDeviceOffline(): boolean {
  if (typeof window === 'undefined') return false;
  if (!navigator.onLine) return true;
  const bridge = getRawAndroidBridge();
  if (bridge && typeof bridge.isNetworkConnected === 'function' && isAndroidBridgeReady()) {
    try {
      if (!bridge.isNetworkConnected()) return true;
    } catch {}
  }
  return false;
}

const ALLOWED_PDF_ANNOTATION_TOOLS = new Set<PdfAnnotationToolType>([
  'highlighter',
  'pen',
  'line',
  'arrow',
  'rect',
  'circle',
  'text',
]);

const ALLOWED_PDF_THEMES = new Set<PdfReadingTheme>([
  'default',
  'white',
  'sepia',
  'cream',
  'sage',
  'midnight',
  'dim',
  'amber',
  'slate',
  'amoled',
]);

function sanitizePdfViewerPrefs(raw: unknown): PdfViewerCustomPrefs | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const p = raw as Record<string, unknown>;
  const theme: PdfReadingTheme =
    typeof p.theme === 'string' && ALLOWED_PDF_THEMES.has(p.theme as PdfReadingTheme)
      ? (p.theme as PdfReadingTheme)
      : 'default';
  const rawBrightness = Number(p.brightness);
  const brightness = Number.isFinite(rawBrightness)
    ? Math.max(70, Math.min(130, Math.round(rawBrightness)))
    : 100;
  const rawContrast = Number(p.contrast);
  const contrast = Number.isFinite(rawContrast)
    ? Math.max(80, Math.min(140, Math.round(rawContrast)))
    : 100;
  const rawRot = Number(p.rotation);
  const rotation: 0 | 90 | 180 | 270 =
    rawRot === 90 || rawRot === 180 || rawRot === 270 ? rawRot : 0;

  if (theme === 'default' && brightness === 100 && contrast === 100 && rotation === 0) {
    return undefined;
  }
  return { theme, brightness, contrast, rotation };
}

function sanitizeAnnotationStrokes(raw: unknown): PdfInkStroke[] {
  if (!Array.isArray(raw)) return [];
  const valid: PdfInkStroke[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const pageNumber = Number(s.pageNumber);
    const tool =
      typeof s.tool === 'string' && ALLOWED_PDF_ANNOTATION_TOOLS.has(s.tool as PdfAnnotationToolType)
        ? (s.tool as PdfAnnotationToolType)
        : null;
    const color = typeof s.color === 'string' && s.color.trim().length <= 32 ? s.color.trim() : '';
    const widthNorm = Number(s.widthNorm);
    const opacity = Number(s.opacity);
    const rawPts = Array.isArray(s.points) ? s.points : [];
    const text =
      tool === 'text' && typeof s.text === 'string'
        ? s.text.replace(/\r/g, '').trim().slice(0, 600)
        : undefined;
    if (
      !Number.isInteger(pageNumber) ||
      pageNumber <= 0 ||
      !tool ||
      !color ||
      !Number.isFinite(widthNorm) ||
      widthNorm <= 0 ||
      !Number.isFinite(opacity) ||
      opacity <= 0 ||
      rawPts.length === 0 ||
      (tool === 'text' && !text)
    ) {
      continue;
    }
    const points: PdfAnnotationPoint[] = [];
    for (const pt of rawPts) {
      if (!pt || typeof pt !== 'object') continue;
      const x = Number((pt as Record<string, unknown>).x);
      const y = Number((pt as Record<string, unknown>).y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        points.push({ x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) });
      }
    }
    if (points.length === 0) continue;
    valid.push({
      id: typeof s.id === 'string' && s.id ? s.id : `${pageNumber}_${valid.length}`,
      pageNumber,
      tool,
      color,
      widthNorm: Math.min(0.1, widthNorm),
      opacity: Math.max(0.05, Math.min(1, opacity)),
      points,
      ...(text ? { text } : {}),
      createdAt: Number.isFinite(Number(s.createdAt)) ? Number(s.createdAt) : Date.now(),
    });
  }
  return valid;
}

async function saveAnnotationsToIdb(
  docId: string,
  strokes: PdfInkStroke[],
  updatedAt = Date.now(),
  prefs?: PdfViewerCustomPrefs
): Promise<boolean> {
  if (!docId) return false;
  const db = await openOfflineDb();
  if (!db) return false;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch {}
      resolve(ok);
    };
    try {
      const tx = db.transaction(ANNOTATIONS_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ANNOTATIONS_STORE_NAME);
      const record: StoredAnnotationRecord = {
        id: docId,
        strokes,
        ...(prefs ? { prefs } : {}),
        updatedAt,
      };
      store.put(record);
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
    } catch {
      finish(false);
    }
  });
}

async function loadAnnotationRecordFromIdb(docId: string): Promise<StoredAnnotationRecord | null> {
  if (!docId) return null;
  const db = await openOfflineDb();
  if (!db) return null;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: StoredAnnotationRecord | null) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch {}
      resolve(res);
    };
    try {
      const tx = db.transaction(ANNOTATIONS_STORE_NAME, 'readonly');
      const store = tx.objectStore(ANNOTATIONS_STORE_NAME);
      const req = store.get(docId);
      let found: StoredAnnotationRecord | null = null;
      req.onsuccess = () => {
        const rec = req.result as StoredAnnotationRecord | undefined;
        if (rec && (Array.isArray(rec.strokes) || rec.prefs)) {
          const cleanPrefs = sanitizePdfViewerPrefs(rec.prefs);
          found = {
            id: docId,
            strokes: sanitizeAnnotationStrokes(rec.strokes),
            ...(cleanPrefs ? { prefs: cleanPrefs } : {}),
            updatedAt: Number.isFinite(Number(rec.updatedAt)) ? Number(rec.updatedAt) : 0,
          };
        }
      };
      req.onerror = () => finish(null);
      tx.oncomplete = () => finish(found);
      tx.onerror = () => finish(null);
      tx.onabort = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

const pendingWorkspaceWrites = new Map<string, Promise<boolean>>();

export async function loadLocalPdfWorkspace(docId: string): Promise<PdfWorkspaceData> {
  if (!docId) return { strokes: [] };
  const inflightWrite = pendingWorkspaceWrites.get(docId);
  if (inflightWrite) {
    try {
      await inflightWrite;
    } catch {}
  }
  const [idbRec, diskData] = await Promise.all([
    loadAnnotationRecordFromIdb(docId),
    (async () => {
      const cfg = getDesktopCacheConfig();
      if (!cfg) return null;
      try {
        const res = await fetch(
          `http://127.0.0.1:${cfg.port}/annotations/get?docId=${encodeURIComponent(docId)}`,
          {
            method: 'GET',
            headers: { 'X-NoteBase-Token': cfg.token },
            signal: AbortSignal.timeout(2500),
          }
        );
        if (!res.ok) return null;
        return await res.json().catch(() => null);
      } catch {
        return null;
      }
    })(),
  ]);

  if (diskData) {
    const diskStrokes = sanitizeAnnotationStrokes(diskData?.strokes);
    const diskPrefs = sanitizePdfViewerPrefs(diskData?.prefs);
    const diskUpdatedAt = Number.isFinite(Number(diskData?.updatedAt))
      ? Number(diskData.updatedAt)
      : 0;
    if (idbRec && idbRec.updatedAt > diskUpdatedAt) {
      return { strokes: idbRec.strokes, ...(idbRec.prefs ? { prefs: idbRec.prefs } : {}) };
    }
    if (diskStrokes.length > 0 || diskPrefs) {
      saveAnnotationsToIdb(docId, diskStrokes, diskUpdatedAt || Date.now(), diskPrefs).catch(() => {});
      return { strokes: diskStrokes, ...(diskPrefs ? { prefs: diskPrefs } : {}) };
    }
    if (diskUpdatedAt > 0 || idbRec) {
      saveAnnotationsToIdb(docId, [], diskUpdatedAt || Date.now(), undefined).catch(() => {});
    }
    return { strokes: [] };
  }
  return idbRec
    ? { strokes: idbRec.strokes, ...(idbRec.prefs ? { prefs: idbRec.prefs } : {}) }
    : { strokes: [] };
}

export function saveLocalPdfWorkspace(
  docId: string,
  strokes: PdfInkStroke[],
  prefs?: PdfViewerCustomPrefs
): Promise<boolean> {
  if (!docId) return Promise.resolve(false);
  const prevWrite = pendingWorkspaceWrites.get(docId) ?? Promise.resolve(false);
  const runWrite = prevWrite.catch(() => false).then(async () => {
    const clean = sanitizeAnnotationStrokes(strokes);
    const cleanPrefs = sanitizePdfViewerPrefs(prefs);
    const now = Date.now();
    const idbSaved = await saveAnnotationsToIdb(docId, clean, now, cleanPrefs);
    let diskSaved = false;
    const cfg = getDesktopCacheConfig();
    if (cfg) {
      try {
        const payload =
          clean.length === 0 && !cleanPrefs
            ? JSON.stringify({ clear: true, updatedAt: now })
            : JSON.stringify({
                ok: true,
                docId,
                updatedAt: now,
                strokes: clean,
                ...(cleanPrefs ? { prefs: cleanPrefs } : {}),
              });
        const res = await fetch(
          `http://127.0.0.1:${cfg.port}/annotations/save?docId=${encodeURIComponent(docId)}`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-NoteBase-Token': cfg.token,
            },
            body: payload,
            signal: AbortSignal.timeout(4000),
          }
        );
        diskSaved = res.ok;
      } catch {}
    }
    return diskSaved || idbSaved;
  });
  const tracked = runWrite.finally(() => {
    if (pendingWorkspaceWrites.get(docId) === tracked) {
      pendingWorkspaceWrites.delete(docId);
    }
  });
  pendingWorkspaceWrites.set(docId, tracked);
  return tracked;
}
