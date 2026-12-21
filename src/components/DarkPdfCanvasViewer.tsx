'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';

interface DarkPdfCanvasViewerProps {
  blobUrl: string;
  darkFilter: string;
  onReady?: () => void;
  onFallback?: () => void;
}

interface PageMeta {
  pageNumber: number;
  width: number;
  height: number;
}

/**
 * Pure client-side PDF.js canvas renderer used when Dark Document Mode is active
 * for cached/local PDFs (Desktop .exe & Web IndexedDB cache). Rendering individual
 * pages as <canvas> elements inside a pure #000000 scroll container avoids Chromium's
 * dark-grey PDF plugin chrome, so side margins never invert to white.
 */
export default function DarkPdfCanvasViewer({
  blobUrl,
  darkFilter,
  onReady,
  onFallback,
}: DarkPdfCanvasViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const renderedPagesRef = useRef<Set<number>>(new Set());
  const renderingPagesRef = useRef<Set<number>>(new Set());
  const renderTasksRef = useRef<Set<{ cancel: () => void }>>(new Set());
  const pdfDocRef = useRef<any>(null);
  const lastContainerWidthRef = useRef<number>(0);

  const [pages, setPages] = useState<PageMeta[]>([]);
  const [resizeTick, setResizeTick] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;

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

        const resp = await fetch(blobUrl);
        if (!resp.ok) throw new Error('Unable to read local PDF blob');
        const buffer = await resp.arrayBuffer();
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
      pdfDocRef.current = null;
      if (loadingTask && typeof loadingTask.destroy === 'function') {
        void loadingTask.destroy().catch(() => {});
      }
    };
  }, [blobUrl]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    lastContainerWidthRef.current = container.clientWidth || 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      const nextWidth = container.clientWidth || 0;
      if (nextWidth <= 0 || Math.abs(nextWidth - lastContainerWidthRef.current) < 20) return;
      lastContainerWidthRef.current = nextWidth;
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

  useEffect(() => {
    const pdfDoc = pdfDocRef.current;
    const container = containerRef.current;
    if (!pdfDoc || !container || pages.length === 0) return;

    let cancelled = false;

    const renderPageNumber = async (pageNum: number) => {
      if (
        cancelled ||
        renderedPagesRef.current.has(pageNum) ||
        renderingPagesRef.current.has(pageNum)
      ) {
        return;
      }
      const canvas = canvasRefs.current.get(pageNum);
      if (!canvas) return;
      renderingPagesRef.current.add(pageNum);

      let renderTask: { promise: Promise<void>; cancel: () => void } | null = null;
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) return;
        const containerW = Math.max(280, Math.min(820, (container.clientWidth || 780) - 24));
        const baseVp = page.getViewport({ scale: 1 });
        const cssScale = containerW / (baseVp.width || 595);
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
        }
      } catch {
        // Ignore transient cancellation errors when switching pages/documents quickly
      } finally {
        if (renderTask) {
          renderTasksRef.current.delete(renderTask);
        }
        renderingPagesRef.current.delete(pageNum);
      }
    };

    // Immediately render first 3 pages so initial view appears crisp at once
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
  }, [pages, resizeTick]);

  if (loadFailed) {
    return (
      <div className="flex-1 w-full h-full flex flex-col items-center justify-center bg-black text-zinc-300 p-6 text-center space-y-2">
        <AlertCircle className="w-6 h-6 text-amber-400" />
        <p className="text-xs">Switching to fallback viewer...</p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex-1 w-full h-full overflow-y-auto overflow-x-auto bg-black px-2 sm:px-6 py-4 flex flex-col items-center gap-4 [-webkit-overflow-scrolling:touch]"
    >
      {isLoading && (
        <div className="flex flex-col items-center justify-center py-20 space-y-3 text-zinc-300">
          <Loader2 className="w-6 h-6 animate-spin text-white" />
          <span className="text-xs font-medium">Rendering dark pages on device...</span>
        </div>
      )}
      {pages.map((p) => (
        <canvas
          key={p.pageNumber}
          data-page-number={p.pageNumber}
          ref={(el) => {
            if (el) canvasRefs.current.set(p.pageNumber, el);
            else canvasRefs.current.delete(p.pageNumber);
          }}
          style={{
            filter: darkFilter,
            width: 'min(820px, 100%)',
            height: 'auto',
            aspectRatio: `${p.width} / ${p.height}`,
          }}
          className="block rounded shadow-none max-w-full bg-white shrink-0"
        />
      ))}
    </div>
  );
}
