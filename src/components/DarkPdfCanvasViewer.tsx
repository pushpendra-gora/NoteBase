'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Eraser,
  Hand,
  Highlighter,
  Loader2,
  PenTool,
  Save,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  loadLocalPdfAnnotations,
  PdfInkStroke,
  saveLocalPdfAnnotations,
} from '@/lib/offlineCache';

interface DarkPdfCanvasViewerProps {
  docId?: string;
  blobUrl: string;
  pdfBlob?: Blob | null;
  darkFilter?: string;
  darkMode?: boolean;
  enableAnnotations?: boolean;
  onReady?: () => void;
  onFallback?: () => void;
}

interface PageMeta {
  pageNumber: number;
  width: number;
  height: number;
}

type AnnotationTool = 'scroll' | 'highlighter' | 'pen' | 'eraser';
type StrokeSize = 's' | 'm' | 'l';

const HIGHLIGHTER_COLORS: Array<{ id: string; label: string; hex: string }> = [
  { id: '#facc15', label: 'Yellow Highlight', hex: '#facc15' },
  { id: '#4ade80', label: 'Green Highlight', hex: '#4ade80' },
  { id: '#38bdf8', label: 'Blue Highlight', hex: '#38bdf8' },
  { id: '#f472b6', label: 'Pink Highlight', hex: '#f472b6' },
  { id: '#fb923c', label: 'Orange Highlight', hex: '#fb923c' },
];

const PEN_COLORS: Array<{ id: string; label: string; lightHex: string; darkHex: string }> = [
  { id: 'auto-ink', label: 'Auto Ink (Black/White)', lightHex: '#0f172a', darkHex: '#f8fafc' },
  { id: '#ef4444', label: 'Red Brush', lightHex: '#ef4444', darkHex: '#f87171' },
  { id: '#2563eb', label: 'Blue Brush', lightHex: '#2563eb', darkHex: '#60a5fa' },
  { id: '#16a34a', label: 'Green Brush', lightHex: '#16a34a', darkHex: '#4ade80' },
  { id: '#9333ea', label: 'Purple Brush', lightHex: '#9333ea', darkHex: '#c084fc' },
  { id: '#ea580c', label: 'Orange Brush', lightHex: '#ea580c', darkHex: '#fb923c' },
  { id: '#eab308', label: 'Yellow Brush', lightHex: '#ca8a04', darkHex: '#facc15' },
];

const HIGHLIGHTER_WIDTHS: Record<StrokeSize, number> = {
  s: 0.015,
  m: 0.025,
  l: 0.038,
};

const PEN_WIDTHS: Record<StrokeSize, number> = {
  s: 0.0024,
  m: 0.0046,
  l: 0.0082,
};

function resolveStrokeColor(stroke: PdfInkStroke, darkMode: boolean): string {
  if (stroke.color === 'auto-ink') {
    return darkMode ? '#f8fafc' : '#0f172a';
  }
  if (stroke.tool === 'pen') {
    const matched = PEN_COLORS.find((c) => c.id === stroke.color);
    if (matched) return darkMode ? matched.darkHex : matched.lightHex;
  }
  return stroke.color;
}

