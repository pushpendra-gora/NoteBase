'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Download,
  Eraser,
  Highlighter,
  Loader2,
  Minimize2,
  Minus,
  MousePointer2,
  PanelLeft,
  PanelRight,
  PenTool,
  Redo2,
  RotateCw,
  Save,
  SlidersHorizontal,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  loadLocalPdfWorkspace,
  PdfAnnotationToolType,
  PdfInkStroke,
  PdfReadingTheme,
  PdfViewerCustomPrefs,
  saveLocalPdfWorkspace,
} from '@/lib/offlineCache';

interface DarkPdfCanvasViewerProps {
  docId?: string;
  docTitle?: string;
  blobUrl: string;
  pdfBlob?: Blob | null;
  darkFilter?: string;
  darkMode?: boolean;
  onRequestDarkMode?: (dark: boolean) => void;
  enableAnnotations?: boolean;
  enableTextSelection?: boolean;
  isReaderFullscreen?: boolean;
  onExitReaderFullscreen?: () => void;
  onReady?: () => void;
  onFallback?: () => void;
}

interface PageMeta {
  pageNumber: number;
  width: number;
  height: number;
}

type ViewerTool = 'scroll' | PdfAnnotationToolType | 'eraser';
type ShapeKind = 'rect' | 'arrow' | 'line' | 'circle';
type ToolPopupKind = 'highlighter' | 'pen' | 'shapes' | 'text';

interface PendingTextEditor {
  pageNumber: number;
  xNorm: number;
  yNorm: number;
  editingStrokeId?: string;
  value: string;
}

const DEFAULT_CUSTOM_PREFS: Required<PdfViewerCustomPrefs> = {
  theme: 'default',
  brightness: 100,
  contrast: 100,
  rotation: 0,
};

const HIGHLIGHTER_COLORS: Array<{ id: string; label: string; hex: string }> = [
  { id: '#facc15', label: 'Yellow Highlight', hex: '#facc15' },
  { id: '#4ade80', label: 'Green Highlight', hex: '#4ade80' },
  { id: '#38bdf8', label: 'Blue Highlight', hex: '#38bdf8' },
  { id: '#f472b6', label: 'Pink Highlight', hex: '#f472b6' },
  { id: '#fb923c', label: 'Orange Highlight', hex: '#fb923c' },
];

const PEN_COLORS: Array<{ id: string; label: string; lightHex: string; darkHex: string }> = [
  { id: 'auto-ink', label: 'Auto Ink (Black/White)', lightHex: '#0f172a', darkHex: '#f8fafc' },
  { id: '#ef4444', label: 'Red', lightHex: '#ef4444', darkHex: '#f87171' },
  { id: '#2563eb', label: 'Blue', lightHex: '#2563eb', darkHex: '#60a5fa' },
  { id: '#16a34a', label: 'Green', lightHex: '#16a34a', darkHex: '#4ade80' },
  { id: '#9333ea', label: 'Purple', lightHex: '#9333ea', darkHex: '#c084fc' },
  { id: '#ea580c', label: 'Orange', lightHex: '#ea580c', darkHex: '#fb923c' },
  { id: '#eab308', label: 'Yellow', lightHex: '#ca8a04', darkHex: '#facc15' },
  { id: '#0891b2', label: 'Cyan', lightHex: '#0891b2', darkHex: '#22d3ee' },
];

const SHAPE_OPTIONS: Array<{ id: ShapeKind; label: string }> = [
  { id: 'rect', label: 'Rectangle Box' },
  { id: 'arrow', label: 'Arrow Pointer' },
  { id: 'line', label: 'Straight Line' },
  { id: 'circle', label: 'Circle / Oval' },
];

const READING_THEME_OPTIONS: Array<{
  id: PdfReadingTheme;
  label: string;
  swatchClass: string;
  forceDark?: boolean;
}> = [
  { id: 'default', label: 'Default', swatchClass: 'bg-gradient-to-br from-white to-zinc-900' },
  { id: 'white', label: 'Paper White', swatchClass: 'bg-white', forceDark: false },
  { id: 'sepia', label: 'Warm Sepia', swatchClass: 'bg-[#f4ecd8]' },
  { id: 'cream', label: 'Soft Cream', swatchClass: 'bg-[#fbf3df]' },
  { id: 'sage', label: 'Eye-Care Sage', swatchClass: 'bg-[#d9eadc]' },
  { id: 'dim', label: 'Dim Night (Low Glare)', swatchClass: 'bg-[#2a2520]', forceDark: true },
  { id: 'amber', label: 'Amber Night Filter', swatchClass: 'bg-[#452b11]', forceDark: true },
  { id: 'midnight', label: 'Midnight Blue', swatchClass: 'bg-[#0f1c38]', forceDark: true },
  { id: 'slate', label: 'Soft Slate', swatchClass: 'bg-zinc-800', forceDark: true },
  { id: 'amoled', label: 'AMOLED Black', swatchClass: 'bg-black', forceDark: true },
];

const MIN_HIGHLIGHTER_WIDTH = 10;
const MAX_HIGHLIGHTER_WIDTH = 52;
const DEFAULT_HIGHLIGHTER_WIDTH = 25;

const MIN_PEN_WIDTH = 1.5;
const MAX_PEN_WIDTH = 16;
const DEFAULT_PEN_WIDTH = 4.5;

const MIN_TEXT_SIZE = 14;
const MAX_TEXT_SIZE = 38;
const DEFAULT_TEXT_SIZE = 24;

function isShapeTool(tool: ViewerTool): tool is ShapeKind {
  return tool === 'rect' || tool === 'arrow' || tool === 'line' || tool === 'circle';
}

function resolveStrokeColor(stroke: PdfInkStroke, darkMode: boolean): string {
  if (stroke.color === 'auto-ink') {
    return darkMode ? '#f8fafc' : '#0f172a';
  }
  if (stroke.tool !== 'highlighter') {
    const matched = PEN_COLORS.find((c) => c.id === stroke.color);
    if (matched) return darkMode ? matched.darkHex : matched.lightHex;
  }
  return stroke.color;
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines.slice(0, 12);
}

function drawTextNote(
  ctx: CanvasRenderingContext2D,
  stroke: PdfInkStroke,
  canvasWidth: number,
  canvasHeight: number,
  darkMode: boolean
) {
  const pt = stroke.points[0];
  const rawText = stroke.text?.trim();
  if (!pt || !rawText) return;

  const fontSize = Math.max(12, Math.round(Math.max(0.014, stroke.widthNorm) * canvasWidth));
  const lineHeight = Math.round(fontSize * 1.32);
  const padX = Math.max(8, Math.round(fontSize * 0.55));
  const padY = Math.max(5, Math.round(fontSize * 0.35));
  const anchorX = pt.x * canvasWidth;
  const anchorY = pt.y * canvasHeight;
  const maxTextW = Math.max(120, Math.min(canvasWidth * 0.48, canvasWidth - anchorX - padX * 2));

  ctx.save();
  ctx.globalAlpha = stroke.opacity;
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textBaseline = 'top';

  const lines = wrapCanvasText(ctx, rawText, maxTextW);
  let measuredW = 40;
  for (const line of lines) {
    measuredW = Math.max(measuredW, ctx.measureText(line).width);
  }
  const boxW = Math.min(canvasWidth - 8, measuredW + padX * 2);
  const boxH = lines.length * lineHeight + padY * 2;
  const boxX = Math.max(4, Math.min(canvasWidth - boxW - 4, anchorX));
  const boxY = Math.max(4, Math.min(canvasHeight - boxH - 4, anchorY));

  const accent = resolveStrokeColor(stroke, darkMode);
  ctx.fillStyle = darkMode ? 'rgba(9, 9, 11, 0.88)' : 'rgba(255, 255, 255, 0.94)';
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(1.5, fontSize * 0.1);

  const radius = Math.min(8, fontSize * 0.4);
  ctx.beginPath();
  ctx.moveTo(boxX + radius, boxY);
  ctx.lineTo(boxX + boxW - radius, boxY);
  ctx.quadraticCurveTo(boxX + boxW, boxY, boxX + boxW, boxY + radius);
  ctx.lineTo(boxX + boxW, boxY + boxH - radius);
  ctx.quadraticCurveTo(boxX + boxW, boxY + boxH, boxX + boxW - radius, boxY + boxH);
  ctx.lineTo(boxX + radius, boxY + boxH);
  ctx.quadraticCurveTo(boxX, boxY + boxH, boxX, boxY + boxH - radius);
  ctx.lineTo(boxX, boxY + radius);
  ctx.quadraticCurveTo(boxX, boxY, boxX + radius, boxY);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = accent;
  lines.forEach((line, idx) => {
    ctx.fillText(line, boxX + padX, boxY + padY + idx * lineHeight);
  });
  ctx.restore();
}

function drawShapeStroke(
  ctx: CanvasRenderingContext2D,
  stroke: PdfInkStroke,
  canvasWidth: number,
  canvasHeight: number
) {
  const pts = stroke.points;
  if (pts.length < 2) return;
  const start = pts[0];
  const end = pts[pts.length - 1];
  const x1 = start.x * canvasWidth;
  const y1 = start.y * canvasHeight;
  const x2 = end.x * canvasWidth;
  const y2 = end.y * canvasHeight;

  if (stroke.tool === 'rect') {
    const rx = Math.min(x1, x2);
    const ry = Math.min(y1, y2);
    const rw = Math.abs(x2 - x1);
    const rh = Math.abs(y2 - y1);
    ctx.strokeRect(rx, ry, rw, rh);
    return;
  }

  if (stroke.tool === 'circle') {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(2, Math.abs(x2 - x1) / 2);
    const ry = Math.max(2, Math.abs(y2 - y1) / 2);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  if (stroke.tool === 'arrow') {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(10, ctx.lineWidth * 3.8);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.stroke();
  }
}

function drawSmoothStroke(
  ctx: CanvasRenderingContext2D,
  stroke: PdfInkStroke,
  canvasWidth: number,
  canvasHeight: number,
  darkMode: boolean
) {
  if (stroke.tool === 'text') {
    drawTextNote(ctx, stroke, canvasWidth, canvasHeight, darkMode);
    return;
  }

  const pts = stroke.points;
  if (!pts || pts.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = resolveStrokeColor(stroke, darkMode);
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = Math.max(1.5, stroke.widthNorm * canvasWidth);

  if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = stroke.opacity;
    ctx.globalCompositeOperation = darkMode ? 'screen' : 'multiply';
  } else {
    ctx.globalAlpha = stroke.opacity;
    ctx.globalCompositeOperation = 'source-over';
  }

  if (isShapeTool(stroke.tool)) {
    drawShapeStroke(ctx, stroke, canvasWidth, canvasHeight);
    ctx.restore();
    return;
  }

  if (pts.length === 1) {
    const px = pts[0].x * canvasWidth;
    const py = pts[0].y * canvasHeight;
    ctx.beginPath();
    ctx.arc(px, py, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0].x * canvasWidth, pts[0].y * canvasHeight);
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = ((pts[i].x + pts[i + 1].x) / 2) * canvasWidth;
    const midY = ((pts[i].y + pts[i + 1].y) / 2) * canvasHeight;
    ctx.quadraticCurveTo(pts[i].x * canvasWidth, pts[i].y * canvasHeight, midX, midY);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x * canvasWidth, last.y * canvasHeight);
  ctx.stroke();
  ctx.restore();
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-10) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const rx = px - projX;
  const ry = py - projY;
  return rx * rx + ry * ry;
}

