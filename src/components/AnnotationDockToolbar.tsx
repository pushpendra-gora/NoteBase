'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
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
  DEFAULT_CUSTOM_PREFS,
  HIGHLIGHTER_COLORS,
  MAX_HIGHLIGHTER_WIDTH,
  MAX_PEN_WIDTH,
  MAX_TEXT_SIZE,
  MIN_HIGHLIGHTER_WIDTH,
  MIN_PEN_WIDTH,
  MIN_TEXT_SIZE,
  PEN_COLORS,
  READING_THEME_OPTIONS,
  SHAPE_OPTIONS,
  isShapeTool,
  rotateNormPoint,
  type PendingTextEditor,
  type ShapeKind,
  type ToolPopupKind,
  type ViewerTool,
} from '@/lib/annotationHelpers';
import type { PdfViewerCustomPrefs } from '@/lib/offlineCache';

export interface AnnotationDockToolbarProps {
  effectiveDarkMode: boolean;
  isSideDocked: boolean;
  dockSide: 'left' | 'right';
  dockCollapsed: boolean;
  onToggleDockSide: () => void;
  onToggleDockCollapsed: () => void;
  onExitReaderFullscreen?: () => void;
  activeTool: ViewerTool;
  setActiveTool: (tool: ViewerTool) => void;
  activeShape: ShapeKind;
  setActiveShape: (shape: ShapeKind) => void;
  openToolPopup: ToolPopupKind | null;
  setOpenToolPopup: React.Dispatch<React.SetStateAction<ToolPopupKind | null>>;
  showCustomizeMenu: boolean;
  setShowCustomizeMenu: React.Dispatch<React.SetStateAction<boolean>>;
  highlighterColor: string;
  setHighlighterColor: (hex: string) => void;
  penColor: string;
  setPenColor: (id: string) => void;
  highlighterWidth: number;
  setHighlighterWidth: (val: number) => void;
  penWidth: number;
  setPenWidth: (val: number) => void;
  textFontSize: number;
  setTextFontSize: (val: number) => void;
  penOpacity: number;
  setPenOpacity: (val: number) => void;
  customPrefs: Required<PdfViewerCustomPrefs>;
  onUpdateCustomPrefs: (
    updater: (prev: Required<PdfViewerCustomPrefs>) => Required<PdfViewerCustomPrefs>
  ) => void;
  onRequestDarkMode?: (dark: boolean) => void;
  enableTextSelection?: boolean;
  currentPage: number;
  totalPages: number;
  pageInput: string;
  setPageInput: (val: string) => void;
  onJumpToPage: (page: number) => void;
  zoomPercent: number;
  onChangeZoom: (updater: number | ((prev: number) => number)) => void;
  canUndo: boolean;
  onUndo: () => void;
  canRedo: boolean;
  onRedo: () => void;
  strokesCount: number;
  currentPageStrokeCount: number;
  confirmClearAll: boolean;
  setConfirmClearAll: (val: boolean) => void;
  onClearPage: () => void;
  onClearAll: () => void;
  docId?: string;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  onSaveOffline: () => void;
  isExportingPdf?: boolean;
  onExportAnnotatedPdf?: () => void;
  exportLabel?: string;
  pageLabelNoun?: 'Page' | 'Slide';
  showRotationControl?: boolean;
}