function drawSmoothStroke(
  ctx: CanvasRenderingContext2D,
  stroke: PdfInkStroke,
  canvasWidth: number,
  canvasHeight: number,
  darkMode: boolean
) {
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
    ctx.quadraticCurveTo(
      pts[i].x * canvasWidth,
      pts[i].y * canvasHeight,
      midX,
      midY
    );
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
  const radius = Math.max(0.016, stroke.widthNorm * 0.72);
  const radiusSq = radius * radius;
  const pts = stroke.points;
  if (pts.length === 0) return false;
  if (pts.length === 1) {
    const dx = xNorm - pts[0].x;
    const dy = yNorm - pts[0].y;
    return dx * dx + dy * dy <= radiusSq;
  }
  for (let i = 0; i < pts.length - 1; i++) {
    if (
      pointToSegmentDistSq(
        xNorm,
        yNorm,
        pts[i].x,
        pts[i].y,
        pts[i + 1].x,
        pts[i + 1].y
      ) <= radiusSq
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Pure client-side PDF.js canvas renderer supporting crisp Dark Document Mode and,
 * on Windows desktop `.exe`, local offline Highlight / Multi-Color Brush / Eraser
 * ink annotations persisted strictly on the user's device per document ID.
 */
export default function DarkPdfCanvasViewer({
  docId,
  blobUrl,
  pdfBlob,
  darkFilter = '',
  darkMode = true,
  enableAnnotations = false,
  onReady,
  onFallback,
}: DarkPdfCanvasViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const annCanvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const renderedPagesRef = useRef<Set<number>>(new Set());
  const renderingPagesRef = useRef<Set<number>>(new Set());
  const renderTasksRef = useRef<Set<{ cancel: () => void }>>(new Set());
  const pdfDocRef = useRef<any>(null);
  const lastContainerWidthRef = useRef<number>(0);

  const [pages, setPages] = useState<PageMeta[]>([]);
  const [resizeTick, setResizeTick] = useState(0);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [containerWidth, setContainerWidth] = useState<number>(780);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  // Annotation state (active when enableAnnotations is true)
  const [activeTool, setActiveTool] = useState<AnnotationTool>('scroll');
  const [highlighterColor, setHighlighterColor] = useState<string>(HIGHLIGHTER_COLORS[0].hex);
  const [penColor, setPenColor] = useState<string>('#ef4444');
  const [strokeSize, setStrokeSize] = useState<StrokeSize>('m');
  const [strokes, setStrokes] = useState<PdfInkStroke[]>([]);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const strokesRef = useRef<PdfInkStroke[]>([]);
  strokesRef.current = strokes;
  const currentDocIdRef = useRef<string | undefined>(docId);
  currentDocIdRef.current = docId;
  const activeDraftRef = useRef<PdfInkStroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const isErasingRef = useRef<boolean>(false);
  const strokeRevisionRef = useRef<number>(0);
  const savedRevisionRef = useRef<number>(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafDrawRef = useRef<number | null>(null);

  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;

  const persistStrokesNow = useCallback(
    async (targetDocId: string | undefined, targetStrokes: PdfInkStroke[]) => {
      if (!enableAnnotations || !targetDocId) return;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const revisionAtStart = strokeRevisionRef.current;
      if (currentDocIdRef.current === targetDocId) {
        setSaveState('saving');
      }
      const ok = await saveLocalPdfAnnotations(targetDocId, targetStrokes);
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
    (nextStrokes: PdfInkStroke[]) => {
      if (!enableAnnotations || !docId) return;
      strokeRevisionRef.current += 1;
      setSaveState('saving');
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      const targetDocId = docId;
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void persistStrokesNow(targetDocId, strokesRef.current.length === nextStrokes.length ? nextStrokes : strokesRef.current);
      }, 450);
    },
    [docId, enableAnnotations, persistStrokesNow]
  );

  // Load saved local annotations whenever docId changes
  useEffect(() => {
    let cancelled = false;
    activeDraftRef.current = null;
    activePointerIdRef.current = null;
    isErasingRef.current = false;
    strokeRevisionRef.current = 0;
    savedRevisionRef.current = 0;
    setConfirmClearAll(false);
    setStrokes([]);
    setSaveState('idle');

    if (!enableAnnotations || !docId) {
      return;
    }

    const targetDocId = docId;
    void loadLocalPdfAnnotations(targetDocId).then((loaded) => {
      if (cancelled || currentDocIdRef.current !== targetDocId) return;
      if (strokeRevisionRef.current > 0) return;
      strokesRef.current = loaded;
      setStrokes(loaded);
      setSaveState(loaded.length > 0 ? 'saved' : 'idle');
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
        void saveLocalPdfAnnotations(targetDocId, strokesRef.current);
      }
    };
  }, [docId, enableAnnotations]);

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
        drawSmoothStroke(ctx, s, annCanvas.width, annCanvas.height, darkMode);
      }
      const draft = activeDraftRef.current;
      if (draft && draft.pageNumber === pageNumber) {
        drawSmoothStroke(ctx, draft, annCanvas.width, annCanvas.height, darkMode);
      }
    },
    [darkMode]
  );

  const paintPageAnnotationsRef = useRef(paintPageAnnotations);
  paintPageAnnotationsRef.current = paintPageAnnotations;

  // Repaint all visible annotation canvases when strokes, darkMode, zoom, or pages change
  useEffect(() => {
    if (!enableAnnotations && strokes.length === 0) return;
    for (const p of pages) {
      paintPageAnnotations(p.pageNumber);
    }
  }, [pages, strokes, darkMode, zoomPercent, resizeTick, enableAnnotations, paintPageAnnotations]);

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

  // Ctrl+Z Undo shortcut when annotation toolbar is active
  useEffect(() => {
    if (!enableAnnotations) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        if (strokesRef.current.length === 0) return;
        e.preventDefault();
        const next = strokesRef.current.slice(0, -1);
        strokesRef.current = next;
        setStrokes(next);
        scheduleAutoSave(next);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableAnnotations, scheduleAutoSave]);

  // Load PDF document via PDF.js
  useEffect(() => {
    let cancelled = false;
    renderedPagesRef.current.clear();
    renderingPagesRef.current.clear();
    setPages([]);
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

        const activeLoadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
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
            metas.push({ pageNumber: i, width: vp.width || fallbackW, height: vp.height || fallbackH });
          } else {
            metas.push({ pageNumber: i, width: fallbackW, height: fallbackH });
          }
        }

        if (!cancelled) {
          setPages(metas);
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

    return () => {
      cancelled = true;
      renderTasksRef.current.forEach((task) => {
        try {
          task.cancel();
        } catch {}
      });
      renderTasksRef.current.clear();
      const loadedDoc = pdfDocRef.current;
      pdfDocRef.current = null;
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
      let pageObj: { cleanup?: () => void } | null = null;
      try {
        const page = await pdfDoc.getPage(pageNum);
        pageObj = page;
        if (cancelled) return;
        const baseWidth = Math.max(280, Math.min(820, (container.clientWidth || 780) - 24));
        const zoomedWidth = Math.max(240, baseWidth * (zoomPercent / 100));
        const baseVp = page.getViewport({ scale: 1 });
        const realW = baseVp.width || 595;
        const realH = baseVp.height || 842;
        const existingMeta = pages[pageNum - 1];
        if (
          existingMeta &&
          (Math.abs(existingMeta.width / Math.max(1, existingMeta.height) - realW / Math.max(1, realH)) > 0.01 ||
            Math.abs(existingMeta.width - realW) > 1)
        ) {
          setPages((prev) =>
            prev.map((item) =>
              item.pageNumber === pageNum ? { ...item, width: realW, height: realH } : item
            )
          );
        }
        const cssScale = zoomedWidth / realW;
        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const renderVp = page.getViewport({ scale: cssScale * dpr });

        canvas.width = Math.max(1, Math.floor(renderVp.width));
        canvas.height = Math.max(1, Math.floor(renderVp.height));

        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const task = page.render({ canvasContext: ctx, viewport: renderVp });
        renderTask = task;
        renderTasksRef.current.add(task);
        await task.promise;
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
      return () => {
        cancelled = true;
        renderTasksRef.current.forEach((task) => {
          try {
            task.cancel();
          } catch {}
        });
        renderTasksRef.current.clear();
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const pAttr = entry.target.getAttribute('data-page-number');
          const pNum = pAttr ? Number(pAttr) : 0;
          if (pNum > 0) {
            void renderPageNumber(pNum);
            if (pNum + 1 <= pages.length) void renderPageNumber(pNum + 1);
          }
        }
      },
      { root: container, rootMargin: '500px 0px' }
    );

    canvasRefs.current.forEach((canvasEl) => {
      if (canvasEl) observer.observe(canvasEl);
    });

    return () => {
      cancelled = true;
      renderTasksRef.current.forEach((task) => {
        try {
          task.cancel();
        } catch {}
      });
      renderTasksRef.current.clear();
      observer.disconnect();
    };
  }, [pages, resizeTick, zoomPercent]);

  // Pointer handlers for Highlight / Brush / Eraser on a specific page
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
      strokesRef.current = filtered;
      setStrokes(filtered);
      paintPageAnnotations(pageNumber);
      scheduleAutoSave(filtered);
    }
  };

  const handleAnnotationPointerDown = (
    pageNumber: number,
    e: React.PointerEvent<HTMLCanvasElement>
  ) => {
    if (!enableAnnotations || activeTool === 'scroll') return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (activePointerIdRef.current !== null) return;
    const canvas = e.currentTarget;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
    activePointerIdRef.current = e.pointerId;

    const pt = getNormalizedPoint(canvas, e.clientX, e.clientY);

    if (activeTool === 'eraser') {
      isErasingRef.current = true;
      eraseAtPoint(pageNumber, pt.x, pt.y);
      return;
    }

    const isHighlighter = activeTool === 'highlighter';
    activeDraftRef.current = {
      id: `st_${pageNumber}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pageNumber,
      tool: isHighlighter ? 'highlighter' : 'pen',
      color: isHighlighter ? highlighterColor : penColor,
      widthNorm: isHighlighter ? HIGHLIGHTER_WIDTHS[strokeSize] : PEN_WIDTHS[strokeSize],
      opacity: isHighlighter ? 0.38 : 1,
      points: [pt],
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

    const lastPt = draft.points[draft.points.length - 1];
    if (lastPt) {
      const dx = pt.x - lastPt.x;
      const dy = pt.y - lastPt.y;
      if (dx * dx + dy * dy < 0.000004) return;
    }
    draft.points.push(pt);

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

    const nextStrokes = [...strokesRef.current, draft];
    strokesRef.current = nextStrokes;
    setStrokes(nextStrokes);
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
          darkMode ? 'bg-black text-zinc-300' : 'bg-slate-100 text-slate-600'
        }`}
      >
        <AlertCircle className="w-6 h-6 text-amber-400" />
        <p className="text-xs">Switching to fallback viewer...</p>
      </div>
    );
  }

  return (
    <div
      className={`flex-1 w-full h-full flex flex-col overflow-hidden ${
        darkMode ? 'bg-black' : 'bg-slate-200/80'
      }`}
    >
      {enableAnnotations && (
        <div
          style={{ touchAction: 'pan-x pan-y' }}
          className={`shrink-0 px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 select-none z-20 ${
            darkMode
              ? 'bg-zinc-950 border-zinc-800 text-zinc-100'
              : 'bg-white/95 border-slate-200 text-slate-800'
          }`}
        >
          {/* Left: Mode tools (Scroll, Highlight, Brush, Eraser) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className={`inline-flex items-center rounded-xl p-0.5 ${
                darkMode ? 'bg-zinc-900 border border-zinc-800' : 'bg-slate-100 border border-slate-200'
              }`}
            >
              <button
                type="button"
                onClick={() => setActiveTool('scroll')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  activeTool === 'scroll'
                    ? darkMode
                      ? 'bg-zinc-800 text-white'
                      : 'bg-white text-slate-900 shadow-sm'
                    : darkMode
                    ? 'text-zinc-400 hover:text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
                title="Scroll / Read Mode"
              >
                <Hand className="w-3.5 h-3.5" />
                <span>Scroll</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTool('highlighter')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  activeTool === 'highlighter'
                    ? 'bg-amber-400 text-slate-950 shadow-sm'
                    : darkMode
                    ? 'text-zinc-300 hover:text-white'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
                title="Highlight Text"
              >
                <Highlighter className="w-3.5 h-3.5" />
                <span>Highlight</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTool('pen')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  activeTool === 'pen'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : darkMode
                    ? 'text-zinc-300 hover:text-white'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
                title="Draw / Write with Brush"
              >
                <PenTool className="w-3.5 h-3.5" />
                <span>Brush</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTool('eraser')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  activeTool === 'eraser'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : darkMode
                    ? 'text-zinc-300 hover:text-white'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
                title="Eraser (Click or drag over strokes)"
              >
                <Eraser className="w-3.5 h-3.5" />
                <span>Eraser</span>
              </button>
            </div>

            {/* Color Swatches for Highlighter or Brush */}
            {activeTool === 'highlighter' && (
              <div
                className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-xl border ${
                  darkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-50 border-slate-200'
                }`}
              >
                {HIGHLIGHTER_COLORS.map((c) => {
                  const selected = highlighterColor === c.hex;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setHighlighterColor(c.hex)}
                      aria-label={c.label}
                      title={c.label}
                      className={`w-5 h-5 rounded-full transition-transform cursor-pointer ${
                        selected ? 'scale-110 ring-2 ring-indigo-500 ring-offset-1' : 'hover:scale-105'
                      }`}
                      style={{ backgroundColor: c.hex }}
                    />
                  );
                })}
              </div>
            )}

            {activeTool === 'pen' && (
              <div
                className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-xl border ${
                  darkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-50 border-slate-200'
                }`}
              >
                {PEN_COLORS.map((c) => {
                  const selected = penColor === c.id;
                  const swatchHex = darkMode ? c.darkHex : c.lightHex;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setPenColor(c.id)}
                      aria-label={c.label}
                      title={c.label}
                      className={`w-5 h-5 rounded-full border transition-transform cursor-pointer ${
                        darkMode ? 'border-zinc-700' : 'border-slate-300'
                      } ${
                        selected ? 'scale-110 ring-2 ring-indigo-500 ring-offset-1' : 'hover:scale-105'
                      }`}
                      style={{ backgroundColor: swatchHex }}
                    />
                  );
                })}
              </div>
            )}

            {/* Stroke Thickness */}
            {(activeTool === 'highlighter' || activeTool === 'pen') && (
              <div
                className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-xl border ${
                  darkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-50 border-slate-200'
                }`}
                title="Stroke Thickness"
              >
                {(['s', 'm', 'l'] as StrokeSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setStrokeSize(sz)}
                    className={`w-6 h-6 rounded-lg flex items-center justify-center cursor-pointer transition-colors ${
                      strokeSize === sz
                        ? darkMode
                          ? 'bg-zinc-700 text-white'
                          : 'bg-slate-900 text-white'
                        : darkMode
                        ? 'text-zinc-400 hover:bg-zinc-800'
                        : 'text-slate-600 hover:bg-slate-200'
                    }`}
                    title={sz === 's' ? 'Thin' : sz === 'm' ? 'Medium' : 'Thick'}
                  >
                    <span
                      className="rounded-full bg-current block"
                      style={{
                        width: sz === 's' ? 4 : sz === 'm' ? 7 : 10,
                        height: sz === 's' ? 4 : sz === 'm' ? 7 : 10,
                      }}
                    />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Right: Zoom, Undo, Clear, Local Save */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className={`inline-flex items-center rounded-xl p-0.5 border ${
                darkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-100 border-slate-200'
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

            <button
              type="button"
              onClick={() => {
                if (strokesRef.current.length === 0) return;
                const next = strokesRef.current.slice(0, -1);
                strokesRef.current = next;
                setStrokes(next);
                scheduleAutoSave(next);
              }}
              disabled={strokes.length === 0}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold border disabled:opacity-40 cursor-pointer ${
                darkMode
                  ? 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:bg-zinc-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
              title="Undo Last Stroke (Ctrl+Z)"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Undo</span>
            </button>

            {confirmClearAll ? (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClearAll(false);
                    strokesRef.current = [];
                    setStrokes([]);
                    void persistStrokesNow(docId, []);
                  }}
                  className="px-2.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Clear All
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className={`px-2 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                    darkMode ? 'bg-zinc-800 text-zinc-200' : 'bg-slate-200 text-slate-700'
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
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold border disabled:opacity-40 cursor-pointer ${
                  darkMode
                    ? 'bg-zinc-900 border-zinc-800 text-rose-400 hover:bg-zinc-800'
                    : 'bg-white border-slate-200 text-rose-600 hover:bg-rose-50'
                }`}
                title="Clear All Annotations on This File"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => void persistStrokesNow(docId, strokesRef.current)}
              disabled={!docId || saveState === 'saving'}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                saveState === 'saved'
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : saveState === 'error'
                  ? 'bg-amber-600 hover:bg-amber-700 text-white'
                  : 'bg-indigo-600 hover:bg-indigo-700 text-white'
              }`}
              title="Save Highlights & Drawings Offline on This Device Only"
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
        className={`flex-1 w-full h-full overflow-y-auto overflow-x-auto px-2 sm:px-6 py-4 flex flex-col items-start gap-4 [-webkit-overflow-scrolling:touch] [overscroll-behavior:contain] ${
          darkMode ? 'bg-black' : 'bg-slate-200/80'
        }`}
      >
        {isLoading && (
          <div
            className={`flex flex-col items-center justify-center py-20 space-y-3 mx-auto ${
              darkMode ? 'text-zinc-300' : 'text-slate-600'
            }`}
          >
            <Loader2 className={`w-6 h-6 animate-spin ${darkMode ? 'text-white' : 'text-indigo-600'}`} />
            <span className="text-xs font-medium">
              {darkMode ? 'Rendering dark pages on device...' : 'Rendering PDF pages on device...'}
            </span>
          </div>
        )}
        {pages.map((p) => {
          const baseWidth = Math.max(280, Math.min(820, (containerWidth || 780) - 24));
          const targetPx = Math.max(240, Math.round(baseWidth * (zoomPercent / 100)));
          return (
            <div
              key={p.pageNumber}
              className={`relative shrink-0 mx-auto rounded overflow-hidden ${
                darkMode ? 'bg-black' : 'bg-white shadow-md'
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
                style={darkMode && darkFilter ? { filter: darkFilter } : undefined}
                className="block w-full h-full !bg-white"
              />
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
                  className={`absolute inset-0 w-full h-full ${
                    activeTool === 'scroll'
                      ? 'pointer-events-none'
                      : activeTool === 'eraser'
                      ? 'cursor-cell'
                      : 'cursor-crosshair'
                  }`}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