function strokeHitTest(stroke: PdfInkStroke, xNorm: number, yNorm: number): boolean {
  const pts = stroke.points;
  if (pts.length === 0) return false;

  if (stroke.tool === 'text') {
    const p = pts[0];
    const w = Math.min(0.45, Math.max(0.12, (stroke.text?.length || 4) * 0.014));
    const h = Math.max(0.045, stroke.widthNorm * 2.4);
    return xNorm >= p.x - 0.015 && xNorm <= p.x + w && yNorm >= p.y - 0.015 && yNorm <= p.y + h;
  }

  const radius = Math.max(0.016, stroke.widthNorm * 0.72);
  const radiusSq = radius * radius;

  if (stroke.tool === 'rect' && pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    return (
      pointToSegmentDistSq(xNorm, yNorm, minX, minY, maxX, minY) <= radiusSq ||
      pointToSegmentDistSq(xNorm, yNorm, maxX, minY, maxX, maxY) <= radiusSq ||
      pointToSegmentDistSq(xNorm, yNorm, maxX, maxY, minX, maxY) <= radiusSq ||
      pointToSegmentDistSq(xNorm, yNorm, minX, maxY, minX, minY) <= radiusSq
    );
  }

  if (stroke.tool === 'circle' && pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    const rx = Math.max(0.01, Math.abs(b.x - a.x) / 2);
    const ry = Math.max(0.01, Math.abs(b.y - a.y) / 2);
    const normDist = Math.hypot((xNorm - cx) / rx, (yNorm - cy) / ry);
    return Math.abs(normDist - 1) <= Math.max(0.18, radius / Math.min(rx, ry));
  }

  if ((stroke.tool === 'line' || stroke.tool === 'arrow') && pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    return pointToSegmentDistSq(xNorm, yNorm, a.x, a.y, b.x, b.y) <= radiusSq;
  }

  if (pts.length === 1) {
    const dx = xNorm - pts[0].x;
    const dy = yNorm - pts[0].y;
    return dx * dx + dy * dy <= radiusSq;
  }
  for (let i = 0; i < pts.length - 1; i++) {
    if (
      pointToSegmentDistSq(xNorm, yNorm, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y) <=
      radiusSq
    ) {
      return true;
    }
  }
  return false;
}

function buildEffectiveFilter(
  prefs: Required<PdfViewerCustomPrefs>,
  activeDarkMode: boolean,
  defaultDarkFilter: string
): { filter: string; isDarkSurface: boolean; bgClass: string } {
  const b = prefs.brightness;
  const c = prefs.contrast;
  const adj = b !== 100 || c !== 100 ? `brightness(${b}%) contrast(${c}%)` : '';

  if (prefs.theme === 'white') {
    return activeDarkMode
      ? {
          filter: `invert(1) hue-rotate(180deg) ${adj}`.trim(),
          isDarkSurface: true,
          bgClass: 'bg-black',
        }
      : { filter: adj, isDarkSurface: false, bgClass: 'bg-slate-200/85' };
  }
  if (prefs.theme === 'sepia') {
    return activeDarkMode
      ? {
          filter: `invert(0.9) hue-rotate(180deg) sepia(0.32) brightness(${Math.round(b * 0.94)}%) contrast(${c}%)`,
          isDarkSurface: true,
          bgClass: 'bg-[#120f0b]',
        }
      : {
          filter: `sepia(0.34) ${adj}`.trim(),
          isDarkSurface: false,
          bgClass: 'bg-[#e6dcc8]',
        };
  }
  if (prefs.theme === 'cream') {
    return activeDarkMode
      ? {
          filter: `invert(0.88) hue-rotate(180deg) sepia(0.24) brightness(${Math.round(b * 0.92)}%) contrast(${Math.round(c * 0.96)}%)`,
          isDarkSurface: true,
          bgClass: 'bg-[#161310]',
        }
      : {
          filter: `sepia(0.16) brightness(${Math.round(b * 0.97)}%) contrast(${Math.round(c * 0.96)}%)`,
          isDarkSurface: false,
          bgClass: 'bg-[#efe7d6]',
        };
  }
  if (prefs.theme === 'sage') {
    return activeDarkMode
      ? {
          filter: `invert(0.89) hue-rotate(140deg) saturate(0.85) brightness(${Math.round(b * 0.91)}%) contrast(${Math.round(c * 0.95)}%)`,
          isDarkSurface: true,
          bgClass: 'bg-[#0b1510]',
        }
      : {
          filter: `sepia(0.18) hue-rotate(72deg) saturate(0.75) brightness(${Math.round(b * 0.96)}%) contrast(${Math.round(c * 0.96)}%)`,
          isDarkSurface: false,
          bgClass: 'bg-[#d7e5da]',
        };
  }
  if (prefs.theme === 'dim') {
    return activeDarkMode
      ? {
          filter: `invert(0.84) hue-rotate(180deg) sepia(0.22) brightness(${Math.round(b * 0.85)}%) contrast(${Math.round(c * 0.9)}%)`,
          isDarkSurface: true,
          bgClass: 'bg-[#171513]',
        }
      : {
          filter: `sepia(0.12) brightness(${Math.round(b * 0.92)}%) contrast(${Math.round(c * 0.92)}%)`,
          isDarkSurface: false,
          bgClass: 'bg-[#dedad3]',
        };
  }
  if (prefs.theme === 'amber') {
    return activeDarkMode
      ? {
          filter: `invert(0.88) hue-rotate(180deg) sepia(0.58) saturate(1.15) brightness(${Math.round(b * 0.88)}%) contrast(${Math.round(c * 0.95)}%)`,
          isDarkSurface: true,
          bgClass: 'bg-[#160f08]',
        }
      : {
          filter: `sepia(0.52) saturate(1.1) brightness(${Math.round(b * 0.96)}%) contrast(${c}%)`,
          isDarkSurface: false,
          bgClass: 'bg-[#ebdac0]',
        };
  }
  if (prefs.theme === 'midnight') {
    return activeDarkMode
      ? {
          filter: `invert(0.9) hue-rotate(205deg) saturate(1.12) brightness(${Math.round(b * 0.88)}%) contrast(${Math.round(c * 0.96)}%)`,
          isDarkSurface: true,
          bgClass: 'bg-[#091122]',
        }
      : {
          filter: `brightness(${Math.round(b * 0.95)}%) contrast(${Math.round(c * 0.96)}%)`,
          isDarkSurface: false,
          bgClass: 'bg-[#dce4f2]',
        };
  }
  if (prefs.theme === 'slate') {
    return activeDarkMode
      ? {
          filter: `invert(0.88) hue-rotate(180deg) ${adj}`.trim(),
          isDarkSurface: true,
          bgClass: 'bg-zinc-900',
        }
      : {
          filter: `brightness(${Math.round(b * 0.96)}%) contrast(${Math.round(c * 0.94)}%)`,
          isDarkSurface: false,
          bgClass: 'bg-slate-200',
        };
  }
  if (prefs.theme === 'amoled') {
    return activeDarkMode
      ? {
          filter: `invert(1) hue-rotate(180deg) ${adj}`.trim(),
          isDarkSurface: true,
          bgClass: 'bg-black',
        }
      : {
          filter: `brightness(${b}%) contrast(${Math.round(c * 1.12)}%)`,
          isDarkSurface: false,
          bgClass: 'bg-slate-100',
        };
  }
  const baseDark = activeDarkMode ? defaultDarkFilter : '';
  return {
    filter: `${baseDark} ${adj}`.trim(),
    isDarkSurface: activeDarkMode,
    bgClass: activeDarkMode ? 'bg-black' : 'bg-slate-200/80',
  };
}

/**
 * Pure client-side PDF.js canvas renderer supporting crisp Dark Document Mode and,
 * on Windows desktop `.exe`, selectable/copyable PDF text (`TextLayer`), Highlight,
 * Brush, Shapes, Text Notes, Page Customization, Export Annotated PDF, and offline disk sync.
 */
type PdfJsDocumentProxy = Awaited<
  ReturnType<typeof import('pdfjs-dist/legacy/build/pdf.mjs')['getDocument']>['promise']
> & {
  destroy?: () => Promise<void>;
};
type PdfJsPageProxy = Awaited<ReturnType<PdfJsDocumentProxy['getPage']>>;

