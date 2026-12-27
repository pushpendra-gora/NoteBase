'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { buildEffectiveFilter } from '@/lib/annotationHelpers';
import { useAnnotationWorkspace } from '@/hooks/useAnnotationWorkspace';
import { AnnotationDockToolbar, FloatingTextNoteEditor } from './AnnotationDockToolbar';
import type { PptxPresentationData, PptxSlideData } from '@/lib/pptxParser';

interface UniversalFileViewerProps {
  docId?: string;
  docTitle?: string;
  fileCategory: 'pptx' | 'image' | 'word' | 'excel' | 'text' | 'html' | 'other';
  enableAnnotations: boolean;
  darkMode: boolean;
  darkFilter?: string;
  onRequestDarkMode?: (dark: boolean) => void;
  isReaderFullscreen: boolean;
  onExitReaderFullscreen?: () => void;
  pptxData?: PptxPresentationData | null;
  imageSrc?: string | null;
  imageAlt?: string;
  onImageLoad?: () => void;
  onImageError?: () => void;
  children?: React.ReactNode;
}

export default function UniversalFileViewer({
  docId,
  docTitle,
  fileCategory,
  enableAnnotations,
  darkMode,
  darkFilter = 'invert(0.92) hue-rotate(180deg)',
  onRequestDarkMode,
  isReaderFullscreen,
  onExitReaderFullscreen,
  pptxData,
  imageSrc,
  imageAlt,
  onImageLoad,
  onImageError,
  children,
}: UniversalFileViewerProps) {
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

  const isPptxPresentation = Boolean(fileCategory === 'pptx' && pptxData && pptxData.slides.length > 0);
  const totalPages = isPptxPresentation ? pptxData!.slides.length : 1;
  const pageNoun: 'Page' | 'Slide' = isPptxPresentation ? 'Slide' : 'Page';

  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [zoomPercent, setZoomPercent] = useState(100);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [imgNaturalSize, setImgNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 600,
  });

  const viewportRef = useRef<HTMLDivElement>(null);
  const annCanvasRef = useRef<HTMLCanvasElement>(null);
  const sideDocked = Boolean(enableAnnotations && isReaderFullscreen);

  useEffect(() => {
    setCurrentPage(1);
    setPageInput('1');
    setZoomPercent(100);
    setImgNaturalSize(null);
  }, [docId, isPptxPresentation]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const cw = Math.max(280, el.clientWidth || 960);
      const ch = Math.max(220, el.clientHeight || 600);
      setStageSize((prev) =>
        Math.abs(prev.width - cw) > 2 || Math.abs(prev.height - ch) > 2
          ? { width: cw, height: ch }
          : prev
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sideDocked, dockCollapsed, isPptxPresentation]);

  const visualTheme = useMemo(
    () => buildEffectiveFilter(customPrefs, darkMode, darkFilter),
    [customPrefs, darkMode, darkFilter]
  );
  const effectiveDarkMode = visualTheme.isDarkSurface;

  const repaintCurrentCanvas = useCallback(() => {
    paintCanvasOverlay(annCanvasRef.current, currentPage, effectiveDarkMode, false);
  }, [paintCanvasOverlay, currentPage, effectiveDarkMode]);

  useEffect(() => {
    repaintCurrentCanvas();
  }, [
    repaintCurrentCanvas,
    strokes,
    zoomPercent,
    stageSize,
    customPrefs.rotation,
    effectiveDarkMode,
    currentPage,
  ]);

  // Ctrl+Wheel / Ctrl+±/0 zoom inside universal viewer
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
    const onZoomKey = (e: KeyboardEvent) => {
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
    window.addEventListener('keydown', onZoomKey);
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onZoomKey);
    };
  }, []);

  const jumpToPage = useCallback(
    (targetPage: number) => {
      const clamped = Math.max(1, Math.min(totalPages, Math.round(targetPage)));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      if (viewportRef.current) {
        viewportRef.current.scrollTop = 0;
      }
    },
    [totalPages]
  );

  // Presentation keyboard navigation (Left/Right/PageUp/PageDown)
  useEffect(() => {
    if (!isPptxPresentation) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        jumpToPage(currentPage + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        jumpToPage(currentPage - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPptxPresentation, currentPage, jumpToPage]);

  const exportAnnotatedSnapshotPdf = useCallback(async () => {
    if (isExportingPdf) return;
    setIsExportingPdf(true);
    try {
      const { PDFDocument } = await import('pdf-lib');
      const { drawSmoothStroke } = await import('@/lib/annotationHelpers');
      const outDoc = await PDFDocument.create();

      if (isPptxPresentation && pptxData) {
        const slideW = 1280;
        const slideH = Math.max(480, Math.round(slideW / Math.max(0.4, pptxData.aspectRatio)));
        const ptScale = slideW / pptxData.slideWidthPt;

        for (const slide of pptxData.slides) {
          const c = document.createElement('canvas');
          c.width = slideW;
          c.height = slideH;
          const ctx = c.getContext('2d');
          if (!ctx) continue;

          ctx.fillStyle = slide.backgroundHex || '#ffffff';
          ctx.fillRect(0, 0, slideW, slideH);

          if (slide.backgroundImageUrl) {
            try {
              const bgImg = new window.Image();
              bgImg.src = slide.backgroundImageUrl;
              await new Promise<void>((res) => {
                bgImg.onload = () => res();
                bgImg.onerror = () => res();
              });
              if (bgImg.naturalWidth > 0) ctx.drawImage(bgImg, 0, 0, slideW, slideH);
            } catch {}
          }

          for (const el of slide.elements) {
            const x = (el.xPct / 100) * slideW;
            const y = (el.yPct / 100) * slideH;
            const w = (el.wPct / 100) * slideW;
            const h = (el.hPct / 100) * slideH;
            if (el.kind === 'shape') {
              if (el.fillHex) {
                ctx.fillStyle = el.fillHex;
                if (el.shapeGeom === 'ellipse') {
                  ctx.beginPath();
                  ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
                  ctx.fill();
                } else {
                  ctx.fillRect(x, y, w, h);
                }
              }
              if (el.strokeHex) {
                ctx.strokeStyle = el.strokeHex;
                ctx.lineWidth = Math.max(1.5, (el.strokeWidthPt || 1.5) * ptScale);
                if (el.shapeGeom === 'ellipse') {
                  ctx.beginPath();
                  ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
                  ctx.stroke();
                } else if (el.shapeGeom === 'line') {
                  ctx.beginPath();
                  ctx.moveTo(x, el.flipV ? y + h : y);
                  ctx.lineTo(x + w, el.flipV ? y : y + h);
                  ctx.stroke();
                } else {
                  ctx.strokeRect(x, y, w, h);
                }
              }
              let curY = y + 10;
              for (const p of el.paragraphs) {
                const firstSize = p.runs[0]?.fontSizePt || 16;
                const pxSize = Math.max(11, Math.round(firstSize * ptScale));
                const lineText = `${p.bullet ? `${p.bullet} ` : ''}${p.runs.map((r) => r.text).join('')}`;
                ctx.fillStyle = p.runs[0]?.colorHex || '#0f172a';
                ctx.font = `${p.runs[0]?.bold ? '700' : '500'} ${pxSize}px sans-serif`;
                const words = lineText.split(/\s+/);
                let line = '';
                for (const word of words) {
                  const cand = line ? `${line} ${word}` : word;
                  if (ctx.measureText(cand).width <= Math.max(40, w - 18) || !line) {
                    line = cand;
                  } else {
                    if (curY + pxSize <= y + h + 8) ctx.fillText(line, x + 10 + p.level * 16, curY + pxSize);
                    curY += Math.round(pxSize * 1.28);
                    line = word;
                  }
                }
                if (line && curY + pxSize <= y + h + 8) {
                  ctx.fillText(line, x + 10 + p.level * 16, curY + pxSize);
                  curY += Math.round(pxSize * 1.35);
                }
              }
            } else if (el.kind === 'image') {
              try {
                const img = new window.Image();
                img.src = el.src;
                await new Promise<void>((res) => {
                  img.onload = () => res();
                  img.onerror = () => res();
                });
                if (img.naturalWidth > 0) ctx.drawImage(img, x, y, w, h);
              } catch {}
            } else if (el.kind === 'table' && el.rows.length > 0) {
              const rowH = h / el.rows.length;
              el.rows.forEach((row, rIdx) => {
                const colCount = Math.max(1, row.length);
                let curX = x;
                row.forEach((cell, cIdx) => {
                  const cellW = el.colWidthsPct?.[cIdx] ? (el.colWidthsPct[cIdx] / 100) * w : w / colCount;
                  ctx.fillStyle = cell.fillHex || (rIdx === 0 ? '#f1f5f9' : '#ffffff');
                  ctx.fillRect(curX, y + rIdx * rowH, cellW, rowH);
                  ctx.strokeStyle = '#cbd5e1';
                  ctx.lineWidth = 1;
                  ctx.strokeRect(curX, y + rIdx * rowH, cellW, rowH);
                  ctx.fillStyle = cell.textColorHex || '#0f172a';
                  ctx.font = `${cell.bold ? '700' : '500'} ${Math.max(11, Math.round(12 * ptScale))}px sans-serif`;
                  if (cell.text) {
                    ctx.fillText(cell.text.slice(0, 60), curX + 6, y + rIdx * rowH + rowH * 0.62);
                  }
                  curX += cellW;
                });
              });
            }
          }

          const pageStrokes = strokesRef.current.filter((s) => s.pageNumber === slide.slideNumber);
          for (const s of pageStrokes) {
            drawSmoothStroke(ctx, s, slideW, slideH, false);
          }

          const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
          if (!blob) continue;
          const png = await outDoc.embedPng(new Uint8Array(await blob.arrayBuffer()));
          const page = outDoc.addPage([slideW, slideH]);
          page.drawImage(png, { x: 0, y: 0, width: slideW, height: slideH });
        }
      } else {
        const annCanvas = annCanvasRef.current;
        const w = Math.max(640, annCanvas?.width || 1200);
        const h = Math.max(480, annCanvas?.height || 900);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.fillStyle = effectiveDarkMode ? '#09090b' : '#ffffff';
          ctx.fillRect(0, 0, w, h);
          if (fileCategory === 'image' && imageSrc) {
            try {
              const img = new window.Image();
              img.crossOrigin = 'anonymous';
              img.src = imageSrc;
              await new Promise<void>((res) => {
                img.onload = () => res();
                img.onerror = () => res();
              });
              if (img.naturalWidth > 0) {
                const ratio = Math.min(w / img.naturalWidth, h / img.naturalHeight);
                const dw = img.naturalWidth * ratio;
                const dh = img.naturalHeight * ratio;
                ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
              }
            } catch {}
          }
          const pageStrokes = strokesRef.current.filter((s) => s.pageNumber === currentPage);
          for (const s of pageStrokes) {
            drawSmoothStroke(ctx, s, w, h, effectiveDarkMode);
          }
          const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
          if (blob) {
            const png = await outDoc.embedPng(new Uint8Array(await blob.arrayBuffer()));
            const page = outDoc.addPage([w, h]);
            page.drawImage(png, { x: 0, y: 0, width: w, height: h });
          }
        }
      }

      if (outDoc.getPageCount() === 0) return;
      const bytes = await outDoc.save();
      const bufCopy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const dlUrl = URL.createObjectURL(new Blob([bufCopy], { type: 'application/pdf' }));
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
    } finally {
      setIsExportingPdf(false);
    }
  }, [isExportingPdf, isPptxPresentation, pptxData, effectiveDarkMode, fileCategory, imageSrc, currentPage, docTitle, strokesRef]);

  const dockLeft = sideDocked && dockSide === 'left';
  const dockRight = sideDocked && dockSide === 'right';
  const currentPageStrokeCount = strokes.filter((s) => s.pageNumber === currentPage).length;

  const currentSlide: PptxSlideData | null =
    isPptxPresentation && pptxData ? pptxData.slides[currentPage - 1] || pptxData.slides[0] : null;

  const padH = isReaderFullscreen ? 16 : 24;
  const padV = isPptxPresentation ? (enableAnnotations ? (isReaderFullscreen ? 18 : 22) : 62) : 28;
  const availW = Math.max(240, stageSize.width - padH);
  const availH = Math.max(180, stageSize.height - padV);
  const deckAspect = pptxData?.aspectRatio || 16 / 9;
  const fitSlideBaseW =
    availW / availH > deckAspect ? availH * deckAspect : availW;
  const slideW = Math.max(240, Math.round(fitSlideBaseW * (zoomPercent / 100)));
  const slideH = Math.max(160, Math.round(slideW / deckAspect));
  const ptScale = pptxData ? slideW / pptxData.slideWidthPt : 1;

  const imgAspect =
    imgNaturalSize && imgNaturalSize.w > 0 && imgNaturalSize.h > 0
      ? imgNaturalSize.w / imgNaturalSize.h
      : null;
  const fitImgBaseW = imgAspect
    ? availW / availH > imgAspect
      ? availH * imgAspect
      : availW
    : null;
  const imgW = fitImgBaseW ? Math.max(140, Math.round(fitImgBaseW * (zoomPercent / 100))) : null;
  const imgH = imgW && imgAspect ? Math.max(100, Math.round(imgW / imgAspect)) : null;

  const filterAndRotateStyle: React.CSSProperties = {
    ...(visualTheme.filter ? { filter: visualTheme.filter } : {}),
    ...(customPrefs.rotation !== 0 ? { transform: `rotate(${customPrefs.rotation}deg)` } : {}),
  };

  return (
    <div
      className={`relative flex-1 w-full h-full flex ${sideDocked ? 'flex-row' : 'flex-col'} overflow-hidden ${
        visualTheme.bgClass
      }`}
    >
      {enableAnnotations && (
        <AnnotationDockToolbar
          effectiveDarkMode={effectiveDarkMode}
          isSideDocked={sideDocked}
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
          enableTextSelection={!isPptxPresentation && fileCategory !== 'image'}
          currentPage={currentPage}
          totalPages={totalPages}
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
            repaintCurrentCanvas();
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
          onExportAnnotatedPdf={
            isPptxPresentation || fileCategory === 'image'
              ? () => void exportAnnotatedSnapshotPdf()
              : undefined
          }
          exportLabel={isPptxPresentation ? 'Export Slides PDF' : 'Export Annotated PDF'}
          pageLabelNoun={pageNoun}
          showRotationControl={true}
        />
      )}

      {/* Main Content Stage */}
      <div
        ref={viewportRef}
        className={`relative z-0 flex-1 min-w-0 w-full h-full overflow-auto flex flex-col ${
          dockLeft ? 'order-2' : dockRight ? 'order-1' : ''
        } ${visualTheme.bgClass}`}
      >
        {isPptxPresentation && currentSlide ? (
          <div className="flex-1 w-full min-h-full flex flex-col items-center justify-center p-2 sm:p-3 gap-2">
            {/* Single Slide Frame scaled to fit full screen */}
            <div
              style={{ width: slideW, height: slideH }}
              className="relative shrink-0 rounded-xl shadow-2xl border border-black/15 overflow-hidden bg-white"
            >
              <div
                style={{
                  backgroundColor: currentSlide.backgroundHex || '#ffffff',
                  backgroundImage: currentSlide.backgroundImageUrl
                    ? `url("${currentSlide.backgroundImageUrl}")`
                    : currentSlide.backgroundGradientCss,
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                  ...(currentSlide.isDarkBackground && customPrefs.theme === 'default' && darkMode
                    ? {
                        ...(customPrefs.rotation !== 0
                          ? { transform: `rotate(${customPrefs.rotation}deg)` }
                          : {}),
                      }
                    : filterAndRotateStyle),
                }}
                className="w-full h-full relative overflow-hidden"
              >
                {currentSlide.elements.map((el, idx) => {
                  if (el.kind === 'image') {
                    return (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        key={idx}
                        src={el.src}
                        alt=""
                        draggable={false}
                        style={{
                          position: 'absolute',
                          left: `${el.xPct}%`,
                          top: `${el.yPct}%`,
                          width: `${el.wPct}%`,
                          height: `${el.hPct}%`,
                          objectFit: el.stretchFill ? 'fill' : 'contain',
                          transform: el.rotationDeg ? `rotate(${el.rotationDeg}deg)` : undefined,
                          transformOrigin: 'center center',
                        }}
                      />
                    );
                  }
                  if (el.kind === 'table') {
                    return (
                      <div
                        key={idx}
                        style={{
                          position: 'absolute',
                          left: `${el.xPct}%`,
                          top: `${el.yPct}%`,
                          width: `${el.wPct}%`,
                          height: `${el.hPct}%`,
                          fontSize: `${Math.max(10, Math.round(12 * ptScale))}px`,
                        }}
                        className="overflow-auto border border-slate-300 bg-white/95 text-slate-900 rounded"
                      >
                        <table className="w-full h-full border-collapse table-fixed">
                          {el.colWidthsPct && el.colWidthsPct.length > 0 && (
                            <colgroup>
                              {el.colWidthsPct.map((cw, ci) => (
                                <col key={ci} style={{ width: `${cw}%` }} />
                              ))}
                            </colgroup>
                          )}
                          <tbody>
                            {el.rows.map((row, ri) => (
                              <tr key={ri}>
                                {row.map((cell, ci) => (
                                  <td
                                    key={ci}
                                    style={{
                                      backgroundColor:
                                        cell.fillHex || (el.firstRowBold && ri === 0 ? '#f1f5f9' : undefined),
                                      color: cell.textColorHex || '#0f172a',
                                      fontWeight: cell.bold ? 700 : 500,
                                      textAlign: cell.align || 'left',
                                    }}
                                    className="border border-slate-300 px-1.5 py-1 align-middle break-words"
                                  >
                                    {cell.text}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  }
                  if (el.shapeGeom === 'line') {
                    const x1 = el.flipH ? '100%' : '0%';
                    const y1 = el.flipV ? '100%' : '0%';
                    const x2 = el.flipH ? '0%' : '100%';
                    const y2 = el.flipV ? '0%' : '100%';
                    const lineColor = el.strokeHex || '#334155';
                    const markerId = `ppt_arr_${idx}_${currentSlide.slideNumber}`;
                    return (
                      <svg
                        key={idx}
                        style={{
                          position: 'absolute',
                          left: `${el.xPct}%`,
                          top: `${el.yPct}%`,
                          width: `${Math.max(0.5, el.wPct)}%`,
                          height: `${Math.max(0.5, el.hPct)}%`,
                          overflow: 'visible',
                          transform: el.rotationDeg ? `rotate(${el.rotationDeg}deg)` : undefined,
                          transformOrigin: 'center center',
                        }}
                      >
                        {(el.arrowStart || el.arrowEnd) && (
                          <defs>
                            <marker
                              id={markerId}
                              viewBox="0 0 10 10"
                              refX="8"
                              refY="5"
                              markerWidth="6"
                              markerHeight="6"
                              orient="auto-start-reverse"
                            >
                              <path d="M 0 1 L 10 5 L 0 9 z" fill={lineColor} />
                            </marker>
                          </defs>
                        )}
                        <line
                          x1={x1}
                          y1={y1}
                          x2={x2}
                          y2={y2}
                          stroke={lineColor}
                          strokeWidth={Math.max(1.5, (el.strokeWidthPt || 1.5) * ptScale)}
                          markerStart={el.arrowStart ? `url(#${markerId})` : undefined}
                          markerEnd={el.arrowEnd ? `url(#${markerId})` : undefined}
                        />
                      </svg>
                    );
                  }
                  const borderRadius =
                    el.shapeGeom === 'ellipse'
                      ? '9999px'
                      : el.shapeGeom === 'roundRect'
                      ? `${Math.max(4, Math.round(10 * ptScale))}px`
                      : undefined;
                  const vAlignClass =
                    el.verticalAlign === 'middle'
                      ? 'justify-center'
                      : el.verticalAlign === 'bottom'
                      ? 'justify-end'
                      : 'justify-start';
                  return (
                    <div
                      key={idx}
                      style={{
                        position: 'absolute',
                        left: `${el.xPct}%`,
                        top: `${el.yPct}%`,
                        width: `${el.wPct}%`,
                        height: `${el.hPct}%`,
                        backgroundColor: el.fillHex || 'transparent',
                        backgroundImage: el.fillGradientCss,
                        border: el.strokeHex
                          ? `${Math.max(1, Math.round((el.strokeWidthPt || 1.2) * ptScale))}px solid ${el.strokeHex}`
                          : undefined,
                        borderRadius,
                        transform: el.rotationDeg ? `rotate(${el.rotationDeg}deg)` : undefined,
                        transformOrigin: 'center center',
                        padding: `${Math.max(2, Math.round(4 * ptScale))}px ${Math.max(4, Math.round(7 * ptScale))}px`,
                      }}
                      className={`flex flex-col ${vAlignClass} overflow-visible leading-snug text-slate-900`}
                    >
                      {el.paragraphs.map((p, pi) => (
                        <div
                          key={pi}
                          style={{
                            textAlign: p.align,
                            paddingLeft: p.level > 0 ? `${Math.round(p.level * 14 * ptScale)}px` : undefined,
                            marginBottom: `${Math.max(2, Math.round(4 * ptScale))}px`,
                          }}
                          className="break-words whitespace-pre-wrap"
                        >
                          {p.bullet && (
                            <span
                              style={{
                                fontSize: `${Math.max(10, Math.round((p.runs[0]?.fontSizePt || 16) * ptScale))}px`,
                                color: p.runs[0]?.colorHex || '#0f172a',
                              }}
                              className="mr-1.5 font-semibold"
                            >
                              {p.bullet}
                            </span>
                          )}
                          {p.runs.map((r, ri) => {
                            if (r.text === '\n') return <br key={ri} />;
                            const fs = Math.max(9, Math.round((r.fontSizePt || 16) * ptScale));
                            return (
                              <span
                                key={ri}
                                style={{
                                  fontSize: `${fs}px`,
                                  fontWeight: r.bold ? 700 : 500,
                                  fontStyle: r.italic ? 'italic' : undefined,
                                  textDecoration: r.underline ? 'underline' : undefined,
                                  color: r.colorHex || '#0f172a',
                                }}
                              >
                                {r.text}
                              </span>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>

              {enableAnnotations && (
                <>
                  <canvas
                    ref={annCanvasRef}
                    onPointerDown={(e) =>
                      handleAnnotationPointerDown(currentPage, e, () => repaintCurrentCanvas(), false)
                    }
                    onPointerMove={(e) =>
                      handleAnnotationPointerMove(currentPage, e, () => repaintCurrentCanvas(), false)
                    }
                    onPointerUp={(e) =>
                      finishActiveStroke(currentPage, e, () => repaintCurrentCanvas())
                    }
                    onPointerCancel={(e) =>
                      cancelActiveStroke(currentPage, e, () => repaintCurrentCanvas())
                    }
                    style={{ touchAction: activeTool === 'scroll' ? 'auto' : 'none' }}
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
                  {textEditor && textEditor.pageNumber === currentPage && (
                    <FloatingTextNoteEditor
                      textEditor={textEditor}
                      rotation={0}
                      effectiveDarkMode={effectiveDarkMode}
                      onChangeValue={(val) =>
                        setTextEditor((prev) => (prev ? { ...prev, value: val } : null))
                      }
                      onCancel={() => setTextEditor(null)}
                      onCommit={() => commitTextNote(() => repaintCurrentCanvas())}
                    />
                  )}
                </>
              )}
            </div>

            {!enableAnnotations && totalPages > 1 && (
              <div
                className={`shrink-0 inline-flex items-center gap-2 rounded-2xl px-2.5 py-1 border shadow-lg select-none ${
                  effectiveDarkMode
                    ? 'bg-zinc-950/95 border-zinc-800 text-zinc-100'
                    : 'bg-white/95 border-slate-200 text-slate-800'
                }`}
              >
                <button
                  type="button"
                  onClick={() => jumpToPage(currentPage - 1)}
                  disabled={currentPage <= 1}
                  className="p-1.5 rounded-xl disabled:opacity-40 cursor-pointer"
                  aria-label="Previous Slide"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-1.5 text-xs font-bold tabular-nums">
                  {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => jumpToPage(currentPage + 1)}
                  disabled={currentPage >= totalPages}
                  className="p-1.5 rounded-xl bg-indigo-600 text-white disabled:opacity-40 cursor-pointer"
                  aria-label="Next Slide"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        ) : fileCategory === 'image' && imageSrc ? (
          <div className="relative flex-1 w-full min-h-full flex items-center justify-center p-3 overflow-auto">
            <div
              style={
                imgW && imgH
                  ? { width: imgW, height: imgH }
                  : { maxWidth: '100%' }
              }
              className="relative inline-flex items-center justify-center shrink-0"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={imageSrc}
                alt={imageAlt || docTitle || 'Document Image'}
                draggable={false}
                onLoad={(e) => {
                  const target = e.currentTarget;
                  if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                    setImgNaturalSize({ w: target.naturalWidth, h: target.naturalHeight });
                  }
                  onImageLoad?.();
                }}
                onError={onImageError}
                style={filterAndRotateStyle}
                className={
                  imgW && imgH
                    ? 'w-full h-full object-contain rounded-lg shadow-xl select-none'
                    : 'max-w-full max-h-[calc(100vh-8rem)] w-auto h-auto object-contain rounded-lg shadow-xl select-none'
                }
              />
              {enableAnnotations && (
                <>
                  <canvas
                    ref={annCanvasRef}
                    onPointerDown={(e) =>
                      handleAnnotationPointerDown(1, e, () => repaintCurrentCanvas(), false)
                    }
                    onPointerMove={(e) =>
                      handleAnnotationPointerMove(1, e, () => repaintCurrentCanvas(), false)
                    }
                    onPointerUp={(e) => finishActiveStroke(1, e, () => repaintCurrentCanvas())}
                    onPointerCancel={(e) => cancelActiveStroke(1, e, () => repaintCurrentCanvas())}
                    style={{ touchAction: activeTool === 'scroll' ? 'auto' : 'none' }}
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
                  {textEditor && (
                    <FloatingTextNoteEditor
                      textEditor={textEditor}
                      rotation={0}
                      effectiveDarkMode={effectiveDarkMode}
                      onChangeValue={(val) =>
                        setTextEditor((prev) => (prev ? { ...prev, value: val } : null))
                      }
                      onCancel={() => setTextEditor(null)}
                      onCommit={() => commitTextNote(() => repaintCurrentCanvas())}
                    />
                  )}
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="relative flex-1 w-full h-full flex flex-col overflow-hidden">
            <div
              style={{
                ...(visualTheme.filter ? { filter: visualTheme.filter } : {}),
                ...(customPrefs.rotation !== 0 ? { transform: `rotate(${customPrefs.rotation}deg)` } : {}),
                zoom: zoomPercent !== 100 ? zoomPercent / 100 : undefined,
              }}
              className="flex-1 w-full h-full flex flex-col overflow-hidden"
            >
              {children}
            </div>

            {enableAnnotations && (
              <>
                <canvas
                  ref={annCanvasRef}
                  onPointerDown={(e) =>
                    handleAnnotationPointerDown(1, e, () => repaintCurrentCanvas(), false)
                  }
                  onPointerMove={(e) =>
                    handleAnnotationPointerMove(1, e, () => repaintCurrentCanvas(), false)
                  }
                  onPointerUp={(e) => finishActiveStroke(1, e, () => repaintCurrentCanvas())}
                  onPointerCancel={(e) => cancelActiveStroke(1, e, () => repaintCurrentCanvas())}
                  style={{ touchAction: activeTool === 'scroll' ? 'auto' : 'none' }}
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
                {textEditor && (
                  <FloatingTextNoteEditor
                    textEditor={textEditor}
                    rotation={0}
                    effectiveDarkMode={effectiveDarkMode}
                    onChangeValue={(val) =>
                      setTextEditor((prev) => (prev ? { ...prev, value: val } : null))
                    }
                    onCancel={() => setTextEditor(null)}
                    onCommit={() => commitTextNote(() => repaintCurrentCanvas())}
                  />
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
