'use client';

import type {
  PdfAnnotationToolType,
  PdfInkStroke,
  PdfReadingTheme,
  PdfViewerCustomPrefs,
} from './offlineCache';

export type ViewerTool = 'scroll' | PdfAnnotationToolType | 'eraser';
export type ShapeKind = 'rect' | 'arrow' | 'line' | 'circle';
export type ToolPopupKind = 'highlighter' | 'pen' | 'shapes' | 'text';

export interface PendingTextEditor {
  pageNumber: number;
  xNorm: number;
  yNorm: number;
  editingStrokeId?: string;
  value: string;
}

export const DEFAULT_CUSTOM_PREFS: Required<PdfViewerCustomPrefs> = {
  theme: 'default',
  brightness: 100,
  contrast: 100,
  rotation: 0,
};

export const HIGHLIGHTER_COLORS: Array<{ id: string; label: string; hex: string }> = [
  { id: '#facc15', label: 'Yellow Highlight', hex: '#facc15' },
  { id: '#4ade80', label: 'Green Highlight', hex: '#4ade80' },
  { id: '#38bdf8', label: 'Blue Highlight', hex: '#38bdf8' },
  { id: '#f472b6', label: 'Pink Highlight', hex: '#f472b6' },
  { id: '#fb923c', label: 'Orange Highlight', hex: '#fb923c' },
];

export const PEN_COLORS: Array<{ id: string; label: string; lightHex: string; darkHex: string }> = [
  { id: 'auto-ink', label: 'Auto Ink (Black/White)', lightHex: '#0f172a', darkHex: '#f8fafc' },
  { id: '#ef4444', label: 'Red', lightHex: '#ef4444', darkHex: '#f87171' },
  { id: '#2563eb', label: 'Blue', lightHex: '#2563eb', darkHex: '#60a5fa' },
  { id: '#16a34a', label: 'Green', lightHex: '#16a34a', darkHex: '#4ade80' },
  { id: '#9333ea', label: 'Purple', lightHex: '#9333ea', darkHex: '#c084fc' },
  { id: '#ea580c', label: 'Orange', lightHex: '#ea580c', darkHex: '#fb923c' },
  { id: '#eab308', label: 'Yellow', lightHex: '#ca8a04', darkHex: '#facc15' },
  { id: '#0891b2', label: 'Cyan', lightHex: '#0891b2', darkHex: '#22d3ee' },
];

export const SHAPE_OPTIONS: Array<{ id: ShapeKind; label: string }> = [
  { id: 'rect', label: 'Rectangle Box' },
  { id: 'arrow', label: 'Arrow Pointer' },
  { id: 'line', label: 'Straight Line' },
  { id: 'circle', label: 'Circle / Oval' },
];

