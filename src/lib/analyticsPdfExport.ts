'use client';

import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib';

export interface AnalyticsFilterStat {
  filterKey: string;
  year: string;
  branch: string;
  semester: string;
  count: number;
  sharePercent: number;
  lastSearchedAt: string;
  materialTypes: Record<string, number>;
}

export interface AnalyticsDimensionItem {
  name: string;
  count: number;
  sharePercent: number;
}

export interface AnalyticsTimelineItem {
  key: string;
  label: string;
  portalLoads: number;
  filterSearches: number;
}

export interface AnalyticsPdfReportInput {
  rangeLabel: string;
  startDate?: string;
  endDate?: string;
  hourlyGranularity?: boolean;
  portalLoads: number;
  filterSearches: number;
  uniqueFiltersCount: number;
  allTimePortalLoads: number;
  allTimeFilterSearches: number;
  mostSearchedFilter: AnalyticsFilterStat | null;
  filterStats: AnalyticsFilterStat[];
  byYear: AnalyticsDimensionItem[];
  byBranch: AnalyticsDimensionItem[];
  bySemester: AnalyticsDimensionItem[];
  byMaterialType: AnalyticsDimensionItem[];
  byPlatformLoads: AnalyticsDimensionItem[];
  byPlatformSearches: AnalyticsDimensionItem[];
  timeline: AnalyticsTimelineItem[];
}

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN_X = 36;
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const TOP_Y = PAGE_H - 36;
const BOTTOM_Y = 44;

const COLOR_INDIGO = rgb(0.231, 0.286, 0.875);
const COLOR_INDIGO_BG = rgb(0.937, 0.949, 0.996);
const COLOR_PURPLE = rgb(0.486, 0.227, 0.929);
const COLOR_EMERALD = rgb(0.02, 0.48, 0.33);
const COLOR_SLATE_900 = rgb(0.059, 0.09, 0.165);
const COLOR_SLATE_700 = rgb(0.2, 0.255, 0.333);
const COLOR_SLATE_500 = rgb(0.392, 0.455, 0.545);
const COLOR_BORDER = rgb(0.878, 0.906, 0.937);
const COLOR_ROW_ALT = rgb(0.973, 0.98, 0.988);
const COLOR_WHITE = rgb(1, 1, 1);

function safePdfText(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/\u00b7/g, ' | ')
    .replace(/\u2022/g, '*')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2192/g, '->')
    .replace(/\s+/g, ' ')
    .trim();

  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
      out += s[i];
    }
  }
  return out;
}

function wrapTextLines(
  raw: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number
): string[] {
  const text = safePdfText(raw);
  if (!text) return [''];

  const words = text.split(' ');
  const lines: string[] = [];
  let current = '';

  const pushOversizedWord = (word: string) => {
    let chunk = '';
    for (const ch of word) {
      const next = chunk + ch;
      if (font.widthOfTextAtSize(next, fontSize) <= maxWidth || !chunk) {
        chunk = next;
      } else {
        lines.push(chunk);
        chunk = ch;
      }
    }
    if (chunk) current = chunk;
  };

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = '';
      }
      if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
        current = word;
      } else {
        pushOversizedWord(word);
      }
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

function platformMap(items: AnalyticsDimensionItem[]): {
  web: number;
  windows: number;
  android: number;
} {
  const out = { web: 0, windows: 0, android: 0 };
  for (const item of items || []) {
    const k = String(item?.name || '').toLowerCase();
    if (k === 'web') out.web = Number(item.count) || 0;
    else if (k === 'windows') out.windows = Number(item.count) || 0;
    else if (k === 'android') out.android = Number(item.count) || 0;
  }
  return out;
}

function formatNum(n: number | undefined | null): string {
  return (Number(n) || 0).toLocaleString('en-US');
}

function formatTimestampSafe(iso: string): string {
  if (!iso) return '-';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '-';
  return safePdfText(
    dt.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  );
}

/**
 * Generates a complete, multi-page A4 PDF report for the Student Analytics data
 * within the chosen date range.
 */
