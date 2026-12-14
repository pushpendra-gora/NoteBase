'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Download, Loader2, X, ZoomIn, ZoomOut } from 'lucide-react';
import {
  normalizeSafeEmbedUrl,
  normalizeTrustedEmbedUrl,
  sanitizePreviewHtml,
  TRUSTED_DOCUMENT_EMBED_HOSTS,
  TRUSTED_LECTURE_EMBED_HOSTS,
} from '../lib/urlSafety';
import { detectPreviewFileCategory } from '../lib/fileValidation';
import {
  getOfflineFileBlob,
  isAndroidBridgeReady,
  isAndroidStudentApp,
  isDeviceOffline,
  markDocAsCachedOffline,
  saveOfflineFileBlob,
  waitForAndroidBridgeReady,
} from '../lib/offlineCache';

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

function getAndroidBridge(): any {
  if (typeof window !== 'undefined' && (window as any).NoteBaseAndroid) {
    return (window as any).NoteBaseAndroid;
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
  const driveMatch = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (driveMatch?.[1]) return driveMatch[1];
  const idMatch = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idMatch?.[1] && url.includes('drive.google.com')) return idMatch[1];
  return null;
}

function extractYouTubeVideoId(url?: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  const watchMatch = trimmed.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
  if (watchMatch?.[1]) return watchMatch[1];
  const pathMatch = trimmed.match(
    /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:embed|shorts|live)\/)([a-zA-Z0-9_-]{11})/
  );
  if (pathMatch?.[1]) return pathMatch[1];
  return null;
}

