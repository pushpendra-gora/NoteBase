'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  MessageSquareText,
} from 'lucide-react';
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
  const [showSpeakerNotes, setShowSpeakerNotes] = useState(false);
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
    setShowSpeakerNotes(false);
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

          for (const el of slide.elements) {
            const x = (el.xPct / 100) * slideW;
            const y = (el.yPct / 100) * slideH;
            const w = (el.wPct / 100) * slideW;
            const h = (el.hPct / 100) * slideH;
            if (el.kind === 'shape') {
              if (el.fillHex) {
                ctx.fillStyle = el.fillHex;
                ctx.fillRect(x, y, w, h);
              }
              if (el.strokeHex) {
                ctx.strokeStyle = el.strokeHex;
                ctx.lineWidth = 2;
                ctx.strokeRect(x, y, w, h);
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

  const padH = isReaderFullscreen ? 24 : 36;
  const padV = isPptxPresentation ? (isReaderFullscreen ? 68 : 78) : 28;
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
          <div className="flex-1 w-full min-h-full flex flex-col items-center justify-center p-3 sm:p-4 gap-3">
            {/* Single Slide Frame scaled to fit full screen */}
            <div
              style={{ width: slideW, height: slideH }}
              className="relative shrink-0 rounded-xl shadow-2xl border border-black/15 overflow-hidden bg-white"
            >
              <div
                style={{
                  backgroundColor: currentSlide.backgroundHex || '#ffffff',
                  ...filterAndRotateStyle,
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
                          objectFit: 'contain',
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
                        <table className="w-full border-collapse">
                          <tbody>
                            {el.rows.map((row, ri) => (
                              <tr key={ri} className={ri === 0 ? 'bg-slate-100 font-bold' : ''}>
                                {row.map((cell, ci) => (
                                  <td key={ci} className="border border-slate-300 px-1.5 py-1">
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  }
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
                        border: el.strokeHex ? `1.5px solid ${el.strokeHex}` : undefined,
                        padding: `${Math.max(2, Math.round(4 * ptScale))}px ${Math.max(4, Math.round(6 * ptScale))}px`,
                      }}
                      className="overflow-hidden leading-snug text-slate-900"
                    >
                      {el.paragraphs.map((p, pi) => (
                        <div
                          key={pi}
                          style={{
                            textAlign: p.align,
                            paddingLeft: p.level > 0 ? `${Math.round(p.level * 14 * ptScale)}px` : undefined,
                            marginBottom: `${Math.max(2, Math.round(4 * ptScale))}px`,
                          }}
                          className="break-words"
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
                            const fs = Math.max(10, Math.round((r.fontSizePt || 16) * ptScale));
                            return (
                              <span
                                key={ri}
                                style={{
                                  fontSize: `${fs}px`,
                                  fontWeight: r.bold ? 700 : 500,
                                  fontStyle: r.italic ? 'italic' : undefined,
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

            {/* Presentation Slide Navigation Controls (Next / Prev) */}
            <div
              className={`shrink-0 inline-flex items-center gap-2 rounded-2xl px-3 py-1.5 border shadow-lg select-none ${
                effectiveDarkMode
                  ? 'bg-zinc-950/95 border-zinc-800 text-zinc-100'
                  : 'bg-white/95 border-slate-200 text-slate-800'
              }`}
            >
              <button
                type="button"
                onClick={() => jumpToPage(currentPage - 1)}
                disabled={currentPage <= 1}
                className={`inline-flex items-center gap-1 px-3 py-1 rounded-xl text-xs font-semibold border disabled:opacity-40 cursor-pointer ${
                  effectiveDarkMode
                    ? 'bg-zinc-900 border-zinc-700 hover:bg-zinc-800'
                    : 'bg-slate-100 border-slate-200 hover:bg-slate-200'
                }`}
                title="Previous Slide (Left Arrow)"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Previous</span>
              </button>

              <span className="px-2 text-xs font-bold tabular-nums">
                Slide {currentPage} / {totalPages}
              </span>

              <button
                type="button"
                onClick={() => jumpToPage(currentPage + 1)}
                disabled={currentPage >= totalPages}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-40 cursor-pointer"
                title="Next Slide (Right Arrow)"
              >
                <span>Next</span>
                <ChevronRight className="w-4 h-4" />
              </button>

              {currentSlide.notesText && (
                <button
                  type="button"
                  onClick={() => setShowSpeakerNotes((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-semibold border cursor-pointer ${
                    showSpeakerNotes
                      ? 'bg-amber-500 border-amber-500 text-slate-950'
                      : effectiveDarkMode
                      ? 'bg-zinc-900 border-zinc-800 text-zinc-300'
                      : 'bg-slate-100 border-slate-200 text-slate-700'
                  }`}
                  title="Toggle Presenter Notes"
                >
                  <MessageSquareText className="w-3.5 h-3.5" />
                  <span>Notes</span>
                </button>
              )}
            </div>

            {showSpeakerNotes && currentSlide.notesText && (
              <div
                className={`max-w-3xl w-full rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
                  effectiveDarkMode
                    ? 'bg-zinc-900 border-zinc-800 text-zinc-200'
                    : 'bg-amber-50 border-amber-200 text-slate-800'
                }`}
              >
                <span className="font-bold mr-1.5">Speaker Notes:</span>
                {currentSlide.notesText}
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
