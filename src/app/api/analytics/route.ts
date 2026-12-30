import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/supabase';
import {
  consumePersistentRateLimitSlot,
  getClientIp,
  safeReadJsonBody,
  verifyActiveAdminSession,
} from '@/lib/serverAuth';

export const dynamic = 'force-dynamic';

const ALLOWED_YEARS = new Set(['1st Year', '2nd Year', '3rd Year', '4th Year']);
const ALLOWED_MATERIAL_TYPES = new Set(['Notes', 'PYQ', 'Lectures', 'Lab Manual']);
const ALLOWED_PLATFORMS = new Set(['web', 'windows', 'android']);

interface AggregatedAnalyticsEventPayload {
  bucketStart: string;
  eventType: 'portal_load' | 'filter_search';
  platform: string;
  year: string;
  branch: string;
  semester: string;
  materialType: string;
  filterKey: string;
  eventCount: number;
  lastEventAt: string;
}

interface RpcSummaryPayload {
  portalLoads?: number;
  filterSearches?: number;
  allTimePortalLoads?: number;
  allTimeFilterSearches?: number;
  filterStats?: Array<{
    filterKey: string;
    year: string;
    branch: string;
    semester: string;
    count: number;
    sharePercent: number;
    lastSearchedAt: string;
    materialTypes: Record<string, number>;
  }>;
  byYear?: Array<{ name: string; count: number; sharePercent: number }>;
  byBranch?: Array<{ name: string; count: number; sharePercent: number }>;
  bySemester?: Array<{ name: string; count: number; sharePercent: number }>;
  byMaterialType?: Array<{ name: string; count: number; sharePercent: number }>;
  byPlatformLoads?: Array<{ name: string; count: number; sharePercent: number }>;
  byPlatformSearches?: Array<{ name: string; count: number; sharePercent: number }>;
  timeline?: Array<{ key: string; portalLoads: number; filterSearches: number }>;
}

function isMissingFastCounterSetupError(error: unknown): boolean {
  const errObj = error as { message?: unknown; code?: unknown } | null;
  const msg = String(errObj?.message || '').toLowerCase();
  const code = String(errObj?.code || '').toUpperCase();
  return (
    code === '42883' ||
    code === 'PGRST202' ||
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('student_analytics_counts') ||
    msg.includes('record_student_analytics_events') ||
    msg.includes('get_student_analytics_summary')
  );
}

function resolveBucketStartIso(ms: number): string {
  const halfHourMs = 30 * 60 * 1000;
  return new Date(Math.floor(ms / halfHourMs) * halfHourMs).toISOString();
}

function seedTimelineMap(resolved: {
  range: string;
  startYmd: string;
  endYmd: string;
  hourlyGranularity: boolean;
}): Map<string, { portalLoads: number; filterSearches: number }> {
  const timelineMap = new Map<string, { portalLoads: number; filterSearches: number }>();
  if (resolved.hourlyGranularity) {
    for (let h = 0; h < 24; h++) {
      timelineMap.set(String(h).padStart(2, '0'), { portalLoads: 0, filterSearches: 0 });
    }
  } else if (resolved.range === 'year' && resolved.startYmd) {
    const yr = resolved.startYmd.slice(0, 4);
    for (let m = 1; m <= 12; m++) {
      timelineMap.set(`${yr}-${String(m).padStart(2, '0')}`, { portalLoads: 0, filterSearches: 0 });
    }
  } else if (resolved.startYmd && resolved.endYmd && resolved.range !== 'all') {
    const sP = parseYmd(resolved.startYmd);
    const eP = parseYmd(resolved.endYmd);
    if (sP && eP) {
      const startDayMs = Date.UTC(sP.y, sP.m - 1, sP.d);
      const endDayMs = Date.UTC(eP.y, eP.m - 1, eP.d);
      const diffDays = Math.round((endDayMs - startDayMs) / 86_400_000) + 1;
      if (diffDays > 0 && diffDays <= 62) {
        for (let i = 0; i < diffDays; i++) {
          const d = new Date(startDayMs + i * 86_400_000);
          const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
          timelineMap.set(k, { portalLoads: 0, filterSearches: 0 });
        }
      }
    }
  }
  return timelineMap;
}

