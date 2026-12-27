'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  Sparkles,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  normalizeSafeEmbedUrl,
  normalizeTrustedEmbedUrl,
  openSafeExternalUrl,
  sanitizePreviewHtml,
  sanitizeWordFragmentHtml,
  TRUSTED_DOCUMENT_EMBED_HOSTS,
  TRUSTED_LECTURE_EMBED_HOSTS,
} from '../lib/urlSafety';
import {
  buildLectureEmbedUrl,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
} from '../lib/youtube';
import {
  type AllowedFileCategory,
  detectPreviewFileCategory,
  getFileExtension,
  isAllowedExtension,
  mimeTypeToExtension,
} from '../lib/fileValidation';
import {
  NoteBaseAndroidBridge,
  NoteBaseWindow,
  fetchViaDesktopCache,
  getDesktopCacheConfig,
  getOfflineFileBlob,
  initDesktopBridgeFromHashAsync,
  isAndroidBridgeReady,
  isAndroidStudentApp,
  isDeviceOffline,
  markDocAsCachedOffline,
  openGeminiViaDesktopBridge,
  peekOfflineFileMime,
  removeOfflineFileBlob,
  saveOfflineFileBlob,
  unmarkDocCachedOffline,
  waitForAndroidBridgeReady,
} from '../lib/offlineCache';
import { copyToClipboard } from '../lib/clipboard';
import { useNoteBaseTheme } from '../lib/theme';
import DarkPdfCanvasViewer from './DarkPdfCanvasViewer';
import UniversalFileViewer from './UniversalFileViewer';

export interface PdfPreviewDoc {
  id: string;
  title: string;
  type: 'Notes' | 'PYQ' | 'PYQs' | 'Lectures' | string;
  subtitle: string;
  file_url?: string;
  file_path?: string;
  missingAttachmentMessage?: string;
}

interface PdfPreviewModalProps {
  doc: PdfPreviewDoc | null;
  isCached?: boolean;
  onClose: () => void;
  onDownload?: () => void;
  onNativeReady?: (
    docId: string,
    fromCache?: boolean,
    pageCount?: number,
    fileSizeBytes?: number
  ) => void;
  onWebLoaded?: (docId: string, isOfflineCached?: boolean) => void;
}

function getAndroidBridge(): NoteBaseAndroidBridge | null {
  if (typeof window !== 'undefined') {
    return (window as NoteBaseWindow).NoteBaseAndroid || null;
  }
  return null;
}

function resolveRawPdfSourceUrl(doc: PdfPreviewDoc): string {
  const candidate = doc.file_url || doc.file_path || '';
  return normalizeSafeEmbedUrl(candidate) || '';
}

function extractGoogleDriveId(url?: string): string | null {
  if (!url) return null;
  const gdriveProtocol = url.match(/^gdrive:\/\/([a-zA-Z0-9_-]+)/);
  if (gdriveProtocol?.[1]) return gdriveProtocol[1];
  const driveMatch = url.match(/(?:\/file|\/spreadsheets|\/presentation|\/document)?\/d\/([a-zA-Z0-9_-]+)/);
  if (driveMatch?.[1]) return driveMatch[1];
  const idMatch = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idMatch?.[1] && (url.includes('drive.google.com') || url.includes('docs.google.com'))) return idMatch[1];
  return null;
}

function getGoogleWorkspaceUrls(url?: string): { previewUrl: string; exportUrl: string } | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.hostname.toLowerCase() !== 'docs.google.com') return null;
    const sheetMatch = parsed.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (sheetMatch?.[1]) {
      return {
        previewUrl: `https://docs.google.com/spreadsheets/d/${sheetMatch[1]}/preview`,
        exportUrl: `https://docs.google.com/spreadsheets/d/${sheetMatch[1]}/export?format=xlsx`,
      };
    }
    const slideMatch = parsed.pathname.match(/\/presentation\/d\/([a-zA-Z0-9_-]+)/);
    if (slideMatch?.[1]) {
      return {
        previewUrl: `https://docs.google.com/presentation/d/${slideMatch[1]}/preview`,
        exportUrl: `https://docs.google.com/presentation/d/${slideMatch[1]}/export?format=pptx`,
      };
    }
    const docMatch = parsed.pathname.match(/\/document\/d\/([a-zA-Z0-9_-]+)/);
    if (docMatch?.[1]) {
      return {
        previewUrl: `https://docs.google.com/document/d/${docMatch[1]}/preview`,
        exportUrl: `https://docs.google.com/document/d/${docMatch[1]}/export?format=pdf`,
      };
    }
  } catch {}
  return null;
}

function looksLikeDriveInterstitialHtml(text: string): boolean {
  if (!text) return false;
  const lower = text.slice(0, 4096).toLowerCase();
  const trimmed = lower.trimStart();
  const isHtml = trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html');
  if (!isHtml) return false;
  return (
    lower.includes('accounts.google.com') ||
    lower.includes('servicelogin') ||
    lower.includes('virus scan warning') ||
    lower.includes('quota exceeded') ||
    lower.includes('you need access') ||
    lower.includes('request access') ||
    lower.includes('sign in - google accounts')
  );
}

function getDocExtension(doc?: PdfPreviewDoc | null): string {
  if (!doc) return '';
  for (const raw of [doc.file_url, doc.file_path, doc.title]) {
    if (!raw) continue;
    const lower = raw.toLowerCase();
    if (lower.includes('docs.google.com/spreadsheets/d/')) return 'xlsx';
    if (lower.includes('docs.google.com/presentation/d/')) return 'pptx';
    if (lower.includes('docs.google.com/document/d/')) return 'pdf';
  }
  for (const raw of [doc.title, doc.file_url, doc.file_path]) {
    if (!raw) continue;
    const clean = raw.split('#')[0].split('?')[0];
    const ext = getFileExtension(clean);
    if (ext && isAllowedExtension(ext)) return ext;
  }
  return '';
}

function parseCsvRows(rawCsv: string, maxRows = 1500, maxCols = 60): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let truncated = false;
  const text = rawCsv.replace(/^\uFEFF/, '');

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      if (row.length < maxCols) row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (row.length < maxCols) row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
      if (rows.length >= maxRows) {
        truncated = i < text.length - 1;
        break;
      }
    } else {
      cell += ch;
    }
  }

  if (!truncated && (cell.length > 0 || row.length > 0)) {
    if (row.length < maxCols) row.push(cell);
    rows.push(row);
  }
  return { rows, truncated };
}

function getPdfEmbedUrl(url?: string, category?: AllowedFileCategory): string {
  if (!url) return '';
  if (extractYouTubeVideoId(url) || extractYouTubePlaylistId(url)) {
    return buildLectureEmbedUrl(url);
  }
  const workspace = getGoogleWorkspaceUrls(url);
  if (workspace) {
    return workspace.previewUrl;
  }
  const driveId = extractGoogleDriveId(url);
  if (driveId) {
    return `https://drive.google.com/file/d/${driveId}/preview`;
  }
  const safe = normalizeSafeEmbedUrl(url) || '';
  if (safe && (category === 'pptx' || category === 'excel' || category === 'word')) {
    return `https://docs.google.com/gview?embedded=true&url=${encodeURIComponent(safe)}`;
  }
  return safe;
}

