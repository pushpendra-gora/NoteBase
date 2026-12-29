'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  buildEffectiveFilter,
  drawSmoothStroke,
  transformStrokeForRotation,
} from '@/lib/annotationHelpers';
import { useAnnotationWorkspace } from '@/hooks/useAnnotationWorkspace';
import {
  AnnotationDockToolbar,
  FloatingTextNoteEditor,
} from './AnnotationDockToolbar';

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
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const pagesRef = useRef<PageMeta[]>([]);
  pagesRef.current = pages;
  const jumpLockUntilRef = useRef<number>(0);
  const visiblePagesRef = useRef<Set<number>>(new Set());

  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;

  const {
    activeTool,
    setActiveTool,
    activeShape,
    setActiveShape,
    openToolPopup,
    setOpenToolPopup,
    dockSide,
    dockCollapsed,
    toggleDockSide,
    toggleDockCollapsed,
    showCustomizeMenu,
    setShowCustomizeMenu,
    highlighterColor,
    setHighlighterColor,
    penColor,
    setPenColor,
    highlighterWidth,
    setHighlighterWidth,
    penWidth,
    setPenWidth,
    textFontSize,
    setTextFontSize,
    penOpacity,
    setPenOpacity,
    strokes,
    strokesRef,
    canUndo,
    canRedo,
    customPrefs,
    customPrefsRef,
    saveState,
    confirmClearAll,
    setConfirmClearAll,
    textEditor,
    setTextEditor,
    strokeRevisionRef,
    persistWorkspaceNow,
    updateCustomPrefs,
    applyStrokeHistoryEdit,
    handleUndo,
    handleRedo,
    paintCanvasOverlay,
    commitTextNote,
    handleAnnotationPointerDown,
    handleAnnotationPointerMove,
    finishActiveStroke,
    cancelActiveStroke,
  } = useAnnotationWorkspace({
    docId,
    enableAnnotations,
    isReaderFullscreen,
    onRequestDarkMode,
  });

  const visualTheme = useMemo(
    () => buildEffectiveFilter(customPrefs, darkMode, darkFilter),
    [customPrefs, darkMode, darkFilter]
  );
  const effectiveDarkMode = visualTheme.isDarkSurface;

  const paintPageAnnotations = useCallback(
    (pageNumber: number) => {
      paintCanvasOverlay(
        annCanvasRefs.current.get(pageNumber),
        pageNumber,
        effectiveDarkMode,
        true
      );
    },
    [paintCanvasOverlay, effectiveDarkMode]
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
      if (nextWidth <= 0 || Math.abs(nextWidth - lastContainerWidthRef.current) < 4) return;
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
            textLayerDiv.innerHTML = '';
            const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
            if (cancelled) return;
            const textContent = await page.getTextContent();
            if (cancelled) return;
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

    // 1) Pre-render observer (500px margin) — strictly drives canvas rendering, never currentPage
    const preRenderObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const pAttr = entry.target.getAttribute('data-page-number');
          const pNum = pAttr ? Number(pAttr) : 0;
          if (pNum <= 0) continue;
          void renderPageNumber(pNum);
          if (pNum + 1 <= pages.length) void renderPageNumber(pNum + 1);
        }
      },
      { root: container, rootMargin: '500px 0px' }
    );

    // 2) Active viewport observer (0px margin + ratios) — accurately tracks visible currentPage
    const pageRatios = new Map<number, number>();
    const visibilityObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pAttr = entry.target.getAttribute('data-page-number');
          const pNum = pAttr ? Number(pAttr) : 0;
          if (pNum <= 0) continue;
          if (entry.isIntersecting) {
            visibleSet.add(pNum);
            pageRatios.set(pNum, entry.intersectionRatio);
          } else {
            visibleSet.delete(pNum);
            pageRatios.delete(pNum);
          }
        }
        if (Date.now() < jumpLockUntilRef.current) return;
        if (pageRatios.size > 0) {
          let bestPage = Infinity;
          let bestRatio = -1;
          pageRatios.forEach((ratio, pNum) => {
            if (ratio > bestRatio + 0.02 || (Math.abs(ratio - bestRatio) <= 0.02 && pNum < bestPage)) {
              bestRatio = ratio;
              bestPage = pNum;
            }
          });
          if (Number.isFinite(bestPage)) {
            setCurrentPage(bestPage);
            setPageInput(String(bestPage));
          }
        }
      },
      { root: container, rootMargin: '0px', threshold: [0, 0.15, 0.35, 0.6, 0.85] }
    );

    canvasRefs.current.forEach((canvasEl) => {
      if (canvasEl) {
        preRenderObserver.observe(canvasEl);
        visibilityObserver.observe(canvasEl);
      }
    });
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
      preRenderObserver.disconnect();
      visibilityObserver.disconnect();
    };
  }, [pdfDocVersion, pages.length, resizeTick, zoomPercent, customPrefs.rotation, enableTextSelection]);

  const jumpToPage = useCallback(
    (targetPage: number) => {
      if (pages.length === 0) return;
      const clamped = Math.max(1, Math.min(pages.length, Math.round(targetPage)));
      jumpLockUntilRef.current = Date.now() + 550;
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
    setExportError(null);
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
          drawSmoothStroke(
            ctx,
            transformStrokeForRotation(s, extraRot, offCanvas.width, offCanvas.height),
            offCanvas.width,
            offCanvas.height,
            false
          );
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
      setExportError('Unable to export this PDF (it may be encrypted or read-only).');
    } finally {
      setIsExportingPdf(false);
    }
  }, [docTitle, isExportingPdf, customPrefsRef, strokesRef]);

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

  return (
    <div
      className={`relative flex-1 w-full h-full flex ${isSideDocked ? 'flex-row' : 'flex-col'} overflow-hidden ${
        visualTheme.bgClass
      }`}
    >
      {enableAnnotations && (
        <AnnotationDockToolbar
          effectiveDarkMode={effectiveDarkMode}
          isSideDocked={isSideDocked}
          dockSide={dockSide}
          dockCollapsed={dockCollapsed}
          onToggleDockSide={toggleDockSide}
          onToggleDockCollapsed={toggleDockCollapsed}
          onExitReaderFullscreen={onExitReaderFullscreen}
          activeTool={activeTool}
          setActiveTool={setActiveTool}
          activeShape={activeShape}
          setActiveShape={setActiveShape}
          openToolPopup={openToolPopup}
          setOpenToolPopup={setOpenToolPopup}
          showCustomizeMenu={showCustomizeMenu}
          setShowCustomizeMenu={setShowCustomizeMenu}
          highlighterColor={highlighterColor}
          setHighlighterColor={setHighlighterColor}
          penColor={penColor}
          setPenColor={setPenColor}
          highlighterWidth={highlighterWidth}
          setHighlighterWidth={setHighlighterWidth}
          penWidth={penWidth}
          setPenWidth={setPenWidth}
          textFontSize={textFontSize}
          setTextFontSize={setTextFontSize}
          penOpacity={penOpacity}
          setPenOpacity={setPenOpacity}
          customPrefs={customPrefs}
          onUpdateCustomPrefs={updateCustomPrefs}
          onRequestDarkMode={onRequestDarkMode}
          enableTextSelection={enableTextSelection}
          currentPage={currentPage}
          totalPages={pages.length}
          pageInput={pageInput}
          setPageInput={setPageInput}
          onJumpToPage={jumpToPage}
          zoomPercent={zoomPercent}
          onChangeZoom={setZoomPercent}
          canUndo={canUndo}
          onUndo={handleUndo}
          canRedo={canRedo}
          onRedo={handleRedo}
          strokesCount={strokes.length}
          currentPageStrokeCount={currentPageStrokeCount}
          confirmClearAll={confirmClearAll}
          setConfirmClearAll={setConfirmClearAll}
          onClearPage={() => {
            const next = strokesRef.current.filter((s) => s.pageNumber !== currentPage);
            applyStrokeHistoryEdit(next, next.length !== strokesRef.current.length);
            paintPageAnnotations(currentPage);
          }}
          onClearAll={() => {
            setConfirmClearAll(false);
            applyStrokeHistoryEdit([], strokesRef.current.length > 0);
          }}
          docId={docId}
          saveState={saveState}
          onSaveOffline={() => {
            strokeRevisionRef.current += 1;
            void persistWorkspaceNow(docId, strokesRef.current, customPrefsRef.current);
          }}
          isExportingPdf={isExportingPdf}
          onExportAnnotatedPdf={() => void exportAnnotatedPdf()}
          exportLabel="Export Annotated PDF"
          pageLabelNoun="Page"
          showRotationControl={true}
        />
      )}

      <div
        ref={containerRef}
        className={`relative z-0 flex-1 min-w-0 w-full h-full overflow-y-auto overflow-x-auto px-2 sm:px-6 py-4 flex flex-col items-start gap-4 [-webkit-overflow-scrolling:touch] [overscroll-behavior:contain] ${
          dockLeft ? 'order-2' : dockRight ? 'order-1' : ''
        } ${visualTheme.bgClass} ${enableTextSelection ? 'select-text' : 'select-none'}`}
      >
        {exportError && (
          <div className="w-full max-w-md mx-auto px-3 py-2 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-200 text-xs flex items-center justify-between gap-2 shrink-0">
            <span>{exportError}</span>
            <button
              type="button"
              onClick={() => setExportError(null)}
              className="px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 font-semibold cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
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
                  onPointerDown={(e) =>
                    handleAnnotationPointerDown(p.pageNumber, e, paintPageAnnotations, true)
                  }
                  onPointerMove={(e) =>
                    handleAnnotationPointerMove(p.pageNumber, e, paintPageAnnotations, true)
                  }
                  onPointerUp={(e) =>
                    finishActiveStroke(p.pageNumber, e, paintPageAnnotations)
                  }
                  onPointerCancel={(e) =>
                    cancelActiveStroke(p.pageNumber, e, paintPageAnnotations)
                  }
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
                <FloatingTextNoteEditor
                  textEditor={textEditor}
                  rotation={customPrefs.rotation || 0}
                  effectiveDarkMode={effectiveDarkMode}
                  onChangeValue={(val) =>
                    setTextEditor((prev) => (prev ? { ...prev, value: val } : null))
                  }
                  onCancel={() => setTextEditor(null)}
                  onCommit={() => commitTextNote(paintPageAnnotations)}
                />
              )}
            </div>
          );
        })}
      </div>

      {!enableAnnotations && pages.length > 0 && (
        <div
          className={`absolute bottom-3 right-3 z-30 inline-flex items-center gap-1 rounded-2xl px-2 py-1 border shadow-xl backdrop-blur-md select-none ${
            effectiveDarkMode
              ? 'bg-zinc-950/90 border-zinc-800 text-zinc-100'
              : 'bg-white/95 border-slate-200 text-slate-800'
          }`}
        >
          <span className="px-1.5 text-[11px] font-semibold tabular-nums opacity-80">
            {currentPage}/{pages.length}
          </span>
          <div className="h-3.5 w-px bg-current opacity-20" />
          <button
            type="button"
            onClick={() => setZoomPercent((z) => Math.max(50, z - 25))}
            disabled={zoomPercent <= 50}
            className="p-1 rounded-lg disabled:opacity-40 cursor-pointer hover:bg-black/10"
            title="Zoom Out"
            aria-label="Zoom Out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoomPercent(100)}
            className="px-1.5 text-[11px] font-bold tabular-nums cursor-pointer"
            title="Reset Zoom to 100%"
          >
            {zoomPercent}%
          </button>
          <button
            type="button"
            onClick={() => setZoomPercent((z) => Math.min(250, z + 25))}
            disabled={zoomPercent >= 250}
            className="p-1 rounded-lg disabled:opacity-40 cursor-pointer hover:bg-black/10"
            title="Zoom In"
            aria-label="Zoom In"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