function formatTimelineArray(
  hourlyGranularity: boolean,
  timelineMap: Map<string, { portalLoads: number; filterSearches: number }>
) {
  const monthShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return Array.from(timelineMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, counts]) => {
      let label = key;
      if (hourlyGranularity) {
        label = formatHourLabel(Number(key));
      } else if (/^\d{4}-\d{2}$/.test(key)) {
        const [, ms] = key.split('-');
        label = monthShort[Math.max(0, Number(ms) - 1)] || key;
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
        const [, ms, ds] = key.split('-');
        label = `${Number(ds)} ${monthShort[Math.max(0, Number(ms) - 1)] || ms}`;
      }
      return {
        key,
        label,
        portalLoads: counts.portalLoads,
        filterSearches: counts.filterSearches,
      };
    });
}

function sanitizeTextField(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen);
}

function parseYmd(raw: string | null): { y: number; m: number; d: number } | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
  const [ys, ms, ds] = raw.trim().split('-');
  const y = Number(ys);
  const m = Number(ms);
  const d = Number(ds);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return { y, m, d };
}

function parseYm(raw: string | null): { y: number; m: number } | null {
  if (!raw || !/^\d{4}-\d{2}$/.test(raw.trim())) return null;
  const [ys, ms] = raw.trim().split('-');
  const y = Number(ys);
  const m = Number(ms);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return null;
  return { y, m };
}