export default function PdfPreviewModal({
  doc,
  isCached = false,
  onClose,
  onDownload,
  onNativeReady,
  onWebLoaded,
}: PdfPreviewModalProps) {
  const [useWebPdfFallback, setUseWebPdfFallback] = useState(false);
  const [allowOnlineEmbedFallback, setAllowOnlineEmbedFallback] = useState(false);
  const [isIframeLoading, setIsIframeLoading] = useState(true);
  const [nativePdfProgress, setNativePdfProgress] = useState(0);
  const [zoomLevel, setZoomLevel] = useState(100);
  const [panPosition, setPanPosition] = useState({ x: 0, y: 0 });
  const [imageFallbackStep, setImageFallbackStep] = useState(0);
  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [excelSheets, setExcelSheets] = useState<Array<{ name: string; rows: string[][]; truncated?: boolean }> | null>(null);
  const [activeExcelSheetIdx, setActiveExcelSheetIdx] = useState(0);
  const [wordDocData, setWordDocData] = useState<{ html: string; plainText: string; wordCount: number } | null>(null);
  const [hasOfflineWordCopy, setHasOfflineWordCopy] = useState(false);
  const [textCopied, setTextCopied] = useState(false);
  const [isHtmlOfflineCached, setIsHtmlOfflineCached] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [offlineBlobUrl, setOfflineBlobUrl] = useState<string | null>(null);
  const [offlinePdfBlob, setOfflinePdfBlob] = useState<Blob | null>(null);
  const { isDark } = useNoteBaseTheme();
  const [docDarkOverride, setDocDarkOverride] = useState<boolean | null>(null);
  const [darkPdfCanvasFallback, setDarkPdfCanvasFallback] = useState(false);
  const [geminiContextCopied, setGeminiContextCopied] = useState(false);
  const [isReaderFullscreen, setIsReaderFullscreen] = useState(false);
  const [pptxUseOfficeEmbed, setPptxUseOfficeEmbed] = useState(true);
  const [desktopBridgeTick, setDesktopBridgeTick] = useState(0);
  const desktopConfig = useMemo(() => {
    void desktopBridgeTick;
    return getDesktopCacheConfig();
  }, [desktopBridgeTick]);
  const desktopBridgeActive = Boolean(desktopConfig);
  const docDarkActive = docDarkOverride !== null ? docDarkOverride : isDark;
  const docDarkActiveRef = useRef(docDarkActive);
  docDarkActiveRef.current = docDarkActive;
  const modalRootRef = useRef<HTMLDivElement>(null);
  const enteredNativeFsRef = useRef(false);
  const lastLoadedDocIdRef = useRef<string | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onDesktopBridgeReady = () => setDesktopBridgeTick((v) => v + 1);
    window.addEventListener('notebase-desktop-bridge-ready', onDesktopBridgeReady);
    if (!getDesktopCacheConfig()) {
      void initDesktopBridgeFromHashAsync().then((cfg) => {
        if (cfg) setDesktopBridgeTick((v) => v + 1);
      });
    }
    return () => {
      window.removeEventListener('notebase-desktop-bridge-ready', onDesktopBridgeReady);
    };
  }, []);
  const [cachedMimeState, setCachedMimeState] = useState<{
    docId: string | null;
    mime: string | null;
  }>({ docId: null, mime: null });
  const cachedMimeHint = doc?.id && cachedMimeState.docId === doc.id ? cachedMimeState.mime : null;
  const isCachedMimeResolved = !doc?.id || cachedMimeState.docId === doc.id;
  const textCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const geminiCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setImageFallbackStep(0);
    setHtmlContent(null);
    setTextContent(null);
    setExcelSheets(null);
    setActiveExcelSheetIdx(0);
    setWordDocData(null);
    setHasOfflineWordCopy(false);
    setTextCopied(false);
    setIsHtmlOfflineCached(false);
    setPreviewError(null);
    setOfflineBlobUrl(null);
    setOfflinePdfBlob(null);
    setUseWebPdfFallback(false);
    setIsIframeLoading(false);
    setDocDarkOverride(null);
    setDarkPdfCanvasFallback(false);
    setGeminiContextCopied(false);
    setIsReaderFullscreen(false);
    enteredNativeFsRef.current = false;

    if (!doc?.id) {
      setCachedMimeState({ docId: null, mime: null });
      return;
    }
    const targetDocId = doc.id;
    let active = true;
    void peekOfflineFileMime(targetDocId).then((mime) => {
      if (active) {
        setCachedMimeState({ docId: targetDocId, mime: mime || null });
      }
    });
    return () => {
      active = false;
      if (textCopyTimerRef.current) {
        clearTimeout(textCopyTimerRef.current);
        textCopyTimerRef.current = null;
      }
      if (geminiCopyTimerRef.current) {
        clearTimeout(geminiCopyTimerRef.current);
        geminiCopyTimerRef.current = null;
      }
    };
  }, [doc?.id]);

  const fileCategory = useMemo(
    () =>
      doc
        ? detectPreviewFileCategory(doc.title, doc.file_url, doc.file_path, cachedMimeHint || undefined)
        : 'pdf',
    [doc, cachedMimeHint]
  );
  const docExtension = useMemo(
    () => getDocExtension(doc) || mimeTypeToExtension(cachedMimeHint || undefined),
    [doc, cachedMimeHint]
  );
  const isCsvDoc = fileCategory === 'excel' && docExtension === 'csv';
  const parsedCsv = useMemo(
    () => (isCsvDoc && textContent !== null ? parseCsvRows(textContent) : null),
    [isCsvDoc, textContent]
  );
  const activeSpreadsheet = useMemo(() => {
    if (isCsvDoc && parsedCsv !== null) {
      return {
        sheets: [{ name: 'CSV Sheet', rows: parsedCsv.rows, truncated: parsedCsv.truncated }],
        activeIdx: 0,
        badgeLabel: 'CSV Spreadsheet',
      };
    }
    if (fileCategory === 'excel' && !isCsvDoc && excelSheets && excelSheets.length > 0) {
      const idx = Math.min(activeExcelSheetIdx, excelSheets.length - 1);
      return {
        sheets: excelSheets,
        activeIdx: idx,
        badgeLabel: 'Excel Spreadsheet',
      };
    }
    return null;
  }, [isCsvDoc, parsedCsv, fileCategory, excelSheets, activeExcelSheetIdx]);
  const sanitizedHtml = useMemo(
    () => (htmlContent !== null ? sanitizePreviewHtml(htmlContent) : ''),
    [htmlContent]
  );
  const wordDocSrcDoc = useMemo(() => {
    if (!wordDocData) return '';
    const bg = docDarkActive ? '#000000' : '#ffffff';
    const surface = docDarkActive ? '#0b0b0d' : '#f8fafc';
    const border = docDarkActive ? '#27272a' : '#e2e8f0';
    const fg = docDarkActive ? '#f4f4f5' : '#0f172a';
    const muted = docDarkActive ? '#a1a1aa' : '#475569';
    const link = docDarkActive ? '#93c5fd' : '#2563eb';
    const cspMeta =
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:;">';
    return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}<meta name="viewport" content="width=device-width,initial-scale=1"><style>
      *{box-sizing:border-box}
      html,body{margin:0;padding:0;background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;line-height:1.65;-webkit-font-smoothing:antialiased}
      main{max-width:820px;margin:0 auto;padding:24px 20px 48px}
      @media(min-width:640px){main{padding:36px 40px 56px}}
      h1,h2,h3,h4,h5,h6{margin:1.35em 0 .5em;line-height:1.28;font-weight:700;color:${fg}}
      h1{font-size:1.65rem}h2{font-size:1.35rem}h3{font-size:1.12rem}
      p{margin:.65em 0}
      ul,ol{margin:.65em 0;padding-left:1.5em}
      li{margin:.25em 0}
      a{color:${link};word-break:break-word}
      blockquote{margin:1em 0;padding:.5em 1em;border-left:3px solid ${link};background:${surface};color:${muted};border-radius:0 8px 8px 0}
      table{width:100%;border-collapse:collapse;margin:1em 0;font-size:.92rem;display:block;overflow-x:auto}
      th,td{border:1px solid ${border};padding:8px 10px;text-align:left;vertical-align:top}
      th{background:${surface};font-weight:700}
      img{max-width:100%;height:auto;border-radius:8px;margin:.75em 0}
      pre,code{background:${surface};border:1px solid ${border};border-radius:6px;padding:2px 6px;font-size:.88em;overflow-x:auto}
      pre{padding:12px}
    </style></head><body><main>${wordDocData.html || '<p>(Empty document)</p>'}</main></body></html>`;
  }, [wordDocData, docDarkActive]);

  const rawSourceUrl = useMemo(() => (doc ? resolveRawPdfSourceUrl(doc) : ''), [doc]);
  const driveFileId = useMemo(
    () => extractGoogleDriveId(doc?.file_url || doc?.file_path || rawSourceUrl),
    [doc?.file_url, doc?.file_path, rawSourceUrl]
  );

  const imageCandidates = useMemo(() => {
    if (fileCategory !== 'image') return [];
    if (driveFileId) {
      return [
        `https://drive.google.com/thumbnail?id=${driveFileId}&sz=w2400`,
        `https://lh3.googleusercontent.com/d/${driveFileId}=w2400`,
        `https://drive.google.com/uc?export=view&id=${driveFileId}`,
      ];
    }
    return rawSourceUrl ? [rawSourceUrl] : [];
  }, [fileCategory, driveFileId, rawSourceUrl]);

  const pdfContainerRef = useRef<HTMLDivElement>(null);
  const isPinchingRef = useRef(false);
  const initialTouchDistRef = useRef(0);
  const initialTouchZoomRef = useRef(100);
  const zoomLevelFloatRef = useRef(100);
  const lastTouchPosRef = useRef({ x: 0, y: 0 });
  const lastTapTimeRef = useRef(0);

  const onNativeReadyRef = useRef(onNativeReady);
  onNativeReadyRef.current = onNativeReady;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onWebLoadedRef = useRef(onWebLoaded);
  onWebLoadedRef.current = onWebLoaded;

  useEffect(() => {
    if (!doc || typeof window === 'undefined') return;
    let isDocEffectActive = true;
    const nbWin = window as NoteBaseWindow;
    const prevModalHandler = nbWin.__closeNoteBaseModalIfOpen;
    const prevPdfHandler = nbWin.__closeNoteBasePdfIfOpen;

    const closeThisPdf = () => {
      try {
        if (isAndroidBridgeReady()) {
          getAndroidBridge()?.closeNativePdf?.();
        }
      } catch {}
      onCloseRef.current();
      return true;
    };

    const wrapHandler = (prev: (() => boolean) | undefined) => {
      return () => {
        if (isDocEffectActive) {
          return closeThisPdf();
        }
        return typeof prev === 'function' ? prev() : false;
      };
    };

    const nextModalHandler = wrapHandler(prevModalHandler);
    const nextPdfHandler = wrapHandler(prevPdfHandler);
    nbWin.__closeNoteBaseModalIfOpen = nextModalHandler;
    nbWin.__closeNoteBasePdfIfOpen = nextPdfHandler;

    return () => {
      isDocEffectActive = false;
      if (nbWin.__closeNoteBaseModalIfOpen === nextModalHandler) {
        if (prevModalHandler) {
          nbWin.__closeNoteBaseModalIfOpen = prevModalHandler;
        } else {
          delete nbWin.__closeNoteBaseModalIfOpen;
        }
      }
      if (nbWin.__closeNoteBasePdfIfOpen === nextPdfHandler) {
        if (prevPdfHandler) {
          nbWin.__closeNoteBasePdfIfOpen = prevPdfHandler;
        } else {
          delete nbWin.__closeNoteBasePdfIfOpen;
        }
      }
    };
  }, [doc]);

  const getTouchesDistance = (e: React.TouchEvent) => {
    if (e.touches.length < 2) return 0;
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  };

  const isMouseDraggingRef = useRef(false);
  const lastMousePosRef = useRef({ x: 0, y: 0 });
  const [isDraggingPan, setIsDraggingPan] = useState(false);

  const clampPan = (x: number, y: number, zoom: number) => {
    const cw = pdfContainerRef.current?.clientWidth || 360;
    const ch = pdfContainerRef.current?.clientHeight || 560;
    const maxPanX = Math.max(0, ((zoom - 100) / 100) * (cw * 0.5));
    const maxPanY = Math.max(0, ((zoom - 100) / 100) * (ch * 0.5));
    return {
      x: Math.max(-maxPanX, Math.min(maxPanX, x)),
      y: Math.max(-maxPanY, Math.min(maxPanY, y)),
    };
  };

  const handleImageMouseDown = (e: React.MouseEvent) => {
    if (zoomLevelFloatRef.current <= 100 || e.button !== 0) return;
    e.preventDefault();
    isMouseDraggingRef.current = true;
    lastMousePosRef.current = { x: e.clientX, y: e.clientY };
    setIsDraggingPan(true);
  };

  const handleImageMouseMove = (e: React.MouseEvent) => {
    if (!isMouseDraggingRef.current || zoomLevelFloatRef.current <= 100) return;
    const deltaX = e.clientX - lastMousePosRef.current.x;
    const deltaY = e.clientY - lastMousePosRef.current.y;
    lastMousePosRef.current = { x: e.clientX, y: e.clientY };
    setPanPosition((prev) => clampPan(prev.x + deltaX, prev.y + deltaY, zoomLevelFloatRef.current));
  };

  const handleImageMouseUp = () => {
    if (isMouseDraggingRef.current) {
      isMouseDraggingRef.current = false;
      setIsDraggingPan(false);
    }
  };

  const handlePdfTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      isPinchingRef.current = true;
      setIsDraggingPan(true);
      initialTouchDistRef.current = getTouchesDistance(e);
      initialTouchZoomRef.current = zoomLevelFloatRef.current;
    } else if (e.touches.length === 1) {
      isPinchingRef.current = false;
      lastTouchPosRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      if (zoomLevelFloatRef.current > 100) {
        setIsDraggingPan(true);
      }

      const now = Date.now();
      if (now - lastTapTimeRef.current < 300) {
        setZoomLevel((prev) => {
          const next = prev === 100 ? 175 : 100;
          zoomLevelFloatRef.current = next;
          if (next === 100) setPanPosition({ x: 0, y: 0 });
          return next;
        });
        lastTapTimeRef.current = 0;
      } else {
        lastTapTimeRef.current = now;
      }
    }
  };

  const handlePdfTouchMove = (e: React.TouchEvent) => {
    if (isPinchingRef.current && e.touches.length === 2 && initialTouchDistRef.current > 0) {
      const currentDist = getTouchesDistance(e);
      const ratio = currentDist / initialTouchDistRef.current;
      const target = Math.min(300, Math.max(100, Math.round(initialTouchZoomRef.current * ratio)));
      zoomLevelFloatRef.current = target;
      setZoomLevel(target);
      setPanPosition((prev) => (target <= 100 ? { x: 0, y: 0 } : clampPan(prev.x, prev.y, target)));
    } else if (!isPinchingRef.current && e.touches.length === 1) {
      const currentZoom = zoomLevelFloatRef.current;
      if (currentZoom <= 100) {
        return;
      }
      const deltaX = e.touches[0].clientX - lastTouchPosRef.current.x;
      const deltaY = e.touches[0].clientY - lastTouchPosRef.current.y;
      lastTouchPosRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };

      setPanPosition((prev) => clampPan(prev.x + deltaX, prev.y + deltaY, currentZoom));
    }
  };

  const handlePdfTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) {
      isPinchingRef.current = false;
    }
    if (e.touches.length === 0) {
      setIsDraggingPan(false);
    }
  };

  useEffect(() => {
    const nbWin = window as NoteBaseWindow;
    nbWin.onNativePinchZoom = (scaleFactor: number) => {
      if (!doc) return;
      if (typeof scaleFactor !== 'number' || isNaN(scaleFactor)) return;
      const target = zoomLevelFloatRef.current * scaleFactor;
      const clamped = Math.min(300, Math.max(100, target));
      zoomLevelFloatRef.current = clamped;
      const rounded = Math.round(clamped);
      setZoomLevel(rounded);
      setPanPosition((prev) => (rounded <= 100 ? { x: 0, y: 0 } : clampPan(prev.x, prev.y, rounded)));
    };
    return () => {
      delete nbWin.onNativePinchZoom;
    };
  }, [doc]);

  useEffect(() => {
    const currentDoc = docRef.current;
    if (!currentDoc) {
      lastLoadedDocIdRef.current = null;
      if (!isCachedMimeResolved) {
        return;
      }

      zoomLevelFloatRef.current = 100;
      setZoomLevel(100);
      setPanPosition({ x: 0, y: 0 });
      setNativePdfProgress(0);
      setImageFallbackStep(0);
      setHtmlContent(null);
      setTextContent(null);
      setExcelSheets(null);
      setActiveExcelSheetIdx(0);
      setWordDocData(null);
      setTextCopied(false);
      setIsHtmlOfflineCached(false);
      setPreviewError(null);
      setOfflineBlobUrl(null);
      setOfflinePdfBlob(null);
      setUseWebPdfFallback(false);
      setAllowOnlineEmbedFallback(false);
      setIsIframeLoading(false);
      return;
    }

    if (!isCachedMimeResolved) {
      return;
    }

    const doc = currentDoc;
    const docIdChanged = lastLoadedDocIdRef.current !== doc.id;
    lastLoadedDocIdRef.current = doc.id;

    if (docIdChanged) {
      zoomLevelFloatRef.current = 100;
      setZoomLevel(100);
      setPanPosition({ x: 0, y: 0 });
      setDocDarkOverride(null);
      setIsReaderFullscreen(false);
      setPptxUseOfficeEmbed(true);
      enteredNativeFsRef.current = false;
    }

    setNativePdfProgress(0);
    setImageFallbackStep(0);
    setHtmlContent(null);
    setTextContent(null);
    setExcelSheets(null);
    setActiveExcelSheetIdx(0);
    setWordDocData(null);
    setHasOfflineWordCopy(false);
    setTextCopied(false);
    setIsHtmlOfflineCached(false);
    setPreviewError(null);
    setUseWebPdfFallback(false);
    setAllowOnlineEmbedFallback(false);
    setIsIframeLoading(false);
    setDarkPdfCanvasFallback(false);
    setGeminiContextCopied(false);

    let cancelled = false;
    let activeObjectUrl: string | null = null;
    const bgController = new AbortController();
    const directDriveCleanups = new Set<() => void>();
    setOfflineBlobUrl(null);
    setOfflinePdfBlob(null);

    const bridge = getAndroidBridge();
    const isApp = isAndroidStudentApp();
    const rawUrl = resolveRawPdfSourceUrl(doc);
    const workspaceUrls = getGoogleWorkspaceUrls(rawUrl);
    const cacheFetchUrl = workspaceUrls ? workspaceUrls.exportUrl : rawUrl;
    const offlineNow = isDeviceOffline();

    const cleanupEffect = () => {
      cancelled = true;
      bgController.abort();
      for (const cleanup of Array.from(directDriveCleanups)) {
        try {
          cleanup();
        } catch {}
      }
      directDriveCleanups.clear();
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
        activeObjectUrl = null;
      }
    };

    const fetchViaAndroidDirectDrive = async (
      targetUrl: string
    ): Promise<{ blob: Blob; mimeType: string } | null> => {
      const readyBridge = isAndroidBridgeReady()
        ? bridge
        : await waitForAndroidBridgeReady(1800);
      if (cancelled || !readyBridge?.fetchDirectDriveBase64 || !targetUrl) {
        return null;
      }
      return new Promise((resolve) => {
        const requestId = `drv_${doc.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const nbWin = window as NoteBaseWindow;
        const chunkMap = (nbWin.__directDriveChunks ||= {});
        const readyMap = (nbWin.__directDriveReady ||= {});
        const errMap = (nbWin.__directDriveError ||= {});
        let settled = false;
        let timeoutId: ReturnType<typeof setTimeout> | null = null;

        const teardown = (result: { blob: Blob; mimeType: string } | null) => {
          if (settled) return;
          settled = true;
          if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
          }
          delete chunkMap[requestId];
          delete readyMap[requestId];
          delete errMap[requestId];
          directDriveCleanups.delete(cancelCleanup);
          resolve(result);
        };

        const cancelCleanup = () => teardown(null);
        directDriveCleanups.add(cancelCleanup);

        timeoutId = setTimeout(() => {
          teardown(null);
        }, 30000);

        chunkMap[requestId] = (() => {
          let parts: Array<Uint8Array | undefined> = [];
          let receivedCount = 0;
          return (b64Chunk: string, chunkIdx: number, totalChunks: number, mime: string) => {
            try {
              if (settled || totalChunks <= 0 || chunkIdx < 0 || chunkIdx >= totalChunks) return;
              if (parts.length !== totalChunks) {
                parts = new Array(totalChunks);
                receivedCount = 0;
              }
              const binary = atob(b64Chunk);
              const bytes = new Uint8Array(binary.length);
              for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
              }
              if (!parts[chunkIdx]) {
                receivedCount += 1;
              }
              parts[chunkIdx] = bytes;
              if (receivedCount === totalChunks) {
                const cleanMime = mime || 'application/octet-stream';
                const validParts = parts.filter((p): p is Uint8Array => Boolean(p));
                teardown({
                  blob: new Blob(validParts as unknown as BlobPart[], { type: cleanMime }),
                  mimeType: cleanMime,
                });
              }
            } catch {
              teardown(null);
            }
          };
        })();

        readyMap[requestId] = (b64: string, mime: string) => {
          try {
            const binary = atob(b64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
              bytes[i] = binary.charCodeAt(i);
            }
            const cleanMime = mime || 'application/octet-stream';
            teardown({ blob: new Blob([bytes], { type: cleanMime }), mimeType: cleanMime });
          } catch {
            teardown(null);
          }
        };
        errMap[requestId] = () => {
          teardown(null);
        };

        if (!nbWin.__onDirectDriveHookInstalled) {
          nbWin.__onDirectDriveHookInstalled = true;
          nbWin.onDirectDriveFileChunk = (
            id: string,
            b64Chunk: string,
            idx: number,
            total: number,
            mime: string
          ) => {
            nbWin.__directDriveChunks?.[id]?.(b64Chunk, idx, total, mime);
          };
          nbWin.onDirectDriveFileReady = (id: string, b64: string, mime: string) => {
            nbWin.__directDriveReady?.[id]?.(b64, mime);
          };
          nbWin.onDirectDriveFileError = (id: string) => {
            nbWin.__directDriveError?.[id]?.();
          };
        }

        try {
          (getAndroidBridge() || bridge)?.fetchDirectDriveBase64?.(requestId, targetUrl);
        } catch {
          teardown(null);
        }
      });
    };

    const fetchViaBrowserDirectDrive = async (
      targetUrl: string,
      expectedCategory: 'pdf' | 'image' | 'html' | 'text' | 'pptx' | 'excel' | 'word'
    ): Promise<{ blob: Blob; mimeType: string } | null> => {
      if (!targetUrl) return null;
      const workspace = getGoogleWorkspaceUrls(targetUrl);
      const gId = workspace ? null : extractGoogleDriveId(targetUrl);
      const urls: string[] = [];
      if (workspace) {
        urls.push(workspace.exportUrl);
      } else if (gId) {
        if (expectedCategory === 'image') {
          urls.push(
            `https://lh3.googleusercontent.com/d/${gId}=w2400`,
            `https://drive.google.com/thumbnail?id=${gId}&sz=w2400`,
            `https://drive.usercontent.google.com/download?id=${gId}&export=download&confirm=t`
          );
        } else {
          urls.push(`https://drive.usercontent.google.com/download?id=${gId}&export=download&confirm=t`);
        }
      } else if (/^https:\/\//i.test(targetUrl)) {
        urls.push(targetUrl);
      }

      const normalizeDirectMime = (rawMime: string) => {
        const clean = (rawMime || '').split(';')[0].trim().toLowerCase();
        if (clean && clean !== 'application/octet-stream' && clean !== 'binary/octet-stream') {
          return clean;
        }
        if (expectedCategory === 'pdf') return 'application/pdf';
        if (expectedCategory === 'html') return 'text/html';
        if (expectedCategory === 'text') return 'text/plain';
        return '';
      };

      for (const candidate of urls) {
        if (cancelled) return null;
        try {
          const res = await fetch(candidate, {
            mode: 'cors',
            credentials: 'omit',
            signal: bgController.signal,
          });
          if (!res.ok) continue;
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (expectedCategory !== 'html' && ct.includes('text/html')) {
            continue;
          }
          const blob = await res.blob();
          if (!blob || blob.size <= 0) continue;
          if (expectedCategory === 'pdf') {
            const headBuf = await blob.slice(0, 16).arrayBuffer();
            const bytes = new Uint8Array(headBuf);
            const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
            const headStr = new TextDecoder('latin1').decode(bytes);
            if (!(headStr.startsWith('%PDF-') || (hasBom && headStr.slice(3).startsWith('%PDF-')))) continue;
          }
          if (expectedCategory === 'image') {
            if (ct.includes('svg') || blob.type.toLowerCase() === 'image/svg+xml') continue;
            const headBytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
            const headAscii = new TextDecoder('latin1').decode(headBytes);
            const isPng = headBytes.length >= 8 && headBytes[0] === 0x89 && headBytes[1] === 0x50 && headBytes[2] === 0x4e && headBytes[3] === 0x47;
            const isJpg = headBytes.length >= 3 && headBytes[0] === 0xff && headBytes[1] === 0xd8 && headBytes[2] === 0xff;
            const isGif = headAscii.startsWith('GIF87a') || headAscii.startsWith('GIF89a');
            const isWebp = headBytes.length >= 12 && headAscii.startsWith('RIFF') && headAscii.slice(8, 12) === 'WEBP';
            if (!isPng && !isJpg && !isGif && !isWebp) continue;
          }
          if (expectedCategory === 'text' || expectedCategory === 'html') {
            const headBuf = await blob.slice(0, 2048).arrayBuffer();
            const headText = new TextDecoder().decode(headBuf);
            if (looksLikeDriveInterstitialHtml(headText)) {
              continue;
            }
          }
          return {
            blob,
            mimeType: normalizeDirectMime(blob.type || ct),
          };
        } catch {
          // CORS or network restrictions fall through to verified cache relay below
        }
      }

      // Fallback for Web browsers when Google Drive blocks CORS: verified bounded (<=25 MB) registered-doc relay
      if (!isApp && !desktopBridgeActive && doc?.id) {
        try {
          const relayRes = await fetch(
            `/api/preview-file?docId=${encodeURIComponent(doc.id)}&expected=${encodeURIComponent(expectedCategory)}`,
            {
              method: 'GET',
              credentials: 'same-origin',
              signal: bgController.signal,
            }
          );
          if (relayRes.ok) {
            const ct = (relayRes.headers.get('content-type') || '').toLowerCase();
            const blob = await relayRes.blob();
            if (blob && blob.size > 0) {
              return {
                blob,
                mimeType: normalizeDirectMime(blob.type || ct),
              };
            }
          }
        } catch {
          // Ignore relay cancellation or >25MB fallback cleanly
        }
      }
      return null;
    };

    const parseWordBlob = async (
      blob: Blob
    ): Promise<{ html: string; plainText: string; wordCount: number } | null> => {
      try {
        const headBuf = await blob.slice(0, 8).arrayBuffer();
        const headBytes = new Uint8Array(headBuf);
        const isZipDocx =
          headBytes.length >= 4 &&
          headBytes[0] === 0x50 &&
          headBytes[1] === 0x4b &&
          headBytes[2] === 0x03 &&
          headBytes[3] === 0x04;
        if (!isZipDocx) {
          return null;
        }
        const mammothMod = await import('mammoth');
        const mammoth = (mammothMod as unknown as { default?: typeof mammothMod }).default || mammothMod;
        const arrayBuffer = await blob.arrayBuffer();
        const [htmlRes, textRes] = await Promise.all([
          mammoth.convertToHtml({ arrayBuffer }),
          mammoth.extractRawText({ arrayBuffer }).catch(() => ({ value: '' })),
        ]);
        const safeFragment = sanitizeWordFragmentHtml(htmlRes?.value || '');
        const plainText = (textRes?.value || '').trim();
        if (!safeFragment && !plainText) {
          return null;
        }
        const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
        return { html: safeFragment, plainText, wordCount };
      } catch {
        return null;
      }
    };

    const parseExcelBlob = async (blob: Blob) => {
      try {
        const readXlsxFile = (await import('read-excel-file/universal-single-thread')).default;
        const rawSheets = await readXlsxFile(blob);
        const formatted = rawSheets.map((s) => {
          const allRows = Array.isArray(s.data) ? s.data : [];
          const rows = allRows.slice(0, 1500).map((row) =>
            (Array.isArray(row) ? row : []).slice(0, 60).map((cell) => {
              if (cell === null || cell === undefined) return '';
              if (cell instanceof Date) return cell.toLocaleDateString();
              return String(cell);
            })
          );
          return {
            name: s.sheet || 'Sheet',
            rows,
            truncated: allRows.length > 1500,
          };
        });
        return formatted.length > 0 ? formatted : null;
      } catch {
        return null;
      }
    };

    if (fileCategory === 'image') {
      setUseWebPdfFallback(true);
      setIsIframeLoading(Boolean(rawUrl));

      (async () => {
        const expectedImageMime = docExtension && docExtension !== 'pdf'
          ? `image/${docExtension === 'jpg' ? 'jpeg' : docExtension}`
          : 'image/png';
        const cached = await getOfflineFileBlob(doc.id, expectedImageMime);
        if (cancelled) return;
        if (cached) {
          markDocAsCachedOffline(doc.id);
          activeObjectUrl = URL.createObjectURL(cached.blob);
          setOfflineBlobUrl(activeObjectUrl);
          setPreviewError(null);
          setIsIframeLoading(false);
          onWebLoadedRef.current?.(doc.id, true);
          return;
        }
        if (!isApp && desktopBridgeActive) {
          const diskCached = await fetchViaDesktopCache(doc.id, cacheFetchUrl, {
            cacheOnly: offlineNow,
            expectedCategory: 'image',
            signal: bgController.signal,
          });
          if (diskCached && !cancelled && diskCached.blob.size > 0) {
            const saved = await saveOfflineFileBlob(
              doc.id,
              diskCached.blob,
              diskCached.mimeType || 'image/png',
              doc.title
            );
            if (cancelled) return;
            markDocAsCachedOffline(doc.id);
            const objUrl = URL.createObjectURL(diskCached.blob);
            activeObjectUrl = objUrl;
            setOfflineBlobUrl(objUrl);
            setPreviewError(null);
            setIsIframeLoading(false);
            onWebLoadedRef.current?.(doc.id, Boolean(saved || true));
            return;
          }
        }
        if (offlineNow) {
          setIsIframeLoading(false);
          setPreviewError(
            'This image is not saved in your offline cache yet. Please connect to the internet once to open and cache it.'
          );
          return;
        }
        if (!rawUrl) {
          setIsIframeLoading(false);
          return;
        }
        // Online inside Android App: fetch directly from Google Drive via native bridge (zero Vercel traffic)
        if (isApp) {
          const direct = await fetchViaAndroidDirectDrive(cacheFetchUrl);
          if (direct && !cancelled && direct.blob.size > 0) {
            const saved = await saveOfflineFileBlob(
              doc.id,
              direct.blob,
              direct.mimeType || 'image/png',
              doc.title
            );
            if (!cancelled) {
              if (saved) {
                markDocAsCachedOffline(doc.id);
              }
              const objUrl = URL.createObjectURL(direct.blob);
              activeObjectUrl = objUrl;
              setOfflineBlobUrl(objUrl);
              setPreviewError(null);
              setIsIframeLoading(false);
              onWebLoadedRef.current?.(doc.id, Boolean(saved));
            }
          }
          return;
        }
        // Browser: cache directly from Google Drive CDN if CORS allows (zero Vercel traffic)
        if (!isApp) {
          const direct = await fetchViaBrowserDirectDrive(rawUrl, 'image');
          if (direct && !cancelled && direct.blob.size > 0) {
            const saved = await saveOfflineFileBlob(
              doc.id,
              direct.blob,
              direct.mimeType || 'image/png',
              doc.title
            );
            if (saved && !cancelled) {
              markDocAsCachedOffline(doc.id);
              if (!activeObjectUrl) {
                const objUrl = URL.createObjectURL(direct.blob);
                activeObjectUrl = objUrl;
                setOfflineBlobUrl(objUrl);
              }
              onWebLoadedRef.current?.(doc.id, true);
            }
          }
        }
      })();

      return cleanupEffect;
    }

    if (fileCategory === 'html') {
      setUseWebPdfFallback(true);
      const htmlEmbedCheck = normalizeTrustedEmbedUrl(
        getPdfEmbedUrl(doc.file_url || doc.file_path) || rawUrl,
        TRUSTED_DOCUMENT_EMBED_HOSTS
      );
      setIsIframeLoading(Boolean(htmlEmbedCheck || rawUrl));

      (async () => {
        const cached = await getOfflineFileBlob(doc.id, 'text/html');
        if (cancelled) return;
        if (cached) {
          const text = await cached.blob.text().catch(() => '');
          if (cancelled) return;
          if (text) {
            markDocAsCachedOffline(doc.id);
            setIsHtmlOfflineCached(true);
            setHtmlContent(text);
            setIsIframeLoading(false);
            onWebLoadedRef.current?.(doc.id, true);
            return;
          }
        }
        if (!isApp && desktopBridgeActive) {
          const diskCached = await fetchViaDesktopCache(doc.id, cacheFetchUrl, {
            cacheOnly: offlineNow,
            expectedCategory: 'html',
            signal: bgController.signal,
          });
          if (diskCached && !cancelled) {
            const htmlText = await diskCached.blob.text().catch(() => '');
            if (htmlText && !cancelled) {
              const saved = await saveOfflineFileBlob(doc.id, diskCached.blob, 'text/html', doc.title);
              if (cancelled) return;
              markDocAsCachedOffline(doc.id);
              setIsHtmlOfflineCached(true);
              setHtmlContent(htmlText);
              setIsIframeLoading(false);
              onWebLoadedRef.current?.(doc.id, Boolean(saved || true));
              return;
            }
          }
        }
        if (!rawUrl) {
          setIsIframeLoading(false);
          return;
        }
        if (offlineNow) {
          setIsIframeLoading(false);
          setPreviewError(
            'This HTML file is not saved in your offline cache yet. Please connect to the internet once to open and cache it.'
          );
          return;
        }

        // Inside Android App: download HTML directly from Google Drive via native bridge (zero Vercel traffic)
        if (isApp) {
          const direct = await fetchViaAndroidDirectDrive(cacheFetchUrl);
          if (direct && !cancelled) {
            const htmlText = await direct.blob.text().catch(() => '');
            if (htmlText && !looksLikeDriveInterstitialHtml(htmlText) && !cancelled) {
              const saved = await saveOfflineFileBlob(doc.id, direct.blob, 'text/html', doc.title);
              if (saved && !cancelled) {
                markDocAsCachedOffline(doc.id);
              }
              setIsHtmlOfflineCached(Boolean(saved));
              setHtmlContent(htmlText);
              setIsIframeLoading(false);
              onWebLoadedRef.current?.(doc.id, Boolean(saved));
              return;
            }
          }
        } else {
          const direct = await fetchViaBrowserDirectDrive(rawUrl, 'html');
          if (direct && !cancelled) {
            const htmlText = await direct.blob.text().catch(() => '');
            if (htmlText && !looksLikeDriveInterstitialHtml(htmlText) && !cancelled) {
              const saved = await saveOfflineFileBlob(doc.id, direct.blob, 'text/html', doc.title);
              if (saved && !cancelled) {
                markDocAsCachedOffline(doc.id);
              }
              setIsHtmlOfflineCached(Boolean(saved));
              setHtmlContent(htmlText);
              setIsIframeLoading(false);
              onWebLoadedRef.current?.(doc.id, Boolean(saved));
              return;
            }
          }
        }
        if (!cancelled) {
          if (htmlEmbedCheck) {
            setAllowOnlineEmbedFallback(true);
          } else {
            setIsIframeLoading(false);
          }
        }
      })();

      return cleanupEffect;
    }

    if (fileCategory === 'text' || isCsvDoc) {
      setUseWebPdfFallback(true);
      const embedCheck = normalizeTrustedEmbedUrl(
        getPdfEmbedUrl(doc.file_url || doc.file_path, fileCategory) || rawUrl,
        TRUSTED_DOCUMENT_EMBED_HOSTS
      );
      setIsIframeLoading(Boolean(rawUrl || embedCheck));

      (async () => {
        const expectedTextMime = isCsvDoc ? 'text/csv' : 'text/plain';
        const cached = await getOfflineFileBlob(doc.id, expectedTextMime);
        if (cancelled) return;
        if (cached) {
          const text = await cached.blob.text().catch(() => null);
          if (cancelled) return;
          if (text !== null) {
            markDocAsCachedOffline(doc.id);
            setIsHtmlOfflineCached(true);
            setTextContent(text);
            setIsIframeLoading(false);
            onWebLoadedRef.current?.(doc.id, true);
            return;
          }
        }
        if (!isApp && desktopBridgeActive) {
          const diskCached = await fetchViaDesktopCache(doc.id, cacheFetchUrl, {
            cacheOnly: offlineNow,
            expectedCategory: 'text',
            signal: bgController.signal,
          });
          if (diskCached && !cancelled) {
            const decodedText = await diskCached.blob.text().catch(() => null);
            const lowerHead = (decodedText || '').slice(0, 2048).toLowerCase();
            const trimmedLower = lowerHead.trimStart().slice(0, 128);
            const looksLikeHtmlInterstitial =
              (trimmedLower.startsWith('<!doctype html') || trimmedLower.startsWith('<html')) &&
              (lowerHead.includes('accounts.google.com') ||
                lowerHead.includes('servicelogin') ||
                lowerHead.includes('virus scan warning') ||
                lowerHead.includes('quota exceeded') ||
                lowerHead.includes('you need access') ||
                lowerHead.includes('sign in - google accounts'));
            if (decodedText !== null && !looksLikeHtmlInterstitial) {
              const expectedMime = isCsvDoc ? 'text/csv' : 'text/plain';
              const saved = await saveOfflineFileBlob(doc.id, diskCached.blob, expectedMime, doc.title);
              if (cancelled) return;
              markDocAsCachedOffline(doc.id);
              setIsHtmlOfflineCached(true);
              setTextContent(decodedText);
              setIsIframeLoading(false);
              onWebLoadedRef.current?.(doc.id, Boolean(saved || true));
              return;
            }
          }
        }
        if (!rawUrl) {
          setIsIframeLoading(false);
          return;
        }
        if (offlineNow) {
          setIsIframeLoading(false);
          setPreviewError(
            `This ${isCsvDoc ? 'spreadsheet' : 'text file'} is not saved in your offline cache yet. Please connect once to open and cache it.`
          );
          return;
        }

        const expectedMime = isCsvDoc ? 'text/csv' : 'text/plain';
        const direct = isApp
          ? await fetchViaAndroidDirectDrive(cacheFetchUrl)
          : await fetchViaBrowserDirectDrive(rawUrl, 'text');
        if (direct && !cancelled) {
          const decodedText = await direct.blob.text().catch(() => null);
          const lowerHead = (decodedText || '').slice(0, 2048).toLowerCase();
          const trimmedLower = lowerHead.trimStart().slice(0, 128);
          const looksLikeHtmlInterstitial =
            (trimmedLower.startsWith('<!doctype html') || trimmedLower.startsWith('<html')) &&
            (lowerHead.includes('accounts.google.com') ||
              lowerHead.includes('servicelogin') ||
              lowerHead.includes('virus scan warning') ||
              lowerHead.includes('quota exceeded') ||
              lowerHead.includes('you need access') ||
              lowerHead.includes('sign in - google accounts'));
          if (decodedText !== null && !looksLikeHtmlInterstitial) {
            const saved = await saveOfflineFileBlob(doc.id, direct.blob, expectedMime, doc.title);
            if (saved && !cancelled) {
              markDocAsCachedOffline(doc.id);
            }
            setIsHtmlOfflineCached(Boolean(saved));
            setTextContent(decodedText);
            setIsIframeLoading(false);
            onWebLoadedRef.current?.(doc.id, Boolean(saved));
            return;
          }
        }

        if (!cancelled) {
          if (embedCheck) {
            setAllowOnlineEmbedFallback(true);
          } else {
            setIsIframeLoading(false);
            setPreviewError(
              'Inline preview is restricted for this external URL. Use Download or Open externally.'
            );
          }
        }
      })();

      return cleanupEffect;
    }

    if (fileCategory === 'pptx' || fileCategory === 'excel' || fileCategory === 'word') {
      setUseWebPdfFallback(true);
      const officeEmbedCheck = normalizeTrustedEmbedUrl(
        getPdfEmbedUrl(doc.file_url || doc.file_path, fileCategory),
        TRUSTED_DOCUMENT_EMBED_HOSTS
      );
      setIsIframeLoading(
        Boolean(!offlineNow && (officeEmbedCheck || ((fileCategory === 'excel' || fileCategory === 'word') && rawUrl)))
      );

      (async () => {
        const expectedOfficeMime =
          fileCategory === 'excel'
            ? docExtension === 'xls'
              ? 'application/vnd.ms-excel'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            : fileCategory === 'word'
            ? docExtension === 'doc'
              ? 'application/msword'
              : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : docExtension === 'ppt'
            ? 'application/vnd.ms-powerpoint'
            : 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

        const tryRenderOfficeOffline = async (sourceBlob: Blob) => {
          if (fileCategory === 'excel' && !isCsvDoc) {
            const sheets = await parseExcelBlob(sourceBlob);
            if (sheets && !cancelled) {
              setExcelSheets(sheets);
              setActiveExcelSheetIdx(0);
              setPreviewError(null);
              setIsIframeLoading(false);
              return true;
            }
            return false;
          }
          if (fileCategory === 'word') {
            const parsedWord = await parseWordBlob(sourceBlob);
            if (parsedWord && !cancelled) {
              setWordDocData(parsedWord);
              setPreviewError(null);
              setIsIframeLoading(false);
              return true;
            }
          }
          return false;
        };

        const cached = await getOfflineFileBlob(doc.id, expectedOfficeMime);
        if (cancelled) return;
        let hasOfflineCopy = Boolean(cached);
        let parsedOfficeInline = false;
        if (cached) {
          hasOfflineCopy = true;
          setHasOfflineWordCopy(true);
          markDocAsCachedOffline(doc.id);
          onWebLoadedRef.current?.(doc.id, true);
          parsedOfficeInline = await tryRenderOfficeOffline(cached.blob);
          if (cancelled) return;
        } else if (!isApp && rawUrl && desktopBridgeActive) {
          const diskCached = await fetchViaDesktopCache(doc.id, cacheFetchUrl, {
            cacheOnly: offlineNow,
            expectedCategory: fileCategory,
            signal: bgController.signal,
          });
          if (diskCached && !cancelled && diskCached.blob.size > 0) {
            const saved = await saveOfflineFileBlob(
              doc.id,
              diskCached.blob,
              diskCached.mimeType || expectedOfficeMime,
              doc.title
            );
            if (cancelled) return;
            hasOfflineCopy = true;
            setHasOfflineWordCopy(Boolean(saved || true));
            markDocAsCachedOffline(doc.id);
            onWebLoadedRef.current?.(doc.id, Boolean(saved || true));
            parsedOfficeInline = await tryRenderOfficeOffline(diskCached.blob);
            if (cancelled) return;
          }
        }
        if (offlineNow) {
          if (parsedOfficeInline) return;
          setIsIframeLoading(false);
          setPreviewError(
            hasOfflineCopy
              ? 'Saved offline on your device. Tap Download File Instead below to open it with your installed app (Word, Excel, PowerPoint, or WPS).'
              : 'You are currently offline. Please connect to the internet once to preview and cache this document.'
          );
          return;
        }
        if (!hasOfflineCopy && rawUrl) {
          const direct = isApp
            ? await fetchViaAndroidDirectDrive(cacheFetchUrl)
            : await fetchViaBrowserDirectDrive(rawUrl, fileCategory);
          if (direct && !cancelled && direct.blob.size > 0) {
            const resolvedDirectMime =
              direct.mimeType &&
              direct.mimeType !== 'application/zip' &&
              direct.mimeType !== 'application/octet-stream' &&
              direct.mimeType !== 'binary/octet-stream'
                ? direct.mimeType
                : expectedOfficeMime;
            const saved = await saveOfflineFileBlob(
              doc.id,
              direct.blob,
              resolvedDirectMime,
              doc.title
            );
            if (cancelled) return;
            if (saved) {
              setHasOfflineWordCopy(true);
              markDocAsCachedOffline(doc.id);
              onWebLoadedRef.current?.(doc.id, true);
            }
            if (!parsedOfficeInline) {
              parsedOfficeInline = await tryRenderOfficeOffline(direct.blob);
            }
          }
        }
        if (!cancelled && !parsedOfficeInline) {
          if (officeEmbedCheck) {
            setAllowOnlineEmbedFallback(true);
          } else if (rawUrl) {
            setIsIframeLoading(false);
            setPreviewError(
              'Inline preview is unavailable for this external URL. Use Download or Open externally.'
            );
          }
        }
      })();

      return cleanupEffect;
    }

    let cleanupNativeListeners: (() => void) | null = null;
    const initPdfEffect = async () => {
      const activeBridge = isApp && !isAndroidBridgeReady()
        ? await waitForAndroidBridgeReady(1800)
        : bridge;
      if (cancelled) return;

      const isLectureVideo =
        doc.type === 'Lectures' || Boolean(extractYouTubeVideoId(doc.file_url || doc.file_path || rawUrl));

      if (isLectureVideo || !activeBridge || !activeBridge.openNativePdf || !rawUrl) {
        setUseWebPdfFallback(true);
        const allowedHosts = isLectureVideo ? TRUSTED_LECTURE_EMBED_HOSTS : TRUSTED_DOCUMENT_EMBED_HOSTS;
        const candidateEmbedUrl = getPdfEmbedUrl(doc.file_url || doc.file_path);
        const trustedEmbedUrl = normalizeTrustedEmbedUrl(candidateEmbedUrl, allowedHosts);
        setIsIframeLoading(Boolean(trustedEmbedUrl));

        if (isLectureVideo) {
          if (offlineNow && rawUrl) {
            setIsIframeLoading(false);
            setPreviewError('You are currently offline. Please reconnect to view this video lecture.');
          } else if (rawUrl && !trustedEmbedUrl) {
            setIsIframeLoading(false);
            setPreviewError('Inline preview is restricted for this external URL. Use Download or Open in new tab.');
          } else if (trustedEmbedUrl) {
            setAllowOnlineEmbedFallback(true);
          }
          return;
        }

        const cached = await getOfflineFileBlob(doc.id, 'application/pdf');
        if (cancelled) return;
        if (cached) {
          markDocAsCachedOffline(doc.id);
          if (!isApp) {
            const pdfBlob =
              cached.blob.type === 'application/pdf'
                ? cached.blob
                : new Blob([cached.blob], { type: 'application/pdf' });
            const objUrl = URL.createObjectURL(pdfBlob);
            activeObjectUrl = objUrl;
            setOfflinePdfBlob(pdfBlob);
            setOfflineBlobUrl(objUrl);
            setPreviewError(null);
            setIsIframeLoading(false);
            onWebLoadedRef.current?.(doc.id, true);
            return;
          }
          // Android WebView cannot render blob: PDFs inline in <iframe>; only allow fallback embed when online
          if (offlineNow) {
            setIsIframeLoading(false);
            setPreviewError(
              'Offline PDF fallback requires an updated native viewer. Please reconnect to open this file.'
            );
            return;
          }
          if (!trustedEmbedUrl) {
            setIsIframeLoading(false);
            setPreviewError('Inline preview is restricted for this external URL. Use Download or Open in new tab.');
            return;
          }
          setAllowOnlineEmbedFallback(true);
          return;
        }
        if (!isApp && rawUrl && desktopBridgeActive) {
          const diskCached = await fetchViaDesktopCache(doc.id, cacheFetchUrl, {
            cacheOnly: offlineNow,
            expectedCategory: 'pdf',
            signal: bgController.signal,
          });
          if (diskCached && !cancelled && diskCached.blob.size > 0) {
            const headBuf = await diskCached.blob.slice(0, 64).arrayBuffer().catch(() => null);
            const headStr = headBuf ? new TextDecoder('latin1').decode(headBuf) : '';
            if (headStr.includes('%PDF-')) {
              const pdfBlob =
                diskCached.blob.type === 'application/pdf'
                  ? diskCached.blob
                  : new Blob([diskCached.blob], { type: 'application/pdf' });
              const saved = await saveOfflineFileBlob(doc.id, pdfBlob, 'application/pdf', doc.title);
              if (cancelled) return;
              markDocAsCachedOffline(doc.id);
              onWebLoadedRef.current?.(doc.id, Boolean(saved || true));
              const objUrl = URL.createObjectURL(pdfBlob);
              activeObjectUrl = objUrl;
              setOfflinePdfBlob(pdfBlob);
              setOfflineBlobUrl(objUrl);
              setPreviewError(null);
              setIsIframeLoading(false);
              return;
            }
          }
        }
        if (offlineNow) {
          setIsIframeLoading(false);
          setPreviewError(
            'This PDF is not saved in your offline cache yet. Please connect to the internet once to open and store it offline.'
          );
          return;
        }
        if (!trustedEmbedUrl && rawUrl && isApp) {
          setIsIframeLoading(false);
          setPreviewError('Inline preview is restricted for this external URL. Use Download or Open in new tab.');
        }
        if (!isApp && rawUrl) {
          // Cache PDF directly from Google Drive in browser IndexedDB when CORS permits (zero Vercel traffic)
          const direct = await fetchViaBrowserDirectDrive(rawUrl, 'pdf');
          if (direct && !cancelled && direct.blob.size > 0) {
            if (!activeObjectUrl) {
              const objUrl = URL.createObjectURL(direct.blob);
              activeObjectUrl = objUrl;
              setOfflinePdfBlob(direct.blob);
              setOfflineBlobUrl(objUrl);
              setPreviewError(null);
              setIsIframeLoading(false);
            }
            const saved = await saveOfflineFileBlob(doc.id, direct.blob, 'application/pdf', doc.title);
            if (saved && !cancelled) {
              markDocAsCachedOffline(doc.id);
              if (!activeObjectUrl) {
                const objUrl = URL.createObjectURL(direct.blob);
                activeObjectUrl = objUrl;
                setOfflineBlobUrl(objUrl);
              }
              onWebLoadedRef.current?.(doc.id, true);
            }
          } else if (!cancelled) {
            if (trustedEmbedUrl) {
              setAllowOnlineEmbedFallback(true);
            } else {
              setIsIframeLoading(false);
              setPreviewError('Inline preview is restricted for this external URL. Use Download or Open in new tab.');
            }
          }
          return;
        }
        // Fallback offline PDF cache inside app via direct Google Drive download (zero Vercel traffic)
        if (!cancelled && trustedEmbedUrl) {
          setAllowOnlineEmbedFallback(true);
        }
        if (rawUrl && activeBridge?.fetchDirectDriveBase64) {
          const direct = await fetchViaAndroidDirectDrive(cacheFetchUrl);
          if (direct && !cancelled && direct.blob.size > 0) {
            const saved = await saveOfflineFileBlob(doc.id, direct.blob, 'application/pdf', doc.title);
            if (saved && !cancelled) {
              markDocAsCachedOffline(doc.id);
              if (!activeObjectUrl) {
                const objUrl = URL.createObjectURL(direct.blob);
                activeObjectUrl = objUrl;
                setOfflineBlobUrl(objUrl);
              }
              onWebLoadedRef.current?.(doc.id, true);
            }
          }
        }
        return;
      }

      setUseWebPdfFallback(false);
      setIsIframeLoading(true);

      const computeRatios = () => {
        const el = pdfContainerRef.current;
        const vw = window.innerWidth || 1;
        const vh = window.innerHeight || 1;
        if (!el) return { left: 0.03, top: 0.14, width: 0.94, height: 0.8 };
        const r = el.getBoundingClientRect();
        return {
          left: Math.max(0, r.left / vw),
          top: Math.max(0, r.top / vh),
          width: Math.max(0.05, r.width / vw),
          height: Math.max(0.05, r.height / vh),
        };
      };

      const nbWin = window as NoteBaseWindow;
      nbWin.onNativePdfProgress = (docId: string, pct: number) => {
        if (docId === doc.id) {
          setNativePdfProgress(Math.max(0, Math.min(100, pct)));
        }
      };

      nbWin.onNativePdfReady = (
        docId: string,
        fromCache?: boolean,
        pageCount?: number,
        fileSizeBytes?: number
      ) => {
        if (docId !== doc.id) return;
        setIsIframeLoading(false);
        setUseWebPdfFallback(false);
        onNativeReadyRef.current?.(docId, fromCache, pageCount, fileSizeBytes);
      };

      nbWin.onNativePdfFallback = (docId: string) => {
        if (docId !== doc.id) return;
        setUseWebPdfFallback(true);
        if (isDeviceOffline()) {
          setIsIframeLoading(false);
          setPreviewError(
            'This PDF is not saved in your offline app cache yet. Please connect to the internet once to open and store it offline.'
          );
          return;
        }
        const allowedHosts =
          doc.type === 'Lectures' || Boolean(extractYouTubeVideoId(doc.file_url || doc.file_path || rawUrl))
            ? TRUSTED_LECTURE_EMBED_HOSTS
            : TRUSTED_DOCUMENT_EMBED_HOSTS;
        const fallbackTrusted = normalizeTrustedEmbedUrl(getPdfEmbedUrl(doc.file_url || doc.file_path), allowedHosts);
        if (!fallbackTrusted) {
          setIsIframeLoading(false);
          setPreviewError('Inline preview is restricted for this external URL. Use Download or Open externally.');
          return;
        }
        setAllowOnlineEmbedFallback(true);
        setIsIframeLoading(true);
      };

      const rafId = window.requestAnimationFrame(() => {
        if (cancelled) return;
        const ratios = computeRatios();
        try {
          activeBridge.setPdfDarkMode?.(docDarkActiveRef.current);
          activeBridge.openNativePdf?.(doc.id, cacheFetchUrl, ratios.left, ratios.top, ratios.width, ratios.height);
        } catch {
          nbWin.onNativePdfFallback?.(doc.id);
        }
      });

      const syncBounds = () => {
        if (!pdfContainerRef.current || !activeBridge.updatePdfBounds) return;
        const ratios = computeRatios();
        try {
          activeBridge.updatePdfBounds(ratios.left, ratios.top, ratios.width, ratios.height);
        } catch {}
      };

      let ro: ResizeObserver | null = null;
      if (typeof ResizeObserver !== 'undefined' && pdfContainerRef.current) {
        ro = new ResizeObserver(syncBounds);
        ro.observe(pdfContainerRef.current);
      }
      window.addEventListener('resize', syncBounds);

      cleanupNativeListeners = () => {
        window.cancelAnimationFrame(rafId);
        window.removeEventListener('resize', syncBounds);
        if (ro) ro.disconnect();
        delete nbWin.onNativePdfProgress;
        delete nbWin.onNativePdfReady;
        delete nbWin.onNativePdfFallback;
        try {
          activeBridge.closeNativePdf?.();
        } catch {}
      };
    };

    initPdfEffect();

    return () => {
      cleanupEffect();
      cleanupNativeListeners?.();
    };
  }, [doc?.id, doc?.file_url, doc?.file_path, doc?.title, doc?.type, fileCategory, driveFileId, isCsvDoc, isCachedMimeResolved, docExtension, desktopBridgeActive]);

  // Sync client-side native Android PDF dark mode whenever doc or reader toggle changes
  useEffect(() => {
    if (!doc || !isAndroidStudentApp() || !isAndroidBridgeReady()) return;
    try {
      getAndroidBridge()?.setPdfDarkMode?.(docDarkActive);
    } catch {}
  }, [doc, docDarkActive]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const rootEl = modalRootRef.current;
    const handleFsChange = () => {
      const active = Boolean(
        document.fullscreenElement || (document as unknown as { webkitFullscreenElement?: Element }).webkitFullscreenElement
      );
      if (active) {
        enteredNativeFsRef.current = true;
      } else if (enteredNativeFsRef.current) {
        enteredNativeFsRef.current = false;
        setIsReaderFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
      const fsEl =
        document.fullscreenElement || (document as unknown as { webkitFullscreenElement?: Element }).webkitFullscreenElement;
      if (fsEl && rootEl && fsEl === rootEl) {
        try {
          if (document.exitFullscreen) {
            void document.exitFullscreen().catch(() => {});
          } else if ((document as unknown as { webkitExitFullscreen?: () => void }).webkitExitFullscreen) {
            (document as unknown as { webkitExitFullscreen?: () => void }).webkitExitFullscreen?.();
          }
        } catch {}
      }
    };
  }, [doc?.id]);

  if (!doc) return null;

  const safeEmbedUrl = getPdfEmbedUrl(doc.file_url || doc.file_path, fileCategory);
  const isLecturePreview =
    doc.type === 'Lectures' || Boolean(extractYouTubeVideoId(doc.file_url || doc.file_path || rawSourceUrl));
  const trustedIframeAllowlist = isLecturePreview ? TRUSTED_LECTURE_EMBED_HOSTS : TRUSTED_DOCUMENT_EMBED_HOSTS;
  const trustedHtmlEmbedUrl = normalizeTrustedEmbedUrl(safeEmbedUrl || rawSourceUrl, trustedIframeAllowlist);
  const trustedFallbackEmbedUrl = normalizeTrustedEmbedUrl(safeEmbedUrl, trustedIframeAllowlist);
  const hasPdfSource = Boolean(
    safeEmbedUrl ||
      rawSourceUrl ||
      offlineBlobUrl ||
      htmlContent !== null ||
      textContent !== null ||
      (excelSheets && excelSheets.length > 0) ||
      wordDocData !== null
  );
  const isPyq = doc.type === 'PYQ' || doc.type === 'PYQs';
  const isLabManual = doc.type === 'Lab Manual';
  const categoryBadgeLabel =
    fileCategory === 'pptx'
      ? docExtension === 'ppt'
        ? 'PPT'
        : 'PPTX'
      : fileCategory === 'excel'
      ? docExtension === 'csv'
        ? 'CSV'
        : docExtension === 'xls'
        ? 'XLS'
        : 'XLSX'
      : fileCategory === 'word'
      ? docExtension === 'doc'
        ? 'DOC'
        : 'DOCX'
      : fileCategory === 'text'
      ? 'TXT'
      : fileCategory.toUpperCase();
  const categoryBadgeClass =
    fileCategory === 'pptx'
      ? 'bg-orange-100 text-orange-800'
      : fileCategory === 'excel'
      ? 'bg-emerald-100 text-emerald-800'
      : fileCategory === 'word'
      ? 'bg-blue-100 text-blue-800'
      : fileCategory === 'text'
      ? 'bg-sky-100 text-sky-800'
      : 'bg-indigo-100 text-indigo-700';
  const currentImageSrc = offlineBlobUrl || imageCandidates[imageFallbackStep] || '';
  const usingDriveIframeFallbackForImage =
    !offlineBlobUrl && fileCategory === 'image' && imageFallbackStep >= imageCandidates.length && Boolean(driveFileId && trustedFallbackEmbedUrl);

  // Pure client-side GPU CSS filters (zero server/Vercel usage):
  // Converts white/off-white paper & ruled handwritten notebooks into pure dark background + crisp white ink/handwriting
  const docEmbedDarkFilter =
    docDarkActive && !isLecturePreview
      ? 'invert(1) hue-rotate(180deg) contrast(1.12) brightness(1.03)'
      : undefined;
  const docImageDarkFilter = docDarkActive
    ? 'invert(1) hue-rotate(180deg) contrast(1.2) brightness(1.06)'
    : undefined;
  const docHtmlDarkFilter = docDarkActive
    ? 'invert(1) hue-rotate(180deg) contrast(1.08) brightness(1.02)'
    : undefined;

  const adjustZoom = (delta: number) => {
    setZoomLevel((prev) => {
      const next = Math.min(300, Math.max(100, prev + delta));
      zoomLevelFloatRef.current = next;
      setPanPosition((p) => (next <= 100 ? { x: 0, y: 0 } : clampPan(p.x, p.y, next)));
      return next;
    });
  };

  const handlePreviewImageLoad = () => {
    setIsIframeLoading(false);
    onWebLoaded?.(doc.id, Boolean(offlineBlobUrl));
  };

  const handlePreviewImageError = () => {
    if (offlineBlobUrl) {
      URL.revokeObjectURL(offlineBlobUrl);
      setOfflineBlobUrl(null);
      unmarkDocCachedOffline(doc.id);
      removeOfflineFileBlob(doc.id).catch(() => {});
      if (!isDeviceOffline() && imageCandidates.length > 0) {
        setImageFallbackStep(0);
        return;
      }
      setIsIframeLoading(false);
      setPreviewError('Cached image could not be decoded offline.');
      return;
    }
    if (imageFallbackStep < imageCandidates.length - 1) {
      setImageFallbackStep((s) => s + 1);
    } else if (driveFileId && trustedFallbackEmbedUrl) {
      setImageFallbackStep(imageCandidates.length);
    } else {
      setIsIframeLoading(false);
      setPreviewError('Image could not be loaded for inline preview.');
    }
  };

  const buildGeminiContextText = (): string => {
    const rawExcerptSource = textContent || wordDocData?.plainText || '';
    const snippet = rawExcerptSource
      ? rawExcerptSource.replace(/\s+/g, ' ').trim().slice(0, 1200)
      : '';
    const lines = [
      `Document: ${doc.title}`,
      ...(doc.subtitle ? [`Subject / Context: ${doc.subtitle}`] : []),
      ...(rawSourceUrl ? [`File Link: ${rawSourceUrl}`] : []),
      ...(snippet ? ['', 'Excerpt:', snippet] : []),
      '',
      'Please help me understand and answer questions about this note:',
    ];
    return lines.join('\n');
  };

  const handleOpenSideGemini = async () => {
    // Gemini feature is intentionally restricted to Website and Windows Laptop .exe (disabled in Android APK)
    if (isAndroidStudentApp()) return;

    const targetUrl = 'https://gemini.google.com/app';
    const contextText = buildGeminiContextText();

    // 1. Inside Windows Desktop .exe: snap NoteBase Left 50% + Gemini Right 50% with user's Google account
    if (desktopBridgeActive) {
      const [copied, openedSplit] = await Promise.all([
        copyToClipboard(contextText),
        openGeminiViaDesktopBridge(targetUrl),
      ]);
      if (copied) {
        setGeminiContextCopied(true);
        if (geminiCopyTimerRef.current) clearTimeout(geminiCopyTimerRef.current);
        geminiCopyTimerRef.current = setTimeout(() => setGeminiContextCopied(false), 2500);
      }
      if (openedSplit) {
        return;
      }
    }

    // 2. Website (Desktop/Laptop browser): start clipboard copy while document still has focus AND open popup
    // synchronously in the same user-gesture turn; focus popup AFTER copy resolves so NotAllowedError cannot trigger.
    if (typeof window !== 'undefined') {
      const copyPromise = copyToClipboard(contextText);
      const isDesktopWidth = window.innerWidth >= 768;
      let popup: Window | null = null;
      if (isDesktopWidth) {
        const availW = window.screen?.availWidth || 1280;
        const availH = window.screen?.availHeight || 800;
        const availLeft = (window.screen as { availLeft?: number })?.availLeft || 0;
        const availTop = (window.screen as { availTop?: number })?.availTop || 0;
        const rightW = Math.max(420, Math.floor(availW / 2));
        const leftPos = availLeft + (availW - rightW);
        const features = `popup=yes,width=${rightW},height=${availH},left=${leftPos},top=${availTop},resizable=yes,scrollbars=yes`;
        popup = window.open(targetUrl, 'notebase_gemini_side', features);
      } else {
        popup = window.open(targetUrl, '_blank');
      }

      if (popup) {
        try {
          popup.opener = null;
        } catch {}
      }

      const copied = await copyPromise;
      if (popup) {
        try {
          popup.focus();
        } catch {}
      }
      if (copied) {
        setGeminiContextCopied(true);
        if (geminiCopyTimerRef.current) clearTimeout(geminiCopyTimerRef.current);
        geminiCopyTimerRef.current = setTimeout(() => setGeminiContextCopied(false), 2500);
      }
    }
  };

  const enterReaderFullscreen = () => {
    setIsReaderFullscreen(true);
    if (typeof document === 'undefined') return;
    const el = modalRootRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    if (el && !document.fullscreenElement) {
      try {
        if (el.requestFullscreen) {
          void el.requestFullscreen().catch(() => {});
        } else if (el.webkitRequestFullscreen) {
          el.webkitRequestFullscreen();
        }
      } catch {}
    }
  };

  const exitReaderFullscreen = () => {
    enteredNativeFsRef.current = false;
    setIsReaderFullscreen(false);
    if (typeof document === 'undefined') return;
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {});
      } else if (
        (document as unknown as { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void })
          .webkitFullscreenElement
      ) {
        (document as unknown as { webkitExitFullscreen?: () => void }).webkitExitFullscreen?.();
      }
    } catch {}
  };

  const isDesktopApp = Boolean(desktopConfig);
  const isStudentDesktopExe = Boolean(
    desktopConfig && (!desktopConfig.portal || desktopConfig.portal === 'student')
  );
  const isMobileBrowser =
    typeof navigator !== 'undefined' &&
    /android|webos|iphone|ipod|blackberry|iemobile|opera mini/i.test(navigator.userAgent);
  const canUseDesktopReaderFullscreen = Boolean(
    !isAndroidStudentApp() &&
      !isMobileBrowser &&
      (!desktopConfig?.portal || desktopConfig.portal === 'student')
  );

  // ONLY in Student Desktop .exe: show PPTX via real slide-by-slide full-screen presentation viewer
  // without altering original slide content; browsers & mobile keep their existing embed behavior.
  const googleSlidesMatch =
    rawSourceUrl && rawSourceUrl.includes('docs.google.com/presentation/d/')
      ? rawSourceUrl.match(/\/presentation\/d\/([a-zA-Z0-9_-]+)/)
      : null;
  const studentExePptxOrigin =
    typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? window.location.origin
      : '';
  const canToggleStudentExePptxOfficeView = Boolean(
    isStudentDesktopExe &&
      fileCategory === 'pptx' &&
      !isLecturePreview &&
      !googleSlidesMatch?.[1] &&
      studentExePptxOrigin
  );
  const activeFallbackEmbedUrl = (() => {
    if (isStudentDesktopExe && fileCategory === 'pptx' && !isLecturePreview) {
      if (googleSlidesMatch?.[1]) {
        return `https://docs.google.com/presentation/d/${googleSlidesMatch[1]}/embed?start=false&loop=false&delayms=60000`;
      }
      if (pptxUseOfficeEmbed && studentExePptxOrigin) {
        const relayUrl = `${studentExePptxOrigin}/api/preview-file?docId=${encodeURIComponent(
          doc.id
        )}&office=1&expected=pptx`;
        return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(relayUrl)}`;
      }
    }
    return trustedFallbackEmbedUrl;
  })();

  const useInteractiveDesktopPdfCanvas =
    !isAndroidStudentApp() &&
    Boolean(offlineBlobUrl) &&
    fileCategory === 'pdf' &&
    !darkPdfCanvasFallback;
  const usesUniversalDockedViewer = Boolean(
    hasPdfSource &&
      !isLecturePreview &&
      !previewError &&
      !useInteractiveDesktopPdfCanvas &&
      isDesktopApp
  );
  const universalViewerCategory: 'pptx' | 'image' | 'word' | 'excel' | 'text' | 'html' | 'other' =
    fileCategory === 'pptx' ||
    fileCategory === 'image' ||
    fileCategory === 'word' ||
    fileCategory === 'excel' ||
    fileCategory === 'text' ||
    fileCategory === 'html'
      ? fileCategory
      : 'other';
  const universalDarkFilter =
    universalViewerCategory === 'word' ||
    universalViewerCategory === 'excel' ||
    universalViewerCategory === 'text' ||
    (isStudentDesktopExe && universalViewerCategory === 'pptx')
      ? ''
      : universalViewerCategory === 'image' && !usingDriveIframeFallbackForImage
      ? docImageDarkFilter || ''
      : universalViewerCategory === 'html'
      ? docHtmlDarkFilter || ''
      : docEmbedDarkFilter || '';

  return (
    <div
      ref={modalRootRef}
      className={`fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-md flex items-center justify-center ${
        isReaderFullscreen
          ? 'p-0'
          : 'pt-[max(env(safe-area-inset-top),0.75rem)] pb-[max(env(safe-area-inset-bottom),0.75rem)] px-2.5 sm:p-4 md:p-0'
      } animate-in fade-in duration-200 overflow-hidden ${
        fileCategory === 'html' || fileCategory === 'text' || fileCategory === 'word' || isCsvDoc || (isDesktopApp && hasPdfSource && !isLecturePreview) ? '' : 'select-none'
      }`}
    >
      {/* Framed Container: Card overlay on mobile/tablet, full-screen edge-to-edge reader on Laptop/PC */}
      <div className="w-full h-full max-h-full max-w-5xl md:max-w-none rounded-2xl sm:rounded-3xl md:rounded-none border-2 sm:border-[3px] md:border-0 border-slate-700 bg-white shadow-2xl overflow-hidden flex flex-col relative z-10">
        {/* Compact Top Bar when in Desktop Fullscreen without interactive docked viewer toolbar */}
        {isReaderFullscreen && !(isDesktopApp && (useInteractiveDesktopPdfCanvas || usesUniversalDockedViewer)) && (
          <div
            className={`px-4 py-1.5 border-b flex items-center justify-between gap-2 shrink-0 z-30 select-none ${
              docDarkActive ? 'bg-zinc-950 border-zinc-800 text-zinc-100' : 'bg-white border-slate-200 text-slate-800'
            }`}
          >
            <div className="flex items-center space-x-2 min-w-0">
              {hasPdfSource && !isLecturePreview && !previewError && (
                <button
                  type="button"
                  onClick={() => setDocDarkOverride(!(docDarkOverride !== null ? docDarkOverride : isDark))}
                  className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-xl text-[11px] font-semibold transition-colors cursor-pointer ${
                    docDarkActive
                      ? 'bg-zinc-900 hover:bg-zinc-800 text-white border border-zinc-700'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200'
                  }`}
                  title={docDarkActive ? 'Switch only this file back to Original White colors' : 'Switch only this file to Dark Mode'}
                >
                  {docDarkActive ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                  <span>{docDarkActive ? 'White' : 'Dark'}</span>
                </button>
              )}
              {fileCategory === 'image' && hasPdfSource && !usesUniversalDockedViewer && (
                <div
                  className={`inline-flex items-center rounded-xl p-0.5 ${
                    docDarkActive ? 'bg-zinc-900 border border-zinc-800' : 'bg-slate-100 border border-slate-200'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => adjustZoom(-25)}
                    disabled={zoomLevel <= 100}
                    className="p-1 rounded-lg hover:bg-black/10 disabled:opacity-40 cursor-pointer"
                    title="Zoom Out"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      zoomLevelFloatRef.current = 100;
                      setZoomLevel(100);
                      setPanPosition({ x: 0, y: 0 });
                    }}
                    className="px-2 text-[11px] font-bold tabular-nums cursor-pointer"
                    title="Reset Zoom"
                  >
                    {zoomLevel}%
                  </button>
                  <button
                    type="button"
                    onClick={() => adjustZoom(25)}
                    disabled={zoomLevel >= 300}
                    className="p-1 rounded-lg hover:bg-black/10 disabled:opacity-40 cursor-pointer"
                    title="Zoom In"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={exitReaderFullscreen}
              className={`inline-flex items-center space-x-1.5 px-3 py-1 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                docDarkActive
                  ? 'bg-zinc-900 hover:bg-zinc-800 text-white border border-zinc-700'
                  : 'bg-slate-900 hover:bg-slate-800 text-white'
              }`}
              title="Exit Full Screen"
            >
              <Minimize2 className="w-3.5 h-3.5" />
              <span>Exit Full Screen</span>
            </button>
          </div>
        )}

        {/* Static Header inside Framed Border */}
        {!isReaderFullscreen && (
        <div
          style={{ touchAction: 'pan-x pan-y' }}
          className="bg-slate-50 border-b border-slate-200 px-3.5 py-2.5 sm:px-6 sm:py-3.5 flex items-center justify-between gap-2 shrink-0 z-30 select-none"
        >
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="hidden md:flex items-center space-x-1.5 min-w-0">
              <span
                className={`text-[9px] sm:text-[10px] font-bold px-1.5 sm:px-2 py-0.5 rounded shrink-0 ${
                  isPyq
                    ? 'bg-amber-100 text-amber-800'
                    : isLabManual
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-blue-100 text-blue-800'
                }`}
              >
                {doc.type}
              </span>
              {fileCategory !== 'pdf' && (
                <span className={`text-[9px] sm:text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 uppercase ${categoryBadgeClass}`}>
                  {categoryBadgeLabel}
                </span>
              )}
              <span className="text-[10px] sm:text-xs font-medium text-slate-500 truncate">
                {doc.subtitle}
              </span>
              {isCached && (
                <span
                  className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0 inline-block ring-2 ring-emerald-200"
                  title="Cached on Device"
                />
              )}
            </div>
            <h3 className="text-xs sm:text-base font-bold text-slate-900 truncate" title={doc.title}>
              {doc.title}
            </h3>
          </div>

          <div className="flex items-center space-x-1.5 sm:space-x-2 shrink-0">
            {canToggleStudentExePptxOfficeView && hasPdfSource && !previewError && (
              <button
                type="button"
                onClick={() => {
                  setIsIframeLoading(true);
                  setPptxUseOfficeEmbed((v) => !v);
                }}
                className="hidden md:inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl bg-slate-200/80 hover:bg-slate-300 text-slate-800 text-[11px] font-semibold transition-colors cursor-pointer"
                title={pptxUseOfficeEmbed ? 'Switch to Drive Preview' : 'Switch to Single-Slide Presentation View'}
              >
                <span>{pptxUseOfficeEmbed ? 'Drive View' : 'Slide View'}</span>
              </button>
            )}
            {canUseDesktopReaderFullscreen && hasPdfSource && !isLecturePreview && !previewError && (
              <button
                type="button"
                onClick={enterReaderFullscreen}
                className="hidden md:inline-flex items-center space-x-1 px-2.5 sm:px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-[11px] sm:text-xs font-semibold transition-all shadow-sm cursor-pointer"
                title="Open file in Full Screen"
              >
                <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                <span>Full Screen</span>
              </button>
            )}
            {!isAndroidStudentApp() && hasPdfSource && !isLecturePreview && (
              <button
                type="button"
                onClick={handleOpenSideGemini}
                className="hidden md:inline-flex items-center space-x-1 px-2 sm:px-3 py-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white text-[11px] sm:text-xs font-semibold transition-all shadow-sm cursor-pointer"
                title="Copy PDF details and open Gemini side-by-side"
              >
                {geminiContextCopied ? (
                  <Check className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {geminiContextCopied ? 'Copied!' : 'Copy & Open Gemini'}
                </span>
              </button>
            )}
            {hasPdfSource && !isLecturePreview && !previewError && (
              <button
                type="button"
                onClick={() => setDocDarkOverride(!(docDarkOverride !== null ? docDarkOverride : isDark))}
                className={`inline-flex items-center space-x-1 px-2 sm:px-2.5 py-1.5 rounded-xl text-[11px] font-semibold transition-colors cursor-pointer ${
                  docDarkActive
                    ? 'bg-slate-900 hover:bg-slate-800 text-white'
                    : 'bg-slate-200/80 hover:bg-slate-300 text-slate-800'
                }`}
                title={docDarkActive ? 'Switch only this file back to Original White colors' : 'Switch only this file to Dark Mode'}
              >
                {docDarkActive ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{docDarkActive ? 'White' : 'Dark'}</span>
              </button>
            )}
            {fileCategory === 'image' && hasPdfSource && !usesUniversalDockedViewer && (
              <div className="hidden md:inline-flex items-center bg-slate-200/70 rounded-xl p-0.5 mr-1">
                <button
                  type="button"
                  onClick={() => adjustZoom(-25)}
                  disabled={zoomLevel <= 100}
                  className="p-1 sm:p-1.5 rounded-lg hover:bg-white disabled:opacity-40 text-slate-700 transition-colors cursor-pointer"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    zoomLevelFloatRef.current = 100;
                    setZoomLevel(100);
                    setPanPosition({ x: 0, y: 0 });
                  }}
                  className="px-1.5 sm:px-2 text-[11px] font-bold text-slate-700 tabular-nums cursor-pointer"
                  title="Reset Zoom"
                >
                  {zoomLevel}%
                </button>
                <button
                  type="button"
                  onClick={() => adjustZoom(25)}
                  disabled={zoomLevel >= 300}
                  className="p-1 sm:p-1.5 rounded-lg hover:bg-white disabled:opacity-40 text-slate-700 transition-colors cursor-pointer"
                  title="Zoom In"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {rawSourceUrl &&
              (fileCategory === 'pptx' || fileCategory === 'excel' || fileCategory === 'word' || fileCategory === 'text') && (
                <button
                  type="button"
                  onClick={() => openSafeExternalUrl(rawSourceUrl)}
                  className="hidden md:inline-flex items-center space-x-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold transition-all shadow-sm cursor-pointer"
                  title="Open in Drive / External App"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Open</span>
                </button>
              )}
            {hasPdfSource && onDownload && (
              <button
                type="button"
                onClick={onDownload}
                className="hidden md:inline-flex items-center space-x-1.5 px-2.5 sm:px-4 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-all shadow-sm cursor-pointer"
                title="Download File"
              >
                <Download className="w-3.5 h-3.5" />
                <span className={fileCategory === 'image' ? 'hidden sm:inline' : ''}>Download</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                exitReaderFullscreen();
                const bridge = getAndroidBridge();
                try {
                  if (isAndroidBridgeReady()) {
                    bridge?.closeNativePdf?.();
                  }
                } catch {}
                onClose();
              }}
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-slate-200/80 hover:bg-slate-300 text-slate-700 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              aria-label="Close Preview"
            >
              <X className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          </div>
        </div>
        )}

        {/* FILE VIEWER BODY */}
        <div
          ref={pdfContainerRef}
          onTouchStart={fileCategory === 'image' && !usingDriveIframeFallbackForImage && !usesUniversalDockedViewer ? handlePdfTouchStart : undefined}
          onTouchMove={fileCategory === 'image' && !usingDriveIframeFallbackForImage && !usesUniversalDockedViewer ? handlePdfTouchMove : undefined}
          onTouchEnd={fileCategory === 'image' && !usingDriveIframeFallbackForImage && !usesUniversalDockedViewer ? handlePdfTouchEnd : undefined}
          className={`flex-1 w-full h-full relative flex flex-col ${
            docDarkActive && !isLecturePreview ? 'bg-black' : 'bg-slate-100'
          } ${
            fileCategory === 'image' && !usingDriveIframeFallbackForImage && !usesUniversalDockedViewer
              ? 'overflow-hidden select-none'
              : useInteractiveDesktopPdfCanvas || usesUniversalDockedViewer
              ? isDesktopApp
                ? 'overflow-hidden select-text'
                : 'overflow-hidden select-none'
              : 'overflow-auto [-webkit-overflow-scrolling:touch]'
          }`}
          style={{
            touchAction:
              fileCategory === 'image' && !usingDriveIframeFallbackForImage && !usesUniversalDockedViewer ? 'none' : 'auto',
          }}
        >
          {hasPdfSource ? (
            <>
              {isIframeLoading && (
                <div
                  className={`absolute inset-0 z-10 flex flex-col items-center justify-center space-y-3 pointer-events-none ${
                    docDarkActive && !isLecturePreview ? 'bg-black' : 'bg-white'
                  }`}
                >
                  <div
                    className={`w-10 h-10 sm:w-12 sm:h-12 rounded-2xl flex items-center justify-center shadow-sm ${
                      docDarkActive && !isLecturePreview
                        ? 'bg-indigo-950/70 text-indigo-300'
                        : 'bg-indigo-50 text-indigo-600'
                    }`}
                  >
                    <Loader2 className="w-5 h-5 sm:w-6 sm:h-6 animate-spin" />
                  </div>
                  <div className="space-y-1 text-center px-4">
                    <p
                      className={`text-xs sm:text-sm font-bold ${
                        docDarkActive && !isLecturePreview ? 'text-slate-100' : 'text-slate-800'
                      }`}
                    >
                      {doc.type === 'Lectures'
                        ? 'Loading Video Preview...'
                        : fileCategory === 'image'
                        ? 'Loading Image Preview...'
                        : fileCategory === 'html'
                        ? 'Loading HTML Preview...'
                        : fileCategory === 'pptx'
                        ? 'Loading Presentation Preview...'
                        : fileCategory === 'excel'
                        ? 'Loading Spreadsheet Preview...'
                        : fileCategory === 'text'
                        ? 'Loading Text Document...'
                        : isCached
                        ? 'Opening Cached PDF...'
                        : nativePdfProgress > 0
                        ? `Caching Verified PDF (${nativePdfProgress}%)...`
                        : 'Streaming Verified PDF...'}
                    </p>
                    <p className="text-[10px] sm:text-[11px] text-slate-400">
                      {isCached && fileCategory === 'pdf'
                        ? 'Loading instantaneously from local device storage'
                        : 'Loading official document preview'}
                    </p>
                  </div>
                </div>
              )}

              {previewError ? (
                <div
                  className={`flex-1 p-6 sm:p-14 flex flex-col items-center justify-center text-center space-y-4 ${
                    docDarkActive ? 'bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900'
                  }`}
                >
                  <div
                    className={`w-12 h-12 rounded-2xl flex items-center justify-center shadow-sm ${
                      docDarkActive ? 'bg-amber-950/60 text-amber-400' : 'bg-amber-100 text-amber-600'
                    }`}
                  >
                    <AlertCircle className="w-6 h-6" />
                  </div>
                  <div className="space-y-1.5 max-w-md">
                    <h4
                      className={`text-sm sm:text-base font-bold ${
                        docDarkActive ? 'text-zinc-100' : 'text-slate-900'
                      }`}
                    >
                      Could Not Render Preview Inline
                    </h4>
                    <p className={`text-xs leading-relaxed ${docDarkActive ? 'text-zinc-400' : 'text-slate-500'}`}>
                      {previewError}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2.5">
                    {onDownload && (
                      <button
                        type="button"
                        onClick={onDownload}
                        className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download File Instead</span>
                      </button>
                    )}
                    {rawSourceUrl && (
                      <button
                        type="button"
                        onClick={() => openSafeExternalUrl(rawSourceUrl)}
                        className={`inline-flex items-center space-x-2 px-4 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                          docDarkActive
                            ? 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-200'
                            : 'bg-white hover:bg-slate-100 border-slate-200 text-slate-700'
                        }`}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Open in External App</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (() => {
                const renderStandardDocumentBody = () =>
                  fileCategory === 'image' ? (
                    <>
                      <div
                        style={{
                          width: '100%',
                          height: '100%',
                          transform: `translate(${panPosition.x}px, ${panPosition.y}px) scale(${zoomLevel / 100})`,
                          transformOrigin: 'center center',
                          transition: isDraggingPan ? 'none' : 'transform 0.08s ease-out',
                        }}
                        className={`flex-1 w-full h-full flex items-center justify-center p-2 sm:p-6 ${
                          docDarkActive ? 'bg-black' : 'bg-slate-900/95'
                        }`}
                      >
                        {usingDriveIframeFallbackForImage ? (
                          <iframe
                            src={trustedFallbackEmbedUrl || undefined}
                            title={doc.title}
                            loading="eager"
                            sandbox="allow-scripts allow-same-origin allow-popups"
                            referrerPolicy="no-referrer"
                            onLoad={() => {
                              setIsIframeLoading(false);
                              onWebLoaded?.(doc.id, false);
                            }}
                            style={!usesUniversalDockedViewer && docImageDarkFilter ? { filter: docImageDarkFilter } : undefined}
                            className="w-full h-full flex-1 border-0 bg-white rounded-lg"
                          />
                        ) : currentImageSrc ? (
                          <Image
                            src={currentImageSrc}
                            alt={doc.title}
                            width={1200}
                            height={1600}
                            unoptimized
                            draggable={false}
                            style={!usesUniversalDockedViewer && docImageDarkFilter ? { filter: docImageDarkFilter } : undefined}
                            onLoad={handlePreviewImageLoad}
                            onError={handlePreviewImageError}
                            className="max-w-full max-h-full w-auto h-auto object-contain rounded-lg shadow-xl select-none"
                          />
                        ) : null}
                      </div>

                      {!usingDriveIframeFallbackForImage && (
                        <div
                          onMouseDown={handleImageMouseDown}
                          onMouseMove={handleImageMouseMove}
                          onMouseUp={handleImageMouseUp}
                          onMouseLeave={handleImageMouseUp}
                          onTouchStart={(e) => {
                            e.stopPropagation();
                            handlePdfTouchStart(e);
                          }}
                          onTouchMove={(e) => {
                            e.stopPropagation();
                            handlePdfTouchMove(e);
                          }}
                          onTouchEnd={(e) => {
                            e.stopPropagation();
                            handlePdfTouchEnd(e);
                          }}
                          className={`absolute inset-0 z-20 ${
                            zoomLevel > 100 ? 'cursor-grab active:cursor-grabbing' : ''
                          }`}
                          style={{ touchAction: zoomLevel > 100 ? 'none' : 'pan-y' }}
                        />
                      )}
                    </>
                  ) : activeSpreadsheet !== null ? (() => {
                const currentSheet =
                  activeSpreadsheet.sheets[activeSpreadsheet.activeIdx] || activeSpreadsheet.sheets[0];
                const sheetRows = currentSheet?.rows || [];
                const colCount = sheetRows.reduce((m, r) => Math.max(m, r.length), 0);
                const headerCols = sheetRows[0]
                  ? Array.from({ length: Math.max(colCount, sheetRows[0].length) }, (_, idx) => sheetRows[0][idx] ?? '')
                  : [];
                return (
                <div
                  className={`flex-1 w-full h-full flex flex-col min-h-0 ${
                    docDarkActive ? 'bg-black text-zinc-100' : '!bg-white !text-slate-800'
                  }`}
                >
                  <div
                    className={`px-4 py-2 border-b flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold shrink-0 ${
                      docDarkActive
                        ? 'bg-emerald-950/30 border-zinc-800 text-emerald-300'
                        : '!bg-emerald-50/70 !border-emerald-100 !text-emerald-800'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span>
                        {activeSpreadsheet.badgeLabel} • {sheetRows.length} rows
                        {currentSheet?.truncated ? ' (first 1,500 rows shown)' : ''}
                      </span>
                      {activeSpreadsheet.sheets.length > 1 && (
                        <div className="flex flex-wrap items-center gap-1">
                          {activeSpreadsheet.sheets.map((sh, sIdx) => (
                            <button
                              key={`${sh.name}_${sIdx}`}
                              type="button"
                              onClick={() => setActiveExcelSheetIdx(sIdx)}
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition-colors cursor-pointer ${
                                sIdx === activeSpreadsheet.activeIdx
                                  ? 'bg-emerald-600 text-white'
                                  : docDarkActive
                                  ? 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                                  : 'bg-white text-emerald-700 border border-emerald-200 hover:bg-emerald-100/60'
                              }`}
                            >
                              {sh.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const tsvText =
                          textContent !== null && isCsvDoc
                            ? textContent
                            : sheetRows.map((r) => r.join('\t')).join('\n');
                        void copyToClipboard(tsvText).then((ok) => {
                          if (ok) {
                            setTextCopied(true);
                            if (textCopyTimerRef.current) clearTimeout(textCopyTimerRef.current);
                            textCopyTimerRef.current = setTimeout(() => setTextCopied(false), 1800);
                          }
                        });
                      }}
                      className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg border cursor-pointer ${
                        docDarkActive
                          ? 'bg-zinc-900 border-zinc-700 text-zinc-100 hover:bg-zinc-800'
                          : '!bg-white !border-emerald-200 !text-emerald-700 hover:!bg-emerald-100/60'
                      }`}
                    >
                      {textCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{textCopied ? 'Copied' : isCsvDoc ? 'Copy CSV' : 'Copy Sheet'}</span>
                    </button>
                  </div>
                  <div className="flex-1 overflow-auto [-webkit-overflow-scrolling:touch]">
                    <table
                      className={`min-w-full border-collapse text-xs ${
                        docDarkActive ? 'text-zinc-100' : '!text-slate-800'
                      }`}
                    >
                      <thead
                        className={`sticky top-0 z-10 ${
                          docDarkActive ? 'bg-zinc-950 shadow-[0_1px_0_0_#27272a]' : '!bg-slate-100 shadow-[0_1px_0_0_#e2e8f0]'
                        }`}
                      >
                        {headerCols.length > 0 && (
                          <tr>
                            <th
                              className={`px-2.5 py-2 text-left text-[10px] font-bold border-r w-10 ${
                                docDarkActive
                                  ? 'text-zinc-400 border-zinc-800 bg-zinc-950'
                                  : '!text-slate-400 !border-slate-200 !bg-slate-100'
                              }`}
                            >
                              #
                            </th>
                            {headerCols.map((cell, ci) => (
                              <th
                                key={ci}
                                className={`px-3 py-2 text-left font-bold border-r whitespace-nowrap ${
                                  docDarkActive ? 'text-zinc-100 border-zinc-800' : '!text-slate-700 !border-slate-200'
                                }`}
                              >
                                {cell || `Col ${ci + 1}`}
                              </th>
                            ))}
                          </tr>
                        )}
                      </thead>
                      <tbody>
                        {sheetRows.slice(1).map((row, ri) => (
                          <tr
                            key={ri}
                            className={
                              docDarkActive
                                ? ri % 2 === 0
                                  ? 'bg-black'
                                  : 'bg-zinc-950'
                                : ri % 2 === 0
                                ? '!bg-white'
                                : '!bg-slate-50/70'
                            }
                          >
                            <td
                              className={`px-2.5 py-1.5 text-[10px] font-medium border-t border-r tabular-nums ${
                                docDarkActive ? 'text-zinc-400 border-zinc-800' : '!text-slate-400 !border-slate-100'
                              }`}
                            >
                              {ri + 2}
                            </td>
                            {headerCols.map((_, ci) => (
                              <td
                                key={ci}
                                className={`px-3 py-1.5 border-t border-r whitespace-nowrap max-w-[280px] truncate ${
                                  docDarkActive ? 'border-zinc-800' : '!border-slate-100'
                                }`}
                                title={row[ci] || ''}
                              >
                                {row[ci] ?? ''}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
                );
              })()
              : fileCategory === 'word' && wordDocData !== null ? (
                <div
                  className={`flex-1 w-full h-full flex flex-col min-h-0 ${
                    docDarkActive ? 'bg-black' : '!bg-white'
                  }`}
                >
                  <div
                    className={`px-4 py-2 border-b flex items-center justify-between gap-2 text-[11px] font-semibold shrink-0 ${
                      docDarkActive
                        ? 'bg-blue-950/30 border-zinc-800 text-blue-300'
                        : '!bg-blue-50/80 !border-blue-100 !text-blue-800'
                    }`}
                  >
                    <span>
                      Word Document ({docExtension === 'doc' ? 'DOC' : 'DOCX'})
                      {wordDocData.wordCount > 0 ? ` • ${wordDocData.wordCount.toLocaleString()} words` : ''}
                    </span>
                    {wordDocData.plainText && (
                      <button
                        type="button"
                        onClick={() => {
                          void copyToClipboard(wordDocData.plainText).then((ok) => {
                            if (ok) {
                              setTextCopied(true);
                              if (textCopyTimerRef.current) clearTimeout(textCopyTimerRef.current);
                              textCopyTimerRef.current = setTimeout(() => setTextCopied(false), 1800);
                            }
                          });
                        }}
                        className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg border cursor-pointer ${
                          docDarkActive
                            ? 'bg-zinc-900 border-zinc-700 text-zinc-100 hover:bg-zinc-800'
                            : '!bg-white !border-blue-200 !text-blue-700 hover:!bg-blue-100/60'
                        }`}
                      >
                        {textCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        <span>{textCopied ? 'Copied' : 'Copy Text'}</span>
                      </button>
                    )}
                  </div>
                  <iframe
                    title={doc.title}
                    srcDoc={wordDocSrcDoc}
                    sandbox=""
                    referrerPolicy="no-referrer"
                    onLoad={() => {
                      setIsIframeLoading(false);
                      if (hasOfflineWordCopy) {
                        onWebLoadedRef.current?.(doc.id, true);
                      }
                    }}
                    className={`w-full h-full flex-1 border-0 ${docDarkActive ? 'bg-black' : 'bg-white'}`}
                  />
                </div>
              ) : fileCategory === 'text' && textContent !== null ? (
                <div
                  className={`flex-1 w-full h-full flex flex-col min-h-0 ${
                    docDarkActive ? 'bg-black' : '!bg-white'
                  }`}
                >
                  <div
                    className={`px-4 py-2 border-b flex items-center justify-between text-[11px] font-semibold shrink-0 ${
                      docDarkActive
                        ? 'bg-sky-950/30 border-zinc-800 text-sky-300'
                        : '!bg-sky-50/70 !border-sky-100 !text-sky-800'
                    }`}
                  >
                    <span>Plain Text Viewer • {textContent.split(/\r?\n/).length} lines</span>
                    <button
                      type="button"
                      onClick={() => {
                        void copyToClipboard(textContent).then((ok) => {
                          if (ok) {
                            setTextCopied(true);
                            if (textCopyTimerRef.current) clearTimeout(textCopyTimerRef.current);
                            textCopyTimerRef.current = setTimeout(() => setTextCopied(false), 1800);
                          }
                        });
                      }}
                      className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg border cursor-pointer ${
                        docDarkActive
                          ? 'bg-zinc-900 border-zinc-700 text-zinc-100 hover:bg-zinc-800'
                          : '!bg-white !border-sky-200 !text-sky-700 hover:!bg-sky-100/60'
                      }`}
                    >
                      {textCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{textCopied ? 'Copied' : 'Copy Text'}</span>
                    </button>
                  </div>
                  <div
                    className={`flex-1 overflow-auto [-webkit-overflow-scrolling:touch] p-4 sm:p-6 ${
                      docDarkActive ? 'bg-black' : '!bg-white'
                    }`}
                  >
                    <pre
                      className={`text-xs sm:text-sm font-mono whitespace-pre-wrap break-words leading-relaxed select-text ${
                        docDarkActive ? 'text-white' : '!text-slate-800'
                      }`}
                    >
                      {textContent}
                    </pre>
                  </div>
                </div>
              ) : fileCategory === 'html' ? (
                <div className={`flex-1 w-full h-full flex flex-col ${docDarkActive ? 'bg-black' : '!bg-white'}`}>
                  {htmlContent !== null ? (
                    <iframe
                      title={doc.title}
                      srcDoc={sanitizedHtml}
                      sandbox=""
                      referrerPolicy="no-referrer"
                      onLoad={() => {
                        setIsIframeLoading(false);
                        onWebLoadedRef.current?.(doc.id, isHtmlOfflineCached);
                      }}
                      style={!usesUniversalDockedViewer && docHtmlDarkFilter ? { filter: docHtmlDarkFilter } : undefined}
                      className="w-full h-full flex-1 border-0 bg-white"
                    />
                  ) : allowOnlineEmbedFallback && trustedHtmlEmbedUrl ? (
                    <iframe
                      title={doc.title}
                      src={trustedHtmlEmbedUrl}
                      sandbox={
                        trustedHtmlEmbedUrl.startsWith('https://drive.google.com/') ||
                        trustedHtmlEmbedUrl.startsWith('https://docs.google.com/')
                          ? 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox'
                          : ''
                      }
                      onLoad={() => {
                        setIsIframeLoading(false);
                        onWebLoadedRef.current?.(doc.id, false);
                      }}
                      style={!usesUniversalDockedViewer && docHtmlDarkFilter ? { filter: docHtmlDarkFilter } : undefined}
                      className="w-full h-full flex-1 border-0 bg-white"
                      allow="fullscreen"
                    />
                  ) : (
                    <div
                      className={`flex-1 flex items-center justify-center p-6 text-center text-sm ${
                        docDarkActive ? 'text-zinc-300' : 'text-slate-600'
                      }`}
                    >
                      Inline HTML preview is unavailable for this URL. Use Download or Open externally.
                    </div>
                  )}
                </div>
              ) : useWebPdfFallback ? (
                <>
                  <div
                    style={
                      useInteractiveDesktopPdfCanvas
                        ? { width: '100%', height: '100%' }
                        : {
                            width: '100%',
                            height: '100%',
                            transform: `translate(${panPosition.x}px, ${panPosition.y}px) scale(${zoomLevel / 100})`,
                            transformOrigin: 'center center',
                            transition: isDraggingPan ? 'none' : 'transform 0.08s ease-out',
                          }
                    }
                    className="flex-1 w-full h-full flex flex-col overflow-hidden"
                  >
                    {useInteractiveDesktopPdfCanvas && offlineBlobUrl ? (
                      <DarkPdfCanvasViewer
                        docId={doc.id}
                        docTitle={doc.title}
                        blobUrl={offlineBlobUrl}
                        pdfBlob={offlinePdfBlob}
                        darkFilter={docEmbedDarkFilter || ''}
                        darkMode={docDarkActive}
                        onRequestDarkMode={(nextDark) => setDocDarkOverride(nextDark)}
                        enableAnnotations={isDesktopApp}
                        enableTextSelection={isDesktopApp}
                        isReaderFullscreen={isReaderFullscreen}
                        onExitReaderFullscreen={exitReaderFullscreen}
                        onReady={() => {
                          setIsIframeLoading(false);
                          onWebLoadedRef.current?.(doc.id, true);
                        }}
                        onFallback={() => setDarkPdfCanvasFallback(true)}
                      />
                    ) : !isAndroidStudentApp() && offlineBlobUrl ? (
                      <iframe
                        src={offlineBlobUrl}
                        title={doc.title}
                        loading="eager"
                        onLoad={() => {
                          setIsIframeLoading(false);
                          onWebLoadedRef.current?.(doc.id, true);
                        }}
                        style={!usesUniversalDockedViewer && docEmbedDarkFilter ? { filter: docEmbedDarkFilter } : undefined}
                        className="w-full h-full flex-1 border-0 bg-white"
                        allow="fullscreen"
                      />
                    ) : allowOnlineEmbedFallback && activeFallbackEmbedUrl ? (
                      <div
                        className={`flex-1 w-full h-full flex justify-center overflow-hidden ${
                          docDarkActive && !isLecturePreview ? 'bg-black' : '!bg-white'
                        }`}
                      >
                        <iframe
                          key={activeFallbackEmbedUrl}
                          src={activeFallbackEmbedUrl}
                          title={doc.title}
                          loading="eager"
                          onLoad={() => {
                            setIsIframeLoading(false);
                            onWebLoadedRef.current?.(doc.id, false);
                          }}
                          style={!usesUniversalDockedViewer && docEmbedDarkFilter ? { filter: docEmbedDarkFilter } : undefined}
                          className={`h-full border-0 bg-white ${
                            usesUniversalDockedViewer
                              ? 'w-full flex-1'
                              : docDarkActive && !isLecturePreview && fileCategory === 'pdf'
                              ? 'w-full max-w-[800px]'
                              : docDarkActive && !isLecturePreview && (fileCategory === 'pptx' || fileCategory === 'excel')
                              ? 'w-full max-w-[1060px]'
                              : 'w-full flex-1'
                          }`}
                          sandbox={
                            isLecturePreview
                              ? 'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox'
                              : fileCategory === 'pptx' || fileCategory === 'excel'
                              ? 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation'
                              : 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox'
                          }
                          allow={
                            isLecturePreview
                              ? 'accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen'
                              : 'fullscreen'
                          }
                        />
                      </div>
                    ) : (
                      <div className="flex-1 flex items-center justify-center p-6 text-center text-sm text-slate-500">
                        Inline preview is unavailable for this URL. Use Download to open it directly.
                      </div>
                    )}
                  </div>
                </>
                  ) : null;

                if (usesUniversalDockedViewer) {
                  return (
                    <UniversalFileViewer
                      docId={doc.id}
                      docTitle={doc.title}
                      fileCategory={universalViewerCategory}
                      enableAnnotations={isDesktopApp}
                      darkMode={docDarkActive}
                      darkFilter={universalDarkFilter}
                      onRequestDarkMode={(nextDark) => setDocDarkOverride(nextDark)}
                      isReaderFullscreen={isReaderFullscreen}
                      onExitReaderFullscreen={exitReaderFullscreen}
                      imageSrc={
                        fileCategory === 'image' && !usingDriveIframeFallbackForImage
                          ? currentImageSrc
                          : null
                      }
                      imageAlt={doc.title}
                      onImageLoad={handlePreviewImageLoad}
                      onImageError={handlePreviewImageError}
                    >
                      {fileCategory === 'image' && !usingDriveIframeFallbackForImage && currentImageSrc
                        ? null
                        : renderStandardDocumentBody()}
                    </UniversalFileViewer>
                  );
                }

                return renderStandardDocumentBody();
              })()}
            </>
          ) : (
            <div
              className={`flex-1 p-6 sm:p-16 flex flex-col items-center justify-center text-center space-y-4 ${
                docDarkActive ? 'bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900'
              }`}
            >
              <div
                className={`w-12 h-12 sm:w-14 sm:h-14 rounded-2xl flex items-center justify-center shadow-sm ${
                  docDarkActive ? 'bg-amber-950/60 text-amber-400' : 'bg-amber-100 text-amber-600'
                }`}
              >
                <AlertCircle className="w-6 h-6 sm:w-7 sm:h-7" />
              </div>
              <div className="space-y-1.5 max-w-md">
                <h4
                  className={`text-sm sm:text-lg font-bold ${
                    docDarkActive ? 'text-zinc-100' : 'text-slate-900'
                  }`}
                >
                  Actual File Not Uploaded Yet
                </h4>
                <p className={`text-xs leading-relaxed ${docDarkActive ? 'text-zinc-400' : 'text-slate-500'}`}>
                  {doc.missingAttachmentMessage ||
                    `The document for "${doc.title}" has not been attached or uploaded to Google Drive yet.`}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
