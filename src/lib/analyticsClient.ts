'use client';

import {
  getDesktopCacheConfig,
  isAndroidStudentApp,
  isDeviceOffline,
} from './offlineCache';

export interface StudentAnalyticsPayload {
  eventType: 'portal_load' | 'filter_search';
  year?: string;
  branch?: string;
  semester?: string;
  materialType?: string;
}

interface QueuedAnalyticsEvent extends StudentAnalyticsPayload {
  platform: 'web' | 'windows' | 'android';
  clientTimestamp: string;
}

const PENDING_ANALYTICS_KEY = 'notebase_pending_analytics_v1';
const MAX_PENDING_ANALYTICS = 40;

let lastPortalLoadTrackedAt = 0;
let lastFilterSearchTrackedKey = '';
let lastFilterSearchTrackedAt = 0;
let flushInFlight = false;

function detectStudentPlatform(): 'web' | 'windows' | 'android' {
  if (typeof window === 'undefined') return 'web';
  if (isAndroidStudentApp()) return 'android';
  try {
    if (
      getDesktopCacheConfig() ||
      window.location.hash.includes('nbDesktopPort=') ||
      sessionStorage.getItem('notebase_desktop_platform_flag') === '1'
    ) {
      return 'windows';
    }
  } catch {}
  return 'web';
}

function readPendingQueue(): QueuedAnalyticsEvent[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PENDING_ANALYTICS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-MAX_PENDING_ANALYTICS) : [];
  } catch {
    return [];
  }
}

function writePendingQueue(items: QueuedAnalyticsEvent[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (items.length === 0) {
      localStorage.removeItem(PENDING_ANALYTICS_KEY);
    } else {
      localStorage.setItem(PENDING_ANALYTICS_KEY, JSON.stringify(items.slice(-MAX_PENDING_ANALYTICS)));
    }
  } catch {}
}

function enqueuePendingEvent(ev: QueuedAnalyticsEvent): void {
  const current = readPendingQueue();
  current.push(ev);
  writePendingQueue(current);
}

export async function flushPendingStudentAnalytics(): Promise<void> {
  if (typeof window === 'undefined' || isDeviceOffline() || flushInFlight) return;
  const queued = readPendingQueue();
  if (queued.length === 0) return;

  flushInFlight = true;
  try {
    const batch = queued.slice(0, 25);
    const res = await fetch('/api/analytics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: batch }),
      keepalive: true,
    });
    if (res.ok || res.status === 400) {
      const remaining = queued.slice(batch.length);
      writePendingQueue(remaining);
    }
  } catch {
    // Keep queued for next online session
  } finally {
    flushInFlight = false;
  }
}

export function markRecentFilterSearch(year: string, branch: string, semester: string, materialType?: string): void {
  const key = `${year}|${branch}|${semester}|${materialType || ''}`;
  lastFilterSearchTrackedKey = key;
  lastFilterSearchTrackedAt = Date.now();
  try {
    sessionStorage.setItem('nb_last_filter_track', JSON.stringify({ key, at: lastFilterSearchTrackedAt }));
  } catch {}
}

export function wasFilterSearchRecentlyTracked(
  year: string,
  branch: string,
  semester: string,
  materialType?: string
): boolean {
  const key = `${year}|${branch}|${semester}|${materialType || ''}`;
  const now = Date.now();
  if (lastFilterSearchTrackedKey === key && now - lastFilterSearchTrackedAt < 10_000) {
    return true;
  }
  try {
    const raw = sessionStorage.getItem('nb_last_filter_track');
    if (raw) {
      const parsed = JSON.parse(raw) as { key?: string; at?: number };
      if (parsed?.key === key && typeof parsed.at === 'number' && now - parsed.at < 10_000) {
        return true;
      }
    }
  } catch {}
  return false;
}

export function markPortalLoadSessionTracked(): void {
  lastPortalLoadTrackedAt = Date.now();
  try {
    sessionStorage.setItem('nb_portal_load_at', String(lastPortalLoadTrackedAt));
  } catch {}
}

export function wasPortalLoadRecentlyTracked(): boolean {
  const now = Date.now();
  if (now - lastPortalLoadTrackedAt < 5_000) return true;
  try {
    const raw = sessionStorage.getItem('nb_portal_load_at');
    const at = raw ? Number(raw) : 0;
    if (Number.isFinite(at) && now - at < 5_000) return true;
  } catch {}
  return false;
}

export function trackStudentAnalytics(payload: StudentAnalyticsPayload): void {
  if (typeof window === 'undefined') return;

  if (payload.eventType === 'portal_load') {
    if (wasPortalLoadRecentlyTracked()) return;
    markPortalLoadSessionTracked();
  } else if (payload.eventType === 'filter_search') {
    if (!payload.year || !payload.branch || !payload.semester) return;
    if (wasFilterSearchRecentlyTracked(payload.year, payload.branch, payload.semester, payload.materialType)) {
      return;
    }
    markRecentFilterSearch(payload.year, payload.branch, payload.semester, payload.materialType);
  }

  const eventRecord: QueuedAnalyticsEvent = {
    eventType: payload.eventType,
    year: payload.year,
    branch: payload.branch,
    semester: payload.semester,
    materialType: payload.materialType,
    platform: detectStudentPlatform(),
    clientTimestamp: new Date().toISOString(),
  };

  if (isDeviceOffline()) {
    enqueuePendingEvent(eventRecord);
    return;
  }

  void fetch('/api/analytics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(eventRecord),
    keepalive: true,
  })
    .then((res) => {
      if (!res.ok && (res.status === 429 || res.status >= 500)) {
        enqueuePendingEvent(eventRecord);
      } else {
        void flushPendingStudentAnalytics();
      }
    })
    .catch(() => {
      enqueuePendingEvent(eventRecord);
    });
}