export default function DarkPdfCanvasViewer({
  docId,
  docTitle,
  blobUrl,
  pdfBlob,
  darkFilter = '',
  darkMode = true,
  onRequestDarkMode,
  enableAnnotations = false,
  enableTextSelection = false,
  isReaderFullscreen = false,
  onExitReaderFullscreen,
  onReady,
  onFallback,
}: DarkPdfCanvasViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pageWrapperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const textLayerRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const textLayerTasksRef = useRef<Map<number, { cancel: () => void }>>(new Map());
  const annCanvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const renderedPagesRef = useRef<Set<number>>(new Set());
  const renderTasksRef = useRef<Set<{ cancel: () => void }>>(new Set());
  const pdfDocRef = useRef<PdfJsDocumentProxy | null>(null);
  const pdfBytesRef = useRef<Uint8Array | null>(null);
  const lastContainerWidthRef = useRef<number>(0);

  const [pages, setPages] = useState<PageMeta[]>([]);
  const [pdfDocVersion, setPdfDocVersion] = useState(0);
  const [resizeTick, setResizeTick] = useState(0);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [containerWidth, setContainerWidth] = useState<number>(780);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  // Desktop `.exe` customization & annotation state
  const [activeTool, setActiveTool] = useState<ViewerTool>('scroll');
  const [activeShape, setActiveShape] = useState<ShapeKind>('rect');
  const [openToolPopup, setOpenToolPopup] = useState<ToolPopupKind | null>(null);
  const [dockSide, setDockSide] = useState<'left' | 'right'>('right');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [showCustomizeMenu, setShowCustomizeMenu] = useState(false);
  const [highlighterColor, setHighlighterColor] = useState<string>(HIGHLIGHTER_COLORS[0].hex);
  const [penColor, setPenColor] = useState<string>('#ef4444');
  const [highlighterWidth, setHighlighterWidth] = useState<number>(DEFAULT_HIGHLIGHTER_WIDTH);
  const [penWidth, setPenWidth] = useState<number>(DEFAULT_PEN_WIDTH);
  const [textFontSize, setTextFontSize] = useState<number>(DEFAULT_TEXT_SIZE);
  const [penOpacity, setPenOpacity] = useState<number>(1);
  const [strokes, setStrokes] = useState<PdfInkStroke[]>([]);
  const [redoStack, setRedoStack] = useState<PdfInkStroke[]>([]);
  const [customPrefs, setCustomPrefs] = useState<Required<PdfViewerCustomPrefs>>(DEFAULT_CUSTOM_PREFS);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [textEditor, setTextEditor] = useState<PendingTextEditor | null>(null);

  const strokesRef = useRef<PdfInkStroke[]>([]);
  strokesRef.current = strokes;
  const pagesRef = useRef<PageMeta[]>([]);
  pagesRef.current = pages;
  const redoStackRef = useRef<PdfInkStroke[]>([]);
  redoStackRef.current = redoStack;
  const customPrefsRef = useRef<Required<PdfViewerCustomPrefs>>(customPrefs);
  customPrefsRef.current = customPrefs;
  const currentDocIdRef = useRef<string | undefined>(docId);
  currentDocIdRef.current = docId;
  const activeDraftRef = useRef<PdfInkStroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const isErasingRef = useRef<boolean>(false);
  const strokeRevisionRef = useRef<number>(0);
  const savedRevisionRef = useRef<number>(0);
  const hasUserEditedStrokesRef = useRef<boolean>(false);
  const hasUserEditedPrefsRef = useRef<boolean>(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafDrawRef = useRef<number | null>(null);
  const highlighterMenuRef = useRef<HTMLDivElement>(null);
  const penMenuRef = useRef<HTMLDivElement>(null);
  const shapesMenuRef = useRef<HTMLDivElement>(null);
  const textMenuRef = useRef<HTMLDivElement>(null);
  const customizeMenuRef = useRef<HTMLDivElement>(null);
  const visiblePagesRef = useRef<Set<number>>(new Set());

  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;
  const onRequestDarkModeRef = useRef(onRequestDarkMode);
  onRequestDarkModeRef.current = onRequestDarkMode;

  const visualTheme = useMemo(
    () => buildEffectiveFilter(customPrefs, darkMode, darkFilter),
    [customPrefs, darkMode, darkFilter]
  );
  const effectiveDarkMode = visualTheme.isDarkSurface;

  const persistWorkspaceNow = useCallback(
    async (
      targetDocId: string | undefined,
      targetStrokes: PdfInkStroke[],
      targetPrefs: Required<PdfViewerCustomPrefs>
    ) => {
      if (!enableAnnotations || !targetDocId) return;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const revisionAtStart = strokeRevisionRef.current;
      if (currentDocIdRef.current === targetDocId) {
        setSaveState('saving');
      }
      const ok = await saveLocalPdfWorkspace(targetDocId, targetStrokes, targetPrefs);
      if (currentDocIdRef.current !== targetDocId) return;
      if (ok) {
        savedRevisionRef.current = Math.max(savedRevisionRef.current, revisionAtStart);
        if (strokeRevisionRef.current === savedRevisionRef.current) {
          setSaveState('saved');
        }
      } else {
        setSaveState('error');
      }
    },
    [enableAnnotations]
  );

  const scheduleAutoSave = useCallback(
    (nextStrokes?: PdfInkStroke[], nextPrefs?: Required<PdfViewerCustomPrefs>) => {
      if (!enableAnnotations || !docId) return;
      strokeRevisionRef.current += 1;
      setSaveState('saving');
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      const targetDocId = docId;
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void persistWorkspaceNow(
          targetDocId,
          nextStrokes ?? strokesRef.current,
          nextPrefs ?? customPrefsRef.current
        );
      }, 400);
    },
    [docId, enableAnnotations, persistWorkspaceNow]
  );

  const scheduleAutoSaveRef = useRef(scheduleAutoSave);
  scheduleAutoSaveRef.current = scheduleAutoSave;

  const updateCustomPrefs = useCallback(
    (updater: (prev: Required<PdfViewerCustomPrefs>) => Required<PdfViewerCustomPrefs>) => {
      hasUserEditedPrefsRef.current = true;
      const next = updater(customPrefsRef.current);
      customPrefsRef.current = next;
      setCustomPrefs(next);
      scheduleAutoSave(strokesRef.current, next);
    },
    [scheduleAutoSave]
  );

  // Load saved local annotations & custom reading prefs whenever docId changes
  useEffect(() => {
    let cancelled = false;
    activeDraftRef.current = null;
    activePointerIdRef.current = null;
    isErasingRef.current = false;
    strokeRevisionRef.current = 0;
    savedRevisionRef.current = 0;
    hasUserEditedStrokesRef.current = false;
    hasUserEditedPrefsRef.current = false;
    setConfirmClearAll(false);
    setOpenToolPopup(null);
    setShowCustomizeMenu(false);
    setTextEditor(null);
    setStrokes([]);
    setRedoStack([]);
    setCustomPrefs(DEFAULT_CUSTOM_PREFS);
    customPrefsRef.current = DEFAULT_CUSTOM_PREFS;
    setSaveState('idle');

    if (!enableAnnotations || !docId) {
      return;
    }

    const targetDocId = docId;
    void loadLocalPdfWorkspace(targetDocId).then((loaded) => {
      if (cancelled || currentDocIdRef.current !== targetDocId) return;

      let resolvedStrokes = loaded.strokes;
      if (hasUserEditedStrokesRef.current) {
        if (loaded.strokes.length > 0) {
          resolvedStrokes = [...loaded.strokes, ...strokesRef.current];
          strokesRef.current = resolvedStrokes;
          setStrokes(resolvedStrokes);
          scheduleAutoSaveRef.current(resolvedStrokes, customPrefsRef.current);
        } else {
          resolvedStrokes = strokesRef.current;
        }
      } else {
        strokesRef.current = loaded.strokes;
        setStrokes(loaded.strokes);
      }

      let resolvedPrefs = customPrefsRef.current;
      if (!hasUserEditedPrefsRef.current) {
        const mergedPrefs: Required<PdfViewerCustomPrefs> = {
          theme: loaded.prefs?.theme ?? 'default',
          brightness: loaded.prefs?.brightness ?? 100,
          contrast: loaded.prefs?.contrast ?? 100,
          rotation: loaded.prefs?.rotation ?? 0,
        };
        resolvedPrefs = mergedPrefs;
        customPrefsRef.current = mergedPrefs;
        setCustomPrefs(mergedPrefs);
        const matchedOpt = READING_THEME_OPTIONS.find((opt) => opt.id === mergedPrefs.theme);
        if (typeof matchedOpt?.forceDark === 'boolean') {
          onRequestDarkModeRef.current?.(matchedOpt.forceDark);
        }
      }

      if (!hasUserEditedStrokesRef.current && !hasUserEditedPrefsRef.current) {
        const hasCustom =
          resolvedPrefs.theme !== 'default' ||
          resolvedPrefs.brightness !== 100 ||
          resolvedPrefs.contrast !== 100 ||
          resolvedPrefs.rotation !== 0;
        setSaveState(resolvedStrokes.length > 0 || hasCustom ? 'saved' : 'idle');
      }
    });

    return () => {
      cancelled = true;
      if (rafDrawRef.current !== null) {
        cancelAnimationFrame(rafDrawRef.current);
        rafDrawRef.current = null;
      }
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (strokeRevisionRef.current > savedRevisionRef.current) {
        void saveLocalPdfWorkspace(targetDocId, strokesRef.current, customPrefsRef.current);
      }
    };
  }, [docId, enableAnnotations]);

  // Remember fullscreen toolbar side locally on this device
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('nb_pdf_fullscreen_dock_side');
      if (saved === 'left' || saved === 'right') {
        setDockSide(saved);
      }
    } catch {}
  }, []);

  const toggleDockSide = useCallback(() => {
    setOpenToolPopup(null);
    setShowCustomizeMenu(false);
    setDockSide((prev) => {
      const next = prev === 'right' ? 'left' : 'right';
      try {
        window.localStorage.setItem('nb_pdf_fullscreen_dock_side', next);
      } catch {}
      return next;
    });
  }, []);

  useEffect(() => {
    if (!isReaderFullscreen) {
      setDockCollapsed(false);
    }
  }, [isReaderFullscreen]);

  const toggleDockCollapsed = useCallback(() => {
    setOpenToolPopup(null);
    setShowCustomizeMenu(false);
    setDockCollapsed((prev) => !prev);
  }, []);

  // Close Tool Options / Customize dropdown when clicking anywhere outside or pressing Escape
  useEffect(() => {
    if (!openToolPopup && !showCustomizeMenu) return;
    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (openToolPopup && target) {
        const activePopupWrapper =
          openToolPopup === 'highlighter'
            ? highlighterMenuRef.current
            : openToolPopup === 'pen'
            ? penMenuRef.current
            : openToolPopup === 'shapes'
            ? shapesMenuRef.current
            : textMenuRef.current;
        if (!activePopupWrapper?.contains(target)) {
          setOpenToolPopup(null);
        }
      }
      if (showCustomizeMenu && target && !customizeMenuRef.current?.contains(target)) {
        setShowCustomizeMenu(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenToolPopup(null);
        setShowCustomizeMenu(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openToolPopup, showCustomizeMenu]);

  // Paint annotation canvas for a single page
  const paintPageAnnotations = useCallback(
    (pageNumber: number) => {
      const annCanvas = annCanvasRefs.current.get(pageNumber);
      if (!annCanvas) return;
      const rect = annCanvas.getBoundingClientRect();
      const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
      const targetW = Math.max(1, Math.round((rect.width || annCanvas.clientWidth || 1) * dpr));
      const targetH = Math.max(1, Math.round((rect.height || annCanvas.clientHeight || 1) * dpr));

      if (annCanvas.width !== targetW || annCanvas.height !== targetH) {
        annCanvas.width = targetW;
        annCanvas.height = targetH;
      }

      const ctx = annCanvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, annCanvas.width, annCanvas.height);

      const pageStrokes = strokesRef.current.filter((s) => s.pageNumber === pageNumber);
      for (const s of pageStrokes) {
        drawSmoothStroke(ctx, s, annCanvas.width, annCanvas.height, effectiveDarkMode);
      }
      const draft = activeDraftRef.current;
      if (draft && draft.pageNumber === pageNumber) {
        drawSmoothStroke(ctx, draft, annCanvas.width, annCanvas.height, effectiveDarkMode);
      }
    },
    [effectiveDarkMode]
  );

  const paintPageAnnotationsRef = useRef(paintPageAnnotations);
  paintPageAnnotationsRef.current = paintPageAnnotations;

  // Repaint all visible annotation canvases when strokes, dark mode, theme, zoom, or rotation change
  useEffect(() => {
    if (!enableAnnotations && strokes.length === 0) return;
    for (const p of pages) {
      paintPageAnnotations(p.pageNumber);
    }
  }, [
    pages,
    strokes,
    effectiveDarkMode,
    zoomPercent,
    resizeTick,
    customPrefs.rotation,
    enableAnnotations,
    paintPageAnnotations,
  ]);

  // Clear cached pages whenever rotation changes so PDF.js re-renders at the rotated angle
  useEffect(() => {
    renderedPagesRef.current.clear();
  }, [customPrefs.rotation]);

  // Intercept laptop trackpad pinch (Ctrl+Wheel) & Ctrl+/-/0 so ONLY PDF pages zoom while header & toolbar stay fixed
  useEffect(() => {
    let wheelAccum = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      wheelAccum += e.deltaY;
      if (Math.abs(wheelAccum) < 18) return;
      const step = wheelAccum < 0 ? 10 : -10;
      wheelAccum = 0;
      setZoomPercent((z) => Math.max(50, Math.min(250, z + step)));
    };
    const onZoomKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
        e.preventDefault();
        setZoomPercent((z) => Math.min(250, z + 25));
      } else if (e.key === '-' || e.code === 'NumpadSubtract') {
        e.preventDefault();
        setZoomPercent((z) => Math.max(50, z - 25));
      } else if (e.key === '0' || e.code === 'Numpad0') {
        e.preventDefault();
        setZoomPercent(100);
      }
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onZoomKeyDown);
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onZoomKeyDown);
    };
  }, []);

  const handleUndo = useCallback(() => {
    if (strokesRef.current.length === 0) return;
    hasUserEditedStrokesRef.current = true;
    const removed = strokesRef.current[strokesRef.current.length - 1];
    const next = strokesRef.current.slice(0, -1);
    strokesRef.current = next;
    setStrokes(next);
    const nextRedo = [...redoStackRef.current.slice(-39), removed];
    redoStackRef.current = nextRedo;
    setRedoStack(nextRedo);
    scheduleAutoSave(next);
  }, [scheduleAutoSave]);

  const handleRedo = useCallback(() => {
    if (redoStackRef.current.length === 0) return;
    hasUserEditedStrokesRef.current = true;
    const restored = redoStackRef.current[redoStackRef.current.length - 1];
    const nextRedo = redoStackRef.current.slice(0, -1);
    redoStackRef.current = nextRedo;
    setRedoStack(nextRedo);
    const next = [...strokesRef.current, restored];
    strokesRef.current = next;
    setStrokes(next);
    scheduleAutoSave(next);
  }, [scheduleAutoSave]);

  // Ctrl+Z Undo and Ctrl+Y / Ctrl+Shift+Z Redo shortcuts
  useEffect(() => {
    if (!enableAnnotations) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableAnnotations, handleUndo, handleRedo]);

  // Load PDF document via PDF.js
  useEffect(() => {
    let cancelled = false;
    renderedPagesRef.current.clear();
    setPages([]);
    setCurrentPage(1);
    setPageInput('1');
    setIsLoading(true);
    setLoadFailed(false);

    let loadingTask: { destroy: () => Promise<void> } | null = null;
    const loadPdf = async () => {
      try {
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        if (typeof window !== 'undefined' && pdfjs.GlobalWorkerOptions) {
          pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        }

        let buffer: ArrayBuffer;
        if (pdfBlob) {
          buffer = await pdfBlob.arrayBuffer();
        } else {
          const resp = await fetch(blobUrl);
          if (!resp.ok) throw new Error('Unable to read local PDF blob');
          buffer = await resp.arrayBuffer();
        }
        if (cancelled) return;

        const rawBytes = new Uint8Array(buffer);
        pdfBytesRef.current = rawBytes.slice(0);
        const activeLoadingTask = pdfjs.getDocument({ data: rawBytes });
        loadingTask = activeLoadingTask;
        const pdfDoc = await activeLoadingTask.promise;
        if (cancelled) {
          void activeLoadingTask.destroy().catch(() => {});
          return;
        }
        pdfDocRef.current = pdfDoc;

        const total = pdfDoc.numPages || 0;
        if (total <= 0) throw new Error('Empty PDF document');

        const firstPage = await pdfDoc.getPage(1);
        const firstVp = firstPage.getViewport({ scale: 1 });
        const fallbackW = firstVp.width || 595;
        const fallbackH = firstVp.height || 842;

        const metas: PageMeta[] = [];
        const probeLimit = Math.min(total, 12);
        for (let i = 1; i <= total; i++) {
          if (i === 1) {
            metas.push({ pageNumber: 1, width: fallbackW, height: fallbackH });
          } else if (i <= probeLimit) {
            const p = await pdfDoc.getPage(i);
            const vp = p.getViewport({ scale: 1 });
            metas.push({
              pageNumber: i,
              width: vp.width || fallbackW,
              height: vp.height || fallbackH,
            });
          } else {
            metas.push({ pageNumber: i, width: fallbackW, height: fallbackH });
          }
        }

        if (!cancelled) {
          pagesRef.current = metas;
          setPages(metas);
          setPdfDocVersion((v) => v + 1);
          setIsLoading(false);
          onReadyRef.current?.();
        }
      } catch {
        if (!cancelled) {
          setIsLoading(false);
          setLoadFailed(true);
          onFallbackRef.current?.();
        }
      }
    };

    void loadPdf();
    const renderTasks = renderTasksRef.current;
    const textLayerTasks = textLayerTasksRef.current;

    return () => {
      cancelled = true;
      renderTasks.forEach((task) => {
        try {
          task.cancel();
        } catch {}
      });
      renderTasks.clear();
      textLayerTasks.forEach((tl) => {
        try {
          tl.cancel();
        } catch {}
      });
      textLayerTasks.clear();
      const loadedDoc = pdfDocRef.current;
      pdfDocRef.current = null;
      pdfBytesRef.current = null;
      if (loadedDoc && typeof loadedDoc.destroy === 'function') {
        void loadedDoc.destroy().catch(() => {});
      }
      if (loadingTask && typeof loadingTask.destroy === 'function') {
        void loadingTask.destroy().catch(() => {});
      }
    };
  }, [blobUrl, pdfBlob]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const initialW = container.clientWidth || 780;
    lastContainerWidthRef.current = initialW;
    setContainerWidth(initialW);
    if (typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      const nextWidth = container.clientWidth || 0;
      if (nextWidth <= 0 || Math.abs(nextWidth - lastContainerWidthRef.current) < 20) return;
      lastContainerWidthRef.current = nextWidth;
      setContainerWidth(nextWidth);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        renderedPagesRef.current.clear();
        setResizeTick((t) => t + 1);
      }, 120);
    });
    ro.observe(container);
    return () => {
      if (timer) clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  // Re-render PDF pages on zoom change
  useEffect(() => {
    renderedPagesRef.current.clear();
  }, [zoomPercent]);

  useEffect(() => {
    const pdfDoc = pdfDocRef.current;
    const container = containerRef.current;
    if (!pdfDoc || !container || pages.length === 0) return;

    let cancelled = false;
    const epochInFlight = new Set<number>();
    const activeRotation = customPrefs.rotation || 0;

    const renderPageNumber = async (pageNum: number) => {
      if (
        cancelled ||
        renderedPagesRef.current.has(pageNum) ||
        epochInFlight.has(pageNum)
      ) {
        return;
      }
      const canvas = canvasRefs.current.get(pageNum);
      if (!canvas) return;
      epochInFlight.add(pageNum);

      let renderTask: { promise: Promise<void>; cancel: () => void } | null = null;
      let pageObj: PdfJsPageProxy | null = null;
      try {
        const page = await pdfDoc.getPage(pageNum);
        pageObj = page;
        if (cancelled) return;
        const baseWidth = Math.max(280, Math.min(820, (container.clientWidth || 780) - 24));
        const zoomedWidth = Math.max(240, baseWidth * (zoomPercent / 100));
        const effectiveRotation = (((page.rotate || 0) + activeRotation) % 360 + 360) % 360;
        const baseVp = page.getViewport({ scale: 1, rotation: effectiveRotation });
        const realW = baseVp.width || 595;
        const realH = baseVp.height || 842;
        const existingMeta = pagesRef.current[pageNum - 1];
        if (
          existingMeta &&
          (Math.abs(existingMeta.width / Math.max(1, existingMeta.height) - realW / Math.max(1, realH)) > 0.01 ||
            Math.abs(existingMeta.width - realW) > 1)
        ) {
          const wrapperEl = pageWrapperRefs.current.get(pageNum);
          if (wrapperEl) {
            wrapperEl.style.aspectRatio = `${realW} / ${realH}`;
          }
          setPages((prev) => {
            const updated = prev.map((item) =>
              item.pageNumber === pageNum ? { ...item, width: realW, height: realH } : item
            );
            pagesRef.current = updated;
            return updated;
          });
        }
        const cssScale = zoomedWidth / realW;
        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const renderVp = page.getViewport({ scale: cssScale * dpr, rotation: effectiveRotation });

        canvas.width = Math.max(1, Math.floor(renderVp.width));
        canvas.height = Math.max(1, Math.floor(renderVp.height));

        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const task = page.render({ canvas, canvasContext: ctx, viewport: renderVp });
        renderTask = task;
        renderTasksRef.current.add(task);
        await task.promise;

        // Render selectable PDF.js TextLayer ONLY when enabled (desktop `.exe`)
        const textLayerDiv = textLayerRefs.current.get(pageNum);
        if (!cancelled && enableTextSelection && textLayerDiv) {
          try {
            const prevTl = textLayerTasksRef.current.get(pageNum);
            if (prevTl) {
              try {
                prevTl.cancel();
              } catch {}
              textLayerTasksRef.current.delete(pageNum);
            }
            const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
            if (cancelled) return;
            const textContent = await page.getTextContent();
            if (cancelled) return;
            textLayerDiv.innerHTML = '';
            textLayerDiv.removeAttribute('data-main-rotation');
            textLayerDiv.style.width = '';
            textLayerDiv.style.height = '';
            textLayerDiv.style.setProperty('--scale-factor', String(cssScale));
            textLayerDiv.style.setProperty('--total-scale-factor', String(cssScale));
            const textVp = page.getViewport({ scale: cssScale, rotation: effectiveRotation });
            if (typeof pdfjs.TextLayer === 'function') {
              const tl = new pdfjs.TextLayer({
                textContentSource: textContent,
                container: textLayerDiv,
                viewport: textVp,
              });
              textLayerTasksRef.current.set(pageNum, tl);
              await tl.render();
              if (!cancelled && !textLayerDiv.querySelector('.endOfContent')) {
                const eoc = document.createElement('div');
                eoc.className = 'endOfContent';
                textLayerDiv.appendChild(eoc);
              }
            }
          } catch {
            // Keep visual PDF rendering intact even on image-only / non-text PDFs
          }
        }

        if (!cancelled) {
          renderedPagesRef.current.add(pageNum);
          paintPageAnnotationsRef.current(pageNum);
        }
      } catch {
        // Ignore transient cancellation errors when switching pages/documents quickly
      } finally {
        if (renderTask) {
          renderTasksRef.current.delete(renderTask);
        }
        try {
          pageObj?.cleanup?.();
        } catch {}
        epochInFlight.delete(pageNum);
      }
    };

    const initialCount = Math.min(pages.length, 3);
    for (let i = 1; i <= initialCount; i++) {
      void renderPageNumber(i);
    }

    if (typeof IntersectionObserver === 'undefined') {
      for (let i = initialCount + 1; i <= pages.length; i++) {
        void renderPageNumber(i);
      }
      const fallbackRenderTasks = renderTasksRef.current;
      return () => {
        cancelled = true;
        fallbackRenderTasks.forEach((task) => {
          try {
            task.cancel();
          } catch {}
        });
        fallbackRenderTasks.clear();
      };
    }

    const visibleSet = visiblePagesRef.current;
    visibleSet.clear();

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pAttr = entry.target.getAttribute('data-page-number');
          const pNum = pAttr ? Number(pAttr) : 0;
          if (pNum <= 0) continue;
          if (entry.isIntersecting) {
            visibleSet.add(pNum);
            void renderPageNumber(pNum);
            if (pNum + 1 <= pages.length) void renderPageNumber(pNum + 1);
          } else {
            visibleSet.delete(pNum);
          }
        }
        if (visibleSet.size > 0) {
          const topVisiblePage = Math.min(...Array.from(visibleSet));
          setCurrentPage(topVisiblePage);
          setPageInput(String(topVisiblePage));
        }
      },
      { root: container, rootMargin: '500px 0px' }
    );

    canvasRefs.current.forEach((canvasEl) => {
      if (canvasEl) observer.observe(canvasEl);
    });
    const renderTasks = renderTasksRef.current;

    return () => {
      cancelled = true;
      renderTasks.forEach((task) => {
        try {
          task.cancel();
        } catch {}
      });
      renderTasks.clear();
      observer.disconnect();
    };
  }, [pdfDocVersion, pages.length, resizeTick, zoomPercent, customPrefs.rotation, enableTextSelection]);

  const jumpToPage = useCallback(
    (targetPage: number) => {
      if (pages.length === 0) return;
      const clamped = Math.max(1, Math.min(pages.length, Math.round(targetPage)));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      const wrapper = pageWrapperRefs.current.get(clamped);
      if (wrapper) {
        wrapper.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [pages.length]
  );

  const exportAnnotatedPdf = useCallback(async () => {
    const rawBytes = pdfBytesRef.current;
    if (!rawBytes || rawBytes.length === 0 || isExportingPdf) return;
    setIsExportingPdf(true);
    try {
      const { PDFDocument, degrees } = await import('pdf-lib');
      const outDoc = await PDFDocument.load(rawBytes.slice(0));
      const docPages = outDoc.getPages();
      const extraRot = customPrefsRef.current.rotation || 0;

      for (let i = 0; i < docPages.length; i++) {
        const pageNum = i + 1;
        const pdfPage = docPages[i];
        const origAngle = pdfPage.getRotation().angle || 0;
        const finalAngle = (((origAngle + extraRot) % 360) + 360) % 360;
        if (extraRot !== 0) {
          pdfPage.setRotation(degrees(finalAngle));
        }

        const pageStrokes = strokesRef.current.filter((s) => s.pageNumber === pageNum);
        if (pageStrokes.length === 0) continue;

        const { width, height } = pdfPage.getSize();
        const isQuarterTurn = finalAngle % 180 !== 0;
        const visualW = isQuarterTurn ? height : width;
        const visualH = isQuarterTurn ? width : height;
        const scaleFactor = Math.max(1.5, Math.min(2.5, 1400 / Math.max(1, visualW)));

        const offCanvas = document.createElement('canvas');
        offCanvas.width = Math.max(1, Math.round(visualW * scaleFactor));
        offCanvas.height = Math.max(1, Math.round(visualH * scaleFactor));
        const ctx = offCanvas.getContext('2d');
        if (!ctx) continue;

        // Export stamps onto original white PDF pages, so always render strokes in light-paper ink palette
        for (const s of pageStrokes) {
          drawSmoothStroke(ctx, s, offCanvas.width, offCanvas.height, false);
        }

        const pngBlob = await new Promise<Blob | null>((resolve) =>
          offCanvas.toBlob(resolve, 'image/png')
        );
        if (!pngBlob) continue;
        const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
        const embeddedPng = await outDoc.embedPng(pngBytes);

        if (finalAngle === 90) {
          pdfPage.drawImage(embeddedPng, {
            x: width,
            y: 0,
            width: height,
            height: width,
            rotate: degrees(90),
          });
        } else if (finalAngle === 180) {
          pdfPage.drawImage(embeddedPng, {
            x: width,
            y: height,
            width,
            height,
            rotate: degrees(180),
          });
        } else if (finalAngle === 270) {
          pdfPage.drawImage(embeddedPng, {
            x: 0,
            y: height,
            width: height,
            height: width,
            rotate: degrees(270),
          });
        } else {
          pdfPage.drawImage(embeddedPng, {
            x: 0,
            y: 0,
            width,
            height,
          });
        }
      }

      const savedBytes = await outDoc.save();
      const pdfOutArrayBuffer = savedBytes.buffer.slice(
        savedBytes.byteOffset,
        savedBytes.byteOffset + savedBytes.byteLength
      ) as ArrayBuffer;
      const outBlob = new Blob([pdfOutArrayBuffer], { type: 'application/pdf' });
      const dlUrl = URL.createObjectURL(outBlob);
      const a = document.createElement('a');
      const safeName = (docTitle || 'NoteBase-Document')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .trim()
        .slice(0, 80);
      a.href = dlUrl;
      a.download = `${safeName || 'NoteBase-Document'}-annotated.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
    } catch {
      // Ignore export error safely without crashing reader
    } finally {
      setIsExportingPdf(false);
    }
  }, [docTitle, isExportingPdf]);

  // Pointer handlers for Highlight / Brush / Shapes / Text Note / Eraser on a specific page
  const getNormalizedPoint = (
    canvas: HTMLCanvasElement,
    clientX: number,
    clientY: number
  ): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / w)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / h)),
    };
  };

  const eraseAtPoint = (pageNumber: number, xNorm: number, yNorm: number) => {
    const current = strokesRef.current;
    const filtered = current.filter(
      (s) => s.pageNumber !== pageNumber || !strokeHitTest(s, xNorm, yNorm)
    );
    if (filtered.length !== current.length) {
      hasUserEditedStrokesRef.current = true;
      strokesRef.current = filtered;
      setStrokes(filtered);
      redoStackRef.current = [];
      setRedoStack([]);
      paintPageAnnotations(pageNumber);
      scheduleAutoSave(filtered);
    }
  };

  const commitTextNote = () => {
    if (!textEditor) return;
    const trimmed = textEditor.value.trim();
    if (!trimmed) {
      setTextEditor(null);
      return;
    }

    let nextStrokes: PdfInkStroke[];
    if (textEditor.editingStrokeId) {
      nextStrokes = strokesRef.current.map((s) =>
        s.id === textEditor.editingStrokeId ? { ...s, text: trimmed, color: penColor } : s
      );
    } else {
      const noteStroke: PdfInkStroke = {
        id: `txt_${textEditor.pageNumber}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        pageNumber: textEditor.pageNumber,
        tool: 'text',
        color: penColor,
        widthNorm: textFontSize / 1000,
        opacity: 1,
        points: [{ x: textEditor.xNorm, y: textEditor.yNorm }],
        text: trimmed,
        createdAt: Date.now(),
      };
      nextStrokes = [...strokesRef.current, noteStroke];
    }

    hasUserEditedStrokesRef.current = true;
    strokesRef.current = nextStrokes;
    setStrokes(nextStrokes);
    redoStackRef.current = [];
    setRedoStack([]);
    paintPageAnnotations(textEditor.pageNumber);
    scheduleAutoSave(nextStrokes);
    setTextEditor(null);
  };

  const handleAnnotationPointerDown = (
    pageNumber: number,
    e: React.PointerEvent<HTMLCanvasElement>
  ) => {
    setOpenToolPopup(null);
    setShowCustomizeMenu(false);
    if (!enableAnnotations || activeTool === 'scroll') return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (activePointerIdRef.current !== null) return;

    const canvas = e.currentTarget;
    const pt = getNormalizedPoint(canvas, e.clientX, e.clientY);

    if (activeTool === 'text') {
      const existingNote = [...strokesRef.current]
        .reverse()
        .find((s) => s.pageNumber === pageNumber && s.tool === 'text' && strokeHitTest(s, pt.x, pt.y));
      if (existingNote) {
        setTextEditor({
          pageNumber,
          xNorm: existingNote.points[0]?.x ?? pt.x,
          yNorm: existingNote.points[0]?.y ?? pt.y,
          editingStrokeId: existingNote.id,
          value: existingNote.text || '',
        });
      } else {
        setTextEditor({
          pageNumber,
          xNorm: Math.min(0.75, pt.x),
          yNorm: Math.min(0.88, pt.y),
          value: '',
        });
      }
      return;
    }

    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
    activePointerIdRef.current = e.pointerId;

    if (activeTool === 'eraser') {
      isErasingRef.current = true;
      eraseAtPoint(pageNumber, pt.x, pt.y);
      return;
    }

    const isHighlighter = activeTool === 'highlighter';
    const shapeMode = isShapeTool(activeTool);
    activeDraftRef.current = {
      id: `st_${pageNumber}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pageNumber,
      tool: isHighlighter ? 'highlighter' : shapeMode ? activeTool : 'pen',
      color: isHighlighter ? highlighterColor : penColor,
      widthNorm: (isHighlighter ? highlighterWidth : penWidth) / 1000,
      opacity: isHighlighter ? 0.38 : penOpacity,
      points: shapeMode ? [pt, pt] : [pt],
      createdAt: Date.now(),
    };
    paintPageAnnotations(pageNumber);
  };

  const handleAnnotationPointerMove = (
    pageNumber: number,
    e: React.PointerEvent<HTMLCanvasElement>
  ) => {
    if (!enableAnnotations || activePointerIdRef.current !== e.pointerId) return;
    const canvas = e.currentTarget;
    const pt = getNormalizedPoint(canvas, e.clientX, e.clientY);

    if (activeTool === 'eraser' && isErasingRef.current) {
      eraseAtPoint(pageNumber, pt.x, pt.y);
      return;
    }

    const draft = activeDraftRef.current;
    if (!draft || draft.pageNumber !== pageNumber) return;

    if (isShapeTool(draft.tool)) {
      draft.points = [draft.points[0], pt];
    } else {
      const lastPt = draft.points[draft.points.length - 1];
      if (lastPt) {
        const dx = pt.x - lastPt.x;
        const dy = pt.y - lastPt.y;
        if (dx * dx + dy * dy < 0.000004) return;
      }
      draft.points.push(pt);
    }

    if (rafDrawRef.current !== null) {
      cancelAnimationFrame(rafDrawRef.current);
    }
    rafDrawRef.current = requestAnimationFrame(() => {
      rafDrawRef.current = null;
      paintPageAnnotations(pageNumber);
    });
  };

  const finishActiveStroke = (
    pageNumber: number,
    e: React.PointerEvent<HTMLCanvasElement>
  ) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    isErasingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}

    const draft = activeDraftRef.current;
    if (!draft || draft.pageNumber !== pageNumber) return;
    activeDraftRef.current = null;

    if (isShapeTool(draft.tool) && draft.points.length >= 2) {
      const a = draft.points[0];
      const b = draft.points[1];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.008) {
        paintPageAnnotations(pageNumber);
        return;
      }
    }

    hasUserEditedStrokesRef.current = true;
    const nextStrokes = [...strokesRef.current, draft];
    strokesRef.current = nextStrokes;
    setStrokes(nextStrokes);
    redoStackRef.current = [];
    setRedoStack([]);
    paintPageAnnotations(pageNumber);
    scheduleAutoSave(nextStrokes);
  };

  const cancelActiveStroke = (
    pageNumber: number,
    e: React.PointerEvent<HTMLCanvasElement>
  ) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    isErasingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    if (activeDraftRef.current?.pageNumber === pageNumber) {
      activeDraftRef.current = null;
      paintPageAnnotations(pageNumber);
    }
  };

  if (loadFailed) {
    return (
      <div
        className={`flex-1 w-full h-full flex flex-col items-center justify-center p-6 text-center space-y-2 ${
          effectiveDarkMode ? 'bg-black text-zinc-300' : 'bg-slate-100 text-slate-600'
        }`}
      >
        <AlertCircle className="w-6 h-6 text-amber-400" />
        <p className="text-xs">Switching to fallback viewer...</p>
      </div>
    );
  }

  const currentPageStrokeCount = strokes.filter((s) => s.pageNumber === currentPage).length;
  const isSideDocked = Boolean(enableAnnotations && isReaderFullscreen);
  const dockLeft = isSideDocked && dockSide === 'left';
  const dockRight = isSideDocked && dockSide === 'right';
  const activePenSwatchHex =
    penColor === 'auto-ink'
      ? effectiveDarkMode
        ? '#f8fafc'
        : '#0f172a'
      : PEN_COLORS.find((c) => c.id === penColor)?.[effectiveDarkMode ? 'darkHex' : 'lightHex'] || penColor;

  const toolPopupSurfaceClass = `absolute w-64 max-w-[calc(100vw-2rem)] rounded-2xl border p-3 shadow-2xl z-50 space-y-3 ${
    isSideDocked
      ? dockLeft
        ? 'left-full ml-2.5 top-0'
        : 'right-full mr-2.5 top-0'
      : 'left-0 top-full mt-1.5'
  } ${
    effectiveDarkMode
      ? 'bg-zinc-950 border-zinc-800 text-zinc-100'
      : '!bg-white !border-slate-200 !text-slate-800'
  }`;

  const selectAndTogglePopup = (tool: ViewerTool, popup: ToolPopupKind) => {
    setShowCustomizeMenu(false);
    const isAlreadyActive =
      popup === 'shapes' ? isShapeTool(activeTool) : activeTool === tool;
    if (!isAlreadyActive) {
      setActiveTool(tool);
      setOpenToolPopup(popup);
    } else {
      setOpenToolPopup((prev) => (prev === popup ? null : popup));
    }
  };

  const renderColorPalette = (mode: 'highlighter' | 'pen') => (
    <div className="space-y-1.5">
      <div className="text-[11px] font-semibold opacity-75">Color</div>
      <div className="flex flex-wrap items-center gap-1.5">
        {mode === 'highlighter'
          ? HIGHLIGHTER_COLORS.map((c) => {
              const selected = highlighterColor === c.hex;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setHighlighterColor(c.hex)}
                  aria-label={c.label}
                  title={c.label}
                  className={`w-6 h-6 rounded-full transition-transform cursor-pointer ${
                    selected ? 'scale-110 ring-2 ring-indigo-500 ring-offset-1' : 'hover:scale-105'
                  }`}
                  style={{ backgroundColor: c.hex }}
                />
              );
            })
          : PEN_COLORS.map((c) => {
              const selected = penColor === c.id;
              const swatchHex = effectiveDarkMode ? c.darkHex : c.lightHex;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setPenColor(c.id)}
                  aria-label={c.label}
                  title={c.label}
                  className={`w-6 h-6 rounded-full border transition-transform cursor-pointer ${
                    effectiveDarkMode ? 'border-zinc-700' : 'border-slate-300'
                  } ${
                    selected ? 'scale-110 ring-2 ring-indigo-500 ring-offset-1' : 'hover:scale-105'
                  }`}
                  style={{ backgroundColor: swatchHex }}
                />
              );
            })}
      </div>
    </div>
  );

  const renderThicknessSlider = ({
    label,
    value,
    min,
    max,
    step,
    previewColor,
    previewOpacity = 1,
    previewHeightPx,
    onChange,
  }: {
    label: string;
    value: number;
    min: number;
    max: number;
    step: number;
    previewColor: string;
    previewOpacity?: number;
    previewHeightPx: number;
    onChange: (next: number) => void;
  }) => (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] font-semibold">
        <span>{label}</span>
        <span className="tabular-nums opacity-85">{value}px</span>
      </div>
      <div
        className={`h-7 rounded-xl px-3 flex items-center justify-center border ${
          effectiveDarkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-50 border-slate-200'
        }`}
      >
        <div
          className="w-full rounded-full transition-all"
          style={{
            height: `${Math.max(2, Math.min(22, previewHeightPx))}px`,
            backgroundColor: previewColor,
            opacity: previewOpacity,
          }}
        />
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ touchAction: 'none' }}
        className="w-full accent-indigo-500 cursor-pointer"
      />
    </div>
  );

  const renderOpacitySlider = () => (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px] font-semibold">
        <span>Opacity</span>
        <span className="tabular-nums opacity-85">{Math.round(penOpacity * 100)}%</span>
      </div>
      <input
        type="range"
        min={20}
        max={100}
        step={5}
        value={Math.round(penOpacity * 100)}
        onChange={(e) => setPenOpacity(Number(e.target.value) / 100)}
        style={{ touchAction: 'none' }}
        className="w-full accent-indigo-500 cursor-pointer"
      />
    </div>
  );

  return (
    <div
      className={`relative flex-1 w-full h-full flex ${isSideDocked ? 'flex-row' : 'flex-col'} overflow-hidden ${
        visualTheme.bgClass
      }`}
    >
      {enableAnnotations && isSideDocked && dockCollapsed && (
        <div
          style={{ touchAction: 'none' }}
          className={`absolute top-3 z-40 select-none flex flex-col items-center gap-1 p-1.5 rounded-2xl border shadow-2xl backdrop-blur-md ${
            dockLeft ? 'left-3' : 'right-3'
          } ${
            effectiveDarkMode
              ? 'bg-zinc-950/90 border-zinc-800 text-zinc-100'
              : 'bg-white/95 border-slate-200 text-slate-800'
          }`}
        >
          <button
            type="button"
            onClick={toggleDockCollapsed}
            className="w-8 h-8 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center shadow-sm transition-colors cursor-pointer"
            title="Expand PDF Tools"
            aria-label="Expand PDF Tools"
          >
            {dockRight ? (
              <ChevronLeft className="w-4 h-4" />
            ) : (
              <ChevronRight className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={toggleDockCollapsed}
            className={`relative w-8 h-8 rounded-xl flex items-center justify-center border transition-colors cursor-pointer ${
              effectiveDarkMode
                ? 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:bg-zinc-800'
                : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
            }`}
            title="Active Tool (Click to open tools)"
            aria-label="Active Tool"
          >
            {activeTool === 'highlighter' ? (
              <Highlighter className="w-3.5 h-3.5" />
            ) : activeTool === 'pen' ? (
              <PenTool className="w-3.5 h-3.5" />
            ) : isShapeTool(activeTool) ? (
              <Square className="w-3.5 h-3.5" />
            ) : activeTool === 'text' ? (
              <Type className="w-3.5 h-3.5" />
            ) : activeTool === 'eraser' ? (
              <Eraser className="w-3.5 h-3.5" />
            ) : (
              <MousePointer2 className="w-3.5 h-3.5" />
            )}
            {(activeTool === 'highlighter' ||
              activeTool === 'pen' ||
              isShapeTool(activeTool) ||
              activeTool === 'text') && (
              <span
                className="absolute bottom-1 right-1 w-2 h-2 rounded-full border border-white/60"
                style={{
                  backgroundColor:
                    activeTool === 'highlighter' ? highlighterColor : activePenSwatchHex,
                }}
              />
            )}
          </button>

          <button
            type="button"
            onClick={toggleDockSide}
            className={`w-8 h-8 rounded-xl flex items-center justify-center border transition-colors cursor-pointer ${
              effectiveDarkMode
                ? 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800 hover:text-white'
                : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
            }`}
            title={dockRight ? 'Move tools to Left side' : 'Move tools to Right side'}
            aria-label={dockRight ? 'Move tools to Left side' : 'Move tools to Right side'}
          >
            {dockRight ? (
              <PanelLeft className="w-3.5 h-3.5" />
            ) : (
              <PanelRight className="w-3.5 h-3.5" />
            )}
          </button>

          {onExitReaderFullscreen && (
            <button
              type="button"
              onClick={onExitReaderFullscreen}
              className={`w-8 h-8 rounded-xl flex items-center justify-center border transition-colors cursor-pointer ${
                effectiveDarkMode
                  ? 'bg-zinc-900 border-zinc-700 text-zinc-100 hover:bg-zinc-800'
                  : 'bg-slate-900 border-slate-900 text-white hover:bg-slate-800'
              }`}
              title="Exit Full Screen"
              aria-label="Exit Full Screen"
            >
              <Minimize2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {enableAnnotations && !(isSideDocked && dockCollapsed) && (
        <div
          style={{ touchAction: 'pan-x pan-y' }}
          className={`relative shrink-0 select-none z-40 ${
            isSideDocked
              ? `${
                  dockLeft ? 'order-1 border-r' : 'order-2 border-l'
                } w-[156px] h-full px-2 py-2.5 flex flex-col justify-between gap-2 overflow-visible`
              : 'px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2'
          } ${
            effectiveDarkMode
              ? 'bg-zinc-950 border-zinc-800 text-zinc-100'
              : '!bg-white !border-slate-200 !text-slate-800'
          }`}
        >
          {/* Tools Section: (Exit Full Screen & Side Switch when docked) + Select, Highlight, Brush, Shapes, Note, Eraser, Customize */}
          <div
            className={
              isSideDocked ? 'flex flex-col gap-1.5 w-full' : 'flex flex-wrap items-center gap-1.5'
            }
          >
            {isSideDocked && (
              <div className="flex flex-col gap-1 w-full">
                {onExitReaderFullscreen && (
                  <button
                    type="button"
                    onClick={onExitReaderFullscreen}
                    className={`w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                      effectiveDarkMode
                        ? 'bg-zinc-900 border-zinc-700 text-zinc-100 hover:bg-zinc-800'
                        : 'bg-slate-900 border-slate-900 text-white hover:bg-slate-800'
                    }`}
                    title="Exit Full Screen"
                  >
                    <Minimize2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Exit Full Screen</span>
                  </button>
                )}
                <div className="flex items-center gap-1 w-full">
                  {dockLeft && (
                    <button
                      type="button"
                      onClick={toggleDockCollapsed}
                      className={`px-2 py-1 rounded-xl border transition-colors cursor-pointer ${
                        effectiveDarkMode
                          ? 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800 hover:text-white'
                          : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
                      }`}
                      title="Minimize Tools to Left Edge"
                      aria-label="Minimize Tools to Left Edge"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={toggleDockSide}
                    className={`flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-xl text-[11px] font-semibold border transition-colors cursor-pointer ${
                      effectiveDarkMode
                        ? 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800 hover:text-white'
                        : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
                    }`}
                    title={dockRight ? 'Move tools to Left side' : 'Move tools to Right side'}
                  >
                    {dockRight ? (
                      <PanelLeft className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <PanelRight className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{dockRight ? 'Move Left' : 'Move Right'}</span>
                  </button>
                  {dockRight && (
                    <button
                      type="button"
                      onClick={toggleDockCollapsed}
                      className={`px-2 py-1 rounded-xl border transition-colors cursor-pointer ${
                        effectiveDarkMode
                          ? 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800 hover:text-white'
                          : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
                      }`}
                      title="Minimize Tools to Right Edge"
                      aria-label="Minimize Tools to Right Edge"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div
              className={`${
                isSideDocked
                  ? 'flex flex-col gap-1 rounded-xl p-1 w-full'
                  : 'inline-flex items-center rounded-xl p-0.5'
              } ${
                effectiveDarkMode ? 'bg-zinc-900 border border-zinc-800' : 'bg-slate-100 border border-slate-200'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setActiveTool('scroll');
                  setOpenToolPopup(null);
                  setShowCustomizeMenu(false);
                }}
                className={`${isSideDocked ? 'w-full justify-start' : ''} inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  activeTool === 'scroll'
                    ? effectiveDarkMode
                      ? 'bg-zinc-800 text-white'
                      : 'bg-white text-slate-900 shadow-sm'
                    : effectiveDarkMode
                    ? 'text-zinc-400 hover:text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
                title="Select & Copy PDF Text / Scroll"
              >
                <MousePointer2 className="w-3.5 h-3.5 shrink-0" />
                <span>{enableTextSelection ? 'Select' : 'Scroll'}</span>
              </button>

              {/* Highlight + Color/Thickness Popup */}
              <div ref={highlighterMenuRef} className={`relative ${isSideDocked ? 'w-full' : ''}`}>
                <button
                  type="button"
                  onClick={() => selectAndTogglePopup('highlighter', 'highlighter')}
                  className={`${isSideDocked ? 'w-full justify-between' : ''} inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    activeTool === 'highlighter'
                      ? 'bg-amber-400 text-slate-950 shadow-sm'
                      : effectiveDarkMode
                      ? 'text-zinc-300 hover:text-white'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                  title="Highlight Text (Click again for colors & thickness)"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Highlighter className="w-3.5 h-3.5 shrink-0" />
                    <span>Highlight</span>
                  </span>
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-black/25 shrink-0"
                    style={{ backgroundColor: highlighterColor }}
                  />
                </button>

                {openToolPopup === 'highlighter' && (
                  <div style={{ touchAction: 'auto' }} className={toolPopupSurfaceClass}>
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider opacity-75">
                        Highlighter
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolPopup(null)}
                        className="p-1 rounded-lg hover:bg-black/10 cursor-pointer"
                        aria-label="Close Highlighter Options"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {renderColorPalette('highlighter')}
                    {renderThicknessSlider({
                      label: 'Thickness',
                      value: highlighterWidth,
                      min: MIN_HIGHLIGHTER_WIDTH,
                      max: MAX_HIGHLIGHTER_WIDTH,
                      step: 1,
                      previewColor: highlighterColor,
                      previewOpacity: 0.48,
                      previewHeightPx: Math.round(highlighterWidth * 0.42),
                      onChange: setHighlighterWidth,
                    })}
                  </div>
                )}
              </div>

              {/* Brush + Color/Thickness/Opacity Popup */}
              <div ref={penMenuRef} className={`relative ${isSideDocked ? 'w-full' : ''}`}>
                <button
                  type="button"
                  onClick={() => selectAndTogglePopup('pen', 'pen')}
                  className={`${isSideDocked ? 'w-full justify-between' : ''} inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    activeTool === 'pen'
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : effectiveDarkMode
                      ? 'text-zinc-300 hover:text-white'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                  title="Draw / Write with Brush (Click again for colors & thickness)"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <PenTool className="w-3.5 h-3.5 shrink-0" />
                    <span>Brush</span>
                  </span>
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-white/40 shrink-0"
                    style={{ backgroundColor: activePenSwatchHex }}
                  />
                </button>

                {openToolPopup === 'pen' && (
                  <div style={{ touchAction: 'auto' }} className={toolPopupSurfaceClass}>
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider opacity-75">
                        Brush Settings
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolPopup(null)}
                        className="p-1 rounded-lg hover:bg-black/10 cursor-pointer"
                        aria-label="Close Brush Options"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {renderColorPalette('pen')}
                    {renderThicknessSlider({
                      label: 'Thickness',
                      value: penWidth,
                      min: MIN_PEN_WIDTH,
                      max: MAX_PEN_WIDTH,
                      step: 0.5,
                      previewColor: activePenSwatchHex,
                      previewOpacity: penOpacity,
                      previewHeightPx: Math.round(penWidth * 1.1),
                      onChange: setPenWidth,
                    })}
                    {renderOpacitySlider()}
                  </div>
                )}
              </div>

              {/* Shapes Menu + Color/Thickness/Opacity Popup */}
              <div ref={shapesMenuRef} className={`relative ${isSideDocked ? 'w-full' : ''}`}>
                <button
                  type="button"
                  onClick={() => selectAndTogglePopup(activeShape, 'shapes')}
                  className={`${isSideDocked ? 'w-full justify-between' : ''} inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    isShapeTool(activeTool)
                      ? 'bg-cyan-600 text-white shadow-sm'
                      : effectiveDarkMode
                      ? 'text-zinc-300 hover:text-white'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                  title="Draw Shapes (Box, Arrow, Line, Circle)"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {activeShape === 'arrow' ? (
                      <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                    ) : activeShape === 'line' ? (
                      <Minus className="w-3.5 h-3.5 shrink-0" />
                    ) : activeShape === 'circle' ? (
                      <Circle className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <Square className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>Shapes</span>
                  </span>
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-white/40 shrink-0"
                    style={{ backgroundColor: activePenSwatchHex }}
                  />
                </button>

                {openToolPopup === 'shapes' && (
                  <div style={{ touchAction: 'auto' }} className={toolPopupSurfaceClass}>
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider opacity-75">
                        Shapes & Style
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolPopup(null)}
                        className="p-1 rounded-lg hover:bg-black/10 cursor-pointer"
                        aria-label="Close Shapes Options"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {SHAPE_OPTIONS.map((opt) => {
                        const active = activeTool === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setActiveShape(opt.id);
                              setActiveTool(opt.id);
                            }}
                            className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer ${
                              active
                                ? 'bg-cyan-600 text-white'
                                : effectiveDarkMode
                                ? 'bg-zinc-900 hover:bg-zinc-800'
                                : 'bg-slate-100 hover:bg-slate-200'
                            }`}
                          >
                            {opt.id === 'rect' && <Square className="w-3 h-3 shrink-0" />}
                            {opt.id === 'arrow' && <ArrowUpRight className="w-3 h-3 shrink-0" />}
                            {opt.id === 'line' && <Minus className="w-3 h-3 shrink-0" />}
                            {opt.id === 'circle' && <Circle className="w-3 h-3 shrink-0" />}
                            <span className="truncate">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                    {renderColorPalette('pen')}
                    {renderThicknessSlider({
                      label: 'Thickness',
                      value: penWidth,
                      min: MIN_PEN_WIDTH,
                      max: MAX_PEN_WIDTH,
                      step: 0.5,
                      previewColor: activePenSwatchHex,
                      previewOpacity: penOpacity,
                      previewHeightPx: Math.round(penWidth * 1.1),
                      onChange: setPenWidth,
                    })}
                    {renderOpacitySlider()}
                  </div>
                )}
              </div>

              {/* Text Note + Color/Size Popup */}
              <div ref={textMenuRef} className={`relative ${isSideDocked ? 'w-full' : ''}`}>
                <button
                  type="button"
                  onClick={() => selectAndTogglePopup('text', 'text')}
                  className={`${isSideDocked ? 'w-full justify-between' : ''} inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    activeTool === 'text'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : effectiveDarkMode
                      ? 'text-zinc-300 hover:text-white'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                  title="Add / Edit Text Note on Page"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Type className="w-3.5 h-3.5 shrink-0" />
                    <span>Note</span>
                  </span>
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-white/40 shrink-0"
                    style={{ backgroundColor: activePenSwatchHex }}
                  />
                </button>

                {openToolPopup === 'text' && (
                  <div style={{ touchAction: 'auto' }} className={toolPopupSurfaceClass}>
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider opacity-75">
                        Text Note
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolPopup(null)}
                        className="p-1 rounded-lg hover:bg-black/10 cursor-pointer"
                        aria-label="Close Note Options"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {renderColorPalette('pen')}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-semibold">
                        <span>Text Size</span>
                        <span className="tabular-nums opacity-85">{textFontSize}px</span>
                      </div>
                      <input
                        type="range"
                        min={MIN_TEXT_SIZE}
                        max={MAX_TEXT_SIZE}
                        step={1}
                        value={textFontSize}
                        onChange={(e) => setTextFontSize(Number(e.target.value))}
                        style={{ touchAction: 'none' }}
                        className="w-full accent-indigo-500 cursor-pointer"
                      />
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  setActiveTool('eraser');
                  setOpenToolPopup(null);
                  setShowCustomizeMenu(false);
                }}
                className={`${isSideDocked ? 'w-full justify-start' : ''} inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  activeTool === 'eraser'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : effectiveDarkMode
                    ? 'text-zinc-300 hover:text-white'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
                title="Eraser (Click or drag over annotations)"
              >
                <Eraser className="w-3.5 h-3.5 shrink-0" />
                <span>Eraser</span>
              </button>
            </div>

            {/* Customize Reading Theme, Brightness, Contrast, Rotation & Export Popover */}
            <div ref={customizeMenuRef} className={`relative ${isSideDocked ? 'w-full' : ''}`}>
              <button
                type="button"
                onClick={() => {
                  setShowCustomizeMenu((v) => !v);
                  setOpenToolPopup(null);
                }}
                className={`${isSideDocked ? 'w-full justify-start' : ''} inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer transition-colors ${
                  showCustomizeMenu ||
                  customPrefs.theme !== 'default' ||
                  customPrefs.brightness !== 100 ||
                  customPrefs.contrast !== 100 ||
                  customPrefs.rotation !== 0
                    ? 'bg-indigo-600 border-indigo-500 text-white'
                    : effectiveDarkMode
                    ? 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:bg-zinc-800'
                    : '!bg-white !border-slate-200 !text-slate-700 hover:!bg-slate-100'
                }`}
                title="Customize PDF Paper Theme, Brightness, Rotation & Export"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                <span>Customize</span>
              </button>

              {showCustomizeMenu && (
                <div
                  style={{ touchAction: 'auto' }}
                  className={`absolute ${
                    isSideDocked
                      ? dockLeft
                        ? 'left-full ml-2.5 top-1/2 -translate-y-1/2'
                        : 'right-full mr-2.5 top-1/2 -translate-y-1/2'
                      : 'right-0 lg:left-0 lg:right-auto top-full mt-2'
                  } w-80 max-w-[calc(100vw-1.5rem)] max-h-[calc(100vh-2rem)] overflow-y-auto rounded-2xl border p-3.5 shadow-2xl z-50 space-y-3 ${
                    effectiveDarkMode
                      ? 'bg-zinc-950 border-zinc-800 text-zinc-100'
                      : '!bg-white !border-slate-200 !text-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider opacity-75">
                      PDF Customize (Offline Saved)
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowCustomizeMenu(false)}
                      className="p-1 rounded-lg hover:bg-black/10 cursor-pointer"
                      aria-label="Close Customize Menu"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Paper / Reading Theme */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold opacity-80">Paper / Reading Tint</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {READING_THEME_OPTIONS.map((t) => {
                        const selected = customPrefs.theme === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => {
                              updateCustomPrefs((p) => ({ ...p, theme: t.id }));
                              if (typeof t.forceDark === 'boolean') {
                                onRequestDarkModeRef.current?.(t.forceDark);
                              }
                            }}
                            className={`flex items-center gap-2 px-2 py-1.5 rounded-xl border text-[11px] font-semibold cursor-pointer ${
                              selected
                                ? 'border-indigo-500 bg-indigo-600/15 text-indigo-400'
                                : effectiveDarkMode
                                ? 'border-zinc-800 hover:bg-zinc-900'
                                : '!border-slate-200 !text-slate-800 hover:!bg-slate-100'
                            }`}
                          >
                            <span
                              className={`w-3.5 h-3.5 rounded-full border border-slate-400/50 shrink-0 ${t.swatchClass}`}
                            />
                            <span className="truncate">{t.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Brightness */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-semibold">
                      <span>Brightness</span>
                      <span className="tabular-nums">{customPrefs.brightness}%</span>
                    </div>
                    <input
                      type="range"
                      min={70}
                      max={130}
                      step={5}
                      value={customPrefs.brightness}
                      onChange={(e) =>
                        updateCustomPrefs((p) => ({ ...p, brightness: Number(e.target.value) }))
                      }
                      style={{ touchAction: 'none' }}
                      className="w-full accent-indigo-500 cursor-pointer"
                    />
                  </div>

                  {/* Contrast */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-semibold">
                      <span>Contrast</span>
                      <span className="tabular-nums">{customPrefs.contrast}%</span>
                    </div>
                    <input
                      type="range"
                      min={80}
                      max={140}
                      step={5}
                      value={customPrefs.contrast}
                      onChange={(e) =>
                        updateCustomPrefs((p) => ({ ...p, contrast: Number(e.target.value) }))
                      }
                      style={{ touchAction: 'none' }}
                      className="w-full accent-indigo-500 cursor-pointer"
                    />
                  </div>

                  {/* Rotate + Clear Page + Reset */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-current/10">
                    <button
                      type="button"
                      onClick={() =>
                        updateCustomPrefs((p) => ({
                          ...p,
                          rotation: (((p.rotation || 0) + 90) % 360) as 0 | 90 | 180 | 270,
                        }))
                      }
                      className={`flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border cursor-pointer ${
                        effectiveDarkMode
                          ? 'bg-zinc-900 border-zinc-800 hover:bg-zinc-800'
                          : '!bg-slate-100 !border-slate-200 !text-slate-800 hover:!bg-slate-200'
                      }`}
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      <span>Rotate ({customPrefs.rotation}deg)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        updateCustomPrefs(() => ({ ...DEFAULT_CUSTOM_PREFS }))
                      }
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border cursor-pointer ${
                        effectiveDarkMode
                          ? 'bg-zinc-900 border-zinc-800 hover:bg-zinc-800'
                          : '!bg-slate-100 !border-slate-200 !text-slate-800 hover:!bg-slate-200'
                      }`}
                    >
                      Reset View
                    </button>
                  </div>

                  {/* Clear Current Page & Export Annotated PDF */}
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      disabled={currentPageStrokeCount === 0}
                      onClick={() => {
                        const next = strokesRef.current.filter((s) => s.pageNumber !== currentPage);
                        strokesRef.current = next;
                        hasUserEditedStrokesRef.current = true;
                        strokeRevisionRef.current += 1;
                        setStrokes(next);
                        redoStackRef.current = [];
                        setRedoStack([]);
                        paintPageAnnotations(currentPage);
                        scheduleAutoSave(next);
                      }}
                      className={`w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border disabled:opacity-40 cursor-pointer ${
                        effectiveDarkMode
                          ? 'bg-zinc-900 border-zinc-800 text-rose-400 hover:bg-zinc-800'
                          : '!bg-rose-50 !border-rose-200 !text-rose-700 hover:!bg-rose-100'
                      }`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Clear Page {currentPage} Annotations ({currentPageStrokeCount})</span>
                    </button>

                    <button
                      type="button"
                      disabled={isExportingPdf || pages.length === 0}
                      onClick={() => void exportAnnotatedPdf()}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 cursor-pointer"
                    >
                      {isExportingPdf ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>{isExportingPdf ? 'Exporting PDF...' : 'Export Annotated PDF'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Utilities Section: Page Jump, Zoom, Undo, Redo, Clear All, Save Offline */}
          <div
            className={
              isSideDocked ? 'flex flex-col gap-1.5 w-full' : 'flex flex-wrap items-center gap-1.5'
            }
          >

            {/* Page Navigator */}
            {pages.length > 0 && (
              <div
                className={`${
                  isSideDocked ? 'w-full justify-between' : ''
                } inline-flex items-center rounded-xl p-0.5 border ${
                  effectiveDarkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-100 border-slate-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => jumpToPage(currentPage - 1)}
                  disabled={currentPage <= 1}
                  className="p-1 rounded-lg disabled:opacity-40 cursor-pointer hover:bg-black/10"
                  title="Previous Page"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const parsed = Number(pageInput);
                    if (Number.isFinite(parsed)) jumpToPage(parsed);
                  }}
                  className="inline-flex items-center px-1 text-[11px] font-semibold tabular-nums"
                >
                  <input
                    type="text"
                    inputMode="numeric"
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ''))}
                    onBlur={() => {
                      const parsed = Number(pageInput);
                      if (Number.isFinite(parsed) && parsed >= 1) jumpToPage(parsed);
                      else setPageInput(String(currentPage));
                    }}
                    className="w-7 text-center bg-transparent focus:outline-none font-bold select-text"
                    aria-label="Current PDF page"
                  />
                  <span className="opacity-60">/ {pages.length}</span>
                </form>
                <button
                  type="button"
                  onClick={() => jumpToPage(currentPage + 1)}
                  disabled={currentPage >= pages.length}
                  className="p-1 rounded-lg disabled:opacity-40 cursor-pointer hover:bg-black/10"
                  title="Next Page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div
              className={`${
                isSideDocked ? 'w-full justify-between' : ''
              } inline-flex items-center rounded-xl p-0.5 border ${
                effectiveDarkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-100 border-slate-200'
              }`}
            >
              <button
                type="button"
                onClick={() => setZoomPercent((z) => Math.max(50, z - 25))}
                disabled={zoomPercent <= 50}
                className="p-1.5 rounded-lg disabled:opacity-40 cursor-pointer hover:bg-black/10"
                title="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoomPercent(100)}
                className="px-2 text-[11px] font-bold tabular-nums cursor-pointer"
                title="Reset Zoom to 100%"
              >
                {zoomPercent}%
              </button>
              <button
                type="button"
                onClick={() => setZoomPercent((z) => Math.min(250, z + 25))}
                disabled={zoomPercent >= 250}
                className="p-1.5 rounded-lg disabled:opacity-40 cursor-pointer hover:bg-black/10"
                title="Zoom In"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className={isSideDocked ? 'grid grid-cols-2 gap-1.5 w-full' : 'contents'}>
              <button
                type="button"
                onClick={handleUndo}
                disabled={strokes.length === 0}
                className={`${isSideDocked ? 'justify-center' : ''} inline-flex items-center gap-1 px-2 py-1.5 rounded-xl text-xs font-semibold border disabled:opacity-40 cursor-pointer ${
                  effectiveDarkMode
                    ? 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:bg-zinc-800'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
                title="Undo Last Annotation (Ctrl+Z)"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={handleRedo}
                disabled={redoStack.length === 0}
                className={`${isSideDocked ? 'justify-center' : ''} inline-flex items-center gap-1 px-2 py-1.5 rounded-xl text-xs font-semibold border disabled:opacity-40 cursor-pointer ${
                  effectiveDarkMode
                    ? 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:bg-zinc-800'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
                title="Redo Annotation (Ctrl+Y)"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {confirmClearAll ? (
              <div className={`${isSideDocked ? 'grid grid-cols-2 w-full' : 'inline-flex'} items-center gap-1`}>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClearAll(false);
                    hasUserEditedStrokesRef.current = true;
                    strokeRevisionRef.current += 1;
                    strokesRef.current = [];
                    setStrokes([]);
                    redoStackRef.current = [];
                    setRedoStack([]);
                    void persistWorkspaceNow(docId, [], customPrefsRef.current);
                  }}
                  className="px-2 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className={`px-2 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                    effectiveDarkMode ? 'bg-zinc-800 text-zinc-200' : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (strokes.length > 0) setConfirmClearAll(true);
                }}
                disabled={strokes.length === 0}
                className={`${isSideDocked ? 'w-full justify-center gap-1.5' : 'gap-1'} inline-flex items-center px-2 py-1.5 rounded-xl text-xs font-semibold border disabled:opacity-40 cursor-pointer ${
                  effectiveDarkMode
                    ? 'bg-zinc-900 border-zinc-800 text-rose-400 hover:bg-zinc-800'
                    : 'bg-white border-slate-200 text-rose-600 hover:bg-rose-50'
                }`}
                title="Clear All Annotations on This File"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {isSideDocked && <span>Clear All</span>}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                strokeRevisionRef.current += 1;
                void persistWorkspaceNow(docId, strokesRef.current, customPrefsRef.current);
              }}
              disabled={!docId || saveState === 'saving'}
              className={`${isSideDocked ? 'w-full justify-center' : ''} inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                saveState === 'saved'
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : saveState === 'error'
                  ? 'bg-amber-600 hover:bg-amber-700 text-white'
                  : 'bg-indigo-600 hover:bg-indigo-700 text-white'
              }`}
              title="Save Annotations & Customizations Offline on This Device"
            >
              {saveState === 'saving' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : saveState === 'saved' ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>
                {saveState === 'saving'
                  ? 'Saving...'
                  : saveState === 'saved'
                  ? 'Saved Offline'
                  : saveState === 'error'
                  ? 'Retry Save'
                  : 'Save Offline'}
              </span>
            </button>
          </div>
        </div>
      )}

      <div
        ref={containerRef}
        className={`relative z-0 flex-1 min-w-0 w-full h-full overflow-y-auto overflow-x-auto px-2 sm:px-6 py-4 flex flex-col items-start gap-4 [-webkit-overflow-scrolling:touch] [overscroll-behavior:contain] ${
          dockLeft ? 'order-2' : dockRight ? 'order-1' : ''
        } ${visualTheme.bgClass} ${enableTextSelection ? 'select-text' : 'select-none'}`}
      >
        {isLoading && (
          <div
            className={`flex flex-col items-center justify-center py-20 space-y-3 mx-auto ${
              effectiveDarkMode ? 'text-zinc-300' : 'text-slate-600'
            }`}
          >
            <Loader2
              className={`w-6 h-6 animate-spin ${effectiveDarkMode ? 'text-white' : 'text-indigo-600'}`}
            />
            <span className="text-xs font-medium">
              {effectiveDarkMode ? 'Rendering dark pages on device...' : 'Rendering PDF pages on device...'}
            </span>
          </div>
        )}
        {pages.map((p) => {
          const baseWidth = Math.max(280, Math.min(820, (containerWidth || 780) - 24));
          const targetPx = Math.max(240, Math.round(baseWidth * (zoomPercent / 100)));
          const isEditingThisPage = textEditor?.pageNumber === p.pageNumber;
          return (
            <div
              key={p.pageNumber}
              ref={(el) => {
                if (el) pageWrapperRefs.current.set(p.pageNumber, el);
                else pageWrapperRefs.current.delete(p.pageNumber);
              }}
              className={`relative shrink-0 mx-auto rounded overflow-hidden ${
                effectiveDarkMode ? 'bg-black' : 'bg-white shadow-md'
              }`}
              style={{
                width: `${targetPx}px`,
                aspectRatio: `${p.width} / ${p.height}`,
              }}
            >
              <canvas
                data-page-number={p.pageNumber}
                ref={(el) => {
                  if (el) canvasRefs.current.set(p.pageNumber, el);
                  else canvasRefs.current.delete(p.pageNumber);
                }}
                style={visualTheme.filter ? { filter: visualTheme.filter } : undefined}
                className="block w-full h-full !bg-white"
              />
              {enableTextSelection && (
                <div
                  ref={(el) => {
                    if (el) textLayerRefs.current.set(p.pageNumber, el);
                    else textLayerRefs.current.delete(p.pageNumber);
                  }}
                  onMouseDown={(e) => e.currentTarget.classList.add('selecting')}
                  onMouseUp={(e) => e.currentTarget.classList.remove('selecting')}
                  className={`nbPdfTextLayer z-10 ${
                    effectiveDarkMode ? 'nbPdfTextLayerDark' : ''
                  } ${
                    activeTool === 'scroll' ? 'pointer-events-auto' : 'pointer-events-none'
                  }`}
                />
              )}
              {enableAnnotations && (
                <canvas
                  ref={(el) => {
                    if (el) annCanvasRefs.current.set(p.pageNumber, el);
                    else annCanvasRefs.current.delete(p.pageNumber);
                  }}
                  onPointerDown={(e) => handleAnnotationPointerDown(p.pageNumber, e)}
                  onPointerMove={(e) => handleAnnotationPointerMove(p.pageNumber, e)}
                  onPointerUp={(e) => finishActiveStroke(p.pageNumber, e)}
                  onPointerCancel={(e) => cancelActiveStroke(p.pageNumber, e)}
                  style={{
                    touchAction: activeTool === 'scroll' ? 'auto' : 'none',
                  }}
                  className={`absolute inset-0 w-full h-full z-20 ${
                    activeTool === 'scroll'
                      ? 'pointer-events-none'
                      : activeTool === 'eraser'
                      ? 'cursor-cell'
                      : activeTool === 'text'
                      ? 'cursor-text'
                      : 'cursor-crosshair'
                  }`}
                />
              )}
              {enableAnnotations && isEditingThisPage && textEditor && (
                <div
                  style={{
                    left: `${Math.max(2, Math.min(68, textEditor.xNorm * 100))}%`,
                    top: `${Math.max(2, Math.min(82, textEditor.yNorm * 100))}%`,
                  }}
                  className={`absolute z-30 w-64 rounded-xl border p-2 shadow-2xl space-y-1.5 ${
                    effectiveDarkMode
                      ? 'bg-zinc-900 border-zinc-700 text-zinc-100'
                      : 'bg-white border-slate-300 text-slate-900'
                  }`}
                >
                  <textarea
                    autoFocus
                    rows={2}
                    maxLength={600}
                    value={textEditor.value}
                    onChange={(e) =>
                      setTextEditor((prev) => (prev ? { ...prev, value: e.target.value } : null))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        commitTextNote();
                      } else if (e.key === 'Escape') {
                        setTextEditor(null);
                      }
                    }}
                    placeholder="Type note or formula..."
                    className={`w-full rounded-lg border px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500 select-text ${
                      effectiveDarkMode
                        ? 'bg-zinc-950 border-zinc-700 text-white'
                        : 'bg-slate-50 border-slate-200 text-slate-900'
                    }`}
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setTextEditor(null)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                        effectiveDarkMode ? 'bg-zinc-800 text-zinc-300' : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={commitTextNote}
                      className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      Save Note
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