export function AnnotationDockToolbar({
  effectiveDarkMode,
  isSideDocked,
  dockSide,
  dockCollapsed,
  onToggleDockSide,
  onToggleDockCollapsed,
  onExitReaderFullscreen,
  activeTool,
  setActiveTool,
  activeShape,
  setActiveShape,
  openToolPopup,
  setOpenToolPopup,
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
  customPrefs,
  onUpdateCustomPrefs,
  onRequestDarkMode,
  enableTextSelection = false,
  currentPage,
  totalPages,
  pageInput,
  setPageInput,
  onJumpToPage,
  zoomPercent,
  onChangeZoom,
  canUndo,
  onUndo,
  canRedo,
  onRedo,
  strokesCount,
  currentPageStrokeCount,
  confirmClearAll,
  setConfirmClearAll,
  onClearPage,
  onClearAll,
  docId,
  saveState,
  onSaveOffline,
  isExportingPdf = false,
  onExportAnnotatedPdf,
  exportLabel = 'Export Annotated PDF',
  pageLabelNoun = 'Page',
  showRotationControl = true,
}: AnnotationDockToolbarProps) {
  const dockLeft = isSideDocked && dockSide === 'left';
  const dockRight = isSideDocked && dockSide === 'right';

  const highlighterMenuRef = useRef<HTMLDivElement>(null);
  const penMenuRef = useRef<HTMLDivElement>(null);
  const shapesMenuRef = useRef<HTMLDivElement>(null);
  const textMenuRef = useRef<HTMLDivElement>(null);
  const customizeMenuRef = useRef<HTMLDivElement>(null);

  const [popupFixedPos, setPopupFixedPos] = useState<{
    left: number;
    top: number;
    maxHeight: number;
    width: number;
  } | null>(null);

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
    const handleDismissOnBlurOrResize = () => {
      setOpenToolPopup(null);
      setShowCustomizeMenu(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    window.addEventListener('keydown', handleEsc);
    window.addEventListener('blur', handleDismissOnBlurOrResize);
    window.addEventListener('resize', handleDismissOnBlurOrResize);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      window.removeEventListener('keydown', handleEsc);
      window.removeEventListener('blur', handleDismissOnBlurOrResize);
      window.removeEventListener('resize', handleDismissOnBlurOrResize);
    };
  }, [openToolPopup, showCustomizeMenu, setOpenToolPopup, setShowCustomizeMenu]);

  const activePenSwatchHex =
    penColor === 'auto-ink'
      ? effectiveDarkMode
        ? '#f8fafc'
        : '#0f172a'
      : PEN_COLORS.find((c) => c.id === penColor)?.[effectiveDarkMode ? 'darkHex' : 'lightHex'] ||
        penColor;

  const computeClampedPopupPos = (
    anchorEl: HTMLElement | null,
    desiredWidth: number,
    estHeight: number
  ) => {
    if (!anchorEl || typeof window === 'undefined') return null;
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(desiredWidth, vw - margin * 2);
    const maxHeight = Math.max(180, vh - margin * 2);
    const rect = anchorEl.getBoundingClientRect();
    let left: number;
    let top: number;
    if (isSideDocked) {
      left = dockLeft ? rect.right + 10 : rect.left - width - 10;
      left = Math.max(margin, Math.min(vw - width - margin, left));
      top = Math.max(margin, Math.min(vh - Math.min(estHeight, maxHeight) - margin, rect.top));
    } else {
      left = Math.max(margin, Math.min(vw - width - margin, rect.left));
      top = rect.bottom + 8;
      if (top + Math.min(estHeight, maxHeight) > vh - margin) {
        top = Math.max(margin, vh - Math.min(estHeight, maxHeight) - margin);
      }
    }
    return { left, top, maxHeight, width };
  };

  const toolPopupStyle: React.CSSProperties = popupFixedPos
    ? {
        position: 'fixed',
        left: `${popupFixedPos.left}px`,
        top: `${popupFixedPos.top}px`,
        width: `${popupFixedPos.width}px`,
        maxHeight: `${popupFixedPos.maxHeight}px`,
        touchAction: 'auto',
      }
    : { touchAction: 'auto' };

  const toolPopupSurfaceClass = `fixed overflow-y-auto rounded-2xl border p-3 shadow-2xl z-50 space-y-3 ${
    effectiveDarkMode
      ? 'bg-zinc-950 border-zinc-800 text-zinc-100'
      : '!bg-white !border-slate-200 !text-slate-800'
  }`;

  const selectAndTogglePopup = (tool: ViewerTool, popup: ToolPopupKind) => {
    setShowCustomizeMenu(false);
    const isAlreadyActive =
      popup === 'shapes' ? isShapeTool(activeTool) : activeTool === tool;
    const anchorEl =
      popup === 'highlighter'
        ? highlighterMenuRef.current
        : popup === 'pen'
        ? penMenuRef.current
        : popup === 'shapes'
        ? shapesMenuRef.current
        : textMenuRef.current;
    const estH = popup === 'shapes' ? 355 : popup === 'pen' ? 275 : 230;
    if (!isAlreadyActive) {
      setActiveTool(tool);
      setPopupFixedPos(computeClampedPopupPos(anchorEl, 256, estH));
      setOpenToolPopup(popup);
    } else {
      setOpenToolPopup((prev) => {
        const next = prev === popup ? null : popup;
        if (next) setPopupFixedPos(computeClampedPopupPos(anchorEl, 256, estH));
        return next;
      });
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

  if (isSideDocked && dockCollapsed) {
    return (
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
          onClick={onToggleDockCollapsed}
          className="w-8 h-8 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center shadow-sm transition-colors cursor-pointer"
          title="Expand Tools"
          aria-label="Expand Tools"
        >
          {dockRight ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>

        <button
          type="button"
          onClick={onToggleDockCollapsed}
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
          onClick={onToggleDockSide}
          className={`w-8 h-8 rounded-xl flex items-center justify-center border transition-colors cursor-pointer ${
            effectiveDarkMode
              ? 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800 hover:text-white'
              : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
          }`}
          title={dockRight ? 'Move tools to Left side' : 'Move tools to Right side'}
          aria-label={dockRight ? 'Move tools to Left side' : 'Move tools to Right side'}
        >
          {dockRight ? <PanelLeft className="w-3.5 h-3.5" /> : <PanelRight className="w-3.5 h-3.5" />}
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

        {totalPages > 1 && (
          <div className="flex flex-col items-center gap-1 pt-1 border-t border-current/15 w-full">
            <button
              type="button"
              onClick={() => onJumpToPage(currentPage - 1)}
              disabled={currentPage <= 1}
              className={`w-8 h-7 rounded-lg flex items-center justify-center border disabled:opacity-35 cursor-pointer ${
                effectiveDarkMode
                  ? 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:bg-zinc-800'
                  : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
              }`}
              title={`Previous ${pageLabelNoun}`}
              aria-label={`Previous ${pageLabelNoun}`}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="text-[9px] font-bold tabular-nums opacity-75">
              {currentPage}/{totalPages}
            </span>
            <button
              type="button"
              onClick={() => onJumpToPage(currentPage + 1)}
              disabled={currentPage >= totalPages}
              className="w-8 h-7 rounded-lg flex items-center justify-center bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-35 cursor-pointer"
              title={`Next ${pageLabelNoun}`}
              aria-label={`Next ${pageLabelNoun}`}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      style={{ touchAction: 'pan-x pan-y' }}
      className={`relative shrink-0 select-none z-40 ${
        isSideDocked
          ? `${
              dockLeft ? 'order-1 border-r' : 'order-2 border-l'
            } w-[156px] h-full px-2 py-2.5 flex flex-col justify-between gap-2 overflow-y-auto overflow-x-hidden`
          : 'px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2'
      } ${
        effectiveDarkMode
          ? 'bg-zinc-950 border-zinc-800 text-zinc-100'
          : '!bg-white !border-slate-200 !text-slate-800'
      }`}
    >
      {/* Tools Section */}
      <div
        className={isSideDocked ? 'flex flex-col gap-1.5 w-full' : 'flex flex-wrap items-center gap-1.5'}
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
                  onClick={onToggleDockCollapsed}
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
                onClick={onToggleDockSide}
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
                  onClick={onToggleDockCollapsed}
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
            title="Select & Copy Text / Scroll"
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
              <div style={toolPopupStyle} className={toolPopupSurfaceClass}>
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
              <div style={toolPopupStyle} className={toolPopupSurfaceClass}>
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
              <div style={toolPopupStyle} className={toolPopupSurfaceClass}>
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
              <div style={toolPopupStyle} className={toolPopupSurfaceClass}>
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
              setOpenToolPopup(null);
              setShowCustomizeMenu((v) => {
                const next = !v;
                if (next) {
                  setPopupFixedPos(computeClampedPopupPos(customizeMenuRef.current, 320, 560));
                }
                return next;
              });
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
            title="Customize Reading Theme, Brightness, Contrast & Export"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span>Customize</span>
          </button>

          {showCustomizeMenu && (
            <div
              style={
                popupFixedPos
                  ? {
                      position: 'fixed',
                      left: `${popupFixedPos.left}px`,
                      top: `${popupFixedPos.top}px`,
                      width: `${popupFixedPos.width}px`,
                      maxHeight: `${popupFixedPos.maxHeight}px`,
                      touchAction: 'auto',
                    }
                  : { touchAction: 'auto' }
              }
              className={`fixed overflow-y-auto rounded-2xl border p-3.5 shadow-2xl z-50 space-y-3 ${
                effectiveDarkMode
                  ? 'bg-zinc-950 border-zinc-800 text-zinc-100'
                  : '!bg-white !border-slate-200 !text-slate-800'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider opacity-75">
                  Customize (Offline Saved)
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
                          onUpdateCustomPrefs((p) => ({ ...p, theme: t.id }));
                          if (typeof t.forceDark === 'boolean') {
                            onRequestDarkMode?.(t.forceDark);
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
                    onUpdateCustomPrefs((p) => ({ ...p, brightness: Number(e.target.value) }))
                  }
                  style={{ touchAction: 'none' }}
                  className="w-full accent-indigo-500 cursor-pointer"
                />
              </div>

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
                    onUpdateCustomPrefs((p) => ({ ...p, contrast: Number(e.target.value) }))
                  }
                  style={{ touchAction: 'none' }}
                  className="w-full accent-indigo-500 cursor-pointer"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-current/10">
                {showRotationControl && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateCustomPrefs((p) => ({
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
                )}

                <button
                  type="button"
                  onClick={() => onUpdateCustomPrefs(() => ({ ...DEFAULT_CUSTOM_PREFS }))}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border cursor-pointer ${
                    showRotationControl ? '' : 'flex-1 '
                  }${
                    effectiveDarkMode
                      ? 'bg-zinc-900 border-zinc-800 hover:bg-zinc-800'
                      : '!bg-slate-100 !border-slate-200 !text-slate-800 hover:!bg-slate-200'
                  }`}
                >
                  Reset View
                </button>
              </div>

              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  disabled={currentPageStrokeCount === 0}
                  onClick={onClearPage}
                  className={`w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border disabled:opacity-40 cursor-pointer ${
                    effectiveDarkMode
                      ? 'bg-zinc-900 border-zinc-800 text-rose-400 hover:bg-zinc-800'
                      : '!bg-rose-50 !border-rose-200 !text-rose-700 hover:!bg-rose-100'
                  }`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    Clear {pageLabelNoun} {currentPage} Annotations ({currentPageStrokeCount})
                  </span>
                </button>

                {onExportAnnotatedPdf && (
                  <button
                    type="button"
                    disabled={isExportingPdf || totalPages === 0}
                    onClick={onExportAnnotatedPdf}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 cursor-pointer"
                  >
                    {isExportingPdf ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>{isExportingPdf ? 'Exporting...' : exportLabel}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Utilities Section */}
      <div
        className={isSideDocked ? 'flex flex-col gap-1.5 w-full' : 'flex flex-wrap items-center gap-1.5'}
      >
        {totalPages > 1 && (
          <div
            className={`${
              isSideDocked ? 'w-full justify-between' : ''
            } inline-flex items-center rounded-xl p-0.5 border ${
              effectiveDarkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-100 border-slate-200'
            }`}
          >
            <button
              type="button"
              onClick={() => onJumpToPage(currentPage - 1)}
              disabled={currentPage <= 1}
              className="p-1 rounded-lg disabled:opacity-40 cursor-pointer hover:bg-black/10"
              title={`Previous ${pageLabelNoun}`}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = Number(pageInput);
                if (Number.isFinite(parsed)) onJumpToPage(parsed);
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
                  if (Number.isFinite(parsed) && parsed >= 1) onJumpToPage(parsed);
                  else setPageInput(String(currentPage));
                }}
                className="w-7 text-center bg-transparent focus:outline-none font-bold select-text"
                aria-label={`Current ${pageLabelNoun}`}
              />
              <span className="opacity-60">/ {totalPages}</span>
            </form>
            <button
              type="button"
              onClick={() => onJumpToPage(currentPage + 1)}
              disabled={currentPage >= totalPages}
              className="p-1 rounded-lg disabled:opacity-40 cursor-pointer hover:bg-black/10"
              title={`Next ${pageLabelNoun}`}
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
            onClick={() => onChangeZoom((z) => Math.max(50, z - 25))}
            disabled={zoomPercent <= 50}
            className="p-1.5 rounded-lg disabled:opacity-40 cursor-pointer hover:bg-black/10"
            title="Zoom Out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onChangeZoom(100)}
            className="px-2 text-[11px] font-bold tabular-nums cursor-pointer"
            title="Reset Zoom to 100%"
          >
            {zoomPercent}%
          </button>
          <button
            type="button"
            onClick={() => onChangeZoom((z) => Math.min(250, z + 25))}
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
            onClick={onUndo}
            disabled={!canUndo}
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
            onClick={onRedo}
            disabled={!canRedo}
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
              onClick={onClearAll}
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
              if (strokesCount > 0) setConfirmClearAll(true);
            }}
            disabled={strokesCount === 0}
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
          onClick={onSaveOffline}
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
  );
}

export function FloatingTextNoteEditor({
  textEditor,
  rotation = 0,
  effectiveDarkMode,
  onChangeValue,
  onCancel,
  onCommit,
}: {
  textEditor: PendingTextEditor;
  rotation?: number;
  effectiveDarkMode: boolean;
  onChangeValue: (val: string) => void;
  onCancel: () => void;
  onCommit: () => void;
}) {
  const screenNotePt = rotateNormPoint({ x: textEditor.xNorm, y: textEditor.yNorm }, rotation);
  const editorPosStyle: React.CSSProperties = {
    ...(screenNotePt.x > 0.55
      ? { right: '8px' }
      : { left: `${Math.max(2, Math.min(55, screenNotePt.x * 100))}%` }),
    ...(screenNotePt.y > 0.72
      ? { bottom: '8px' }
      : { top: `${Math.max(2, Math.min(72, screenNotePt.y * 100))}%` }),
    maxWidth: 'calc(100% - 16px)',
  };
  return (
    <div
      style={editorPosStyle}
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
        onChange={(e) => onChangeValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onCommit();
          } else if (e.key === 'Escape') {
            onCancel();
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
          onClick={onCancel}
          className={`px-2 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
            effectiveDarkMode ? 'bg-zinc-800 text-zinc-300' : 'bg-slate-100 text-slate-700'
          }`}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onCommit}
          className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold cursor-pointer"
        >
          Save Note
        </button>
      </div>
    </div>
  );
}