function formatYmdFromLocalMs(ms: number, tzOffsetMin: number): string {
  const shifted = new Date(ms - tzOffsetMin * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatHourLabel(hour: number): string {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}${hour < 12 ? 'a' : 'p'}`;
}

function localDayStartUtcMs(y: number, m: number, d: number, tzOffsetMin: number): number {
  return Date.UTC(y, m - 1, d, 0, 0, 0, 0) + tzOffsetMin * 60_000;
}

function localDayEndUtcMs(y: number, m: number, d: number, tzOffsetMin: number): number {
  return Date.UTC(y, m - 1, d, 23, 59, 59, 999) + tzOffsetMin * 60_000;
}

function resolveAnalyticsRange(searchParams: URLSearchParams): {
  range: string;
  startIso: string | null;
  endIso: string | null;
  startYmd: string;
  endYmd: string;
  tzOffsetMin: number;
  hourlyGranularity: boolean;
} {
  const rawRange = (searchParams.get('range') || 'week').trim().toLowerCase();
  const rawTz = Number(searchParams.get('tzOffset'));
  // Default to IST (-330) if unspecified; Date.prototype.getTimezoneOffset returns negative for +UTC
  const tzOffsetMin =
    Number.isFinite(rawTz) && rawTz >= -840 && rawTz <= 840 ? Math.trunc(rawTz) : -330;

  const nowMs = Date.now();
  const todayYmd = formatYmdFromLocalMs(nowMs, tzOffsetMin);
  const todayParts = parseYmd(todayYmd)!;

  if (rawRange === 'all') {
    return {
      range: 'all',
      startIso: null,
      endIso: null,
      startYmd: '',
      endYmd: todayYmd,
      tzOffsetMin,
      hourlyGranularity: false,
    };
  }

  if (rawRange === 'today') {
    return {
      range: 'today',
      startIso: new Date(localDayStartUtcMs(todayParts.y, todayParts.m, todayParts.d, tzOffsetMin)).toISOString(),
      endIso: new Date(localDayEndUtcMs(todayParts.y, todayParts.m, todayParts.d, tzOffsetMin)).toISOString(),
      startYmd: todayYmd,
      endYmd: todayYmd,
      tzOffsetMin,
      hourlyGranularity: true,
    };
  }

  if (rawRange === 'date') {
    const picked = parseYmd(searchParams.get('date')) || todayParts;
    const pickedYmd = `${picked.y}-${String(picked.m).padStart(2, '0')}-${String(picked.d).padStart(2, '0')}`;
    return {
      range: 'date',
      startIso: new Date(localDayStartUtcMs(picked.y, picked.m, picked.d, tzOffsetMin)).toISOString(),
      endIso: new Date(localDayEndUtcMs(picked.y, picked.m, picked.d, tzOffsetMin)).toISOString(),
      startYmd: pickedYmd,
      endYmd: pickedYmd,
      tzOffsetMin,
      hourlyGranularity: true,
    };
  }

  if (rawRange === 'month') {
    const ym = parseYm(searchParams.get('month')) || { y: todayParts.y, m: todayParts.m };
    const lastDay = new Date(Date.UTC(ym.y, ym.m, 0)).getUTCDate();
    const startYmd = `${ym.y}-${String(ym.m).padStart(2, '0')}-01`;
    const endYmd = `${ym.y}-${String(ym.m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    return {
      range: 'month',
      startIso: new Date(localDayStartUtcMs(ym.y, ym.m, 1, tzOffsetMin)).toISOString(),
      endIso: new Date(localDayEndUtcMs(ym.y, ym.m, lastDay, tzOffsetMin)).toISOString(),
      startYmd,
      endYmd,
      tzOffsetMin,
      hourlyGranularity: false,
    };
  }

  if (rawRange === 'year') {
    const rawYearNum = Number(searchParams.get('yearNum'));
    const y =
      Number.isInteger(rawYearNum) && rawYearNum >= 2020 && rawYearNum <= 2100
        ? rawYearNum
        : todayParts.y;
    return {
      range: 'year',
      startIso: new Date(localDayStartUtcMs(y, 1, 1, tzOffsetMin)).toISOString(),
      endIso: new Date(localDayEndUtcMs(y, 12, 31, tzOffsetMin)).toISOString(),
      startYmd: `${y}-01-01`,
      endYmd: `${y}-12-31`,
      tzOffsetMin,
      hourlyGranularity: false,
    };
  }

  if (rawRange === 'custom') {
    const fromP = parseYmd(searchParams.get('from')) || todayParts;
    const toP = parseYmd(searchParams.get('to')) || todayParts;
    const fromMs = localDayStartUtcMs(fromP.y, fromP.m, fromP.d, tzOffsetMin);
    const toMs = localDayEndUtcMs(toP.y, toP.m, toP.d, tzOffsetMin);
    const [orderedStart, orderedEnd] = fromMs <= toMs ? [fromP, toP] : [toP, fromP];
    const sYmd = `${orderedStart.y}-${String(orderedStart.m).padStart(2, '0')}-${String(orderedStart.d).padStart(2, '0')}`;
    const eYmd = `${orderedEnd.y}-${String(orderedEnd.m).padStart(2, '0')}-${String(orderedEnd.d).padStart(2, '0')}`;
    return {
      range: 'custom',
      startIso: new Date(localDayStartUtcMs(orderedStart.y, orderedStart.m, orderedStart.d, tzOffsetMin)).toISOString(),
      endIso: new Date(localDayEndUtcMs(orderedEnd.y, orderedEnd.m, orderedEnd.d, tzOffsetMin)).toISOString(),
      startYmd: sYmd,
      endYmd: eYmd,
      tzOffsetMin,
      hourlyGranularity: sYmd === eYmd,
    };
  }

  // Default: rolling last 7 days (including today) or explicit weekStart
  const weekStartParam = parseYmd(searchParams.get('weekStart'));
  if (weekStartParam) {
    const startMs = localDayStartUtcMs(weekStartParam.y, weekStartParam.m, weekStartParam.d, tzOffsetMin);
    const endShifted = new Date(Date.UTC(weekStartParam.y, weekStartParam.m - 1, weekStartParam.d + 6));
    const eY = endShifted.getUTCFullYear();
    const eM = endShifted.getUTCMonth() + 1;
    const eD = endShifted.getUTCDate();
    return {
      range: 'week',
      startIso: new Date(startMs).toISOString(),
      endIso: new Date(localDayEndUtcMs(eY, eM, eD, tzOffsetMin)).toISOString(),
      startYmd: `${weekStartParam.y}-${String(weekStartParam.m).padStart(2, '0')}-${String(weekStartParam.d).padStart(2, '0')}`,
      endYmd: `${eY}-${String(eM).padStart(2, '0')}-${String(eD).padStart(2, '0')}`,
      tzOffsetMin,
      hourlyGranularity: false,
    };
  }

  const startShifted = new Date(Date.UTC(todayParts.y, todayParts.m - 1, todayParts.d - 6));
  const sY = startShifted.getUTCFullYear();
  const sM = startShifted.getUTCMonth() + 1;
  const sD = startShifted.getUTCDate();
  return {
    range: 'week',
    startIso: new Date(localDayStartUtcMs(sY, sM, sD, tzOffsetMin)).toISOString(),
    endIso: new Date(localDayEndUtcMs(todayParts.y, todayParts.m, todayParts.d, tzOffsetMin)).toISOString(),
    startYmd: `${sY}-${String(sM).padStart(2, '0')}-${String(sD).padStart(2, '0')}`,
    endYmd: todayYmd,
    tzOffsetMin,
    hourlyGranularity: false,
  };
}

/**
 * POST /api/analytics
 * Public endpoint called by Student Portal when loading `/` or searching filters.
 */
export async function POST(req: NextRequest) {
  try {
    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json({ success: false, error: 'Database unavailable.' }, { status: 200 });
    }

    const rateCheck = await consumePersistentRateLimitSlot(
      client,
      `student-analytics:${getClientIp(req)}`,
      600,
      60 * 1000
    );
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { success: false, error: 'Rate limit exceeded.' },
        { status: 429, headers: { 'Retry-After': String(rateCheck.retryAfterSec) } }
      );
    }

    const parsed = await safeReadJsonBody(req, 32 * 1024);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid payload.' }, { status: 400 });
    }

    const rawEvents: Array<Record<string, unknown>> = Array.isArray(parsed.body?.events)
      ? (parsed.body.events as Array<Record<string, unknown>>).slice(0, 25)
      : [parsed.body as Record<string, unknown>];

    const nowMs = Date.now();
    const minValidTs = nowMs - 30 * 24 * 60 * 60 * 1000;
    const maxValidTs = nowMs + 5 * 60 * 1000;
    let totalEvents = 0;
    const bucketMap = new Map<string, AggregatedAnalyticsEventPayload>();

    for (const item of rawEvents) {
      if (!item || typeof item !== 'object') continue;
      const rawEventType = String(item.eventType || '').trim();
      if (rawEventType !== 'portal_load' && rawEventType !== 'filter_search') continue;

      const rawPlatform = String(item.platform || 'web').trim().toLowerCase();
      const platform = ALLOWED_PLATFORMS.has(rawPlatform) ? rawPlatform : 'web';

      let year = '';
      let branch = '';
      let semester = '';
      let materialType = '';
      let filterKey = '';

      if (rawEventType === 'filter_search') {
        year = sanitizeTextField(item.year, 24);
        branch = sanitizeTextField(item.branch, 80);
        semester = sanitizeTextField(item.semester, 32);
        const rawMatType = sanitizeTextField(item.materialType, 24);
        materialType = ALLOWED_MATERIAL_TYPES.has(rawMatType) ? rawMatType : '';
        if (!ALLOWED_YEARS.has(year) || !branch || !semester) continue;
        filterKey = `${year} · ${branch} · ${semester}`;
      }

      let createdAtMs = nowMs;
      if (typeof item.clientTimestamp === 'string' && item.clientTimestamp.trim()) {
        const parsedMs = Date.parse(item.clientTimestamp.trim());
        if (Number.isFinite(parsedMs) && parsedMs >= minValidTs && parsedMs <= maxValidTs) {
          createdAtMs = parsedMs;
        }
      }
      const createdAtIso = new Date(createdAtMs).toISOString();
      const bucketStart = resolveBucketStartIso(createdAtMs);
      const bucketKey = `${bucketStart}|${rawEventType}|${platform}|${year}|${branch}|${semester}|${materialType}`;

      const existingBucket = bucketMap.get(bucketKey);
      if (existingBucket) {
        existingBucket.eventCount += 1;
        if (createdAtIso > existingBucket.lastEventAt) {
          existingBucket.lastEventAt = createdAtIso;
        }
      } else {
        bucketMap.set(bucketKey, {
          bucketStart,
          eventType: rawEventType,
          platform,
          year,
          branch,
          semester,
          materialType,
          filterKey,
          eventCount: 1,
          lastEventAt: createdAtIso,
        });
      }
      totalEvents += 1;
    }

    if (totalEvents === 0) {
      return NextResponse.json({ success: false, error: 'No valid analytics events provided.' }, { status: 400 });
    }

    const aggregatedEvents = Array.from(bucketMap.values());
    const { error: rpcError } = await client.rpc('record_student_analytics_events', {
      p_events: aggregatedEvents,
    });

    if (rpcError) {
      if (isMissingFastCounterSetupError(rpcError)) {
        return NextResponse.json({ success: false, tableMissing: true }, { status: 200 });
      }
      console.warn('Analytics count RPC warning:', rpcError.message);
      return NextResponse.json({ success: false }, { status: 200 });
    }

    return NextResponse.json(
      { success: true, recorded: totalEvents, bucketsUpdated: aggregatedEvents.length, mode: 'counts' },
      { status: 201 }
    );
  } catch (err) {
    console.error('Analytics POST error:', err);
    return NextResponse.json({ success: false }, { status: 200 });
  }
}