function getPdfEmbedUrl(url?: string): string {
  if (!url) return '';
  const ytId = extractYouTubeVideoId(url);
  if (ytId) {
    return `https://www.youtube-nocookie.com/embed/${ytId}?rel=0&modestbranding=1`;
  }
  const driveId = extractGoogleDriveId(url);
  if (driveId) {
    return `https://drive.google.com/file/d/${driveId}/preview`;
  }
  return normalizeSafeEmbedUrl(url) || '';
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
  const [isIframeLoading, setIsIframeLoading] = useState(true);
  const [nativePdfProgress, setNativePdfProgress] = useState(0);
  const [zoomLevel, setZoomLevel] = useState(100);
  const [panPosition, setPanPosition] = useState({ x: 0, y: 0 });
  const [imageFallbackStep, setImageFallbackStep] = useState(0);
  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [isHtmlOfflineCached, setIsHtmlOfflineCached] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [offlineBlobUrl, setOfflineBlobUrl] = useState<string | null>(null);

  const fileCategory = useMemo(
    () => (doc ? detectPreviewFileCategory(doc.title, doc.file_url, doc.file_path) : 'pdf'),
    [doc?.title, doc?.file_url, doc?.file_path]
  );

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
    const prevModalHandler = (window as any).__closeNoteBaseModalIfOpen;
    const prevPdfHandler = (window as any).__closeNoteBasePdfIfOpen;

    const closeThisPdf = () => {
      try {
        if (isAndroidBridgeReady()) {
          getAndroidBridge()?.closeNativePdf?.();
        }
      } catch {}
      onCloseRef.current();
      return true;
    };

    if (!prevModalHandler) {
      (window as any).__closeNoteBaseModalIfOpen = closeThisPdf;
    }
    if (!prevPdfHandler) {
      (window as any).__closeNoteBasePdfIfOpen = closeThisPdf;
    }

    return () => {
      if (!prevModalHandler) {
        delete (window as any).__closeNoteBaseModalIfOpen;
      }
      if (!prevPdfHandler) {
        delete (window as any).__closeNoteBasePdfIfOpen;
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
      if (target === 100) {
        setPanPosition({ x: 0, y: 0 });
      }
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
    (window as any).onNativePinchZoom = (scaleFactor: number) => {
      if (!doc) return;
      if (typeof scaleFactor !== 'number' || isNaN(scaleFactor)) return;
      const target = zoomLevelFloatRef.current * scaleFactor;
      const clamped = Math.min(300, Math.max(100, target));
      zoomLevelFloatRef.current = clamped;
      const rounded = Math.round(clamped);
      setZoomLevel(rounded);
      if (rounded === 100) {
        setPanPosition({ x: 0, y: 0 });
      }
    };
    return () => {
      delete (window as any).onNativePinchZoom;
    };
  }, [doc]);

  useEffect(() => {
    if (!doc) {
      zoomLevelFloatRef.current = 100;
      setZoomLevel(100);
      setPanPosition({ x: 0, y: 0 });
      setNativePdfProgress(0);
      setImageFallbackStep(0);
      setHtmlContent(null);
      setIsHtmlOfflineCached(false);
      setPreviewError(null);
      setOfflineBlobUrl(null);
      setUseWebPdfFallback(false);
      setIsIframeLoading(false);
      return;
    }

    zoomLevelFloatRef.current = 100;
    setZoomLevel(100);
    setPanPosition({ x: 0, y: 0 });
    setNativePdfProgress(0);
    setImageFallbackStep(0);
    setHtmlContent(null);
    setIsHtmlOfflineCached(false);
    setPreviewError(null);

    let cancelled = false;
    let activeObjectUrl: string | null = null;
    const bgController = new AbortController();
    const directDriveCleanups = new Set<() => void>();
    setOfflineBlobUrl(null);

    const bridge = getAndroidBridge();
    const isApp = isAndroidStudentApp();
    const rawUrl = resolveRawPdfSourceUrl(doc);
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
        const readyMap = ((window as any).__directDriveReady ||= {});
        const errMap = ((window as any).__directDriveError ||= {});
        let settled = false;
        let timeoutId: ReturnType<typeof setTimeout> | null = null;

        const teardown = (result: { blob: Blob; mimeType: string } | null) => {
          if (settled) return;
          settled = true;
          if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
          }
          delete readyMap[requestId];
          delete errMap[requestId];
          directDriveCleanups.delete(cancelCleanup);
          resolve(result);
        };

        const cancelCleanup = () => teardown(null);
        directDriveCleanups.add(cancelCleanup);

        timeoutId = setTimeout(() => {
          teardown(null);
        }, 25000);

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

        if (!(window as any).__onDirectDriveHookInstalled) {
          (window as any).__onDirectDriveHookInstalled = true;
          (window as any).onDirectDriveFileReady = (id: string, b64: string, mime: string) => {
            (window as any).__directDriveReady?.[id]?.(b64, mime);
          };
          (window as any).onDirectDriveFileError = (id: string) => {
            (window as any).__directDriveError?.[id]?.();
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
      expectedCategory: 'pdf' | 'image' | 'html'
    ): Promise<{ blob: Blob; mimeType: string } | null> => {
      if (!targetUrl) return null;
      const gId = extractGoogleDriveId(targetUrl);
      const urls: string[] = [];
      if (gId) {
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
            const headStr = new TextDecoder().decode(headBuf);
            if (!headStr.includes('%PDF-')) continue;
          }
          return {
            blob,
            mimeType: blob.type || ct || (expectedCategory === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
          };
        } catch {
          // CORS or network restrictions gracefully fall through to iframe/img
        }
      }
      return null;
    };

    if (fileCategory === 'image') {
      setUseWebPdfFallback(true);
      setIsIframeLoading(Boolean(rawUrl));

      (async () => {
        const cached = await getOfflineFileBlob(doc.id);
        if (cancelled) return;
        if (cached) {
          markDocAsCachedOffline(doc.id);
          activeObjectUrl = URL.createObjectURL(cached.blob);
          setOfflineBlobUrl(activeObjectUrl);
          setIsIframeLoading(false);
          onWebLoadedRef.current?.(doc.id, true);
          return;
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
        if (isApp && bridge?.fetchDirectDriveBase64) {
          const direct = await fetchViaAndroidDirectDrive(rawUrl);
          if (direct && !cancelled && direct.blob.size > 0) {
            const saved = await saveOfflineFileBlob(
              doc.id,
              direct.blob,
              direct.mimeType || 'image/png',
              doc.title
            );
            if (saved && !cancelled) {
              markDocAsCachedOffline(doc.id);
              const objUrl = URL.createObjectURL(direct.blob);
              activeObjectUrl = objUrl;
              setOfflineBlobUrl(objUrl);
              setPreviewError(null);
              setIsIframeLoading(false);
              onWebLoadedRef.current?.(doc.id, true);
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
      setIsIframeLoading(Boolean(htmlEmbedCheck));

      (async () => {
        const cached = await getOfflineFileBlob(doc.id);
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
        if (isApp && bridge?.fetchDirectDriveBase64) {
          const direct = await fetchViaAndroidDirectDrive(rawUrl);
          if (direct && !cancelled) {
            const htmlText = await direct.blob.text().catch(() => '');
            if (htmlText && !cancelled) {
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
        } else if (!isApp) {
          const direct = await fetchViaBrowserDirectDrive(rawUrl, 'html');
          if (direct && !cancelled) {
            const htmlText = await direct.blob.text().catch(() => '');
            if (htmlText && !cancelled) {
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

        // Browser / Direct Google Drive embed: only wait for iframe onLoad when trusted iframe is mounted
        setIsIframeLoading(Boolean(htmlEmbedCheck));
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
          }
          return;
        }

        const cached = await getOfflineFileBlob(doc.id);
        if (cancelled) return;
        if (cached) {
          markDocAsCachedOffline(doc.id);
          if (!isApp) {
            const objUrl = URL.createObjectURL(cached.blob);
            activeObjectUrl = objUrl;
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
          return;
        }
        if (offlineNow) {
          setIsIframeLoading(false);
          setPreviewError(
            'This PDF is not saved in your offline cache yet. Please connect to the internet once to open and store it offline.'
          );
          return;
        }
        if (!trustedEmbedUrl && rawUrl) {
          setIsIframeLoading(false);
          setPreviewError('Inline preview is restricted for this external URL. Use Download or Open in new tab.');
        }
        if (!isApp && rawUrl) {
          // Cache PDF directly from Google Drive in browser IndexedDB when CORS permits (zero Vercel traffic)
          const direct = await fetchViaBrowserDirectDrive(rawUrl, 'pdf');
          if (direct && !cancelled && direct.blob.size > 0) {
            const saved = await saveOfflineFileBlob(doc.id, direct.blob, 'application/pdf', doc.title);
            if (saved && !cancelled) {
              markDocAsCachedOffline(doc.id);
              onWebLoadedRef.current?.(doc.id, true);
            }
          }
          return;
        }
        // Fallback offline PDF cache inside app via direct Google Drive download (zero Vercel traffic)
        if (rawUrl && activeBridge?.fetchDirectDriveBase64) {
          const direct = await fetchViaAndroidDirectDrive(rawUrl);
          if (direct && !cancelled && direct.blob.size > 0) {
            const saved = await saveOfflineFileBlob(doc.id, direct.blob, 'application/pdf', doc.title);
            if (saved && !cancelled) {
              markDocAsCachedOffline(doc.id);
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

      (window as any).onNativePdfProgress = (docId: string, pct: number) => {
        if (docId === doc.id) {
          setNativePdfProgress(Math.max(0, Math.min(100, pct)));
        }
      };

      (window as any).onNativePdfReady = (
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

      (window as any).onNativePdfFallback = (docId: string) => {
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
        setIsIframeLoading(true);
      };

      const rafId = window.requestAnimationFrame(() => {
        if (cancelled) return;
        const ratios = computeRatios();
        try {
          activeBridge.openNativePdf(doc.id, rawUrl, ratios.left, ratios.top, ratios.width, ratios.height);
        } catch {
          (window as any).onNativePdfFallback?.(doc.id);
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
        delete (window as any).onNativePdfProgress;
        delete (window as any).onNativePdfReady;
        delete (window as any).onNativePdfFallback;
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
  }, [doc?.id, doc?.file_url, doc?.file_path, fileCategory, driveFileId]);

  if (!doc) return null;

  const safeEmbedUrl = getPdfEmbedUrl(doc.file_url || doc.file_path);
  const isLecturePreview =
    doc.type === 'Lectures' || Boolean(extractYouTubeVideoId(doc.file_url || doc.file_path || rawSourceUrl));
  const trustedIframeAllowlist = isLecturePreview ? TRUSTED_LECTURE_EMBED_HOSTS : TRUSTED_DOCUMENT_EMBED_HOSTS;
  const trustedHtmlEmbedUrl = normalizeTrustedEmbedUrl(safeEmbedUrl || rawSourceUrl, trustedIframeAllowlist);
  const trustedFallbackEmbedUrl = normalizeTrustedEmbedUrl(safeEmbedUrl, trustedIframeAllowlist);
  const hasPdfSource = Boolean(safeEmbedUrl || rawSourceUrl || offlineBlobUrl || htmlContent !== null);
  const isPyq = doc.type === 'PYQ' || doc.type === 'PYQs';
  const isLabManual = doc.type === 'Lab Manual';
  const currentImageSrc = offlineBlobUrl || imageCandidates[imageFallbackStep] || '';
  const usingDriveIframeFallbackForImage =
    !offlineBlobUrl && fileCategory === 'image' && imageFallbackStep >= imageCandidates.length && Boolean(driveFileId && trustedFallbackEmbedUrl);

  const adjustZoom = (delta: number) => {
    setZoomLevel((prev) => {
      const next = Math.min(300, Math.max(100, prev + delta));
      zoomLevelFloatRef.current = next;
      if (next === 100) setPanPosition({ x: 0, y: 0 });
      return next;
    });
  };

  return (
    <div
      className={`fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-md flex items-center justify-center pt-[max(env(safe-area-inset-top),0.75rem)] pb-[max(env(safe-area-inset-bottom),0.75rem)] px-2.5 sm:p-5 md:p-8 animate-in fade-in duration-200 overflow-hidden ${
        fileCategory === 'html' ? '' : 'select-none'
      }`}
    >
      {/* Framed Container: Continuous Solid 4-Sided Neutral Slate Border */}
      <div className="w-full h-full max-h-full max-w-5xl rounded-2xl sm:rounded-3xl border-2 sm:border-[3px] border-slate-700 bg-white shadow-2xl overflow-hidden flex flex-col relative z-10">
        {/* Static Header inside Framed Border */}
        <div className="bg-slate-50 border-b border-slate-200 px-3.5 py-2.5 sm:px-6 sm:py-3.5 flex items-center justify-between gap-2 shrink-0 z-30 select-none">
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="flex items-center space-x-1.5 min-w-0">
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
                <span className="text-[9px] sm:text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 bg-indigo-100 text-indigo-700 uppercase">
                  {fileCategory}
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
            {fileCategory === 'image' && hasPdfSource && (
              <div className="inline-flex items-center bg-slate-200/70 rounded-xl p-0.5 mr-1">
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
            {hasPdfSource && onDownload && (
              <button
                type="button"
                onClick={onDownload}
                className="inline-flex items-center space-x-1.5 px-2.5 sm:px-4 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-all shadow-sm cursor-pointer"
                title="Download File"
              >
                <Download className="w-3.5 h-3.5" />
                <span className={fileCategory === 'image' ? 'hidden sm:inline' : ''}>Download</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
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

        {/* FILE VIEWER BODY (PDF, Image, or Sandboxed HTML strictly inside the 4-sided border) */}
        <div
          ref={pdfContainerRef}
          onTouchStart={fileCategory === 'image' && !usingDriveIframeFallbackForImage ? handlePdfTouchStart : undefined}
          onTouchMove={fileCategory === 'image' && !usingDriveIframeFallbackForImage ? handlePdfTouchMove : undefined}
          onTouchEnd={fileCategory === 'image' && !usingDriveIframeFallbackForImage ? handlePdfTouchEnd : undefined}
          className={`flex-1 min-h-0 w-full bg-slate-100 relative flex flex-col ${
            fileCategory === 'image' && !usingDriveIframeFallbackForImage
              ? 'overflow-hidden select-none'
              : 'overflow-auto [-webkit-overflow-scrolling:touch]'
          }`}
          style={{
            touchAction:
              fileCategory === 'image' && !usingDriveIframeFallbackForImage ? 'none' : 'auto',
          }}
        >
          {hasPdfSource ? (
            <>
              {isIframeLoading && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-white space-y-3 pointer-events-none">
                  <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shadow-sm">
                    <Loader2 className="w-5 h-5 sm:w-6 sm:h-6 animate-spin" />
                  </div>
                  <div className="space-y-1 text-center px-4">
                    <p className="text-xs sm:text-sm font-bold text-slate-800">
                      {doc.type === 'Lectures'
                        ? 'Loading Video Preview...'
                        : fileCategory === 'image'
                        ? 'Loading Image Preview...'
                        : fileCategory === 'html'
                        ? 'Loading HTML Preview...'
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
                <div className="flex-1 p-6 sm:p-14 flex flex-col items-center justify-center text-center space-y-4 bg-slate-50">
                  <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center shadow-sm">
                    <AlertCircle className="w-6 h-6" />
                  </div>
                  <div className="space-y-1.5 max-w-md">
                    <h4 className="text-sm sm:text-base font-bold text-slate-900">
                      Could Not Render Preview Inline
                    </h4>
                    <p className="text-xs text-slate-500 leading-relaxed">{previewError}</p>
                  </div>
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
                </div>
              ) : fileCategory === 'image' ? (
                <>
                  <div
                    style={{
                      width: '100%',
                      height: '100%',
                      transform: `translate(${panPosition.x}px, ${panPosition.y}px) scale(${zoomLevel / 100})`,
                      transformOrigin: 'center center',
                      transition: isDraggingPan ? 'none' : 'transform 0.08s ease-out',
                    }}
                    className="flex-1 w-full h-full flex items-center justify-center p-2 sm:p-6 bg-slate-900/95"
                  >
                    {usingDriveIframeFallbackForImage ? (
                      <iframe
                        src={trustedFallbackEmbedUrl || undefined}
                        title={doc.title}
                        loading="eager"
                        onLoad={() => {
                          setIsIframeLoading(false);
                          onWebLoaded?.(doc.id, false);
                        }}
                        className="w-full h-full flex-1 border-0 bg-white rounded-lg"
                      />
                    ) : currentImageSrc ? (
                      <img
                        src={currentImageSrc}
                        alt={doc.title}
                        draggable={false}
                        onLoad={() => {
                          setIsIframeLoading(false);
                          onWebLoaded?.(doc.id, Boolean(offlineBlobUrl));
                        }}
                        onError={() => {
                          if (offlineBlobUrl) {
                            URL.revokeObjectURL(offlineBlobUrl);
                            setOfflineBlobUrl(null);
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
                        }}
                        className="max-w-full max-h-full object-contain rounded-lg shadow-xl select-none"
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
                      style={{ touchAction: zoomLevel > 100 ? 'none' : 'pinch-zoom pan-y' }}
                    />
                  )}
                </>
              ) : fileCategory === 'html' ? (
                <div className="flex-1 w-full h-full flex flex-col bg-white">
                  {htmlContent !== null ? (
                    <iframe
                      title={doc.title}
                      srcDoc={sanitizePreviewHtml(htmlContent)}
                      sandbox=""
                      onLoad={() => {
                        setIsIframeLoading(false);
                        onWebLoadedRef.current?.(doc.id, isHtmlOfflineCached);
                      }}
                      className="w-full h-full flex-1 border-0 bg-white"
                    />
                  ) : trustedHtmlEmbedUrl ? (
                    <iframe
                      title={doc.title}
                      src={trustedHtmlEmbedUrl}
                      sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
                      onLoad={() => {
                        setIsIframeLoading(false);
                        onWebLoadedRef.current?.(doc.id, false);
                      }}
                      className="w-full h-full flex-1 border-0 bg-white"
                      allow="fullscreen"
                    />
                  ) : (
                    <div className="flex-1 flex items-center justify-center p-6 text-center text-sm text-slate-600">
                      Inline HTML preview is unavailable for this URL. Use Download or Open externally.
                    </div>
                  )}
                </div>
              ) : useWebPdfFallback ? (
                <>
                  <div
                    style={{
                      width: '100%',
                      height: '100%',
                      transform: `translate(${panPosition.x}px, ${panPosition.y}px) scale(${zoomLevel / 100})`,
                      transformOrigin: 'center center',
                      transition: isDraggingPan ? 'none' : 'transform 0.08s ease-out',
                    }}
                    className="flex-1 w-full h-full flex flex-col"
                  >
                    {!isAndroidStudentApp() && offlineBlobUrl ? (
                      <iframe
                        src={offlineBlobUrl}
                        title={doc.title}
                        loading="eager"
                        onLoad={() => {
                          setIsIframeLoading(false);
                          onWebLoadedRef.current?.(doc.id, true);
                        }}
                        className="w-full h-full flex-1 border-0 bg-white"
                        allow="fullscreen"
                      />
                    ) : trustedFallbackEmbedUrl ? (
                      <iframe
                        src={trustedFallbackEmbedUrl}
                        title={doc.title}
                        loading="eager"
                        onLoad={() => {
                          setIsIframeLoading(false);
                          onWebLoadedRef.current?.(doc.id, false);
                        }}
                        className="w-full h-full flex-1 border-0 bg-white"
                        sandbox={
                          isLecturePreview
                            ? 'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox'
                            : 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox'
                        }
                        allow={
                          isLecturePreview
                            ? 'accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen'
                            : 'fullscreen'
                        }
                      />
                    ) : (
                      <div className="flex-1 flex items-center justify-center p-6 text-center text-sm text-slate-500">
                        Inline preview is unavailable for this URL. Use Download to open it directly.
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </>
          ) : (
            <div className="flex-1 p-6 sm:p-16 flex flex-col items-center justify-center text-center space-y-4 bg-slate-50">
              <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center shadow-sm">
                <AlertCircle className="w-6 h-6 sm:w-7 sm:h-7" />
              </div>
              <div className="space-y-1.5 max-w-md">
                <h4 className="text-sm sm:text-lg font-bold text-slate-900">
                  Actual File Not Uploaded Yet
                </h4>
                <p className="text-xs text-slate-500 leading-relaxed">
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
