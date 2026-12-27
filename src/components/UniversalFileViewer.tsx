'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildEffectiveFilter } from '@/lib/annotationHelpers';
import { useAnnotationWorkspace } from '@/hooks/useAnnotationWorkspace';
import { AnnotationDockToolbar, FloatingTextNoteEditor } from './AnnotationDockToolbar';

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

  const currentPage = 1;
  const totalPages = 1;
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
    setPageInput('1');
    setZoomPercent(100);
    setImgNaturalSize(null);
  }, [docId]);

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
  }, [sideDocked, dockCollapsed]);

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

  const exportAnnotatedSnapshotPdf = useCallback(async () => {
    if (isExportingPdf) return;
    setIsExportingPdf(true);
    try {
      const { PDFDocument } = await import('pdf-lib');
      const { drawSmoothStroke } = await import('@/lib/annotationHelpers');
      const outDoc = await PDFDocument.create();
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
  }, [isExportingPdf, effectiveDarkMode, fileCategory, imageSrc, currentPage, docTitle, strokesRef]);

  const dockLeft = sideDocked && dockSide === 'left';
  const dockRight = sideDocked && dockSide === 'right';
  const currentPageStrokeCount = strokes.filter((s) => s.pageNumber === currentPage).length;

  const padH = isReaderFullscreen ? 16 : 24;
  const padV = 28;
  const availW = Math.max(240, stageSize.width - padH);
  const availH = Math.max(180, stageSize.height - padV);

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
          enableTextSelection={fileCategory !== 'image'}
          currentPage={currentPage}
          totalPages={totalPages}
          pageInput={pageInput}
          setPageInput={setPageInput}
          onJumpToPage={() => {}}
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
            fileCategory === 'image' ? () => void exportAnnotatedSnapshotPdf() : undefined
          }
          exportLabel="Export Annotated PDF"
          pageLabelNoun="Page"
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
        {fileCategory === 'image' && imageSrc ? (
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