/**
 * GET /api/analytics
 * Admin-only endpoint returning portal load counts, top searched filters, and timeline breakdowns.
 */
export async function GET(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Only Admin can view student portal analytics.' },
        { status: 401 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const { searchParams } = new URL(req.url);
    const resolved = resolveAnalyticsRange(searchParams);

    // 1. Fast path: single DB-side SQL aggregation over pre-counted `student_analytics_counts`
    const { data: rpcSummaryRaw, error: rpcSummaryErr } = await client.rpc('get_student_analytics_summary', {
      p_start: resolved.startIso,
      p_end: resolved.endIso,
      p_range: resolved.range,
      p_tz_offset_min: resolved.tzOffsetMin,
    });

    if (!rpcSummaryErr && rpcSummaryRaw && typeof rpcSummaryRaw === 'object') {
      const summary = rpcSummaryRaw as RpcSummaryPayload;
      const timelineMap = seedTimelineMap(resolved);
      for (const item of Array.isArray(summary.timeline) ? summary.timeline : []) {
        if (!item?.key) continue;
        const existing = timelineMap.get(item.key) || { portalLoads: 0, filterSearches: 0 };
        existing.portalLoads += Number(item.portalLoads) || 0;
        existing.filterSearches += Number(item.filterSearches) || 0;
        timelineMap.set(item.key, existing);
      }

      const filterStats = Array.isArray(summary.filterStats) ? summary.filterStats : [];
      const byPlatformLoads = Array.isArray(summary.byPlatformLoads) ? summary.byPlatformLoads : [];
      const byPlatformSearches = Array.isArray(summary.byPlatformSearches) ? summary.byPlatformSearches : [];

      return NextResponse.json(
        {
          success: true,
          usingFastCounters: true,
          range: resolved.range,
          startDate: resolved.startYmd,
          endDate: resolved.endYmd,
          hourlyGranularity: resolved.hourlyGranularity,
          portalLoads: Number(summary.portalLoads) || 0,
          filterSearches: Number(summary.filterSearches) || 0,
          uniqueFiltersCount: filterStats.length,
          allTimePortalLoads: Number(summary.allTimePortalLoads) || 0,
          allTimeFilterSearches: Number(summary.allTimeFilterSearches) || 0,
          truncated: false,
          mostSearchedFilter: filterStats[0] || null,
          filterStats,
          byYear: Array.isArray(summary.byYear) ? summary.byYear : [],
          byBranch: Array.isArray(summary.byBranch) ? summary.byBranch : [],
          bySemester: Array.isArray(summary.bySemester) ? summary.bySemester : [],
          byMaterialType: Array.isArray(summary.byMaterialType) ? summary.byMaterialType : [],
          byPlatform: byPlatformLoads,
          byPlatformLoads,
          byPlatformSearches,
          timeline: formatTimelineArray(resolved.hourlyGranularity, timelineMap),
        },
        { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
      );
    }

    if (rpcSummaryErr) {
      if (isMissingFastCounterSetupError(rpcSummaryErr)) {
        return NextResponse.json(
          {
            success: false,
            tableMissing: true,
            error: 'Table "student_analytics_counts" or its analytics RPC functions do not exist in Supabase yet.',
          },
          { status: 503 }
        );
      }
      console.error('Analytics summary RPC error:', rpcSummaryErr);
      return NextResponse.json(
        { success: false, error: 'Failed to load student portal analytics.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { success: false, error: 'Empty analytics summary returned.' },
      { status: 500 }
    );
  } catch (err) {
    console.error('Analytics GET error:', err);
    return NextResponse.json(
      { success: false, error: 'Error fetching student portal analytics.' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/analytics
 * Admin-only: optionally deletes student analytics rows older than or within a selected date range.
 */
export async function DELETE(req: NextRequest) {
  try {
    if (!(await verifyActiveAdminSession(req))) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Only Admin can delete student analytics.' },
        { status: 401 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const parsed = await safeReadJsonBody(req, 4096);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const fromYmd = parseYmd(typeof parsed.body?.fromDate === 'string' ? parsed.body.fromDate : null);
    const toYmd = parseYmd(typeof parsed.body?.toDate === 'string' ? parsed.body.toDate : null);
    if (!fromYmd || !toYmd) {
      return NextResponse.json(
        { success: false, error: 'Valid From Date and To Date (YYYY-MM-DD) are required.' },
        { status: 400 }
      );
    }
    const rawTz = Number(parsed.body?.tzOffset);
    const tzOffsetMin =
      Number.isFinite(rawTz) && rawTz >= -840 && rawTz <= 840 ? Math.trunc(rawTz) : -330;

    const startMs = localDayStartUtcMs(fromYmd.y, fromYmd.m, fromYmd.d, tzOffsetMin);
    const endMs = localDayEndUtcMs(toYmd.y, toYmd.m, toYmd.d, tzOffsetMin);
    if (startMs > endMs) {
      return NextResponse.json(
        { success: false, error: 'From Date cannot be after To Date.' },
        { status: 400 }
      );
    }

    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(endMs).toISOString();

    const { data: countRows, error: countsDelError } = await client
      .from('student_analytics_counts')
      .delete()
      .gte('bucket_start', startIso)
      .lte('bucket_start', endIso)
      .select('event_count');

    if (countsDelError) {
      if (isMissingFastCounterSetupError(countsDelError)) {
        return NextResponse.json(
          { success: false, tableMissing: true, error: 'Table "student_analytics_counts" does not exist yet.' },
          { status: 503 }
        );
      }
      return NextResponse.json({ success: false, error: 'Failed to delete analytics range.' }, { status: 500 });
    }

    const deletedCount = Array.isArray(countRows)
      ? countRows.reduce((sum, r) => sum + (Number((r as { event_count?: unknown }).event_count) || 0), 0)
      : 0;
    return NextResponse.json({ success: true, deletedCount });
  } catch (err) {
    console.error('Analytics DELETE error:', err);
    return NextResponse.json({ success: false, error: 'Error deleting analytics data.' }, { status: 500 });
  }
}