export async function generateStudentAnalyticsPdfBlob(
  report: AnalyticsPdfReportInput
): Promise<Blob> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(safePdfText(`NoteBase Student Analytics - ${report.rangeLabel}`));
  pdfDoc.setAuthor('NoteBase Admin Portal');
  pdfDoc.setSubject('Student Portal Traffic & Filter Search Analytics');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pages: PDFPage[] = [];
  let page = pdfDoc.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  let cursorY = TOP_Y;

  const newPage = () => {
    page = pdfDoc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    cursorY = TOP_Y;
    return page;
  };

  const ensureSpace = (needed: number, onPageBreak?: () => void) => {
    if (cursorY - needed < BOTTOM_Y) {
      newPage();
      onPageBreak?.();
    }
  };

  const drawSectionHeading = (title: string, subtitle?: string, minContentHeight = 0) => {
    ensureSpace((subtitle ? 36 : 26) + minContentHeight);
    page.drawText(safePdfText(title), {
      x: MARGIN_X,
      y: cursorY - 12,
      size: 11.5,
      font: fontBold,
      color: COLOR_SLATE_900,
    });
    cursorY -= 16;
    if (subtitle) {
      page.drawText(safePdfText(subtitle), {
        x: MARGIN_X,
        y: cursorY - 8,
        size: 8.5,
        font: fontRegular,
        color: COLOR_SLATE_500,
      });
      cursorY -= 13;
    }
    page.drawLine({
      start: { x: MARGIN_X, y: cursorY },
      end: { x: MARGIN_X + CONTENT_W, y: cursorY },
      thickness: 0.75,
      color: COLOR_BORDER,
    });
    cursorY -= 10;
  };

  // 1. Header Banner
  const headerH = 66;
  page.drawRectangle({
    x: MARGIN_X,
    y: cursorY - headerH,
    width: CONTENT_W,
    height: headerH,
    color: COLOR_INDIGO,
  });

  page.drawText(safePdfText('NoteBase - Student Analytics Report'), {
    x: MARGIN_X + 16,
    y: cursorY - 25,
    size: 15,
    font: fontBold,
    color: COLOR_WHITE,
  });

  const periodText =
    report.startDate && report.endDate
      ? `Period: ${report.startDate} to ${report.endDate} (${report.rangeLabel})`
      : `Period: ${report.rangeLabel}`;
  page.drawText(safePdfText(periodText), {
    x: MARGIN_X + 16,
    y: cursorY - 43,
    size: 9.5,
    font: fontRegular,
    color: COLOR_INDIGO_BG,
  });

  const generatedStr = safePdfText(
    `Generated: ${new Date().toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })}`
  );
  const genW = fontRegular.widthOfTextAtSize(generatedStr, 8);
  page.drawText(generatedStr, {
    x: MARGIN_X + CONTENT_W - genW - 16,
    y: cursorY - 24,
    size: 8,
    font: fontRegular,
    color: COLOR_INDIGO_BG,
  });

  cursorY -= headerH + 16;

  // 2. Executive KPI Cards (3 cards top row + Most Searched Filter highlight card)
  const gap = 10;
  const kpiW = (CONTENT_W - gap * 2) / 3;
  const kpiH = 58;
  ensureSpace(kpiH + 62);

  const kpiCards = [
    {
      label: 'STUDENT PORTAL LOADS',
      value: formatNum(report.portalLoads),
      sub: `All-Time: ${formatNum(report.allTimePortalLoads)}`,
      accent: COLOR_INDIGO,
    },
    {
      label: 'FILTER SEARCHES',
      value: formatNum(report.filterSearches),
      sub: `All-Time: ${formatNum(report.allTimeFilterSearches)}`,
      accent: COLOR_PURPLE,
    },
    {
      label: 'UNIQUE FILTER COMBOS',
      value: formatNum(report.uniqueFiltersCount),
      sub: 'Distinct Year/Branch/Sem',
      accent: COLOR_EMERALD,
    },
  ];

  kpiCards.forEach((card, i) => {
    const x = MARGIN_X + i * (kpiW + gap);
    const y = cursorY - kpiH;
    page.drawRectangle({
      x,
      y,
      width: kpiW,
      height: kpiH,
      color: COLOR_ROW_ALT,
      borderColor: COLOR_BORDER,
      borderWidth: 0.8,
    });
    page.drawRectangle({
      x,
      y: y + kpiH - 3,
      width: kpiW,
      height: 3,
      color: card.accent,
    });
    page.drawText(safePdfText(card.label), {
      x: x + 10,
      y: y + kpiH - 16,
      size: 7,
      font: fontBold,
      color: COLOR_SLATE_500,
    });
    page.drawText(safePdfText(card.value), {
      x: x + 10,
      y: y + 22,
      size: 16,
      font: fontBold,
      color: COLOR_SLATE_900,
    });
    page.drawText(safePdfText(card.sub), {
      x: x + 10,
      y: y + 9,
      size: 7.5,
      font: fontRegular,
      color: COLOR_SLATE_500,
    });
  });

  cursorY -= kpiH + 10;

  // Most Searched Filter highlight banner
  const topFilterText = report.mostSearchedFilter
    ? `${report.mostSearchedFilter.filterKey} (${formatNum(report.mostSearchedFilter.count)} searches, ${report.mostSearchedFilter.sharePercent}%)`
    : 'No filter searches recorded in this date range.';
  const topFilterLines = wrapTextLines(topFilterText, fontBold, 9.5, CONTENT_W - 24);
  const bannerH = 24 + topFilterLines.length * 13;
  page.drawRectangle({
    x: MARGIN_X,
    y: cursorY - bannerH,
    width: CONTENT_W,
    height: bannerH,
    color: COLOR_INDIGO_BG,
    borderColor: COLOR_BORDER,
    borderWidth: 0.8,
  });
  page.drawText('MOST SEARCHED FILTER', {
    x: MARGIN_X + 12,
    y: cursorY - 14,
    size: 7.5,
    font: fontBold,
    color: COLOR_INDIGO,
  });
  topFilterLines.forEach((ln, idx) => {
    page.drawText(ln, {
      x: MARGIN_X + 12,
      y: cursorY - 28 - idx * 13,
      size: 9.5,
      font: fontBold,
      color: COLOR_SLATE_900,
    });
  });
  cursorY -= bannerH + 16;

  // 3. Platform Breakdown (Side by Side)
  drawSectionHeading('Platform Breakdown', 'Portal loads vs filter searches across Web, Windows EXE, and Android APK', 82);
  const platBoxW = (CONTENT_W - 12) / 2;
  const platBoxH = 68;

  const loadsPlat = platformMap(report.byPlatformLoads);
  const searchPlat = platformMap(report.byPlatformSearches);
  const platCards = [
    {
      title: 'Portal Loads by Platform',
      counts: loadsPlat,
      total: formatNum(report.portalLoads),
      accent: COLOR_EMERALD,
    },
    {
      title: 'Filter Searches by Platform',
      counts: searchPlat,
      total: formatNum(report.filterSearches),
      accent: COLOR_PURPLE,
    },
  ];

  platCards.forEach((pc, idx) => {
    const x = MARGIN_X + idx * (platBoxW + 12);
    const y = cursorY - platBoxH;
    page.drawRectangle({
      x,
      y,
      width: platBoxW,
      height: platBoxH,
      color: COLOR_WHITE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.8,
    });
    page.drawText(safePdfText(pc.title), {
      x: x + 10,
      y: y + platBoxH - 15,
      size: 9,
      font: fontBold,
      color: COLOR_SLATE_900,
    });
    const totalStr = `Total: ${pc.total}`;
    const totalW = fontBold.widthOfTextAtSize(totalStr, 8);
    page.drawText(totalStr, {
      x: x + platBoxW - totalW - 10,
      y: y + platBoxH - 15,
      size: 8,
      font: fontBold,
      color: pc.accent,
    });

    const cols = [
      { label: 'Web', val: formatNum(pc.counts.web) },
      { label: 'Windows EXE', val: formatNum(pc.counts.windows) },
      { label: 'Android APK', val: formatNum(pc.counts.android) },
    ];
    const colW = (platBoxW - 20) / 3;
    cols.forEach((c, ci) => {
      const cx = x + 10 + ci * colW;
      page.drawRectangle({
        x: cx + (ci > 0 ? 3 : 0),
        y: y + 10,
        width: colW - (ci > 0 ? 3 : 3),
        height: 34,
        color: COLOR_ROW_ALT,
        borderColor: COLOR_BORDER,
        borderWidth: 0.5,
      });
      page.drawText(c.val, {
        x: cx + 8,
        y: y + 28,
        size: 10.5,
        font: fontBold,
        color: COLOR_SLATE_900,
      });
      page.drawText(c.label, {
        x: cx + 8,
        y: y + 15,
        size: 7,
        font: fontRegular,
        color: COLOR_SLATE_500,
      });
    });
  });

  cursorY -= platBoxH + 18;

  // 4. Dimension Breakdowns (2x2 Grid of Tables: Year, Branch, Semester, Material Type)
  drawSectionHeading('Search Dimension Breakdowns', 'Distribution across Academic Year, Branch, Semester, and Material Type', 90);

  const drawBreakdownBlock = (
    title: string,
    items: AnalyticsDimensionItem[],
    startX: number,
    startY: number,
    width: number
  ): number => {
    const visibleItems = items.slice(0, 12);
    const rowH = 15;
    const headerBoxH = 20;
    const bodyH = Math.max(1, visibleItems.length) * rowH + 6;
    const totalH = headerBoxH + bodyH;

    page.drawRectangle({
      x: startX,
      y: startY - totalH,
      width,
      height: totalH,
      color: COLOR_WHITE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.75,
    });
    page.drawRectangle({
      x: startX,
      y: startY - headerBoxH,
      width,
      height: headerBoxH,
      color: COLOR_INDIGO_BG,
    });
    page.drawText(safePdfText(title), {
      x: startX + 8,
      y: startY - 13,
      size: 8.5,
      font: fontBold,
      color: COLOR_SLATE_900,
    });

    if (visibleItems.length === 0) {
      page.drawText('No searches recorded', {
        x: startX + 8,
        y: startY - headerBoxH - 14,
        size: 8,
        font: fontRegular,
        color: COLOR_SLATE_500,
      });
    } else {
      visibleItems.forEach((item, idx) => {
        const ry = startY - headerBoxH - (idx + 1) * rowH + 2;
        if (idx % 2 === 1) {
          page.drawRectangle({
            x: startX + 1,
            y: ry - 3,
            width: width - 2,
            height: rowH,
            color: COLOR_ROW_ALT,
          });
        }
        const statText = `${formatNum(item.count)} (${item.sharePercent}%)`;
        const statW = fontBold.widthOfTextAtSize(statText, 8);
        const maxNameW = width - statW - 20;
        let label = safePdfText(item.name);
        while (label.length > 3 && fontRegular.widthOfTextAtSize(label, 8) > maxNameW) {
          label = `${label.slice(0, -4)}...`;
        }
        page.drawText(label, {
          x: startX + 8,
          y: ry,
          size: 8,
          font: fontRegular,
          color: COLOR_SLATE_700,
        });
        page.drawText(statText, {
          x: startX + width - statW - 8,
          y: ry,
          size: 8,
          font: fontBold,
          color: COLOR_SLATE_900,
        });
      });
    }
    return totalH;
  };

  const halfW = (CONTENT_W - 12) / 2;
  const pairs: Array<[
    { title: string; items: AnalyticsDimensionItem[] },
    { title: string; items: AnalyticsDimensionItem[] }
  ]> = [
    [
      { title: 'Searches by Year', items: report.byYear },
      { title: 'Searches by Branch', items: report.byBranch },
    ],
    [
      { title: 'Searches by Semester', items: report.bySemester },
      { title: 'Searches by Material Type', items: report.byMaterialType },
    ],
  ];

  for (const [left, right] of pairs) {
    const leftRows = Math.max(1, Math.min(12, left.items.length));
    const rightRows = Math.max(1, Math.min(12, right.items.length));
    const estH = 26 + Math.max(leftRows, rightRows) * 15;
    ensureSpace(estH + 10);
    const h1 = drawBreakdownBlock(left.title, left.items, MARGIN_X, cursorY, halfW);
    const h2 = drawBreakdownBlock(right.title, right.items, MARGIN_X + halfW + 12, cursorY, halfW);
    cursorY -= Math.max(h1, h2) + 12;
  }

  cursorY -= 6;

  // 5. Activity Timeline Table
  drawSectionHeading(
    'Activity Timeline',
    report.hourlyGranularity ? 'Hourly breakdown (local time)' : 'Daily / Monthly portal loads and filter searches',
    report.timeline.length > 0 ? 40 : 24
  );

  const drawTimelineHeader = () => {
    const hdrH = 20;
    page.drawRectangle({
      x: MARGIN_X,
      y: cursorY - hdrH,
      width: CONTENT_W,
      height: hdrH,
      color: COLOR_INDIGO_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 0.75,
    });
    page.drawText('PERIOD', { x: MARGIN_X + 10, y: cursorY - 13, size: 7.5, font: fontBold, color: COLOR_SLATE_700 });
    page.drawText('PORTAL LOADS', { x: MARGIN_X + 205, y: cursorY - 13, size: 7.5, font: fontBold, color: COLOR_INDIGO });
    page.drawText('FILTER SEARCHES', { x: MARGIN_X + 325, y: cursorY - 13, size: 7.5, font: fontBold, color: COLOR_PURPLE });
    page.drawText('TOTAL EVENTS', { x: MARGIN_X + 440, y: cursorY - 13, size: 7.5, font: fontBold, color: COLOR_SLATE_700 });
    cursorY -= hdrH;
  };

  if (report.timeline.length === 0) {
    ensureSpace(24);
    page.drawText('No timeline activity recorded for this range.', {
      x: MARGIN_X,
      y: cursorY - 10,
      size: 8.5,
      font: fontRegular,
      color: COLOR_SLATE_500,
    });
    cursorY -= 22;
  } else {
    ensureSpace(38);
    drawTimelineHeader();
    report.timeline.forEach((bucket, idx) => {
      const rowH = 17;
      ensureSpace(rowH + 4, drawTimelineHeader);
      const yTop = cursorY;
      page.drawRectangle({
        x: MARGIN_X,
        y: yTop - rowH,
        width: CONTENT_W,
        height: rowH,
        color: idx % 2 === 1 ? COLOR_ROW_ALT : COLOR_WHITE,
        borderColor: COLOR_BORDER,
        borderWidth: 0.4,
      });
      const totalEvents = (bucket.portalLoads || 0) + (bucket.filterSearches || 0);
      page.drawText(safePdfText(`${bucket.label} (${bucket.key})`), {
        x: MARGIN_X + 10,
        y: yTop - 12,
        size: 8,
        font: fontRegular,
        color: COLOR_SLATE_900,
      });
      page.drawText(formatNum(bucket.portalLoads), {
        x: MARGIN_X + 205,
        y: yTop - 12,
        size: 8,
        font: fontBold,
        color: COLOR_INDIGO,
      });
      page.drawText(formatNum(bucket.filterSearches), {
        x: MARGIN_X + 325,
        y: yTop - 12,
        size: 8,
        font: fontBold,
        color: COLOR_PURPLE,
      });
      page.drawText(formatNum(totalEvents), {
        x: MARGIN_X + 440,
        y: yTop - 12,
        size: 8,
        font: fontRegular,
        color: COLOR_SLATE_700,
      });
      cursorY -= rowH;
    });
  }

  cursorY -= 18;

  // 6. Complete Ranked Filters Table
  drawSectionHeading(
    `All Searched Filters Ranked (${formatNum(report.filterStats.length)} Combinations)`,
    'Complete list of Year | Branch | Semester filter combinations ranked by search count',
    report.filterStats.length > 0 ? 46 : 24
  );

  const colX = {
    rank: MARGIN_X + 8,
    filter: MARGIN_X + 42,
    types: MARGIN_X + 242,
    count: MARGIN_X + 372,
    share: MARGIN_X + 418,
    last: MARGIN_X + 458,
  };

  const drawFilterHeader = () => {
    const hdrH = 22;
    page.drawRectangle({
      x: MARGIN_X,
      y: cursorY - hdrH,
      width: CONTENT_W,
      height: hdrH,
      color: COLOR_INDIGO_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 0.75,
    });
    page.drawText('RANK', { x: colX.rank, y: cursorY - 14, size: 7, font: fontBold, color: COLOR_SLATE_700 });
    page.drawText('FILTER COMBINATION', { x: colX.filter, y: cursorY - 14, size: 7, font: fontBold, color: COLOR_SLATE_700 });
    page.drawText('MATERIAL TYPES', { x: colX.types, y: cursorY - 14, size: 7, font: fontBold, color: COLOR_SLATE_700 });
    page.drawText('COUNT', { x: colX.count, y: cursorY - 14, size: 7, font: fontBold, color: COLOR_SLATE_700 });
    page.drawText('SHARE', { x: colX.share, y: cursorY - 14, size: 7, font: fontBold, color: COLOR_SLATE_700 });
    page.drawText('LAST SEARCHED', { x: colX.last, y: cursorY - 14, size: 7, font: fontBold, color: COLOR_SLATE_700 });
    cursorY -= hdrH;
  };

  if (report.filterStats.length === 0) {
    ensureSpace(24);
    page.drawText('No filter searches found in the selected date range.', {
      x: MARGIN_X,
      y: cursorY - 10,
      size: 8.5,
      font: fontRegular,
      color: COLOR_SLATE_500,
    });
    cursorY -= 20;
  } else {
    ensureSpace(44);
    drawFilterHeader();
    report.filterStats.forEach((row, idx) => {
      const filterLines = wrapTextLines(row.filterKey, fontBold, 7.8, 192);
      const mtSummary = Object.entries(row.materialTypes || {})
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ');
      const mtLines = wrapTextLines(mtSummary || '-', fontRegular, 7.3, 122);
      const lastLines = wrapTextLines(formatTimestampSafe(row.lastSearchedAt), fontRegular, 7, 58);

      const lineCount = Math.max(filterLines.length, mtLines.length, lastLines.length);
      const rowH = Math.max(20, 8 + lineCount * 10);

      ensureSpace(rowH + 4, drawFilterHeader);

      const yTop = cursorY;
      page.drawRectangle({
        x: MARGIN_X,
        y: yTop - rowH,
        width: CONTENT_W,
        height: rowH,
        color: idx % 2 === 1 ? COLOR_ROW_ALT : COLOR_WHITE,
        borderColor: COLOR_BORDER,
        borderWidth: 0.4,
      });

      page.drawText(`#${idx + 1}`, {
        x: colX.rank,
        y: yTop - 13,
        size: 8,
        font: fontBold,
        color: idx === 0 ? COLOR_INDIGO : COLOR_SLATE_700,
      });

      filterLines.forEach((ln, li) => {
        page.drawText(ln, {
          x: colX.filter,
          y: yTop - 12 - li * 10,
          size: 7.8,
          font: fontBold,
          color: COLOR_SLATE_900,
        });
      });

      mtLines.forEach((ln, li) => {
        page.drawText(ln, {
          x: colX.types,
          y: yTop - 12 - li * 10,
          size: 7.3,
          font: fontRegular,
          color: COLOR_SLATE_700,
        });
      });

      page.drawText(formatNum(row.count), {
        x: colX.count,
        y: yTop - 13,
        size: 8,
        font: fontBold,
        color: COLOR_INDIGO,
      });

      page.drawText(`${row.sharePercent}%`, {
        x: colX.share,
        y: yTop - 13,
        size: 7.8,
        font: fontRegular,
        color: COLOR_SLATE_700,
      });

      lastLines.forEach((ln, li) => {
        page.drawText(ln, {
          x: colX.last,
          y: yTop - 12 - li * 9.5,
          size: 6.8,
          font: fontRegular,
          color: COLOR_SLATE_500,
        });
      });

      cursorY -= rowH;
    });
  }

  // Stamp footer across every page
  const totalPages = pages.length;
  pages.forEach((p, idx) => {
    p.drawLine({
      start: { x: MARGIN_X, y: BOTTOM_Y - 12 },
      end: { x: MARGIN_X + CONTENT_W, y: BOTTOM_Y - 12 },
      thickness: 0.5,
      color: COLOR_BORDER,
    });
    p.drawText('NoteBase Admin Portal - Student Analytics Export', {
      x: MARGIN_X,
      y: BOTTOM_Y - 24,
      size: 7.5,
      font: fontRegular,
      color: COLOR_SLATE_500,
    });
    const pageLabel = `Page ${idx + 1} of ${totalPages}`;
    const pageLabelW = fontRegular.widthOfTextAtSize(pageLabel, 7.5);
    p.drawText(pageLabel, {
      x: MARGIN_X + CONTENT_W - pageLabelW,
      y: BOTTOM_Y - 24,
      size: 7.5,
      font: fontRegular,
      color: COLOR_SLATE_500,
    });
  });

  const pdfBytes = await pdfDoc.save();
  const safeBytes = new Uint8Array(pdfBytes.byteLength);
  safeBytes.set(pdfBytes);
  return new Blob([safeBytes], { type: 'application/pdf' });
}
