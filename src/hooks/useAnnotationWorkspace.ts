'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_CUSTOM_PREFS,
  DEFAULT_HIGHLIGHTER_WIDTH,
  DEFAULT_PEN_WIDTH,
  DEFAULT_TEXT_SIZE,
  MAX_TEXT_SIZE,
  MIN_TEXT_SIZE,
  READING_THEME_OPTIONS,
  drawSmoothStroke,
  getNormalizedCanvasPoint,
  isShapeTool,
  strokeHitTest,
  transformStrokeForRotation,
  unrotateNormPoint,
  type PendingTextEditor,
  type ShapeKind,
  type ToolPopupKind,
  type ViewerTool,
} from '@/lib/annotationHelpers';
import {
  loadLocalPdfWorkspace,
  saveLocalPdfWorkspace,
  type PdfInkStroke,
  type PdfViewerCustomPrefs,
} from '@/lib/offlineCache';

export function useAnnotationWorkspace({
  docId,
  enableAnnotations,
  isReaderFullscreen,
  onRequestDarkMode,
}: {
  docId?: string;
  enableAnnotations: boolean;
  isReaderFullscreen: boolean;
  onRequestDarkMode?: (dark: boolean) => void;
}) {
  const [activeTool, setActiveTool] = useState<ViewerTool>('scroll');
  const [activeShape, setActiveShape] = useState<ShapeKind>('rect');
  const [openToolPopup, setOpenToolPopup] = useState<ToolPopupKind | null>(null);
  const [dockSide, setDockSide] = useState<'left' | 'right'>('right');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [showCustomizeMenu, setShowCustomizeMenu] = useState(false);
  const [highlighterColor, setHighlighterColor] = useState<string>('#facc15');
  const [penColor, setPenColor] = useState<string>('#ef4444');
  const [highlighterWidth, setHighlighterWidth] = useState<number>(DEFAULT_HIGHLIGHTER_WIDTH);
  const [penWidth, setPenWidth] = useState<number>(DEFAULT_PEN_WIDTH);
  const [textFontSize, setTextFontSize] = useState<number>(DEFAULT_TEXT_SIZE);
  const [penOpacity, setPenOpacity] = useState<number>(1);
  const [strokes, setStrokes] = useState<PdfInkStroke[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [customPrefs, setCustomPrefs] = useState<Required<PdfViewerCustomPrefs>>(DEFAULT_CUSTOM_PREFS);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [textEditor, setTextEditor] = useState<PendingTextEditor | null>(null);

  const strokesRef = useRef<PdfInkStroke[]>([]);
  strokesRef.current = strokes;
  const undoHistoryRef = useRef<PdfInkStroke[][]>([]);
  const redoHistoryRef = useRef<PdfInkStroke[][]>([]);
  const erasedInGestureRef = useRef<boolean>(false);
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
  const initialLoadDoneRef = useRef<boolean>(false);
  const userClearedBeforeLoadRef = useRef<boolean>(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafDrawRef = useRef<number | null>(null);

  const onRequestDarkModeRef = useRef(onRequestDarkMode);
  onRequestDarkModeRef.current = onRequestDarkMode;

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
      let strokesToPersist = targetStrokes;
      if (
        currentDocIdRef.current === targetDocId &&
        !initialLoadDoneRef.current &&
        !hasUserEditedStrokesRef.current &&
        !userClearedBeforeLoadRef.current
      ) {
        try {
          const existing = await loadLocalPdfWorkspace(targetDocId);
          if (existing.strokes.length > 0 && !userClearedBeforeLoadRef.current) {
            strokesToPersist = existing.strokes;
          }
        } catch {}
      }
      const ok = await saveLocalPdfWorkspace(targetDocId, strokesToPersist, targetPrefs);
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

  // Load saved workspace whenever docId changes
  useEffect(() => {
    let cancelled = false;
    activeDraftRef.current = null;
    activePointerIdRef.current = null;
    isErasingRef.current = false;
    strokeRevisionRef.current = 0;
    savedRevisionRef.current = 0;
    hasUserEditedStrokesRef.current = false;
    hasUserEditedPrefsRef.current = false;
    initialLoadDoneRef.current = false;
    userClearedBeforeLoadRef.current = false;
    setConfirmClearAll(false);
    setOpenToolPopup(null);
    setShowCustomizeMenu(false);
    setTextEditor(null);
    undoHistoryRef.current = [];
    redoHistoryRef.current = [];
    erasedInGestureRef.current = false;
    setCanUndo(false);
    setCanRedo(false);
    setStrokes([]);
    setCustomPrefs(DEFAULT_CUSTOM_PREFS);
    customPrefsRef.current = DEFAULT_CUSTOM_PREFS;
    setSaveState('idle');

    if (!enableAnnotations || !docId) {
      return;
    }

    const targetDocId = docId;
    void loadLocalPdfWorkspace(targetDocId).then((loaded) => {
      if (cancelled || currentDocIdRef.current !== targetDocId) return;
      initialLoadDoneRef.current = true;

      let resolvedStrokes = loaded.strokes;
      if (userClearedBeforeLoadRef.current) {
        resolvedStrokes = strokesRef.current;
        scheduleAutoSaveRef.current(resolvedStrokes, customPrefsRef.current);
      } else if (hasUserEditedStrokesRef.current) {
        if (loaded.strokes.length > 0) {
          const seenIds = new Set(loaded.strokes.map((s) => s.id));
          const extraUserStrokes = strokesRef.current.filter((s) => !seenIds.has(s.id));
          resolvedStrokes = [...loaded.strokes, ...extraUserStrokes];
          undoHistoryRef.current = undoHistoryRef.current.map((snap) => [
            ...loaded.strokes,
            ...snap.filter((s) => !seenIds.has(s.id)),
          ]);
          redoHistoryRef.current = redoHistoryRef.current.map((snap) => [
            ...loaded.strokes,
            ...snap.filter((s) => !seenIds.has(s.id)),
          ]);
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
        const shouldPreserveDiskStrokes =
          !initialLoadDoneRef.current &&
          !hasUserEditedStrokesRef.current &&
          !userClearedBeforeLoadRef.current;
        if (shouldPreserveDiskStrokes) {
          const latestPrefs = customPrefsRef.current;
          void loadLocalPdfWorkspace(targetDocId)
            .then((existing) => saveLocalPdfWorkspace(targetDocId, existing.strokes, latestPrefs))
            .catch(() => {});
        } else {
          void saveLocalPdfWorkspace(targetDocId, strokesRef.current, customPrefsRef.current);
        }
      }
    };
  }, [docId, enableAnnotations]);

  const applyStrokeHistoryEdit = useCallback(
    (nextStrokes: PdfInkStroke[], pushSnapshot = true) => {
      if (pushSnapshot) {
        undoHistoryRef.current = [...undoHistoryRef.current.slice(-39), [...strokesRef.current]];
        setCanUndo(true);
      }
      redoHistoryRef.current = [];
      setCanRedo(false);
      hasUserEditedStrokesRef.current = true;
      if (!initialLoadDoneRef.current && nextStrokes.length === 0) {
        userClearedBeforeLoadRef.current = true;
      }
      strokeRevisionRef.current += 1;
      strokesRef.current = nextStrokes;
      setStrokes(nextStrokes);
      scheduleAutoSave(nextStrokes);
    },
    [scheduleAutoSave]
  );

  const handleUndo = useCallback(() => {
    const stack = undoHistoryRef.current;
    if (stack.length === 0) return;
    const prevSnapshot = stack[stack.length - 1];
    undoHistoryRef.current = stack.slice(0, -1);
    setCanUndo(undoHistoryRef.current.length > 0);
    redoHistoryRef.current = [...redoHistoryRef.current.slice(-39), [...strokesRef.current]];
    setCanRedo(true);
    hasUserEditedStrokesRef.current = true;
    strokeRevisionRef.current += 1;
    strokesRef.current = prevSnapshot;
    setStrokes(prevSnapshot);
    scheduleAutoSave(prevSnapshot);
  }, [scheduleAutoSave]);

  const handleRedo = useCallback(() => {
    const rStack = redoHistoryRef.current;
    if (rStack.length === 0) return;
    const nextSnapshot = rStack[rStack.length - 1];
    redoHistoryRef.current = rStack.slice(0, -1);
    setCanRedo(redoHistoryRef.current.length > 0);
    undoHistoryRef.current = [...undoHistoryRef.current.slice(-39), [...strokesRef.current]];
    setCanUndo(true);
    hasUserEditedStrokesRef.current = true;
    strokeRevisionRef.current += 1;
    strokesRef.current = nextSnapshot;
    setStrokes(nextSnapshot);
    scheduleAutoSave(nextSnapshot);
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

  const paintCanvasOverlay = useCallback(
    (annCanvas: HTMLCanvasElement | null | undefined, pageNumber: number, effectiveDarkMode: boolean, applyRotation = true) => {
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

      const activeRotation = applyRotation ? customPrefsRef.current.rotation || 0 : 0;
      const pageStrokes = strokesRef.current.filter((s) => s.pageNumber === pageNumber);
      for (const s of pageStrokes) {
        drawSmoothStroke(
          ctx,
          transformStrokeForRotation(s, activeRotation, annCanvas.width, annCanvas.height),
          annCanvas.width,
          annCanvas.height,
          effectiveDarkMode
        );
      }
      const draft = activeDraftRef.current;
      if (draft && draft.pageNumber === pageNumber) {
        drawSmoothStroke(
          ctx,
          transformStrokeForRotation(draft, activeRotation, annCanvas.width, annCanvas.height),
          annCanvas.width,
          annCanvas.height,
          effectiveDarkMode
        );
      }
    },
    []
  );

  const eraseAtPoint = (
    pageNumber: number,
    xNorm: number,
    yNorm: number,
    onRepaint: (pageNumber: number) => void,
    rotation = 0
  ) => {
    const current = strokesRef.current;
    const filtered = current.filter(
      (s) => s.pageNumber !== pageNumber || !strokeHitTest(s, xNorm, yNorm, rotation)
    );
    if (filtered.length !== current.length) {
      const pushSnapshot = !erasedInGestureRef.current;
      erasedInGestureRef.current = true;
      applyStrokeHistoryEdit(filtered, pushSnapshot);
      onRepaint(pageNumber);
    }
  };

  const commitTextNote = (onRepaint: (pageNumber: number) => void) => {
    if (!textEditor) return;
    const trimmed = textEditor.value.trim();
    if (!trimmed) {
      setTextEditor(null);
      return;
    }

    let nextStrokes: PdfInkStroke[];
    if (textEditor.editingStrokeId) {
      nextStrokes = strokesRef.current.map((s) =>
        s.id === textEditor.editingStrokeId
          ? { ...s, text: trimmed, color: penColor, widthNorm: textFontSize / 1000 }
          : s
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

    applyStrokeHistoryEdit(nextStrokes, true);
    onRepaint(textEditor.pageNumber);
    setTextEditor(null);
  };

  const handleAnnotationPointerDown = (
    pageNumber: number,
    e: React.PointerEvent<HTMLCanvasElement>,
    onRepaint: (pageNumber: number) => void,
    applyRotation = true
  ) => {
    setOpenToolPopup(null);
    setShowCustomizeMenu(false);
    if (!enableAnnotations || activeTool === 'scroll') return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (activePointerIdRef.current !== null) return;

    const canvas = e.currentTarget;
    const activeRotation = applyRotation ? customPrefsRef.current.rotation || 0 : 0;
    const pt = unrotateNormPoint(getNormalizedCanvasPoint(canvas, e.clientX, e.clientY), activeRotation);

    if (activeTool === 'text') {
      const existingNote = [...strokesRef.current]
        .reverse()
        .find((s) => s.pageNumber === pageNumber && s.tool === 'text' && strokeHitTest(s, pt.x, pt.y, activeRotation));
      if (existingNote) {
        setPenColor(existingNote.color);
        setTextFontSize(
          Math.max(
            MIN_TEXT_SIZE,
            Math.min(MAX_TEXT_SIZE, Math.round((existingNote.widthNorm || 0.024) * 1000))
          )
        );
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
          xNorm: pt.x,
          yNorm: pt.y,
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
      erasedInGestureRef.current = false;
      eraseAtPoint(pageNumber, pt.x, pt.y, onRepaint, activeRotation);
      return;
    }

    const isHighlighter = activeTool === 'highlighter';
    const shapeMode = isShapeTool(activeTool);
    const isQuarterTurn = activeRotation === 90 || activeRotation === 270;
    const rect = canvas.getBoundingClientRect();
    const aspectInverse = isQuarterTurn
      ? Math.max(1, rect.width) / Math.max(1, rect.height)
      : 1;
    activeDraftRef.current = {
      id: `st_${pageNumber}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pageNumber,
      tool: isHighlighter ? 'highlighter' : shapeMode ? activeTool : 'pen',
      color: isHighlighter ? highlighterColor : penColor,
      widthNorm: ((isHighlighter ? highlighterWidth : penWidth) / 1000) * aspectInverse,
      opacity: isHighlighter ? 0.38 : penOpacity,
      points: shapeMode ? [pt, pt] : [pt],
      createdAt: Date.now(),
    };
    onRepaint(pageNumber);
  };

  const handleAnnotationPointerMove = (
    pageNumber: number,
    e: React.PointerEvent<HTMLCanvasElement>,
    onRepaint: (pageNumber: number) => void,
    applyRotation = true
  ) => {
    if (!enableAnnotations || activePointerIdRef.current !== e.pointerId) return;
    const canvas = e.currentTarget;
    const activeRotation = applyRotation ? customPrefsRef.current.rotation || 0 : 0;
    const pt = unrotateNormPoint(getNormalizedCanvasPoint(canvas, e.clientX, e.clientY), activeRotation);

    if (activeTool === 'eraser' && isErasingRef.current) {
      eraseAtPoint(pageNumber, pt.x, pt.y, onRepaint, activeRotation);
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
      onRepaint(pageNumber);
    });
  };

  const finishActiveStroke = (
    pageNumber: number,
    e: React.PointerEvent<HTMLCanvasElement>,
    onRepaint: (pageNumber: number) => void
  ) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    isErasingRef.current = false;
    erasedInGestureRef.current = false;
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
        onRepaint(pageNumber);
        return;
      }
    }

    applyStrokeHistoryEdit([...strokesRef.current, draft], true);
    onRepaint(pageNumber);
  };

  const cancelActiveStroke = (
    pageNumber: number,
    e: React.PointerEvent<HTMLCanvasElement>,
    onRepaint: (pageNumber: number) => void
  ) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    isErasingRef.current = false;
    erasedInGestureRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    if (activeDraftRef.current?.pageNumber === pageNumber) {
      activeDraftRef.current = null;
      onRepaint(pageNumber);
    }
  };

  return {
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
  };
}
