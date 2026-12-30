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
  qid?: string;
  platform: 'web' | 'windows' | 'android';
  clientTimestamp: string;
}

function stripInternalQueueFields(ev: QueuedAnalyticsEvent): Record<string, unknown> {
  return {
    eventType: ev.eventType,
    year: ev.year,
    branch: ev.branch,
    semester: ev.semester,
    materialType: ev.materialType,
    platform: ev.platform,
    clientTimestamp: ev.clientTimestamp,
  };
}

const PENDING_ANALYTICS_KEY = 'notebase_pending_analytics_v1';
const HARD_SEARCH_NAV_KEY = 'nb_hard_search_nav_at';
const MAX_PENDING_ANALYTICS = 40;

let hasTrackedPortalLoadInRuntime = false;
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
  if (readPendingQueue().length === 0) return;

  flushInFlight = true;
  try {
    for (let round = 0; round < 5; round++) {
      const snapshot = readPendingQueue();
      if (snapshot.length === 0) break;

      const batch = snapshot.slice(0, 25);
      const sentIds = new Set(batch.map((item) => item.qid).filter(Boolean));
      const res = await fetch('/api/analytics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: batch.map(stripInternalQueueFields) }),
        keepalive: true,
      });
      if (!res.ok && res.status !== 400) break;

      const latest = readPendingQueue();
      const remaining =
        sentIds.size > 0
          ? latest.filter((item) => (item.qid ? !sentIds.has(item.qid) : !batch.includes(item)))
          : latest.slice(batch.length);
      writePendingQueue(remaining);
      if (remaining.length === 0 || latest.length <= batch.length) break;
    }
  } catch {
    // Keep queued for next online session
  } finally {
    flushInFlight = false;
  }
}

export function markHardSearchNavigation(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(HARD_SEARCH_NAV_KEY, String(Date.now()));
  } catch {}
}

function consumeHardSearchNavigation(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = sessionStorage.getItem(HARD_SEARCH_NAV_KEY);
    if (!raw) return false;
    sessionStorage.removeItem(HARD_SEARCH_NAV_KEY);
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts < 15_000;
  } catch {
    return false;
  }
}

export function markRecentFilterSearch(year: string, branch: string, semester: string, materialType?: string): void {
  const key = `${year}|${branch}|${semester}|${materialType || ''}`;
  lastFilterSearchTrackedKey = key;
  lastFilterSearchTrackedAt = Date.now();
}

export function wasFilterSearchRecentlyTracked(
  year: string,
  branch: string,
  semester: string,
  materialType?: string
): boolean {
  const key = `${year}|${branch}|${semester}|${materialType || ''}`;
  return lastFilterSearchTrackedKey === key && Date.now() - lastFilterSearchTrackedAt < 2_000;
}

export function trackStudentAnalytics(payload: StudentAnalyticsPayload): void {
  if (typeof window === 'undefined') return;

  if (payload.eventType === 'portal_load') {
    if (hasTrackedPortalLoadInRuntime) return;
    if (consumeHardSearchNavigation()) {
      hasTrackedPortalLoadInRuntime = true;
      return;
    }
    hasTrackedPortalLoadInRuntime = true;
  } else if (payload.eventType === 'filter_search') {
    if (!payload.year || !payload.branch || !payload.semester) return;
    if (wasFilterSearchRecentlyTracked(payload.year, payload.branch, payload.semester, payload.materialType)) {
      return;
    }
    markRecentFilterSearch(payload.year, payload.branch, payload.semester, payload.materialType);
  }

  const eventRecord: QueuedAnalyticsEvent = {
    qid: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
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
    body: JSON.stringify(stripInternalQueueFields(eventRecord)),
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
