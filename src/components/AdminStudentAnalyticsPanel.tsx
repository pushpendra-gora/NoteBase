'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Calendar,
  Copy,
  Download,
  Filter,
  Globe,
  Loader2,
  Monitor,
  RefreshCw,
  Search,
  Smartphone,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { generateStudentAnalyticsPdfBlob } from '../lib/analyticsPdfExport';
import { triggerBlobDownload } from '../lib/zipExport';
import { useModalBackHandler } from '../lib/modalBackStack';

type AnalyticsRangeMode = 'today' | 'date' | 'week' | 'month' | 'year' | 'custom' | 'all';

interface FilterStatEntry {
  filterKey: string;
  year: string;
  branch: string;
  semester: string;
  count: number;
  sharePercent: number;
  lastSearchedAt: string;
  materialTypes: Record<string, number>;
}

interface DimensionBreakdown {
  name: string;
  count: number;
  sharePercent: number;
}

interface TimelineBucket {
  key: string;
  label: string;
  portalLoads: number;
  filterSearches: number;
}

interface AnalyticsApiResponse {
  success: boolean;
  tableMissing?: boolean;
  usingFastCounters?: boolean;
  error?: string;
  range?: string;
  startDate?: string;
  endDate?: string;
  hourlyGranularity?: boolean;
  portalLoads?: number;
  filterSearches?: number;
  uniqueFiltersCount?: number;
  allTimePortalLoads?: number;
  allTimeFilterSearches?: number;
  mostSearchedFilter?: FilterStatEntry | null;
  filterStats?: FilterStatEntry[];
  byYear?: DimensionBreakdown[];
  byBranch?: DimensionBreakdown[];
  bySemester?: DimensionBreakdown[];
  byMaterialType?: DimensionBreakdown[];
  byPlatform?: DimensionBreakdown[];
  byPlatformLoads?: DimensionBreakdown[];
  byPlatformSearches?: DimensionBreakdown[];
  timeline?: TimelineBucket[];
}

