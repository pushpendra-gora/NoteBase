'use client';

import { NoteDocument } from '../types';

const DB_NAME = 'notebase_offline_files_db';
const DB_VERSION = 1;
const STORE_NAME = 'files';
const DESKTOP_BRIDGE_STORAGE_KEY = 'notebase_desktop_cache_bridge_v1';

export interface DesktopCacheBridgeConfig {
  port: number;
  token: string;
}

export function captureDesktopBridgeFromHash(): DesktopCacheBridgeConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const rawHash = window.location.hash || '';
    if (rawHash.includes('nbDesktopPort=') && rawHash.includes('nbDesktopToken=')) {
      const hashBody = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
      const params = new URLSearchParams(hashBody);
      const port = Number(params.get('nbDesktopPort'));
      const token = (params.get('nbDesktopToken') || '').trim();
      if (Number.isInteger(port) && port > 0 && port <= 65535 && token.length >= 16) {
        const cfg = { port, token };
        sessionStorage.setItem(DESKTOP_BRIDGE_STORAGE_KEY, JSON.stringify(cfg));
        params.delete('nbDesktopPort');
        params.delete('nbDesktopToken');
        const nextHash = params.toString();
        const cleanUrl = `${window.location.pathname}${window.location.search}${nextHash ? `#${nextHash}` : ''}`;
        window.history.replaceState(window.history.state, '', cleanUrl);
        return cfg;
      }
    }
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
      return { port: parsed.port, token: parsed.token };
    }
  } catch {}
  return null;
}

export function getDesktopCacheConfig(): DesktopCacheBridgeConfig | null {
  return captureDesktopBridgeFromHash();
}

export function isDesktopCacheBridgeActive(): boolean {
  return Boolean(getDesktopCacheConfig());
}

export async function fetchViaDesktopCache(
  docId: string,
  sourceUrl: string,
  options?: { cacheOnly?: boolean; signal?: AbortSignal }
): Promise<{ blob: Blob; mimeType: string } | null> {
  const cfg = getDesktopCacheConfig();
  if (!cfg || !docId) return null;
  try {
    const qs = new URLSearchParams({
      docId,
      ...(sourceUrl ? { url: sourceUrl } : {}),
      ...(options?.cacheOnly ? { cacheOnly: '1' } : {}),
    });
    const res = await fetch(`http://127.0.0.1:${cfg.port}/cache/fetch?${qs.toString()}`, {
      method: 'GET',
      headers: { 'X-NoteBase-Token': cfg.token },
      signal: options?.signal,
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const blob = await res.blob();
    if (!blob || blob.size <= 0) return null;
    return {
      blob,
      mimeType: blob.type || ct || 'application/octet-stream',
    };
  } catch {
    return null;
  }
}

export async function getDesktopCachedDocIds(): Promise<string[]> {
  const cfg = getDesktopCacheConfig();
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

export async function isDocCachedOnDesktopDisk(docId: string): Promise<boolean> {
  const cfg = getDesktopCacheConfig();
  if (!cfg || !docId) return false;
  try {
    const res = await fetch(
      `http://127.0.0.1:${cfg.port}/cache/check?docId=${encodeURIComponent(docId)}`,
      {
        method: 'GET',
        headers: { 'X-NoteBase-Token': cfg.token },
        signal: AbortSignal.timeout(2000),
      }
    );
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return Boolean(data?.cached);
  } catch {
    return false;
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

export async function enforceIndexedDbCacheCap(_protectedDocId?: string): Promise<void> {
  // Unlimited offline cache: retain all opened files until deleted on the server.
}

interface StoredOfflineFileRecord {
  id: string;
  blob: Blob;
  mimeType: string;
  title?: string;
  cachedAt: number;
}

/**
 * Returns true ONLY when running inside the NoteBase Student Android App WebView
 * (where `window.NoteBaseAndroid` interface is injected). Normal desktop/mobile
 * web browsers return false so local offline file caching stays app-only.
 */
export function isAndroidStudentApp(): boolean {
  return typeof window !== 'undefined' && Boolean((window as any).NoteBaseAndroid);
}

/**
 * Returns true when `window.NoteBaseAndroid` is safe to invoke with standard arity.
 * Older APKs without `requiresBridgeTokenWrapper` are immediately ready; newer APKs
 * wait briefly until `installBridgeWrapper` sets `__nbWrapped = true`.
 */
export function isAndroidBridgeReady(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = (window as any).NoteBaseAndroid;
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

export function waitForAndroidBridgeReady(timeoutMs = 1500): Promise<any> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const current = (window as any).NoteBaseAndroid;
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
      resolve(isAndroidBridgeReady() ? (window as any).NoteBaseAndroid : null);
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
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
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
        blob,
        mimeType: mimeType || blob.type || 'application/octet-stream',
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
  docId: string
): Promise<{ blob: Blob; mimeType: string; cachedAt: number } | null> {
  if (!docId) return null;
  const db = await openOfflineDb();
  if (!db) return null;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { blob: Blob; mimeType: string; cachedAt: number } | null) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch {}
      resolve(res);
    };
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(docId);
      let found: { blob: Blob; mimeType: string; cachedAt: number } | null = null;
      req.onsuccess = () => {
        const res = req.result as StoredOfflineFileRecord | undefined;
        if (res && res.blob instanceof Blob && res.blob.size > 0) {
          found = { blob: res.blob, mimeType: res.mimeType, cachedAt: res.cachedAt };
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
  const bridge = (window as any).NoteBaseAndroid;
  const bridgeOnline = bridge?.isNetworkConnected ? Boolean(bridge.isNetworkConnected()) : true;
  return !navigator.onLine || !bridgeOnline;
}