export const READING_THEME_OPTIONS: Array<{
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

export const MIN_HIGHLIGHTER_WIDTH = 10;
export const MAX_HIGHLIGHTER_WIDTH = 52;
export const DEFAULT_HIGHLIGHTER_WIDTH = 25;

export const MIN_PEN_WIDTH = 1.5;
export const MAX_PEN_WIDTH = 16;
export const DEFAULT_PEN_WIDTH = 4.5;

export const MIN_TEXT_SIZE = 14;
export const MAX_TEXT_SIZE = 38;
export const DEFAULT_TEXT_SIZE = 24;

export function isShapeTool(tool: ViewerTool): tool is ShapeKind {
  return tool === 'rect' || tool === 'arrow' || tool === 'line' || tool === 'circle';
}

export function resolveStrokeColor(stroke: PdfInkStroke, darkMode: boolean): string {
  if (stroke.color === 'auto-ink') {
    return darkMode ? '#f8fafc' : '#0f172a';
  }
  if (stroke.tool !== 'highlighter') {
    const matched = PEN_COLORS.find((c) => c.id === stroke.color);
    if (matched) return darkMode ? matched.darkHex : matched.lightHex;
  }
  return stroke.color;
}

export function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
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

export function rotateNormPoint(
  pt: { x: number; y: number },
  rotDeg: number
): { x: number; y: number } {
  const rot = ((rotDeg % 360) + 360) % 360;
  if (rot === 90) return { x: 1 - pt.y, y: pt.x };
  if (rot === 180) return { x: 1 - pt.x, y: 1 - pt.y };
  if (rot === 270) return { x: pt.y, y: 1 - pt.x };
  return pt;
}

export function unrotateNormPoint(
  pt: { x: number; y: number },
  rotDeg: number
): { x: number; y: number } {
  const rot = ((rotDeg % 360) + 360) % 360;
  if (rot === 90) return { x: pt.y, y: 1 - pt.x };
  if (rot === 180) return { x: 1 - pt.x, y: 1 - pt.y };
  if (rot === 270) return { x: 1 - pt.y, y: pt.x };
  return pt;
}

export function transformStrokeForRotation(
  stroke: PdfInkStroke,
  rotDeg: number,
  canvasWidth: number,
  canvasHeight: number
): PdfInkStroke {
  const rot = ((rotDeg % 360) + 360) % 360;
  if (rot === 0) return stroke;
  const isQuarterTurn = rot === 90 || rot === 270;
  const widthScale = isQuarterTurn ? canvasHeight / Math.max(1, canvasWidth) : 1;
  return {
    ...stroke,
    widthNorm: stroke.widthNorm * widthScale,
    points: stroke.points.map((pt) => rotateNormPoint(pt, rot)),
  };
}

export function drawSmoothStroke(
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

export function strokeHitTest(
  stroke: PdfInkStroke,
  xNorm: number,
  yNorm: number,
  rotation = 0
): boolean {
  const pts = stroke.points;
  if (pts.length === 0) return false;

  if (stroke.tool === 'text') {
    const rotDeg = ((rotation % 360) + 360) % 360;
    const screenAnchor = rotDeg !== 0 ? rotateNormPoint(pts[0], rotDeg) : pts[0];
    const screenPt = rotDeg !== 0 ? rotateNormPoint({ x: xNorm, y: yNorm }, rotDeg) : { x: xNorm, y: yNorm };
    const rawLines = (stroke.text || 'Note').split('\n');
    let estLines = 0;
    let maxLineChars = 4;
    for (const line of rawLines) {
      maxLineChars = Math.max(maxLineChars, line.length);
      estLines += Math.max(1, Math.ceil(line.length / 26));
    }
    const w = Math.min(0.48, Math.max(0.14, maxLineChars * 0.015 + 0.03));
    const h = Math.max(0.055, estLines * stroke.widthNorm * 1.55 + 0.028);
    const clampedX = Math.max(0.004, Math.min(1 - w - 0.004, screenAnchor.x));
    const clampedY = Math.max(0.004, Math.min(1 - h - 0.004, screenAnchor.y));
    return (
      screenPt.x >= Math.min(screenAnchor.x, clampedX) - 0.015 &&
      screenPt.x <= Math.max(screenAnchor.x, clampedX) + w + 0.01 &&
      screenPt.y >= Math.min(screenAnchor.y, clampedY) - 0.015 &&
      screenPt.y <= Math.max(screenAnchor.y, clampedY) + h + 0.01
    );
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

export function buildEffectiveFilter(
  prefs: Required<PdfViewerCustomPrefs>,
  activeDarkMode: boolean,
  defaultDarkFilter: string,
  nativeDarkStyled = false
): { filter: string; isDarkSurface: boolean; bgClass: string } {
  const b = prefs.brightness;
  const c = prefs.contrast;
  const adj = b !== 100 || c !== 100 ? `brightness(${b}%) contrast(${c}%)` : '';

  if (prefs.theme === 'white') {
    if (activeDarkMode && nativeDarkStyled) {
      return { filter: adj, isDarkSurface: true, bgClass: 'bg-black' };
    }
    return activeDarkMode
      ? {
          filter: `invert(1) hue-rotate(180deg) ${adj}`.trim(),
          isDarkSurface: true,
          bgClass: 'bg-black',
        }
      : { filter: adj, isDarkSurface: false, bgClass: 'bg-slate-200/85' };
  }
  if (prefs.theme === 'sepia') {
    if (activeDarkMode && nativeDarkStyled) {
      return {
        filter: `sepia(0.28) brightness(${Math.round(b * 0.94)}%) contrast(${c}%)`,
        isDarkSurface: true,
        bgClass: 'bg-[#120f0b]',
      };
    }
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
    if (activeDarkMode && nativeDarkStyled) {
      return {
        filter: `sepia(0.2) brightness(${Math.round(b * 0.92)}%) contrast(${Math.round(c * 0.96)}%)`,
        isDarkSurface: true,
        bgClass: 'bg-[#161310]',
      };
    }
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
    if (activeDarkMode && nativeDarkStyled) {
      return {
        filter: `sepia(0.18) hue-rotate(90deg) saturate(0.85) brightness(${Math.round(b * 0.91)}%) contrast(${Math.round(c * 0.95)}%)`,
        isDarkSurface: true,
        bgClass: 'bg-[#0b1510]',
      };
    }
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
    if (activeDarkMode && nativeDarkStyled) {
      return {
        filter: `sepia(0.14) brightness(${Math.round(b * 0.88)}%) contrast(${Math.round(c * 0.92)}%)`,
        isDarkSurface: true,
        bgClass: 'bg-[#171513]',
      };
    }
    return activeDarkMode
      ? {
          filter: `invert(0.84) hue-rotate(180deg) sepia(0.22) brightness(${Math.round(b * 0.85)}%) contrast(${Math.round(c * 0.9)}%)`,
          isDarkSurface: true,
          bgClass: 'bg-[#171513]',
        }
      : {
          filter: `sepia(0.12) brightness(${Math.round(b * 0.92)}%) contrast(${c * 0.92}%)`,
          isDarkSurface: false,
          bgClass: 'bg-[#dedad3]',
        };
  }
  if (prefs.theme === 'amber') {
    if (activeDarkMode && nativeDarkStyled) {
      return {
        filter: `sepia(0.5) saturate(1.15) brightness(${Math.round(b * 0.88)}%) contrast(${Math.round(c * 0.95)}%)`,
        isDarkSurface: true,
        bgClass: 'bg-[#160f08]',
      };
    }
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
    if (activeDarkMode && nativeDarkStyled) {
      return {
        filter: `brightness(${Math.round(b * 0.9)}%) contrast(${Math.round(c * 0.96)}%)`,
        isDarkSurface: true,
        bgClass: 'bg-[#091122]',
      };
    }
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
    if (activeDarkMode && nativeDarkStyled) {
      return { filter: adj, isDarkSurface: true, bgClass: 'bg-zinc-900' };
    }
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
    if (activeDarkMode && nativeDarkStyled) {
      return { filter: adj, isDarkSurface: true, bgClass: 'bg-black' };
    }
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

export function getNormalizedCanvasPoint(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number
): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  return {
    x: Math.max(0, Math.min(1, (clientX - rect.left) / w)),
    y: Math.max(0, Math.min(1, (clientY - rect.top) / h)),
  };
}
