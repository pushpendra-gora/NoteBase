'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Calendar,
  Copy,
  Filter,
  Globe,
  Monitor,
  RefreshCw,
  Search,
  Smartphone,
  Trash2,
  TrendingUp,
} from 'lucide-react';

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
  timeline?: TimelineBucket[];
}

const STUDENT_ANALYTICS_SQL = `create table if not exists public.student_analytics (
  id text primary key,
  event_type text not null,
  year text not null default '',
  branch text not null default '',
  semester text not null default '',
  material_type text not null default '',
  filter_key text not null default '',
  platform text not null default 'web',
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

create index if not exists idx_student_analytics_created_at on public.student_analytics(created_at desc);
create index if not exists idx_student_analytics_type_time on public.student_analytics(event_type, created_at desc);
create index if not exists idx_student_analytics_filter on public.student_analytics(filter_key, created_at desc);

alter table public.student_analytics enable row level security;
drop policy if exists "Allow all for student_analytics" on public.student_analytics;
drop policy if exists "Deny anon for student_analytics" on public.student_analytics;
create policy "Deny anon for student_analytics" on public.student_analytics for all to anon, authenticated using (false) with check (false);`;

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

  const loadAnalytics = useCallback(async () => {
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
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const json = (await res.json().catch(() => null)) as AnalyticsApiResponse | null;
      if (res.ok && json?.success) {
        setTableMissing(false);
        setData(json);
      } else {
        setTableMissing(Boolean(json?.tableMissing));
        setErrorMsg(json?.error || 'Could not load student portal analytics.');
      }
    } catch {
      setErrorMsg('Unable to reach server to load student analytics.');
    } finally {
      setIsLoading(false);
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

  const platformCounts = useMemo(() => {
    const map: Record<string, number> = { web: 0, windows: 0, android: 0 };
    for (const p of data?.byPlatform || []) {
      map[p.name] = p.count;
    }
    return map;
  }, [data?.byPlatform]);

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

          <button
            type="button"
            onClick={() => void loadAnalytics()}
            disabled={isLoading}
            className="self-start sm:self-auto inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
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
              <span>Supabase Table &quot;student_analytics&quot; Missing</span>
            </div>
            <p>
              Run the SQL below inside your Supabase Dashboard &rarr; <strong>SQL Editor</strong> to start recording and viewing Student Portal analytics in the database:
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

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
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

        <div className="bg-white rounded-3xl border border-slate-100 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500">Platform Breakdown</span>
            <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <Globe className="w-4 h-4" />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1.5 pt-1 text-center">
            <div className="rounded-xl bg-slate-50 p-1.5 border border-slate-100">
              <Globe className="w-3.5 h-3.5 text-indigo-600 mx-auto mb-0.5" />
              <div className="text-xs font-black text-slate-800">{platformCounts.web}</div>
              <div className="text-[10px] text-slate-400 font-semibold">Web</div>
            </div>
            <div className="rounded-xl bg-slate-50 p-1.5 border border-slate-100">
              <Monitor className="w-3.5 h-3.5 text-blue-600 mx-auto mb-0.5" />
              <div className="text-xs font-black text-slate-800">{platformCounts.windows}</div>
              <div className="text-[10px] text-slate-400 font-semibold">Windows</div>
            </div>
            <div className="rounded-xl bg-slate-50 p-1.5 border border-slate-100">
              <Smartphone className="w-3.5 h-3.5 text-emerald-600 mx-auto mb-0.5" />
              <div className="text-xs font-black text-slate-800">{platformCounts.android}</div>
              <div className="text-[10px] text-slate-400 font-semibold">Android</div>
            </div>
          </div>
          <div className="text-[11px] font-semibold text-slate-400">
            Unique Filter Combos: {data?.uniqueFiltersCount ?? 0}
          </div>
        </div>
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
    </div>
  );
}