const STUDENT_ANALYTICS_SQL = `create table if not exists public.student_analytics_counts (
  bucket_start timestamp with time zone not null,
  event_type text not null,
  platform text not null default 'web',
  year text not null default '',
  branch text not null default '',
  semester text not null default '',
  material_type text not null default '',
  filter_key text not null default '',
  event_count bigint not null default 0,
  last_event_at timestamp with time zone not null default timezone('utc'::text, now()),
  primary key (bucket_start, event_type, platform, year, branch, semester, material_type)
);

create index if not exists idx_student_analytics_counts_bucket on public.student_analytics_counts(bucket_start desc);
create index if not exists idx_student_analytics_counts_type_bucket on public.student_analytics_counts(event_type, bucket_start desc);
create index if not exists idx_student_analytics_counts_filter on public.student_analytics_counts(filter_key, bucket_start desc);

alter table public.student_analytics_counts enable row level security;
drop policy if exists "Deny anon for student_analytics_counts" on public.student_analytics_counts;
create policy "Deny anon for student_analytics_counts" on public.student_analytics_counts for all to anon, authenticated using (false) with check (false);

create or replace function public.record_student_analytics_events(p_events jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  item jsonb;
  v_count integer := 0;
  v_delta bigint;
  v_bucket timestamp with time zone;
  v_last timestamp with time zone;
begin
  if p_events is null or jsonb_typeof(p_events) <> 'array' then
    return 0;
  end if;
  for item in select * from jsonb_array_elements(p_events)
  loop
    v_delta := greatest(1, coalesce((item->>'eventCount')::bigint, 1));
    v_bucket := (item->>'bucketStart')::timestamp with time zone;
    v_last := coalesce((item->>'lastEventAt')::timestamp with time zone, v_bucket);
    insert into public.student_analytics_counts (
      bucket_start, event_type, platform, year, branch, semester, material_type, filter_key, event_count, last_event_at
    )
    values (
      v_bucket,
      coalesce(item->>'eventType', ''),
      coalesce(nullif(item->>'platform', ''), 'web'),
      coalesce(item->>'year', ''),
      coalesce(item->>'branch', ''),
      coalesce(item->>'semester', ''),
      coalesce(item->>'materialType', ''),
      coalesce(item->>'filterKey', ''),
      v_delta,
      v_last
    )
    on conflict (bucket_start, event_type, platform, year, branch, semester, material_type) do update
      set event_count = public.student_analytics_counts.event_count + excluded.event_count,
          filter_key = case when excluded.filter_key <> '' then excluded.filter_key else public.student_analytics_counts.filter_key end,
          last_event_at = greatest(public.student_analytics_counts.last_event_at, excluded.last_event_at);
    v_count := v_count + v_delta::integer;
  end loop;
  return v_count;
end;
$$;

create or replace function public.get_student_analytics_summary(
  p_start timestamp with time zone,
  p_end timestamp with time zone,
  p_range text default 'week',
  p_tz_offset_min integer default -330
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_all_loads bigint := 0;
  v_all_searches bigint := 0;
  v_range_loads bigint := 0;
  v_range_searches bigint := 0;
  v_hourly boolean := (p_range in ('today', 'date')) or (p_range = 'custom' and p_start is not null and p_end is not null and (p_end - p_start) <= interval '25 hours');
  v_filter_stats jsonb := '[]'::jsonb;
  v_by_year jsonb := '[]'::jsonb;
  v_by_branch jsonb := '[]'::jsonb;
  v_by_semester jsonb := '[]'::jsonb;
  v_by_material jsonb := '[]'::jsonb;
  v_by_platform_loads jsonb := '[]'::jsonb;
  v_by_platform_searches jsonb := '[]'::jsonb;
  v_timeline jsonb := '[]'::jsonb;
begin
  select coalesce(sum(event_count) filter (where event_type = 'portal_load'), 0), coalesce(sum(event_count) filter (where event_type = 'filter_search'), 0)
  into v_all_loads, v_all_searches from public.student_analytics_counts;

  select coalesce(sum(event_count) filter (where event_type = 'portal_load'), 0), coalesce(sum(event_count) filter (where event_type = 'filter_search'), 0)
  into v_range_loads, v_range_searches from public.student_analytics_counts
  where (p_start is null or bucket_start >= p_start) and (p_end is null or bucket_start <= p_end);

  with scoped as (
    select * from public.student_analytics_counts
    where event_type = 'filter_search' and (p_start is null or bucket_start >= p_start) and (p_end is null or bucket_start <= p_end)
  ),
  per_mat as (
    select coalesce(nullif(filter_key, ''), year || ' · ' || branch || ' · ' || semester) as fk, year, branch, semester, material_type, sum(event_count)::bigint as mat_count, max(last_event_at) as last_at
    from scoped where year <> '' and branch <> '' and semester <> '' group by 1, 2, 3, 4, 5
  ),
  per_filter as (
    select fk, year, branch, semester, sum(mat_count)::bigint as total_count, max(last_at) as last_searched_at, coalesce(jsonb_object_agg(material_type, mat_count) filter (where material_type <> ''), '{}'::jsonb) as material_types
    from per_mat group by 1, 2, 3, 4
  )
  select coalesce(jsonb_agg(jsonb_build_object('filterKey', fk, 'year', year, 'branch', branch, 'semester', semester, 'count', total_count, 'sharePercent', case when v_range_searches > 0 then round((total_count::numeric / v_range_searches::numeric) * 100, 1) else 0 end, 'lastSearchedAt', to_char(timezone('UTC', last_searched_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'materialTypes', material_types) order by total_count desc, last_searched_at desc), '[]'::jsonb)
  into v_filter_stats from per_filter;

  select coalesce(jsonb_agg(jsonb_build_object('name', dim_name, 'count', dim_count, 'sharePercent', case when v_range_searches > 0 then round((dim_count::numeric / v_range_searches::numeric) * 100, 1) else 0 end) order by dim_count desc, dim_name asc), '[]'::jsonb)
  into v_by_year from (select year as dim_name, sum(event_count)::bigint as dim_count from public.student_analytics_counts where event_type = 'filter_search' and year <> '' and (p_start is null or bucket_start >= p_start) and (p_end is null or bucket_start <= p_end) group by year) t;

  select coalesce(jsonb_agg(jsonb_build_object('name', dim_name, 'count', dim_count, 'sharePercent', case when v_range_searches > 0 then round((dim_count::numeric / v_range_searches::numeric) * 100, 1) else 0 end) order by dim_count desc, dim_name asc), '[]'::jsonb)
  into v_by_branch from (select branch as dim_name, sum(event_count)::bigint as dim_count from public.student_analytics_counts where event_type = 'filter_search' and branch <> '' and (p_start is null or bucket_start >= p_start) and (p_end is null or bucket_start <= p_end) group by branch) t;

  select coalesce(jsonb_agg(jsonb_build_object('name', dim_name, 'count', dim_count, 'sharePercent', case when v_range_searches > 0 then round((dim_count::numeric / v_range_searches::numeric) * 100, 1) else 0 end) order by dim_count desc, dim_name asc), '[]'::jsonb)
  into v_by_semester from (select semester as dim_name, sum(event_count)::bigint as dim_count from public.student_analytics_counts where event_type = 'filter_search' and semester <> '' and (p_start is null or bucket_start >= p_start) and (p_end is null or bucket_start <= p_end) group by semester) t;

  select coalesce(jsonb_agg(jsonb_build_object('name', dim_name, 'count', dim_count, 'sharePercent', case when v_range_searches > 0 then round((dim_count::numeric / v_range_searches::numeric) * 100, 1) else 0 end) order by dim_count desc, dim_name asc), '[]'::jsonb)
  into v_by_material from (select material_type as dim_name, sum(event_count)::bigint as dim_count from public.student_analytics_counts where event_type = 'filter_search' and material_type <> '' and (p_start is null or bucket_start >= p_start) and (p_end is null or bucket_start <= p_end) group by material_type) t;

  select coalesce(jsonb_agg(jsonb_build_object('name', dim_name, 'count', dim_count, 'sharePercent', case when v_range_loads > 0 then round((dim_count::numeric / v_range_loads::numeric) * 100, 1) else 0 end) order by dim_count desc), '[]'::jsonb)
  into v_by_platform_loads from (select coalesce(nullif(platform, ''), 'web') as dim_name, sum(event_count)::bigint as dim_count from public.student_analytics_counts where event_type = 'portal_load' and (p_start is null or bucket_start >= p_start) and (p_end is null or bucket_start <= p_end) group by 1) t;

  select coalesce(jsonb_agg(jsonb_build_object('name', dim_name, 'count', dim_count, 'sharePercent', case when v_range_searches > 0 then round((dim_count::numeric / v_range_searches::numeric) * 100, 1) else 0 end) order by dim_count desc), '[]'::jsonb)
  into v_by_platform_searches from (select coalesce(nullif(platform, ''), 'web') as dim_name, sum(event_count)::bigint as dim_count from public.student_analytics_counts where event_type = 'filter_search' and (p_start is null or bucket_start >= p_start) and (p_end is null or bucket_start <= p_end) group by 1) t;

  select coalesce(jsonb_agg(jsonb_build_object('key', bucket_key, 'portalLoads', portal_loads, 'filterSearches', filter_searches) order by bucket_key asc), '[]'::jsonb)
  into v_timeline from (
    select
      case when v_hourly then to_char(timezone('UTC', bucket_start - (p_tz_offset_min * interval '1 minute')), 'HH24') when p_range = 'year' then to_char(timezone('UTC', bucket_start - (p_tz_offset_min * interval '1 minute')), 'YYYY-MM') else to_char(timezone('UTC', bucket_start - (p_tz_offset_min * interval '1 minute')), 'YYYY-MM-DD') end as bucket_key,
      coalesce(sum(event_count) filter (where event_type = 'portal_load'), 0)::bigint as portal_loads,
      coalesce(sum(event_count) filter (where event_type = 'filter_search'), 0)::bigint as filter_searches
    from public.student_analytics_counts
    where (p_start is null or bucket_start >= p_start) and (p_end is null or bucket_start <= p_end)
    group by 1
  ) t;

  return jsonb_build_object('portalLoads', v_range_loads, 'filterSearches', v_range_searches, 'allTimePortalLoads', v_all_loads, 'allTimeFilterSearches', v_all_searches, 'filterStats', v_filter_stats, 'byYear', v_by_year, 'byBranch', v_by_branch, 'bySemester', v_by_semester, 'byMaterialType', v_by_material, 'byPlatformLoads', v_by_platform_loads, 'byPlatformSearches', v_by_platform_searches, 'timeline', v_timeline);
end;
$$;

revoke all on function public.record_student_analytics_events(jsonb) from public, anon, authenticated;
grant execute on function public.record_student_analytics_events(jsonb) to service_role;
revoke all on function public.get_student_analytics_summary(timestamp with time zone, timestamp with time zone, text, integer) from public, anon, authenticated;
grant execute on function public.get_student_analytics_summary(timestamp with time zone, timestamp with time zone, text, integer) to service_role;`;

function getTodayLocalYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getCurrentLocalYm(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function shiftLocalYmd(daysDelta: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysDelta);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getMonthStartLocalYmd(): string {
  const dt = new Date();
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
}

export default function AdminStudentAnalyticsPanel({
  onUnauthorized,
  onCopySql,
  onShowToast,
  onConfirmDelete,
}: {
  onUnauthorized: () => void;
  onCopySql: (sql: string) => void;
  onShowToast: (msg: string, type: 'success' | 'error' | 'info') => void;
  onConfirmDelete: (cfg: {
    title: string;
    message: string;
    onConfirm: () => Promise<void>;
  }) => void;
}) {
  const [rangeMode, setRangeMode] = useState<AnalyticsRangeMode>('week');
  const [pickedDate, setPickedDate] = useState<string>(() => getTodayLocalYmd());
  const [weekStartDate, setWeekStartDate] = useState<string>('');
  const [pickedMonth, setPickedMonth] = useState<string>(() => getCurrentLocalYm());
  const [pickedYear, setPickedYear] = useState<number>(() => new Date().getFullYear());
  const [customFromDate, setCustomFromDate] = useState<string>(() => getTodayLocalYmd());
  const [customToDate, setCustomToDate] = useState<string>(() => getTodayLocalYmd());

  const [filterSearchText, setFilterSearchText] = useState('');
  const [pruneFromDate, setPruneFromDate] = useState('');
  const [pruneToDate, setPruneToDate] = useState('');

  const [isLoading, setIsLoading] = useState(false);
  const [tableMissing, setTableMissing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [data, setData] = useState<AnalyticsApiResponse | null>(null);
  const [isPdfModalOpen, setIsPdfModalOpen] = useState(false);
  const [pdfAllTime, setPdfAllTime] = useState(false);
  const [pdfFromDate, setPdfFromDate] = useState<string>(() => shiftLocalYmd(-6));
  const [pdfToDate, setPdfToDate] = useState<string>(() => getTodayLocalYmd());
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const isDownloadingPdfRef = useRef(false);
  isDownloadingPdfRef.current = isDownloadingPdf;
  const requestSeqRef = useRef(0);

  useModalBackHandler(
    isPdfModalOpen,
    () => {
      if (!isDownloadingPdfRef.current) setIsPdfModalOpen(false);
    },
    {
      modalKey: 'student-analytics-pdf-modal',
      pushHistory: true,
      canClose: () => !isDownloadingPdfRef.current,
    }
  );
  const abortControllerRef = useRef<AbortController | null>(null);

  const loadAnalytics = useCallback(async () => {
    const reqId = ++requestSeqRef.current;
    try {
      abortControllerRef.current?.abort();
    } catch {}
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setErrorMsg(null);
    try {
      const tzOffset = new Date().getTimezoneOffset();
      const params = new URLSearchParams({
        range: rangeMode,
        tzOffset: String(tzOffset),
      });
      if (rangeMode === 'date' && pickedDate) params.set('date', pickedDate);
      if (rangeMode === 'week' && weekStartDate) params.set('weekStart', weekStartDate);
      if (rangeMode === 'month' && pickedMonth) params.set('month', pickedMonth);
      if (rangeMode === 'year') params.set('yearNum', String(pickedYear));
      if (rangeMode === 'custom') {
        if (customFromDate) params.set('from', customFromDate);
        if (customToDate) params.set('to', customToDate);
      }

      const res = await fetch(`/api/analytics?${params.toString()}`, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      });
      if (reqId !== requestSeqRef.current) return;
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const json = (await res.json().catch(() => null)) as AnalyticsApiResponse | null;
      if (reqId !== requestSeqRef.current) return;
      if (res.ok && json?.success) {
        setTableMissing(false);
        setData(json);
      } else {
        setTableMissing(Boolean(json?.tableMissing));
        setErrorMsg(json?.error || 'Could not load student portal analytics.');
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      if (reqId !== requestSeqRef.current) return;
      setErrorMsg('Unable to reach server to load student analytics.');
    } finally {
      if (reqId === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  }, [
    rangeMode,
    pickedDate,
    weekStartDate,
    pickedMonth,
    pickedYear,
    customFromDate,
    customToDate,
    onUnauthorized,
  ]);

  useEffect(() => {
    void loadAnalytics();
    return () => {
      try {
        abortControllerRef.current?.abort();
      } catch {}
    };
  }, [loadAnalytics]);

  const filterStats = useMemo(() => {
    const all = data?.filterStats || [];
    const q = filterSearchText.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (f) =>
        f.filterKey.toLowerCase().includes(q) ||
        f.year.toLowerCase().includes(q) ||
        f.branch.toLowerCase().includes(q) ||
        f.semester.toLowerCase().includes(q)
    );
  }, [data?.filterStats, filterSearchText]);

  const timeline = useMemo(() => data?.timeline || [], [data?.timeline]);
  const maxTimelineVal = useMemo(() => {
    let m = 1;
    for (const t of timeline) {
      m = Math.max(m, t.portalLoads, t.filterSearches);
    }
    return m;
  }, [timeline]);

  const buildPlatformCountMap = (items?: DimensionBreakdown[]) => {
    const map: Record<string, number> = { web: 0, windows: 0, android: 0 };
    for (const p of items || []) {
      map[p.name] = p.count;
    }
    return map;
  };

  const loadPlatformCounts = useMemo(
    () => buildPlatformCountMap(data?.byPlatformLoads ?? data?.byPlatform),
    [data?.byPlatformLoads, data?.byPlatform]
  );

  const searchPlatformCounts = useMemo(
    () => buildPlatformCountMap(data?.byPlatformSearches),
    [data?.byPlatformSearches]
  );

  const handlePruneRange = () => {
    if (!pruneFromDate || !pruneToDate) {
      onShowToast('Please select both From Date and To Date.', 'error');
      return;
    }
    if (pruneFromDate > pruneToDate) {
      onShowToast('From Date cannot be after To Date.', 'error');
      return;
    }
    onConfirmDelete({
      title: 'Delete Student Analytics Data',
      message: `Permanently delete student portal analytics records from ${pruneFromDate} to ${pruneToDate} from Supabase?`,
      onConfirm: async () => {
        const res = await fetch('/api/analytics', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fromDate: pruneFromDate,
            toDate: pruneToDate,
            tzOffset: new Date().getTimezoneOffset(),
          }),
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success) {
          onShowToast(
            `Deleted ${typeof json.deletedCount === 'number' ? json.deletedCount : 0} analytics record(s).`,
            'success'
          );
          await loadAnalytics();
        } else {
          onShowToast(json?.error || 'Failed to delete analytics range.', 'error');
        }
      },
    });
  };

  const openPdfDownloadModal = () => {
    setPdfError(null);
    if (rangeMode === 'all') {
      setPdfAllTime(true);
      setPdfFromDate(shiftLocalYmd(-29));
      setPdfToDate(getTodayLocalYmd());
    } else if (data?.startDate && data?.endDate) {
      setPdfAllTime(false);
      setPdfFromDate(data.startDate);
      setPdfToDate(data.endDate);
    } else {
      setPdfAllTime(false);
      setPdfFromDate(shiftLocalYmd(-6));
      setPdfToDate(getTodayLocalYmd());
    }
    setIsPdfModalOpen(true);
  };

  const handleDownloadAnalyticsPdf = async () => {
    if (isDownloadingPdf) return;
    if (!pdfAllTime) {
      if (!pdfFromDate || !pdfToDate) {
        setPdfError('Please select both From Date and To Date.');
        return;
      }
      if (pdfFromDate > pdfToDate) {
        setPdfError('From Date cannot be after To Date.');
        return;
      }
    }

    setIsDownloadingPdf(true);
    setPdfError(null);
    try {
      const tzOffset = new Date().getTimezoneOffset();
      const params = new URLSearchParams({
        range: pdfAllTime ? 'all' : 'custom',
        tzOffset: String(tzOffset),
      });
      if (!pdfAllTime) {
        params.set('from', pdfFromDate);
        params.set('to', pdfToDate);
      }

      const res = await fetch(`/api/analytics?${params.toString()}`, {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        setIsPdfModalOpen(false);
        onUnauthorized();
        return;
      }
      const json = (await res.json().catch(() => null)) as AnalyticsApiResponse | null;
      if (!res.ok || !json?.success) {
        setPdfError(json?.error || 'Could not fetch analytics for the selected date range.');
        return;
      }

      const sDate = json.startDate || pdfFromDate;
      const eDate = json.endDate || pdfToDate;
      const rangeLabel = pdfAllTime
        ? 'All Time'
        : sDate === eDate
        ? `Single Day (${sDate})`
        : 'Custom Date Range';

      const pdfBlob = await generateStudentAnalyticsPdfBlob({
        rangeLabel,
        startDate: pdfAllTime ? undefined : sDate,
        endDate: pdfAllTime ? undefined : eDate,
        hourlyGranularity: Boolean(json.hourlyGranularity),
        portalLoads: Number(json.portalLoads) || 0,
        filterSearches: Number(json.filterSearches) || 0,
        uniqueFiltersCount: Number(json.uniqueFiltersCount) || 0,
        allTimePortalLoads: Number(json.allTimePortalLoads) || 0,
        allTimeFilterSearches: Number(json.allTimeFilterSearches) || 0,
        mostSearchedFilter: json.mostSearchedFilter || null,
        filterStats: Array.isArray(json.filterStats) ? json.filterStats : [],
        byYear: Array.isArray(json.byYear) ? json.byYear : [],
        byBranch: Array.isArray(json.byBranch) ? json.byBranch : [],
        bySemester: Array.isArray(json.bySemester) ? json.bySemester : [],
        byMaterialType: Array.isArray(json.byMaterialType) ? json.byMaterialType : [],
        byPlatformLoads: Array.isArray(json.byPlatformLoads)
          ? json.byPlatformLoads
          : Array.isArray(json.byPlatform)
          ? json.byPlatform
          : [],
        byPlatformSearches: Array.isArray(json.byPlatformSearches) ? json.byPlatformSearches : [],
        timeline: Array.isArray(json.timeline) ? json.timeline : [],
      });

      const fileName = pdfAllTime
        ? `NoteBase-Student-Analytics-All-Time-${getTodayLocalYmd()}.pdf`
        : sDate === eDate
        ? `NoteBase-Student-Analytics-${sDate}.pdf`
        : `NoteBase-Student-Analytics-${sDate}-to-${eDate}.pdf`;

      triggerBlobDownload(pdfBlob, fileName);
      onShowToast('Student analytics PDF report downloaded!', 'success');
      setIsPdfModalOpen(false);
    } catch {
      setPdfError('Failed to generate PDF report. Please try again.');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const rangeButtons: Array<{ id: AnalyticsRangeMode; label: string }> = [
    { id: 'today', label: 'Today' },
    { id: 'date', label: 'By Date' },
    { id: 'week', label: 'Week' },
    { id: 'month', label: 'Month' },
    { id: 'year', label: 'Year' },
    { id: 'custom', label: 'Custom Range' },
    { id: 'all', label: 'All Time' },
  ];

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Header Banner + Time Range Filters */}
      <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-7 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-center space-x-3.5">
            <div className="w-11 h-11 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              <TrendingUp className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-black text-slate-900 tracking-tight">
                  Student Portal Traffic &amp; Filter Analytics
                </h2>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  Supabase Persisted
                </span>
                {data?.usingFastCounters && (
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Fast DB Counts
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {data?.startDate && data?.endDate
                  ? `Showing data from ${data.startDate} to ${data.endDate}`
                  : data?.range === 'all'
                  ? 'Showing complete historical analytics across all dates'
                  : 'Real-time student portal loads and filter search rankings'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={openPdfDownloadModal}
              disabled={tableMissing}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-[#3b49df] hover:bg-indigo-700 active:scale-95 text-white text-xs font-bold shadow-sm transition-all cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PDF</span>
            </button>
            <button
              type="button"
              onClick={() => void loadAnalytics()}
              disabled={isLoading}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Range Mode Selector Pills */}
        <div className="flex flex-wrap items-center gap-2">
          {rangeButtons.map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setRangeMode(btn.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                rangeMode === btn.id
                  ? 'bg-[#3b49df] text-white shadow-sm'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        {/* Dynamic Sub-Controls based on selected Range */}
        {rangeMode === 'date' && (
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70 flex flex-wrap items-center gap-3">
            <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
            <label className="text-xs font-bold text-slate-700">Select Date:</label>
            <input
              type="date"
              value={pickedDate}
              onChange={(e) => setPickedDate(e.target.value)}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
          </div>
        )}

        {rangeMode === 'week' && (
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70 flex flex-wrap items-center gap-3">
            <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
            <label className="text-xs font-bold text-slate-700">
              Week Starting (optional — blank = Last 7 Days):
            </label>
            <input
              type="date"
              value={weekStartDate}
              onChange={(e) => setWeekStartDate(e.target.value)}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
            {weekStartDate && (
              <button
                type="button"
                onClick={() => setWeekStartDate('')}
                className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-[11px] font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Reset to Last 7 Days
              </button>
            )}
          </div>
        )}

        {rangeMode === 'month' && (
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70 flex flex-wrap items-center gap-3">
            <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
            <label className="text-xs font-bold text-slate-700">Select Month:</label>
            <input
              type="month"
              value={pickedMonth}
              onChange={(e) => setPickedMonth(e.target.value)}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
          </div>
        )}

        {rangeMode === 'year' && (
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70 flex flex-wrap items-center gap-3">
            <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
            <label className="text-xs font-bold text-slate-700">Select Year:</label>
            <select
              value={pickedYear}
              onChange={(e) => setPickedYear(Number(e.target.value))}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            >
              {[2024, 2025, 2026, 2027, 2028].map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>
        )}

        {rangeMode === 'custom' && (
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex items-center gap-2">
              <label className="text-xs font-bold text-slate-700 shrink-0">From Date:</label>
              <input
                type="date"
                value={customFromDate}
                onChange={(e) => setCustomFromDate(e.target.value)}
                className="flex-1 h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs font-bold text-slate-700 shrink-0">To Date:</label>
              <input
                type="date"
                value={customToDate}
                onChange={(e) => setCustomToDate(e.target.value)}
                className="flex-1 h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>
          </div>
        )}

        {tableMissing && (
          <div className="p-4 rounded-2xl bg-red-50 border border-red-200 space-y-2.5 text-xs text-red-800">
            <div className="font-bold flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              <span>Supabase Table &quot;student_analytics_counts&quot; or RPC Missing</span>
            </div>
            <p>
              Run the SQL below inside your Supabase Dashboard &rarr; <strong>SQL Editor</strong> to create the fast count table &amp; functions for Student Portal analytics:
            </p>
            <button
              type="button"
              onClick={() => onCopySql(STUDENT_ANALYTICS_SQL)}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy Student Analytics Table SQL</span>
            </button>
          </div>
        )}

        {errorMsg && !tableMissing && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-100 text-xs text-red-700 flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* 3 Primary KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-3xl border border-slate-100 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500">Student Portal Loads</span>
            <div className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Activity className="w-4 h-4" />
            </div>
          </div>
          <div className="text-3xl font-black text-slate-900">
            {(data?.portalLoads ?? 0).toLocaleString()}
          </div>
          <div className="text-[11px] font-semibold text-slate-400">
            All-Time Total: {(data?.allTimePortalLoads ?? 0).toLocaleString()}
          </div>
        </div>

        <div className="bg-white rounded-3xl border border-slate-100 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500">Filter Searches</span>
            <div className="w-8 h-8 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
              <Filter className="w-4 h-4" />
            </div>
          </div>
          <div className="text-3xl font-black text-slate-900">
            {(data?.filterSearches ?? 0).toLocaleString()}
          </div>
          <div className="text-[11px] font-semibold text-slate-400">
            All-Time Searches: {(data?.allTimeFilterSearches ?? 0).toLocaleString()}
          </div>
        </div>

        <div className="bg-white rounded-3xl border border-slate-100 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500">Most Searched Filter</span>
            <div className="w-8 h-8 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          {data?.mostSearchedFilter ? (
            <>
              <div className="text-sm font-black text-slate-900 leading-snug line-clamp-2">
                {data.mostSearchedFilter.filterKey}
              </div>
              <div className="text-[11px] font-bold text-amber-600">
                {data.mostSearchedFilter.count.toLocaleString()} searches ({data.mostSearchedFilter.sharePercent}%)
              </div>
            </>
          ) : (
            <div className="text-xs font-semibold text-slate-400 pt-2">
              No filter searches recorded in this range
            </div>
          )}
        </div>
      </div>

      {/* Separate Platform Breakdown Boxes: Portal Loads vs Filter Searches */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[
          {
            title: 'Platform Breakdown — Portal Loads',
            counts: loadPlatformCounts,
            icon: <Globe className="w-4 h-4" />,
            iconClass: 'bg-emerald-50 text-emerald-600',
            footer: `Website & app loads only (Total: ${(data?.portalLoads ?? 0).toLocaleString()})`,
          },
          {
            title: 'Platform Breakdown — Filter Searches',
            counts: searchPlatformCounts,
            icon: <Filter className="w-4 h-4" />,
            iconClass: 'bg-purple-50 text-purple-600',
            footer: `Unique Filter Combos: ${(data?.uniqueFiltersCount ?? 0).toLocaleString()}`,
          },
        ].map((card) => (
          <div
            key={card.title}
            className="bg-white rounded-3xl border border-slate-100 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500">{card.title}</span>
              <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${card.iconClass}`}>
                {card.icon}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 pt-1 text-center">
              <div className="rounded-xl bg-slate-50 p-2 border border-slate-100">
                <Globe className="w-3.5 h-3.5 text-indigo-600 mx-auto mb-0.5" />
                <div className="text-sm font-black text-slate-800">{card.counts.web.toLocaleString()}</div>
                <div className="text-[10px] text-slate-400 font-semibold">Web</div>
              </div>
              <div className="rounded-xl bg-slate-50 p-2 border border-slate-100">
                <Monitor className="w-3.5 h-3.5 text-blue-600 mx-auto mb-0.5" />
                <div className="text-sm font-black text-slate-800">{card.counts.windows.toLocaleString()}</div>
                <div className="text-[10px] text-slate-400 font-semibold">Windows</div>
              </div>
              <div className="rounded-xl bg-slate-50 p-2 border border-slate-100">
                <Smartphone className="w-3.5 h-3.5 text-emerald-600 mx-auto mb-0.5" />
                <div className="text-sm font-black text-slate-800">{card.counts.android.toLocaleString()}</div>
                <div className="text-[10px] text-slate-400 font-semibold">Android</div>
              </div>
            </div>
            <div className="text-[11px] font-semibold text-slate-400">
              {card.footer}
            </div>
          </div>
        ))}
      </div>

      {/* Activity Timeline Chart */}
      <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-7 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Portal Loads &amp; Filter Searches Over Time
            </h3>
            <p className="text-xs text-slate-400">
              {data?.hourlyGranularity ? 'Hourly breakdown (local time)' : 'Timeline breakdown'}
            </p>
          </div>
          <div className="flex items-center space-x-4 text-xs font-bold">
            <span className="inline-flex items-center space-x-1.5 text-indigo-700">
              <span className="w-2.5 h-2.5 rounded-sm bg-indigo-600 inline-block" />
              <span>Portal Loads</span>
            </span>
            <span className="inline-flex items-center space-x-1.5 text-purple-700">
              <span className="w-2.5 h-2.5 rounded-sm bg-purple-500 inline-block" />
              <span>Filter Searches</span>
            </span>
          </div>
        </div>

        {timeline.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400 font-medium">
            No timeline events recorded for this time period.
          </div>
        ) : (
          <div className="overflow-x-auto pb-2">
            <div className="min-w-[560px] flex items-end gap-1.5 h-44 pt-4 px-1 border-b border-slate-100">
              {timeline.map((bucket) => {
                const loadPct = Math.round((bucket.portalLoads / maxTimelineVal) * 100);
                const searchPct = Math.round((bucket.filterSearches / maxTimelineVal) * 100);
                return (
                  <div
                    key={bucket.key}
                    title={`${bucket.label}: ${bucket.portalLoads} portal loads, ${bucket.filterSearches} filter searches`}
                    className="flex-1 min-w-[18px] h-full flex flex-col justify-end items-center group"
                  >
                    <div className="w-full flex items-end justify-center gap-0.5 h-32">
                      <div
                        style={{ height: `${bucket.portalLoads > 0 ? Math.max(6, loadPct) : 2}%` }}
                        className={`w-2.5 rounded-t-md transition-all ${
                          bucket.portalLoads > 0 ? 'bg-indigo-600 group-hover:bg-indigo-500' : 'bg-slate-100'
                        }`}
                      />
                      <div
                        style={{ height: `${bucket.filterSearches > 0 ? Math.max(6, searchPct) : 2}%` }}
                        className={`w-2.5 rounded-t-md transition-all ${
                          bucket.filterSearches > 0 ? 'bg-purple-500 group-hover:bg-purple-400' : 'bg-slate-100'
                        }`}
                      />
                    </div>
                    <span className="text-[10px] font-semibold text-slate-400 mt-1.5 truncate max-w-full">
                      {bucket.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Top Searched Filters Ranked Table */}
      <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-7 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              All Searched Filters (Ranked by Search Count)
            </h3>
            <p className="text-xs text-slate-400">
              Kaunsa filter kitni baar search hua — highest searched filter sabse upar dikhega
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={filterSearchText}
              onChange={(e) => setFilterSearchText(e.target.value)}
              placeholder="Search year, branch, sem..."
              className="w-full h-9 pl-8 pr-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
          </div>
        </div>

        {filterStats.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400 font-medium">
            {isLoading ? 'Loading filter analytics...' : 'No filter searches found for this range.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  <th className="py-2.5 pr-3">Rank</th>
                  <th className="py-2.5 pr-4">Filter (Year · Branch · Semester)</th>
                  <th className="py-2.5 pr-4">Material Types</th>
                  <th className="py-2.5 pr-4">Searches</th>
                  <th className="py-2.5 pr-4">Share</th>
                  <th className="py-2.5 text-right">Last Searched</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filterStats.map((row, idx) => (
                  <tr key={row.filterKey} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 pr-3 font-black">
                      <span
                        className={`inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[11px] ${
                          idx === 0
                            ? 'bg-amber-100 text-amber-800 border border-amber-200'
                            : idx < 3
                            ? 'bg-indigo-100 text-indigo-800'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        #{idx + 1}
                      </span>
                    </td>
                    <td className="py-3 pr-4">
                      <div className="font-bold text-slate-900">{row.filterKey}</div>
                    </td>
                    <td className="py-3 pr-4">
                      <div className="flex flex-wrap gap-1">
                        {Object.entries(row.materialTypes || {}).map(([mt, cnt]) => (
                          <span
                            key={mt}
                            className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-semibold"
                          >
                            {mt}: {cnt}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-3 pr-4 font-black text-indigo-700">
                      {row.count.toLocaleString()}
                    </td>
                    <td className="py-3 pr-4 min-w-[120px]">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            style={{ width: `${Math.min(100, Math.max(4, row.sharePercent))}%` }}
                            className="h-full bg-indigo-600 rounded-full"
                          />
                        </div>
                        <span className="text-[11px] font-bold text-slate-600 w-10 text-right">
                          {row.sharePercent}%
                        </span>
                      </div>
                    </td>
                    <td className="py-3 text-right text-[11px] text-slate-400 font-medium whitespace-nowrap">
                      {new Date(row.lastSearchedAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Year / Branch / Semester / Material Type Breakdown Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {[
          { title: 'Searches by Year', items: data?.byYear || [], barClass: 'bg-indigo-600' },
          { title: 'Searches by Branch', items: data?.byBranch || [], barClass: 'bg-purple-600' },
          { title: 'Searches by Semester', items: data?.bySemester || [], barClass: 'bg-blue-600' },
          { title: 'Searches by Material Type', items: data?.byMaterialType || [], barClass: 'bg-emerald-600' },
        ].map((card) => (
          <div
            key={card.title}
            className="bg-white rounded-3xl border border-slate-100 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-3"
          >
            <h4 className="text-sm font-bold text-slate-900">{card.title}</h4>
            {card.items.length === 0 ? (
              <div className="text-xs text-slate-400 py-4 text-center">No data</div>
            ) : (
              <div className="space-y-2.5">
                {card.items.slice(0, 8).map((item) => (
                  <div key={item.name} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700 truncate pr-2">{item.name}</span>
                      <span className="font-black text-slate-900 shrink-0">
                        {item.count} ({item.sharePercent}%)
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div
                        style={{ width: `${Math.min(100, Math.max(4, item.sharePercent))}%` }}
                        className={`h-full rounded-full ${card.barClass}`}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Optional Date Range Delete / Cleanup */}
      <div className="bg-white rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex flex-col lg:flex-row lg:items-end gap-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
          <div className="space-y-1">
            <label className="text-[11px] font-bold text-slate-600 block">Delete Analytics From Date</label>
            <input
              type="date"
              value={pruneFromDate}
              onChange={(e) => setPruneFromDate(e.target.value)}
              className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-bold text-slate-600 block">To Date</label>
            <input
              type="date"
              value={pruneToDate}
              onChange={(e) => setPruneToDate(e.target.value)}
              className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
          </div>
        </div>
        <button
          type="button"
          onClick={handlePruneRange}
          className="h-10 inline-flex items-center justify-center space-x-1.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Delete Analytics in Range</span>
        </button>
      </div>

      {/* Download Analytics PDF Date-Range Modal */}
      {isPdfModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 overflow-y-auto animate-in fade-in duration-150"
          onClick={() => {
            if (!isDownloadingPdf) setIsPdfModalOpen(false);
          }}
        >
          <div
            className="w-full max-w-md my-auto max-h-[90dvh] overflow-y-auto bg-white rounded-3xl border border-slate-200/90 shadow-2xl p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                  <Download className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">
                    Download Analytics PDF
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Select the date range to export complete Student Analytics
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isDownloadingPdf}
                onClick={() => setIsPdfModalOpen(false)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Quick Presets */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
                Quick Range Presets
              </label>
              <div className="flex flex-wrap gap-1.5">
                {[
                  {
                    label: 'Today',
                    apply: () => {
                      const today = getTodayLocalYmd();
                      setPdfAllTime(false);
                      setPdfFromDate(today);
                      setPdfToDate(today);
                      setPdfError(null);
                    },
                  },
                  {
                    label: 'Last 7 Days',
                    apply: () => {
                      setPdfAllTime(false);
                      setPdfFromDate(shiftLocalYmd(-6));
                      setPdfToDate(getTodayLocalYmd());
                      setPdfError(null);
                    },
                  },
                  {
                    label: 'Last 30 Days',
                    apply: () => {
                      setPdfAllTime(false);
                      setPdfFromDate(shiftLocalYmd(-29));
                      setPdfToDate(getTodayLocalYmd());
                      setPdfError(null);
                    },
                  },
                  {
                    label: 'This Month',
                    apply: () => {
                      setPdfAllTime(false);
                      setPdfFromDate(getMonthStartLocalYmd());
                      setPdfToDate(getTodayLocalYmd());
                      setPdfError(null);
                    },
                  },
                  {
                    label: 'All Time',
                    apply: () => {
                      setPdfAllTime(true);
                      setPdfError(null);
                    },
                  },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={isDownloadingPdf}
                    onClick={preset.apply}
                    className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition-colors cursor-pointer ${
                      preset.label === 'All Time' && pdfAllTime
                        ? 'bg-[#3b49df] text-white border-[#3b49df]'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Explicit Date Range Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700 block">From Date</label>
                <input
                  type="date"
                  value={pdfFromDate}
                  disabled={isDownloadingPdf}
                  onChange={(e) => {
                    setPdfAllTime(false);
                    setPdfFromDate(e.target.value);
                    setPdfError(null);
                  }}
                  className={`w-full h-10 px-3 rounded-xl border text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-400 ${
                    pdfAllTime
                      ? 'border-slate-200 bg-slate-100 text-slate-400'
                      : 'border-slate-200 bg-slate-50 text-slate-800'
                  }`}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700 block">To Date</label>
                <input
                  type="date"
                  value={pdfToDate}
                  disabled={isDownloadingPdf}
                  onChange={(e) => {
                    setPdfAllTime(false);
                    setPdfToDate(e.target.value);
                    setPdfError(null);
                  }}
                  className={`w-full h-10 px-3 rounded-xl border text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-400 ${
                    pdfAllTime
                      ? 'border-slate-200 bg-slate-100 text-slate-400'
                      : 'border-slate-200 bg-slate-50 text-slate-800'
                  }`}
                />
              </div>
            </div>

            <div className="p-3 rounded-2xl bg-indigo-50/70 border border-indigo-100 text-[11px] text-indigo-900 leading-relaxed">
              <strong>Included in PDF:</strong>{' '}
              {pdfAllTime
                ? 'Complete All-Time historical data — '
                : `Full analytics from ${pdfFromDate || '...'} to ${pdfToDate || '...'} — `}
              Portal Loads, Filter Searches, Platform Breakdown (Web / Windows / Android), Timeline, Year / Branch / Semester / Material Type stats, and all ranked filter combinations.
            </div>

            {pdfError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{pdfError}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={isDownloadingPdf}
                onClick={() => setIsPdfModalOpen(false)}
                className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDownloadingPdf}
                onClick={() => void handleDownloadAnalyticsPdf()}
                className="inline-flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-[#3b49df] hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition-all cursor-pointer disabled:opacity-60"
              >
                {isDownloadingPdf ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Generating PDF...</span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    <span>Download PDF Report</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
