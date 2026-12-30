'use client';

import React, { Suspense, useState, useMemo, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { 
  ArrowLeft, 
  Eye, 
  Download, 
  FileText, 
  FlaskConical,
  X, 
  Search,
  BookOpen,
  Maximize2,
  ExternalLink,
  Video,
  ListVideo,
  Play,
  Loader2,
  Code2,
  Cpu,
  Database,
  Globe,
  Laptop,
  LayoutGrid,
  Sigma,
  Atom,
  Copy,
  Check
} from 'lucide-react';
import { getSubjectsFor, saveSubjectsFor, deleteCustomUploadedDocument, SubjectMeta } from '../../data/notesData';
import { BranchOption, NoteDocument, SemesterOption, YearOption, LectureItem } from '../../types';
import { isSupabaseConfigured } from '../../lib/supabase';
import { isBranchMatch } from '../../lib/coordinatorService';
import { fetchDocumentsFromSupabase, fetchLecturesFromSupabase, fetchSubjectsFromSupabase } from '../../lib/supabaseService';
import { detectPreviewFileCategory, getDocumentBadgeLabel, resolveDocumentFilename } from '../../lib/fileValidation';
import {
  NoteBaseAndroidBridge,
  NoteBaseWindow,
  fetchViaDesktopCache,
  getAllOfflineBlobIdsSafe,
  getAllOfflineFileMimes,
  getDesktopCachedDocIds,
  getOfflineFileBlob,
  getSavedOfflineDocsMap,
  isAndroidBridgeReady,
  isAndroidStudentApp,
  isDesktopCacheBridgeActive,
  isDeviceOffline,
  removeDesktopCachedFile,
  removeOfflineFileBlob,
  unmarkDocCachedOffline,
  waitForAndroidBridgeReady,
} from '../../lib/offlineCache';
import { formatFileSize } from '../../lib/pdfMetadata';
import {
  normalizeSafeExternalUrl,
  openSafeExternalUrl,
} from '../../lib/urlSafety';
import {
  YouTubePlaylistVideo,
  buildLectureEmbedUrl,
  buildYouTubeWatchUrl,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
} from '../../lib/youtube';
import PdfPreviewModal from '../../components/PdfPreviewModal';
import NoteBaseLogoToggle from '../../components/NoteBaseLogoToggle';
import { trackStudentAnalytics } from '../../lib/analyticsClient';
import { copyToClipboard } from '../../lib/clipboard';

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

interface WebkitFullscreenDocument extends Document {
  webkitFullscreenElement?: Element;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface WebkitFullscreenElement extends HTMLDivElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

type UnlockableScreenOrientation = ScreenOrientation & {
  lock?: (orientation: string) => Promise<void>;
  unlock?: () => void;
};

type DocumentWithFonts = Document & {
  fonts?: { ready?: Promise<unknown> };
};

function ResultsContent() {
  const searchParams = useSearchParams();

  const year = searchParams.get('year') as YearOption | null;
  const branch = searchParams.get('branch') as BranchOption | null;
  const semester = searchParams.get('semester') as SemesterOption | null;
  const rawType = searchParams.get('type');
  const isValidType =
    rawType === 'Notes' ||
    rawType === 'PYQ' ||
    rawType === 'Lectures' ||
    rawType === 'Lab Manual';
  const type = (isValidType ? rawType : null) as 'Notes' | 'PYQ' | 'Lectures' | 'Lab Manual' | null;
  const isLectures = type === 'Lectures';
  const isLabManual = type === 'Lab Manual';
  const docTargetType: 'Notes' | 'PYQ' | 'Lab Manual' =
    type === 'PYQ' ? 'PYQ' : type === 'Lab Manual' ? 'Lab Manual' : 'Notes';

  // Active document modal state (Only loaded on-demand when student clicks a PDF)
  const [activeDoc, setActiveDoc] = useState<NoteDocument | null>(null);
  const [activeLecture, setActiveLecture] = useState<LectureItem | null>(null);
  const [playlistVideos, setPlaylistVideos] = useState<YouTubePlaylistVideo[]>([]);
  const [playlistTitle, setPlaylistTitle] = useState<string>('');
  const [isLoadingPlaylist, setIsLoadingPlaylist] = useState<boolean>(false);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [playlistSearch, setPlaylistSearch] = useState<string>('');
  const [selectedPlaylistVideoId, setSelectedPlaylistVideoId] = useState<string | null>(null);
  const activeDocRef = useRef<NoteDocument | null>(null);
  const activeLectureRef = useRef<LectureItem | null>(null);
  const modalHistoryPushedRef = useRef(false);
  const isPseudoFullscreenRef = useRef(false);
  const ignoreNextPopStateRef = useRef(0);
  const downloadSuccessTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copiedLectureId, setCopiedLectureId] = useState<string | null>(null);
  const copiedLectureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCopyLectureLink = async (lec: LectureItem) => {
    const shareUrl = buildYouTubeWatchUrl(
      extractYouTubeVideoId(lec.link),
      extractYouTubePlaylistId(lec.link),
      lec.link
    );
    if (!shareUrl) return;
    const copied = await copyToClipboard(shareUrl);
    if (!copied) return;
    setCopiedLectureId(lec.id);
    if (copiedLectureTimerRef.current) {
      clearTimeout(copiedLectureTimerRef.current);
    }
    copiedLectureTimerRef.current = setTimeout(() => {
      copiedLectureTimerRef.current = null;
      setCopiedLectureId((curr) => (curr === lec.id ? null : curr));
    }, 2000);
  };

  const triggerDownloadSuccessToast = () => {
    setDownloadSuccess(true);
    if (downloadSuccessTimerRef.current) {
      clearTimeout(downloadSuccessTimerRef.current);
    }
    downloadSuccessTimerRef.current = setTimeout(() => {
      downloadSuccessTimerRef.current = null;
      setDownloadSuccess(false);
    }, 2500);
  };

  useEffect(() => {
    return () => {
      if (downloadSuccessTimerRef.current) {
        clearTimeout(downloadSuccessTimerRef.current);
      }
      if (copiedLectureTimerRef.current) {
        clearTimeout(copiedLectureTimerRef.current);
      }
    };
  }, []);

  // Sync mobile native back button / gestures with modals (closes modals on back)
  useEffect(() => {
    const handlePopState = () => {
      if (ignoreNextPopStateRef.current > 0) {
        ignoreNextPopStateRef.current -= 1;
        // If user rapidly opened another modal while a close back() was in-flight, restore a modal entry for it
        if ((activeDocRef.current || activeLectureRef.current) && !window.history.state?.modal) {
          const modalKind = activeDocRef.current ? 'pdf' : 'video';
          window.history.pushState({ modal: modalKind }, '');
          modalHistoryPushedRef.current = true;
        }
        return;
      }
      modalHistoryPushedRef.current = false;
      try {
        const docFs = document as WebkitFullscreenDocument;
        if (document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        } else if (docFs.webkitFullscreenElement && docFs.webkitExitFullscreen) {
          docFs.webkitExitFullscreen();
        }
      } catch {}
      isPseudoFullscreenRef.current = false;
      setIsPseudoFullscreen(false);
      setIsVideoFullscreen(false);
      activeDocRef.current = null;
      activeLectureRef.current = null;
      setActiveDoc(null);
      setActiveLecture(null);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const getAndroidBridge = (): NoteBaseAndroidBridge | null => {
    if (typeof window !== 'undefined') {
      return (window as NoteBaseWindow).NoteBaseAndroid || null;
    }
    return null;
  };

  const openDocModal = (doc: NoteDocument) => {
    if (typeof window !== 'undefined') {
      if (!modalHistoryPushedRef.current) {
        window.history.pushState({ modal: 'pdf' }, '');
      } else {
        window.history.replaceState({ modal: 'pdf' }, '');
      }
      modalHistoryPushedRef.current = true;

      // Remember opened file metadata locally so cached files stay tracked across sessions
      if (doc.file_url || doc.file_path) {
        try {
          const raw = localStorage.getItem('notebase_cached_pdf_docs');
          const map = raw ? JSON.parse(raw) : {};
          map[doc.id] = doc;
          localStorage.setItem('notebase_cached_pdf_docs', JSON.stringify(map));
        } catch {}
      }
    }
    activeDocRef.current = doc;
    setActiveDoc(doc);
  };

  const closeDocModal = () => {
    if (!activeDocRef.current) return;
    activeDocRef.current = null;
    const bridge = getAndroidBridge();
    if (bridge?.closeNativePdf && isAndroidBridgeReady()) {
      try {
        bridge.closeNativePdf();
      } catch {}
    }
    setActiveDoc(null);
    if (typeof window !== 'undefined' && modalHistoryPushedRef.current && window.history.state?.modal) {
      modalHistoryPushedRef.current = false;
      ignoreNextPopStateRef.current += 1;
      window.history.back();
    } else {
      modalHistoryPushedRef.current = false;
    }
  };

  const closeDocModalRef = useRef(closeDocModal);
  closeDocModalRef.current = closeDocModal;

  // Expose synchronous close helper for Android hardware back button (closes PDF or Video modal)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const nbWin = window as NoteBaseWindow;
    nbWin.__closeNoteBaseModalIfOpen = () => {
      if (activeDocRef.current) {
        closeDocModalRef.current();
        return true;
      }
      if (activeLectureRef.current) {
        const docFs = document as WebkitFullscreenDocument;
        if (isPseudoFullscreenRef.current || document.fullscreenElement || docFs.webkitFullscreenElement) {
          toggleVideoFullscreen();
          return true;
        }
        closeLectureModal();
        return true;
      }
      return false;
    };
    nbWin.__closeNoteBasePdfIfOpen = () => {
      if (activeDocRef.current) {
        closeDocModalRef.current();
        return true;
      }
      return false;
    };
    return () => {
      delete nbWin.__closeNoteBaseModalIfOpen;
      delete nbWin.__closeNoteBasePdfIfOpen;
    };
  }, [activeDoc, activeLecture]);

  const openLectureModal = (lec: LectureItem) => {
    if (typeof window !== 'undefined') {
      if (!window.history.state?.modal && !modalHistoryPushedRef.current) {
        window.history.pushState({ modal: 'video' }, '');
      } else {
        window.history.replaceState({ modal: 'video' }, '');
      }
      modalHistoryPushedRef.current = true;
    }
    activeLectureRef.current = lec;
    setActiveLecture(lec);
  };

  const closeLectureModal = () => {
    if (!activeLectureRef.current) return;
    activeLectureRef.current = null;
    try {
      const docFs = document as WebkitFullscreenDocument;
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      } else if (docFs.webkitFullscreenElement && docFs.webkitExitFullscreen) {
        docFs.webkitExitFullscreen();
      }
    } catch {}
    isPseudoFullscreenRef.current = false;
    setIsPseudoFullscreen(false);
    setIsVideoFullscreen(false);
    try {
      if (screen.orientation && 'unlock' in screen.orientation) {
        (screen.orientation as UnlockableScreenOrientation).unlock?.();
      }
    } catch {}
    setActiveLecture(null);
    if (typeof window !== 'undefined' && modalHistoryPushedRef.current && window.history.state?.modal) {
      modalHistoryPushedRef.current = false;
      ignoreNextPopStateRef.current += 1;
      window.history.back();
    } else {
      modalHistoryPushedRef.current = false;
    }
  };

  useEffect(() => {
    if (!activeLecture) {
      try {
        if (screen.orientation && 'unlock' in screen.orientation) {
          (screen.orientation as UnlockableScreenOrientation).unlock?.();
        }
      } catch {}
      setPlaylistVideos([]);
      setPlaylistTitle('');
      setIsLoadingPlaylist(false);
      setPlaylistError(null);
      setPlaylistSearch('');
      setSelectedPlaylistVideoId(null);
      return;
    }

    const listId = extractYouTubePlaylistId(activeLecture.link);
    const initialVideoId = extractYouTubeVideoId(activeLecture.link) || null;
    setSelectedPlaylistVideoId(initialVideoId);
    setPlaylistSearch('');
    setPlaylistError(null);

    if (!listId) {
      setPlaylistVideos([]);
      setPlaylistTitle('');
      setIsLoadingPlaylist(false);
      return;
    }

    const cacheKey = `notebase_yt_pl_${listId}`;
    try {
      const cachedRaw = sessionStorage.getItem(cacheKey);
      if (cachedRaw) {
        const cachedParsed = JSON.parse(cachedRaw);
        if (cachedParsed && Array.isArray(cachedParsed.videos) && cachedParsed.videos.length > 0) {
          setPlaylistVideos(cachedParsed.videos);
          setPlaylistTitle(String(cachedParsed.playlistTitle || ''));
          setIsLoadingPlaylist(false);
          return;
        }
      }
    } catch {}

    const controller = new AbortController();
    setPlaylistVideos([]);
    setPlaylistTitle('');
    setIsLoadingPlaylist(true);

    fetch(`/api/youtube-playlist?list=${encodeURIComponent(listId)}`, {
      signal: controller.signal,
    })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (controller.signal.aborted) return;
        if (ok && data?.success && Array.isArray(data.videos)) {
          setPlaylistVideos(data.videos);
          setPlaylistTitle(String(data.playlistTitle || ''));
          try {
            if (data.videos.length > 0) {
              sessionStorage.setItem(
                cacheKey,
                JSON.stringify({
                  playlistTitle: String(data.playlistTitle || ''),
                  videos: data.videos,
                })
              );
            }
          } catch {}
        } else {
          setPlaylistError(data?.error || 'Could not load playlist videos.');
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setPlaylistError('Could not load playlist videos. Check your connection.');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoadingPlaylist(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [activeLecture]);

  const [downloadSuccess, setDownloadSuccess] = useState(false);
  const [subjectsVersion, setSubjectsVersion] = useState(0);

  // Network online/offline monitor
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const syncNetwork = () => setIsOffline(isDeviceOffline());
      syncNetwork();
      const onOnline = () => setIsOffline(isDeviceOffline());
      const onOffline = () => setIsOffline(true);
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      window.addEventListener('notebase-bridge-ready', syncNetwork);
      return () => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('notebase-bridge-ready', syncNetwork);
      };
    }
  }, []);

  // Video container & fullscreen state
  const videoPlayerContainerRef = useRef<HTMLDivElement>(null);
  const [isVideoFullscreen, setIsVideoFullscreen] = useState(false);

  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);

  useEffect(() => {
    const handleFsChange = () => {
      const fsActive = Boolean(
        document.fullscreenElement || (document as WebkitFullscreenDocument).webkitFullscreenElement
      );
      setIsVideoFullscreen(fsActive);
      if (!fsActive) {
        try {
          if (screen.orientation && 'unlock' in screen.orientation) {
            (screen.orientation as UnlockableScreenOrientation).unlock?.();
          }
        } catch {}
      }
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
    };
  }, []);

  useEffect(() => {
    if (!activeLecture) {
      isPseudoFullscreenRef.current = false;
      setIsPseudoFullscreen(false);
      setIsVideoFullscreen(false);
    }
  }, [activeLecture]);

  useEffect(() => {
    isPseudoFullscreenRef.current = isPseudoFullscreen;
  }, [isPseudoFullscreen]);

  const toggleVideoFullscreen = () => {
    const el = videoPlayerContainerRef.current as WebkitFullscreenElement | null;
    const doc = document as WebkitFullscreenDocument;
    const hasNativeFs = Boolean(el && (el.requestFullscreen || el.webkitRequestFullscreen));

    if (!document.fullscreenElement && !doc.webkitFullscreenElement && !isPseudoFullscreenRef.current) {
      if (hasNativeFs && el) {
        if (el.requestFullscreen) {
          el.requestFullscreen()
            .then(() => setIsVideoFullscreen(true))
            .catch(() => {
              setIsPseudoFullscreen(true);
              setIsVideoFullscreen(true);
            });
        } else if (el.webkitRequestFullscreen) {
          try {
            el.webkitRequestFullscreen();
            setIsVideoFullscreen(true);
          } catch {
            setIsPseudoFullscreen(true);
            setIsVideoFullscreen(true);
          }
        }
      } else {
        // iPhone Safari does not allow requestFullscreen on container divs
        setIsPseudoFullscreen(true);
        setIsVideoFullscreen(true);
      }
      try {
        if (screen.orientation && 'lock' in screen.orientation) {
          (screen.orientation as UnlockableScreenOrientation).lock?.('landscape')?.catch(() => {});
        }
      } catch {}
    } else {
      setIsPseudoFullscreen(false);
      setIsVideoFullscreen(false);
      if (document.fullscreenElement || doc.webkitFullscreenElement) {
        if (doc.exitFullscreen) {
          doc.exitFullscreen().catch(() => {});
        } else if (doc.webkitExitFullscreen) {
          doc.webkitExitFullscreen();
        }
      }
      try {
        if (screen.orientation && 'unlock' in screen.orientation) {
          (screen.orientation as UnlockableScreenOrientation).unlock?.();
        }
      } catch {}
    }
  };

  const [hasMounted, setHasMounted] = useState(false);
  const [isAndroidApp, setIsAndroidApp] = useState(false);
  const [bridgeReadyTick, setBridgeReadyTick] = useState(0);

  // Local device storage cache for already-opened files
  const [cachedPdfIds, setCachedPdfIds] = useState<Set<string>>(() => new Set<string>());
  const [offlineMimeMap, setOfflineMimeMap] = useState<Record<string, string>>({});
  const cachedPdfIdsRef = useRef<Set<string>>(cachedPdfIds);
  cachedPdfIdsRef.current = cachedPdfIds;

  useEffect(() => {
    if (!isAndroidApp || isAndroidBridgeReady()) return;
    let active = true;
    waitForAndroidBridgeReady(2000).then((ready) => {
      if (active && ready) {
        setBridgeReadyTick((v) => v + 1);
      }
    });
    const onReady = () => {
      if (active) setBridgeReadyTick((v) => v + 1);
    };
    window.addEventListener('notebase-bridge-ready', onReady);
    return () => {
      active = false;
      window.removeEventListener('notebase-bridge-ready', onReady);
    };
  }, [isAndroidApp]);

  useEffect(() => {
    // Only record an actual page load here (SPA navigation from `/` is deduped in runtime;
    // filter searches are tracked strictly when clicking Search on `/`).
    trackStudentAnalytics({ eventType: 'portal_load' });
  }, []);

  useEffect(() => {
    setHasMounted(true);
    const appMode = isAndroidStudentApp();
    setIsAndroidApp(appMode);
    try {
      const savedMeta = localStorage.getItem('notebase_real_pdf_meta');
      if (savedMeta) setRealPdfMeta(JSON.parse(savedMeta));
    } catch {}

    try {
      const savedCached = localStorage.getItem('notebase_cached_pdf_ids');
      if (savedCached) setCachedPdfIds(new Set(JSON.parse(savedCached)));
    } catch {}

    let active = true;
    const handleNativePdfEvicted = (ev: Event) => {
      const evictedId = (ev as CustomEvent<string>)?.detail;
      if (typeof evictedId !== 'string' || !evictedId) return;
      unmarkDocCachedOffline(evictedId);
      setCachedPdfIds((prev) => {
        if (!prev.has(evictedId)) return prev;
        const next = new Set(prev);
        next.delete(evictedId);
        return next;
      });
    };
    window.addEventListener('notebase-native-pdf-evicted', handleNativePdfEvicted);

    const syncLocalIndicators = () => {
      Promise.all([
        getAllOfflineBlobIdsSafe().catch(() => ({ ok: false, ids: [] as string[] })),
        getDesktopCachedDocIds().catch(() => [] as string[]),
        getAllOfflineFileMimes().catch(() => ({} as Record<string, string>)),
      ])
        .then(([idbRes, desktopIds, mimeMap]) => {
          if (!active) return;
          if (mimeMap && Object.keys(mimeMap).length > 0) {
            setOfflineMimeMap((prev) => ({ ...prev, ...mimeMap }));
          }
          const idbIds = idbRes.ok ? idbRes.ids : [];
          const mergedIds = Array.from(new Set([...idbIds, ...desktopIds]));
          const idbSet = new Set(idbIds);
          const desktopSet = new Set(desktopIds);
          const bridge = appMode && isAndroidBridgeReady() ? getAndroidBridge() : null;

          let currentSet: Set<string> = new Set();
          try {
            const rawSaved = localStorage.getItem('notebase_cached_pdf_ids');
            if (rawSaved) currentSet = new Set(JSON.parse(rawSaved));
          } catch {}

          const toPrune: string[] = [];
          if (idbRes.ok && bridge && typeof bridge.isPdfCachedOnDisk === 'function') {
            for (const existingId of Array.from(currentSet)) {
              if (!idbSet.has(existingId) && !desktopSet.has(existingId)) {
                try {
                  if (!bridge.isPdfCachedOnDisk?.(existingId)) {
                    toPrune.push(existingId);
                  }
                } catch {}
              }
            }
          }
          for (const pruneId of toPrune) {
            unmarkDocCachedOffline(pruneId);
          }

          setCachedPdfIds((prev) => {
            const next = new Set(prev);
            let changed = false;
            for (const pruneId of toPrune) {
              if (next.delete(pruneId)) changed = true;
            }
            for (const id of mergedIds) {
              if (!next.has(id)) {
                next.add(id);
                changed = true;
              }
            }
            if (changed) {
              try {
                localStorage.setItem('notebase_cached_pdf_ids', JSON.stringify(Array.from(next)));
              } catch {}
              return next;
            }
            return prev;
          });
        })
        .catch(() => {});
    };

    const handleDesktopBridgeReady = () => syncLocalIndicators();
    window.addEventListener('notebase-desktop-bridge-ready', handleDesktopBridgeReady);
    syncLocalIndicators();

    return () => {
      active = false;
      window.removeEventListener('notebase-native-pdf-evicted', handleNativePdfEvicted);
      window.removeEventListener('notebase-desktop-bridge-ready', handleDesktopBridgeReady);
    };
  }, []);

  // Re-prune native Android disk cache entries once bridge finishes wrapping on cold/offline load
  useEffect(() => {
    if (!isAndroidApp || !isAndroidBridgeReady()) return;
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.isPdfCachedOnDisk !== 'function') return;
    let active = true;
    getAllOfflineBlobIdsSafe()
      .catch(() => ({ ok: false, ids: [] as string[] }))
      .then((idbRes) => {
        if (!active || !idbRes.ok) return;
        const idbSet = new Set(idbRes.ids);
        let currentSet: Set<string> = new Set();
        try {
          const rawSaved = localStorage.getItem('notebase_cached_pdf_ids');
          if (rawSaved) currentSet = new Set(JSON.parse(rawSaved));
        } catch {}

        const toPrune: string[] = [];
        for (const existingId of Array.from(currentSet)) {
          if (!idbSet.has(existingId)) {
            try {
              if (!bridge.isPdfCachedOnDisk?.(existingId)) {
                toPrune.push(existingId);
              }
            } catch {}
          }
        }
        for (const pruneId of toPrune) {
          unmarkDocCachedOffline(pruneId);
        }

        if (toPrune.length > 0) {
          setCachedPdfIds((prev) => {
            const next = new Set(prev);
            let changed = false;
            for (const pruneId of toPrune) {
              if (next.delete(pruneId)) changed = true;
            }
            if (changed) {
              try {
                localStorage.setItem('notebase_cached_pdf_ids', JSON.stringify(Array.from(next)));
              } catch {}
              return next;
            }
            return prev;
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAndroidApp, bridgeReadyTick]);

  // Locally saved & previously opened document metadata
  const allSavedOfflineDocs = useMemo<NoteDocument[]>(() => {
    void activeDoc;
    void bridgeReadyTick;
    if (!hasMounted) return [];
    const map = getSavedOfflineDocsMap();
    const bridge = isAndroidApp && isAndroidBridgeReady() ? getAndroidBridge() : null;
    return Object.values(map).filter((doc) => {
      if (!doc || !doc.id) return false;
      const hasFile = Boolean(doc.file_url || doc.file_path);
      if (!hasFile) return false;
      const inCachedSet = cachedPdfIds.has(doc.id);
      let onAndroidDisk = false;
      try {
        onAndroidDisk = Boolean(bridge?.isPdfCachedOnDisk?.(doc.id));
      } catch {}
      return inCachedSet || onAndroidDisk;
    });
  }, [hasMounted, isAndroidApp, cachedPdfIds, activeDoc, bridgeReadyTick]);

  // Real PDF metadata (exact page count & size measured from actual PDF files)
  const [realPdfMeta, setRealPdfMeta] = useState<Record<string, { pages: number; size: string }>>({});

  const saveRealPdfMeta = (docId: string, pages: number, fileSizeBytes?: number) => {
    if (!docId || (pages <= 0 && (!fileSizeBytes || fileSizeBytes <= 0))) return;
    const formattedSize = fileSizeBytes && fileSizeBytes > 0 ? formatFileSize(fileSizeBytes) : '';
    setRealPdfMeta((prev) => {
      const existing = prev[docId] || { pages: 0, size: '' };
      const nextEntry = {
        pages: pages > 0 ? pages : existing.pages,
        size: formattedSize || existing.size,
      };
      if (existing.pages === nextEntry.pages && existing.size === nextEntry.size) return prev;
      const next = { ...prev, [docId]: nextEntry };
      try {
        localStorage.setItem('notebase_real_pdf_meta', JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  // Listen for dynamic subject updates made by coordinators
  useEffect(() => {
    const handleUpdate = () => setSubjectsVersion((v) => v + 1);
    window.addEventListener('notehub_subjects_changed', handleUpdate);
    window.addEventListener('storage', handleUpdate);
    return () => {
      window.removeEventListener('notehub_subjects_changed', handleUpdate);
      window.removeEventListener('storage', handleUpdate);
    };
  }, []);

  // Supabase cloud subjects
  const [cloudSubjects, setCloudSubjects] = useState<SubjectMeta[]>([]);
  const [cloudSubjectsLoaded, setCloudSubjectsLoaded] = useState<boolean>(false);
  const [isLoadingSubjects, setIsLoadingSubjects] = useState<boolean>(true);
  const [docsFetchError, setDocsFetchError] = useState<string | null>(null);
  const [lecturesFetchError, setLecturesFetchError] = useState<string | null>(null);
  const [retryFetchNonce, setRetryFetchNonce] = useState<number>(0);

  // Restore localStorage caches on client mount/scope change to prevent SSR/hydration mismatch
  useEffect(() => {
    if (!year || !branch || !semester || !type) return;
    setCloudSubjectsLoaded(false);
    setDocsFetchError(null);
    setLecturesFetchError(null);
    const restoredScope = `${year}___${branch}___${semester}___${type}`;
    try {
      const savedSubjs = localStorage.getItem(`notebase_cloud_subjs_${year}_${branch}_${semester}`);
      if (savedSubjs) {
        const parsed = JSON.parse(savedSubjs);
        setCloudSubjects(Array.isArray(parsed) ? parsed : []);
      } else {
        setCloudSubjects([]);
      }
      const savedActive = localStorage.getItem(`notebase_active_subj_${year}_${branch}_${semester}_${type}`);
      setSelectedSubject(savedActive || '');

      if (type === 'Lectures') {
        const lecsKey = `notebase_lectures_${year}_${branch}_${semester}`;
        const grouped: Record<string, LectureItem[]> = {};
        const savedLecs = localStorage.getItem(lecsKey);
        if (savedLecs !== null) {
          const parsedSaved = JSON.parse(savedLecs);
          if (parsedSaved && typeof parsedSaved === 'object') {
            Object.assign(grouped, parsedSaved);
          }
        } else {
          const rawLecs = localStorage.getItem('notehub_custom_lectures');
          if (rawLecs) {
            const parsedLecs: Array<LectureItem & { year?: string; branch?: string }> = JSON.parse(rawLecs);
            if (Array.isArray(parsedLecs)) {
              for (const item of parsedLecs) {
                if (
                  item &&
                  item.year === year &&
                  isBranchMatch(item.branch || '', branch) &&
                  item.semester === semester &&
                  item.subject
                ) {
                  if (!grouped[item.subject]) grouped[item.subject] = [];
                  grouped[item.subject].push({
                    id: item.id,
                    title: item.title,
                    subject: item.subject,
                    semester: item.semester,
                    faculty: item.faculty,
                    link: item.link,
                    date: item.date,
                  });
                }
              }
            }
          }
        }
        setScopedLecturesState({ scope: restoredScope, data: grouped });
        setScopedDocsState({ scope: restoredScope, data: {} });
      } else {
        const docsKey = `notebase_docs_${year}_${branch}_${semester}_${type}`;
        const initial: Record<string, NoteDocument[]> = {};
        const savedDocs = localStorage.getItem(docsKey);
        if (savedDocs !== null) {
          const parsedSaved = JSON.parse(savedDocs);
          if (parsedSaved && typeof parsedSaved === 'object') {
            Object.assign(initial, parsedSaved);
          }
        }
        setScopedDocsState({ scope: restoredScope, data: initial });
        setScopedLecturesState({ scope: restoredScope, data: {} });
      }
    } catch {}
  }, [year, branch, semester, type]);

  // Fetch subjects from Supabase cloud on mount and recover cleanly when returning online
  useEffect(() => {
    let isMounted = true;
    if (!year || !branch || !semester || !type || !isValidType) {
      setIsLoadingSubjects(false);
      return;
    }

    const matchesViewCategory = (list: SubjectMeta[]) =>
      list.some((s) => (isLabManual ? s.category === 'Lab' : s.category !== 'Lab'));

    const local = getSubjectsFor(year, branch, semester);
    let hasCached = Array.isArray(local) && matchesViewCategory(local);
    if (!hasCached && typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(`notebase_cloud_subjs_${year}_${branch}_${semester}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          hasCached = Array.isArray(parsed) && matchesViewCategory(parsed);
        }
      } catch {}
    }
    const offlineNow = isOffline || isDeviceOffline();
    if (!hasCached && !offlineNow) {
      setIsLoadingSubjects(true);
    } else {
      setIsLoadingSubjects(false);
    }

    if (offlineNow) {
      setIsLoadingSubjects(false);
      return () => {
        isMounted = false;
      };
    }

    fetchSubjectsFromSupabase(year, branch, semester).then((cloudSubjs) => {
      if (isMounted) {
        if (Array.isArray(cloudSubjs)) {
          setCloudSubjects(cloudSubjs);
          setCloudSubjectsLoaded(true);
          try {
            localStorage.setItem(`notebase_cloud_subjs_${year}_${branch}_${semester}`, JSON.stringify(cloudSubjs));
          } catch {}
          saveSubjectsFor(year, branch, semester, cloudSubjs);

          // Prune any deleted subjects from UI snapshots so removed subjects never reappear offline
          try {
            const validAllLower = new Set(cloudSubjs.map((s) => s.title.trim().toLowerCase()));
            const validLabLower = new Set(
              cloudSubjs.filter((s) => s.category === 'Lab').map((s) => s.title.trim().toLowerCase())
            );
            const validRegularLower = new Set(
              cloudSubjs.filter((s) => s.category !== 'Lab').map((s) => s.title.trim().toLowerCase())
            );

            for (const t of ['Notes', 'PYQ', 'Lab Manual'] as const) {
              const allowedSet = t === 'Lab Manual' ? validLabLower : validRegularLower;
              const dk = `notebase_docs_${year}_${branch}_${semester}_${t}`;
              const rawDocsMap = localStorage.getItem(dk);
              if (rawDocsMap) {
                const docsMap: Record<string, NoteDocument[]> = JSON.parse(rawDocsMap);
                if (docsMap && typeof docsMap === 'object') {
                  let changed = false;
                  for (const subjKey of Object.keys(docsMap)) {
                    if (!allowedSet.has(subjKey.trim().toLowerCase())) {
                      delete docsMap[subjKey];
                      changed = true;
                    }
                  }
                  if (changed) {
                    localStorage.setItem(dk, JSON.stringify(docsMap));
                  }
                }
              }
            }

            // Also prune scopedDocsState in memory for active type if it holds deleted subject keys
            const activeAllowedSet = isLabManual ? validLabLower : validRegularLower;
            if (type !== 'Lectures') {
              setScopedDocsState((prev) => {
                if (prev.scope !== `${year}___${branch}___${semester}___${type}`) return prev;
                let changed = false;
                const nextData = { ...prev.data };
                for (const subjKey of Object.keys(nextData)) {
                  if (!activeAllowedSet.has(subjKey.trim().toLowerCase())) {
                    delete nextData[subjKey];
                    changed = true;
                  }
                }
                return changed ? { ...prev, data: nextData } : prev;
              });
            } else {
              setScopedLecturesState((prev) => {
                if (prev.scope !== `${year}___${branch}___${semester}___${type}`) return prev;
                let changed = false;
                const nextData = { ...prev.data };
                for (const subjKey of Object.keys(nextData)) {
                  if (!validRegularLower.has(subjKey.trim().toLowerCase())) {
                    delete nextData[subjKey];
                    changed = true;
                  }
                }
                return changed ? { ...prev, data: nextData } : prev;
              });
            }

            // Clear stale active subject selection if removed on server
            for (const t of ['Notes', 'PYQ', 'Lab Manual', 'Lectures'] as const) {
              const ak = `notebase_active_subj_${year}_${branch}_${semester}_${t}`;
              const savedSel = localStorage.getItem(ak);
              const targetSet = t === 'Lab Manual' ? validLabLower : validRegularLower;
              if (savedSel && !targetSet.has(savedSel.trim().toLowerCase())) {
                localStorage.removeItem(ak);
              }
            }

            // Prune deleted subject lecture snapshots in this scope
            const lecSnapKey = `notebase_lectures_${year}_${branch}_${semester}`;
            const rawLecSnap = localStorage.getItem(lecSnapKey);
            if (rawLecSnap) {
              try {
                const parsedLecSnap = JSON.parse(rawLecSnap);
                if (parsedLecSnap && typeof parsedLecSnap === 'object' && !Array.isArray(parsedLecSnap)) {
                  let lecSnapChanged = false;
                  const nextLecSnap: Record<string, LectureItem[]> = {};
                  for (const [subjKey, subjItems] of Object.entries(parsedLecSnap)) {
                    if (validAllLower.has(subjKey.trim().toLowerCase())) {
                      nextLecSnap[subjKey] = Array.isArray(subjItems) ? (subjItems as LectureItem[]) : [];
                    } else {
                      lecSnapChanged = true;
                    }
                  }
                  if (lecSnapChanged) {
                    if (Object.keys(nextLecSnap).length > 0) {
                      localStorage.setItem(lecSnapKey, JSON.stringify(nextLecSnap));
                    } else {
                      localStorage.removeItem(lecSnapKey);
                    }
                  }
                }
              } catch {}
            }

            // Prune deleted subject items from notehub_custom_documents, cached offline docs, & notehub_custom_lectures in this scope
            const deletedSubjDocIds = new Set<string>();
            const rawCustomDocs = localStorage.getItem('notehub_custom_documents');
            if (rawCustomDocs) {
              const parsedCustomDocs: NoteDocument[] = JSON.parse(rawCustomDocs);
              if (Array.isArray(parsedCustomDocs)) {
                const prunedDocs = parsedCustomDocs.filter((d) => {
                  const shouldDelete =
                    d &&
                    d.year === year &&
                    isBranchMatch(d.branch, branch) &&
                    d.semester === semester &&
                    d.subject &&
                    !validAllLower.has(d.subject.trim().toLowerCase());
                  if (shouldDelete && d.id) {
                    deletedSubjDocIds.add(d.id);
                  }
                  return !shouldDelete;
                });
                if (prunedDocs.length !== parsedCustomDocs.length) {
                  localStorage.setItem('notehub_custom_documents', JSON.stringify(prunedDocs));
                }
              }
            }

            const cachedDocsMap = getSavedOfflineDocsMap();
            let cachedDocsChanged = false;
            for (const [docId, cachedDoc] of Object.entries(cachedDocsMap)) {
              if (
                cachedDoc &&
                cachedDoc.year === year &&
                isBranchMatch(cachedDoc.branch, branch) &&
                cachedDoc.semester === semester &&
                cachedDoc.subject &&
                !validAllLower.has(cachedDoc.subject.trim().toLowerCase())
              ) {
                delete cachedDocsMap[docId];
                deletedSubjDocIds.add(docId);
                cachedDocsChanged = true;
              }
            }
            if (cachedDocsChanged) {
              try {
                localStorage.setItem('notebase_cached_pdf_docs', JSON.stringify(cachedDocsMap));
              } catch {}
            }

            if (deletedSubjDocIds.size > 0) {
              const bridge = isAndroidApp && isAndroidBridgeReady() ? getAndroidBridge() : null;
              deletedSubjDocIds.forEach((delId) => {
                void removeOfflineFileBlob(delId).catch(() => {});
                try {
                  bridge?.removeCachedPdf?.(delId);
                } catch {}
              });
              setCachedPdfIds((prev) => {
                const next = new Set(prev);
                let changed = false;
                deletedSubjDocIds.forEach((delId) => {
                  if (next.delete(delId)) changed = true;
                });
                if (changed) {
                  try {
                    localStorage.setItem('notebase_cached_pdf_ids', JSON.stringify(Array.from(next)));
                  } catch {}
                  return next;
                }
                return prev;
              });
            }

            const rawCustomLecs = localStorage.getItem('notehub_custom_lectures');
            if (rawCustomLecs) {
              const parsedCustomLecs: Array<{
                year?: string;
                branch?: string;
                semester?: string;
                subject?: string;
              }> = JSON.parse(rawCustomLecs);
              if (Array.isArray(parsedCustomLecs)) {
                const prunedLecs = parsedCustomLecs.filter(
                  (l) =>
                    !(
                      l &&
                      l.year === year &&
                      isBranchMatch(l.branch || '', branch) &&
                      l.semester === semester &&
                      l.subject &&
                      !validAllLower.has(l.subject.trim().toLowerCase())
                    )
                );
                if (prunedLecs.length !== parsedCustomLecs.length) {
                  localStorage.setItem('notehub_custom_lectures', JSON.stringify(prunedLecs));
                }
              }
            }
          } catch {}

          setSubjectsVersion((v) => v + 1);
        }
        setIsLoadingSubjects(false);
      }
    }).catch(() => {
      if (isMounted) setIsLoadingSubjects(false);
    });
    return () => {
      isMounted = false;
    };
  }, [year, branch, semester, type, isLabManual, isOffline, isAndroidApp, isValidType]);

  // Retrieve subjects (or Labs when type === 'Lab Manual') belonging strictly to last synced/cached snapshot for this Year, Branch, and Semester
  const subjectsList = useMemo(() => {
    void subjectsVersion;
    if (!hasMounted || !year || !branch || !semester || !type) return [];
    const mergedMap = new Map<string, SubjectMeta>();
    if (cloudSubjectsLoaded) {
      for (const c of cloudSubjects) {
        mergedMap.set(c.title.toLowerCase(), c);
      }
    } else if (cloudSubjects.length > 0) {
      for (const c of cloudSubjects) {
        mergedMap.set(c.title.toLowerCase(), c);
      }
    } else {
      const local = getSubjectsFor(year, branch, semester);
      for (const s of local) {
        mergedMap.set(s.title.toLowerCase(), s);
      }
    }

    return Array.from(mergedMap.values()).filter((s) =>
      isLabManual ? s.category === 'Lab' : s.category !== 'Lab'
    );
  }, [hasMounted, year, branch, semester, type, isLabManual, subjectsVersion, cloudSubjects, cloudSubjectsLoaded]);

  const subjectStripRef = useRef<HTMLDivElement>(null);
  const [subjectScrollBar, setSubjectScrollBar] = useState({
    scrollable: false,
    thumbPct: 26,
    leftPct: 0,
  });

  const updateSubjectScrollBar = () => {
    const el = subjectStripRef.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    const maxScroll = scrollWidth - clientWidth;
    if (maxScroll <= 4) {
      setSubjectScrollBar({ scrollable: false, thumbPct: 100, leftPct: 0 });
      return;
    }
    const thumbPct = Math.max(18, Math.min(72, (clientWidth / scrollWidth) * 100));
    const leftPct = (scrollLeft / maxScroll) * (100 - thumbPct);
    setSubjectScrollBar({ scrollable: true, thumbPct, leftPct });
  };

  useEffect(() => {
    updateSubjectScrollBar();
    window.addEventListener('resize', updateSubjectScrollBar);
    const el = subjectStripRef.current;
    const ro = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(updateSubjectScrollBar) : null;
    if (el && ro) {
      ro.observe(el);
    }
    let cancelled = false;
    (document as DocumentWithFonts).fonts?.ready?.then(() => {
      if (!cancelled) updateSubjectScrollBar();
    }).catch(() => {});
    return () => {
      cancelled = true;
      window.removeEventListener('resize', updateSubjectScrollBar);
      ro?.disconnect();
    };
  }, [subjectsList]);

  const renderSubjectIcon = (title: string, isSelected: boolean, isLab?: boolean) => {
    const t = title.toLowerCase();
    const cls = `w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-white' : 'text-slate-700'}`;
    if (isLab) {
      return <FlaskConical className={cls} />;
    }
    if (/\b(dsa|data structure|algorithm|code|programming|c\+\+|java|python|software|compiler|oop)\b/.test(t)) {
      return <Code2 className={cls} />;
    }
    if (/\b(math|calculus|algebra|discrete|probability|statistics|comput)\b/.test(t)) {
      return <Sigma className={cls} />;
    }
    if (/\b(ai|artificial|ml|machine|neural|iot|microprocessor|architecture|vlsi|embedded|digital)\b/.test(t)) {
      return <Cpu className={cls} />;
    }
    if (/\b(dbms|database|sql|data|os|operating)\b/.test(t)) {
      return <Database className={cls} />;
    }
    if (/\b(network|web|cloud|cyber|internet|security)\b/.test(t)) {
      return <Globe className={cls} />;
    }
    if (/\b(physics|chem|bio|science|thermodynamics|mechanics|quantum)\b/.test(t)) {
      return <Atom className={cls} />;
    }
    if (/\b(cs|computer|it)\b/.test(t)) {
      return <Laptop className={cls} />;
    }
    return <LayoutGrid className={cls} />;
  };

  // Selected subject filter: defaults to None (''), loading materials lazily only when student picks a subject
  const [selectedSubject, setSelectedSubject] = useState<string>('');

  const handleSelectSubject = (subjTitle: string) => {
    setDocsFetchError(null);
    setLecturesFetchError(null);
    if (!subjTitle) {
      setSelectedSubject('');
      setIsLoadingLectures(false);
      setIsLoadingSubjectDocs(false);
      if (year && branch && semester && type) {
        try {
          localStorage.removeItem(`notebase_active_subj_${year}_${branch}_${semester}_${type}`);
        } catch {}
      }
      return;
    }

    setSelectedSubject(subjTitle);
    if (year && branch && semester && type) {
      if (type === 'Lectures') {
        const lecKey = `${year}___${branch}___${semester}___Lectures___${subjTitle}`;
        const hasCachedLectures =
          fetchedLecturesRef.current.has(lecKey) || subjTitle in subjectLecturesCacheRef.current;
        setIsLoadingLectures(!hasCachedLectures && !isOffline && !isDeviceOffline());
      } else {
        const docKey = `${year}___${branch}___${semester}___${docTargetType}___${subjTitle}`;
        const hasCachedDocs =
          fetchedSubjectsRef.current.has(docKey) || subjTitle in subjectDocsCacheRef.current;
        setIsLoadingSubjectDocs(!hasCachedDocs && !isOffline && !isDeviceOffline());
      }
      try {
        localStorage.setItem(`notebase_active_subj_${year}_${branch}_${semester}_${type}`, subjTitle);
      } catch {}
    }
  };

  // Active selected subject: '' means None (default after every filter search until student picks a subject)
  const activeSubject = useMemo(() => {
    if (selectedSubject && subjectsList.some((s) => s.title === selectedSubject)) {
      return selectedSubject;
    }
    return '';
  }, [selectedSubject, subjectsList]);

  const activeSubjectRef = useRef<string>(activeSubject);
  activeSubjectRef.current = activeSubject;

  const unmountedRef = useRef(false);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  const activeScope = year && branch && semester && type ? `${year}___${branch}___${semester}___${type}` : '';
  const scopeSeqRef = useRef(0);

  // Per-subject lecture cache (hydrated via useEffect for SSR parity, isolated per scope)
  const [scopedLecturesState, setScopedLecturesState] = useState<{
    scope: string;
    data: Record<string, LectureItem[]>;
  }>({ scope: '', data: {} });
  const subjectLecturesCache = useMemo(
    () => (scopedLecturesState.scope === activeScope ? scopedLecturesState.data : {}),
    [scopedLecturesState, activeScope]
  );
  const subjectLecturesCacheRef = useRef(subjectLecturesCache);
  subjectLecturesCacheRef.current = subjectLecturesCache;
  const [isLoadingLectures, setIsLoadingLectures] = useState<boolean>(false);
  const fetchedLecturesRef = useRef<Set<string>>(new Set());
  const inFlightLecturesRef = useRef<Set<string>>(new Set());

  // Per-subject progressive cache (hydrated via useEffect for SSR parity, isolated per scope)
  const [scopedDocsState, setScopedDocsState] = useState<{
    scope: string;
    data: Record<string, NoteDocument[]>;
  }>({ scope: '', data: {} });
  const subjectDocsCache = useMemo(
    () => (scopedDocsState.scope === activeScope ? scopedDocsState.data : {}),
    [scopedDocsState, activeScope]
  );
  const subjectDocsCacheRef = useRef(subjectDocsCache);
  subjectDocsCacheRef.current = subjectDocsCache;
  const [isLoadingSubjectDocs, setIsLoadingSubjectDocs] = useState<boolean>(false);
  // Tracks subjects whose metadata has already been fetched in this session so switching back never re-loads
  const fetchedSubjectsRef = useRef<Set<string>>(new Set());
  const inFlightSubjectsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    scopeSeqRef.current += 1;
    fetchedSubjectsRef.current.clear();
    inFlightSubjectsRef.current.clear();
    fetchedLecturesRef.current.clear();
    inFlightLecturesRef.current.clear();
  }, [year, branch, semester, type]);

  // When returning online after offline mode, allow silent background refresh to reconcile server changes/deletions
  const prevOfflineRef = useRef<boolean>(false);
  useEffect(() => {
    if (prevOfflineRef.current && !isOffline) {
      fetchedSubjectsRef.current.clear();
      fetchedLecturesRef.current.clear();
    }
    prevOfflineRef.current = isOffline;
  }, [isOffline]);

  // Shared helper to reconcile server docs with localStorage + Android disk & IndexedDB cache
  const reconcileServerDocsWithLocal = async (
    fetchedDocs: NoteDocument[],
    scopedSubject?: string,
    isScopeStale?: () => boolean
  ) => {
    if (!year || !branch || !semester || !type) return;
    if (isScopeStale?.()) return;

    const initialCachedSnapshot = new Set(cachedPdfIdsRef.current);
    const fetchedIds = new Set(fetchedDocs.map((d) => d.id));
    const deletedIds = new Set<string>();
    const bridge = getAndroidBridge();
    const [idbRes, desktopIds] = await Promise.all([
      getAllOfflineBlobIdsSafe().catch(() => ({ ok: false, ids: [] as string[] })),
      getDesktopCachedDocIds().catch(() => [] as string[]),
    ]);
    if (isScopeStale?.()) return;
    const idbBlobSet = new Set([...idbRes.ids, ...desktopIds]);

    try {
      const currentCache = subjectDocsCacheRef.current;
      const subjectsToCheck = scopedSubject ? [scopedSubject] : Object.keys(currentCache);
      for (const subj of subjectsToCheck) {
        const prevDocs = currentCache[subj] || [];
        for (const prevDoc of prevDocs) {
          if (!fetchedIds.has(prevDoc.id)) {
            deletedIds.add(prevDoc.id);
          }
        }
      }

      const cachedDocsRaw = localStorage.getItem('notebase_cached_pdf_docs');
      if (cachedDocsRaw) {
        const cachedDocsMap: Record<string, NoteDocument> = JSON.parse(cachedDocsRaw);
        let mapChanged = false;
        for (const [id, doc] of Object.entries(cachedDocsMap)) {
          const matchesScope = scopedSubject
            ? doc.subject?.toLowerCase() === scopedSubject.toLowerCase()
            : true;
          if (
            matchesScope &&
            doc.year === year &&
            isBranchMatch(doc.branch, branch) &&
            doc.semester === semester &&
            doc.type === docTargetType &&
            !fetchedIds.has(id)
          ) {
            deletedIds.add(id);
            delete cachedDocsMap[id];
            mapChanged = true;
          }
        }
        if (mapChanged) {
          localStorage.setItem('notebase_cached_pdf_docs', JSON.stringify(cachedDocsMap));
        }
      }

      if (deletedIds.size > 0) {
        const activeBridge = isAndroidStudentApp()
          ? isAndroidBridgeReady()
            ? bridge
            : await waitForAndroidBridgeReady(1500)
          : bridge;
        if (isScopeStale?.()) return;
        for (const deletedId of Array.from(deletedIds)) {
          deleteCustomUploadedDocument(deletedId);
          removeOfflineFileBlob(deletedId).catch(() => {});
          removeDesktopCachedFile(deletedId).catch(() => {});
          idbBlobSet.delete(deletedId);
          if (activeBridge?.removeCachedPdf) {
            try {
              activeBridge.removeCachedPdf(deletedId);
            } catch {}
          }
        }
      }

      const pendingMetaUpdates: Array<{ docId: string; pages: number; sizeBytes: number }> = [];
      const detectedDiskOrIdbIds = new Set<string>();
      const absentDiskOrIdbIds = new Set<string>();

      const diskBridge = isAndroidStudentApp()
        ? isAndroidBridgeReady()
          ? bridge
          : await waitForAndroidBridgeReady(1500)
        : bridge;
      if (isScopeStale?.()) return;
      const hasNativeDiskChecker = typeof diskBridge?.isPdfCachedOnDisk === 'function';
      const desktopIdSet = new Set(desktopIds);

      for (const doc of fetchedDocs) {
        try {
          const onDisk = hasNativeDiskChecker ? Boolean(diskBridge?.isPdfCachedOnDisk?.(doc.id)) : false;
          const onDesktopDisk = desktopIdSet.has(doc.id);
          const inIdb = idbBlobSet.has(doc.id);
          if (onDisk || onDesktopDisk || inIdb) {
            detectedDiskOrIdbIds.add(doc.id);
            if (onDisk && diskBridge?.getCachedPdfMeta) {
              const rawMeta = diskBridge.getCachedPdfMeta(doc.id);
              if (rawMeta) {
                const parsed = JSON.parse(rawMeta);
                pendingMetaUpdates.push({
                  docId: doc.id,
                  pages: parsed?.pages || 0,
                  sizeBytes: parsed?.sizeBytes || 0,
                });
              }
            }
          } else if (idbRes.ok && (!isAndroidStudentApp() || hasNativeDiskChecker)) {
            absentDiskOrIdbIds.add(doc.id);
          }
        } catch {}
      }

      setCachedPdfIds((prev) => {
        const next = new Set<string>();
        for (const id of Array.from(prev)) {
          const wasPreExisting = initialCachedSnapshot.has(id);
          if (deletedIds.has(id) || (wasPreExisting && absentDiskOrIdbIds.has(id))) continue;
          next.add(id);
        }
        for (const id of Array.from(detectedDiskOrIdbIds)) {
          next.add(id);
        }
        try {
          localStorage.setItem('notebase_cached_pdf_ids', JSON.stringify(Array.from(next)));
        } catch {}
        return next;
      });

      if (absentDiskOrIdbIds.size > 0) {
        try {
          const cachedDocsRaw = localStorage.getItem('notebase_cached_pdf_docs');
          if (cachedDocsRaw) {
            const cachedDocsMap: Record<string, NoteDocument> = JSON.parse(cachedDocsRaw);
            let docsPruned = false;
            for (const evictedId of Array.from(absentDiskOrIdbIds)) {
              // Keep docs opened concurrently during reconcile
              if (evictedId in cachedDocsMap && initialCachedSnapshot.has(evictedId)) {
                delete cachedDocsMap[evictedId];
                docsPruned = true;
              }
            }
            if (docsPruned) {
              localStorage.setItem('notebase_cached_pdf_docs', JSON.stringify(cachedDocsMap));
            }
          }
        } catch {}
      }

      for (const meta of pendingMetaUpdates) {
        saveRealPdfMeta(meta.docId, meta.pages, meta.sizeBytes);
      }
    } catch {}
  };

  const reconcileServerDocsWithLocalRef = useRef(reconcileServerDocsWithLocal);
  reconcileServerDocsWithLocalRef.current = reconcileServerDocsWithLocal;

  // Sync subject documents & lectures snapshots to localStorage when state belongs to the active scope
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      activeScope &&
      type &&
      type !== 'Lectures' &&
      scopedDocsState.scope === activeScope &&
      Object.keys(scopedDocsState.data).length > 0
    ) {
      try {
        const key = `notebase_docs_${year}_${branch}_${semester}_${type}`;
        localStorage.setItem(key, JSON.stringify(scopedDocsState.data));
      } catch {}
    }
  }, [scopedDocsState, activeScope, year, branch, semester, type]);

  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      activeScope &&
      type === 'Lectures' &&
      scopedLecturesState.scope === activeScope &&
      Object.keys(scopedLecturesState.data).length > 0
    ) {
      try {
        const key = `notebase_lectures_${year}_${branch}_${semester}`;
        localStorage.setItem(key, JSON.stringify(scopedLecturesState.data));
      } catch {}
    }
  }, [scopedLecturesState, activeScope, year, branch, semester, type]);

  // Lazy per-subject Lectures fetch: loads ONLY the selected subject once and caches it for instant back-switching
  useEffect(() => {
    if (!year || !branch || !semester || !activeSubject || type !== 'Lectures') {
      return;
    }

    const subjToFetch = activeSubject;
    const capturedScope = activeScope;
    const capturedSeq = scopeSeqRef.current;
    const fetchKey = `${year}___${branch}___${semester}___Lectures___${subjToFetch}`;

    if (fetchedLecturesRef.current.has(fetchKey)) {
      setIsLoadingLectures(false);
      return;
    }

    if (inFlightLecturesRef.current.has(fetchKey)) {
      setIsLoadingLectures(!(subjToFetch in subjectLecturesCacheRef.current));
      return;
    }

    if (isOffline || isDeviceOffline()) {
      setIsLoadingLectures(false);
      return;
    }

    inFlightLecturesRef.current.add(fetchKey);
    if (!(subjToFetch in subjectLecturesCacheRef.current)) {
      setIsLoadingLectures(true);
    }

    const loadSubjectLectures = async () => {
      if (!unmountedRef.current && scopeSeqRef.current === capturedSeq && activeSubjectRef.current === subjToFetch) {
        setLecturesFetchError(null);
      }
      try {
        const cloudData = await fetchLecturesFromSupabase(year, branch, semester, subjToFetch);
        if (unmountedRef.current || scopeSeqRef.current !== capturedSeq) {
          return;
        }
        if (Array.isArray(cloudData)) {
          fetchedLecturesRef.current.add(fetchKey);
          const mapped: LectureItem[] = cloudData.map((l) => ({
            id: l.id,
            title: l.title,
            subject: l.subject,
            semester: l.semester,
            faculty: l.faculty,
            link: l.link,
            date: l.date,
          }));
          setScopedLecturesState((prev) => ({
            scope: capturedScope,
            data: {
              ...(prev.scope === capturedScope ? prev.data : {}),
              [subjToFetch]: mapped,
            },
          }));
          try {
            const raw = localStorage.getItem('notehub_custom_lectures');
            const existing: Array<{
              year?: string;
              branch?: string;
              semester?: string;
              subject?: string;
            }> = raw ? JSON.parse(raw) : [];
            const others = existing.filter(
              (item) =>
                !(
                  item.year === year &&
                  isBranchMatch(item.branch || '', branch) &&
                  item.semester === semester &&
                  item.subject === subjToFetch
                )
            );
            localStorage.setItem('notehub_custom_lectures', JSON.stringify([...cloudData, ...others]));
          } catch {}
        } else if (!unmountedRef.current && scopeSeqRef.current === capturedSeq && activeSubjectRef.current === subjToFetch) {
          setLecturesFetchError('Unable to load video lectures right now.');
        }
      } catch (err: unknown) {
        if (!unmountedRef.current && scopeSeqRef.current === capturedSeq && activeSubjectRef.current === subjToFetch) {
          setLecturesFetchError(getErrorMessage(err, 'Unable to load video lectures right now.'));
        }
      } finally {
        if (scopeSeqRef.current === capturedSeq) {
          inFlightLecturesRef.current.delete(fetchKey);
        }
        if (!unmountedRef.current && scopeSeqRef.current === capturedSeq && activeSubjectRef.current === subjToFetch) {
          setIsLoadingLectures(false);
        }
      }
    };

    loadSubjectLectures();
  }, [year, branch, semester, type, activeSubject, activeScope, isOffline, retryFetchNonce]);

  // Lazy per-subject Notes/PYQ/Lab Manual fetch: fetches ONLY the active subject once; switching back uses in-memory cache with zero refetch
  useEffect(() => {
    if (!year || !branch || !semester || !activeSubject || type === 'Lectures') {
      return;
    }

    const subjToFetch = activeSubject;
    const capturedScope = activeScope;
    const capturedSeq = scopeSeqRef.current;
    const fetchKey = `${year}___${branch}___${semester}___${docTargetType}___${subjToFetch}`;

    if (fetchedSubjectsRef.current.has(fetchKey)) {
      setIsLoadingSubjectDocs(false);
      return;
    }

    if (inFlightSubjectsRef.current.has(fetchKey)) {
      setIsLoadingSubjectDocs(!(subjToFetch in subjectDocsCacheRef.current));
      return;
    }

    if (isOffline || isDeviceOffline()) {
      setIsLoadingSubjectDocs(false);
      return;
    }

    inFlightSubjectsRef.current.add(fetchKey);
    const alreadyHasEntry = subjToFetch in subjectDocsCacheRef.current;
    if (!alreadyHasEntry) {
      setIsLoadingSubjectDocs(true);
    }

    const loadSubjectMetadata = async () => {
      let fetchedDocs: NoteDocument[] = [];
      let fetchSucceeded = false;
      let errMsg: string | null = null;
      if (!unmountedRef.current && scopeSeqRef.current === capturedSeq && activeSubjectRef.current === subjToFetch) {
        setDocsFetchError(null);
      }
      try {
        if (isSupabaseConfigured()) {
          try {
            fetchedDocs = await fetchDocumentsFromSupabase(year, branch, semester, docTargetType, subjToFetch);
            fetchSucceeded = true;
            errMsg = null;
          } catch (supaErr: unknown) {
            errMsg = getErrorMessage(supaErr, 'Unable to connect to database.');
          }
        }
        if (!fetchSucceeded) {
          const res = await fetch(
            `/api/documents?year=${encodeURIComponent(year)}&branch=${encodeURIComponent(branch)}&semester=${encodeURIComponent(semester)}&type=${encodeURIComponent(docTargetType)}&subject=${encodeURIComponent(subjToFetch)}`
          );
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.success && Array.isArray(data.documents)) {
            fetchedDocs = data.documents;
            fetchSucceeded = true;
            errMsg = null;
          } else {
            errMsg = data?.error || errMsg || `Server error (${res.status})`;
          }
        }
      } catch (netErr: unknown) {
        errMsg = getErrorMessage(netErr, errMsg || 'Unable to connect to server.');
      } finally {
        if (scopeSeqRef.current === capturedSeq) {
          inFlightSubjectsRef.current.delete(fetchKey);
        }
      }

      if (unmountedRef.current || scopeSeqRef.current !== capturedSeq) {
        return;
      }

      if (fetchSucceeded) {
        fetchedSubjectsRef.current.add(fetchKey);
        if (activeSubjectRef.current === subjToFetch) {
          setDocsFetchError(null);
        }
        await reconcileServerDocsWithLocalRef.current(
          fetchedDocs,
          subjToFetch,
          () => unmountedRef.current || scopeSeqRef.current !== capturedSeq
        );
        if (unmountedRef.current || scopeSeqRef.current !== capturedSeq) {
          return;
        }

        // Overwrite notehub_custom_documents slice for this exact subject so deleted docs never linger
        try {
          const rawCustom = localStorage.getItem('notehub_custom_documents');
          const parsedCustom: NoteDocument[] = rawCustom ? JSON.parse(rawCustom) : [];
          if (Array.isArray(parsedCustom)) {
            const others = parsedCustom.filter(
              (d) =>
                !(
                  d &&
                  d.year === year &&
                  isBranchMatch(d.branch, branch) &&
                  d.semester === semester &&
                  d.type === docTargetType &&
                  d.subject?.toLowerCase() === subjToFetch.toLowerCase()
                )
            );
            localStorage.setItem('notehub_custom_documents', JSON.stringify([...fetchedDocs, ...others]));
          }
        } catch {}

        setScopedDocsState((prev) => ({
          scope: capturedScope,
          data: {
            ...(prev.scope === capturedScope ? prev.data : {}),
            [subjToFetch]: fetchedDocs,
          },
        }));
      } else if (activeSubjectRef.current === subjToFetch) {
        setDocsFetchError(errMsg || 'Failed to load documents. Please try again.');
      }

      if (!unmountedRef.current && scopeSeqRef.current === capturedSeq && activeSubjectRef.current === subjToFetch) {
        setIsLoadingSubjectDocs(false);
      }
    };

    loadSubjectMetadata();
  }, [year, branch, semester, type, docTargetType, activeSubject, activeScope, isOffline, retryFetchNonce]);

  // Filtered lectures strictly for current activeSubject from per-subject cache
  const displayedLectures = useMemo(() => {
    if (!activeSubject) return [];
    return subjectLecturesCache[activeSubject] || [];
  }, [subjectLecturesCache, activeSubject]);

  // Displayed documents strictly reflect the last synced/cached UI snapshot for this subject (identical online & offline)
  const displayedDocuments = useMemo(() => {
    if (!activeSubject) return [];
    return subjectDocsCache[activeSubject] || [];
  }, [subjectDocsCache, activeSubject]);

  const previewModalDoc = useMemo(
    () =>
      activeDoc
        ? {
            id: activeDoc.id,
            title: activeDoc.title,
            type: activeDoc.type,
            subtitle: [
              `${activeDoc.year} • ${activeDoc.branch} • ${activeDoc.semester}`,
              (realPdfMeta[activeDoc.id]?.pages || activeDoc.pages) > 0
                ? `${realPdfMeta[activeDoc.id]?.pages || activeDoc.pages} Pages`
                : '',
              realPdfMeta[activeDoc.id]?.size || activeDoc.size || '',
            ]
              .filter(Boolean)
              .join(' • '),
            file_url: activeDoc.file_url,
            file_path: activeDoc.file_path,
            missingAttachmentMessage: `The PDF document for "${activeDoc.title}" (${activeDoc.subject}) has not been attached or uploaded to Google Drive yet. Please contact your Year/Branch Coordinator to upload the document file.`,
          }
        : null,
    [activeDoc, realPdfMeta]
  );

  // Check if documents for active subject are loading - never blocks if files are already showing or already fetched!
  const isDocLoadingForActive = useMemo(() => {
    if (type === 'Lectures') return false;
    if (displayedDocuments.length > 0) return false;
    if (isLoadingSubjects && subjectsList.length === 0) return true;
    if (!activeSubject || !year || !branch || !semester) return false;
    const fetchKey = `${year}___${branch}___${semester}___${docTargetType}___${activeSubject}`;
    if (fetchedSubjectsRef.current.has(fetchKey)) return false;
    return isLoadingSubjectDocs && !(activeSubject in subjectDocsCache);
  }, [type, docTargetType, displayedDocuments.length, isLoadingSubjects, subjectsList.length, activeSubject, year, branch, semester, isLoadingSubjectDocs, subjectDocsCache]);

  const handleOpenInYouTubeApp = (
    link?: string,
    overrideVideoId?: string | null,
    overridePlaylistId?: string | null
  ) => {
    if (!link && !overrideVideoId && !overridePlaylistId) return;
    const watchOrPlaylistUrl =
      overrideVideoId || overridePlaylistId
        ? buildYouTubeWatchUrl(overrideVideoId, overridePlaylistId, link)
        : normalizeSafeExternalUrl(link) || '';
    if (!watchOrPlaylistUrl) return;

    const bridge = getAndroidBridge();
    if (bridge?.openYouTubeVideo && isAndroidBridgeReady()) {
      try {
        bridge.openYouTubeVideo(watchOrPlaylistUrl);
        return;
      } catch {}
    }

    const videoId = overrideVideoId || extractYouTubeVideoId(watchOrPlaylistUrl);
    const isAndroidUa = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
    if (videoId && isAndroidUa) {
      const intentUrl = `intent://www.youtube.com/watch?v=${videoId}#Intent;package=com.google.android.youtube;scheme=https;S.browser_fallback_url=${encodeURIComponent(watchOrPlaylistUrl)};end`;
      window.location.href = intentUrl;
    } else {
      openSafeExternalUrl(watchOrPlaylistUrl);
    }
  };

  const handleDownload = async (doc: NoteDocument) => {
    const safeTitle = (doc.title || 'document').replace(/[/\\?%*:|"<>]/g, '_');

    if (isAndroidStudentApp() && !isAndroidBridgeReady()) {
      await waitForAndroidBridgeReady(1200);
    }

    // Check IndexedDB cache first (or Desktop disk cache on Windows .exe) so cached files save locally without re-downloading
    let localCached = await getOfflineFileBlob(doc.id);
    if (!localCached && !isAndroidStudentApp() && isDesktopCacheBridgeActive()) {
      const rawSource = normalizeSafeExternalUrl(doc.file_url || doc.file_path);
      if (rawSource) {
        const cat = detectPreviewFileCategory(doc.title, doc.file_url, doc.file_path);
        const diskCached = await fetchViaDesktopCache(doc.id, rawSource, {
          cacheOnly: true,
          expectedCategory: cat,
        });
        if (diskCached && diskCached.blob.size > 0) {
          localCached = { ...diskCached, cachedAt: Date.now() };
        }
      }
    }

    const filename = resolveDocumentFilename(safeTitle, doc.file_url || doc.file_path, localCached?.mimeType);

    if (localCached) {
      const bridge = isAndroidStudentApp() && isAndroidBridgeReady() ? getAndroidBridge() : null;
      if (isAndroidStudentApp()) {
        if (bridge?.saveBase64ToDownloads && localCached.blob.size <= 15 * 1024 * 1024) {
          try {
            const buf = await localCached.blob.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunkSize = 0x8000;
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
            }
            const base64Data = btoa(binary);
            const saved = bridge.saveBase64ToDownloads(
              base64Data,
              filename,
              localCached.mimeType || 'application/octet-stream'
            );
            if (saved) {
              triggerDownloadSuccessToast();
              return;
            }
            if (bridge.needsStoragePermission?.()) {
              return;
            }
          } catch {}
        }
        if (isDeviceOffline()) {
          alert(
            localCached.blob.size > 15 * 1024 * 1024
              ? 'Offline direct export is limited to 15 MB. Please reconnect to download this file.'
              : 'Unable to save offline file to Downloads. Please allow Storage permission or reconnect to download.'
          );
          return;
        }
      } else {
        const blobUrl = URL.createObjectURL(localCached.blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.setAttribute('download', filename);
        document.body.appendChild(link);
        link.click();
        setTimeout(() => {
          URL.revokeObjectURL(blobUrl);
          try {
            document.body.removeChild(link);
          } catch {}
        }, 1000);
        triggerDownloadSuccessToast();
        return;
      }
    }

    let targetUrl = normalizeSafeExternalUrl(doc.file_url);
    if (!targetUrl && doc.file_path) {
      targetUrl = normalizeSafeExternalUrl(doc.file_path);
    }

    let cachedOnAndroidDisk = false;
    try {
      if (isAndroidBridgeReady()) {
        cachedOnAndroidDisk = Boolean(getAndroidBridge()?.isPdfCachedOnDisk?.(doc.id));
      }
    } catch {}

    // If real file URL exists or document is cached locally on Android, initiate direct download
    if (targetUrl || cachedOnAndroidDisk) {

      let downloadUrl = targetUrl || '';
      if (downloadUrl.includes('docs.google.com/spreadsheets/d/')) {
        const sheetId = downloadUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/)?.[1];
        if (sheetId) {
          downloadUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`;
        }
      } else if (downloadUrl.includes('docs.google.com/presentation/d/')) {
        const slideId = downloadUrl.match(/\/presentation\/d\/([a-zA-Z0-9_-]+)/)?.[1];
        if (slideId) {
          downloadUrl = `https://docs.google.com/presentation/d/${slideId}/export?format=pptx`;
        }
      } else if (downloadUrl.includes('docs.google.com/document/d/')) {
        const docIdMatch = downloadUrl.match(/\/document\/d\/([a-zA-Z0-9_-]+)/)?.[1];
        if (docIdMatch) {
          downloadUrl = `https://docs.google.com/document/d/${docIdMatch}/export?format=pdf`;
        }
      } else {
        const fileIdMatch =
          downloadUrl.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
          (downloadUrl.includes('drive.google.com') ? downloadUrl.match(/[?&]id=([a-zA-Z0-9_-]+)/) : null);
        if (fileIdMatch && fileIdMatch[1]) {
          downloadUrl = `https://drive.google.com/uc?export=download&confirm=t&id=${fileIdMatch[1]}&filename=${encodeURIComponent(filename)}&title=${encodeURIComponent(filename)}`;
        }
      }
      const safeDownloadUrl = normalizeSafeExternalUrl(downloadUrl) || '';

      const bridge = isAndroidBridgeReady() ? getAndroidBridge() : null;
      if (bridge?.downloadPdf && safeDownloadUrl) {
        try {
          bridge.downloadPdf(doc.id, safeDownloadUrl, filename);
          triggerDownloadSuccessToast();
          return;
        } catch {}
      }

      if (!safeDownloadUrl) {
        setDownloadSuccess(false);
        if (cachedOnAndroidDisk) {
          alert('This document is cached for viewing inside the app; direct download link is unavailable.');
        } else {
          alert('Download link is unavailable for this document.');
        }
        return;
      }

      if (isDeviceOffline()) {
        setDownloadSuccess(false);
        alert('You are currently offline. Please reconnect to the internet to download this file.');
        return;
      }

      // Trigger direct download via invisible anchor tag for mobile browsers & WebView
      const link = document.createElement('a');
      link.href = safeDownloadUrl;
      link.setAttribute('download', filename);
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        try {
          document.body.removeChild(link);
        } catch {}
      }, 300);

      triggerDownloadSuccessToast();
      return;
    }

    // No fake dummy file generated: alert student cleanly
    alert(`The actual file for "${doc.title}" has not been uploaded to Google Drive yet. Please contact your Branch Coordinator.`);
  };

  if (!year || !branch || !semester || !type || !isValidType) {
    return (
      <div className="h-[100dvh] max-h-[100dvh] w-full bg-[#f3effb] flex flex-col items-center justify-center p-6 text-center overflow-y-auto">
        <div className="bg-white rounded-3xl p-8 max-w-md w-full shadow-lg border border-slate-100 space-y-4">
          <div className="w-12 h-12 bg-amber-50 text-amber-600 rounded-2xl flex items-center justify-center mx-auto">
            <Search className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold text-slate-900">No Filters Selected</h2>
          <p className="text-sm text-slate-500">
            Please select Year, Branch, Semester, and Type on the home page first.
          </p>
          <Link
            href="/"
            className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-all shadow-sm"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Go to NoteBase Search</span>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="h-[100dvh] max-h-[100dvh] w-full max-w-[100vw] bg-[#f3effb] relative flex flex-col items-center lg:flex-row lg:items-stretch overflow-x-hidden overflow-y-auto lg:overflow-hidden overscroll-none overscroll-y-none select-none selection:bg-purple-200">
      
      {/* Background Soft Blobs */}
      <div className="absolute top-[-80px] left-[-80px] w-96 h-96 bg-[#e8dcfa]/60 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-[-100px] right-[-100px] w-[450px] h-[450px] bg-[#dfd4f6]/50 rounded-full blur-3xl pointer-events-none" />

      {/* DESKTOP / LAPTOP LEFT SIDEBAR (Subjects Navigation Sidebar; untouched/hidden on mobile & Android app) */}
      <aside className="hidden lg:flex lg:flex-col w-72 xl:w-80 shrink-0 h-full bg-white/95 backdrop-blur-md border-r border-slate-200/80 shadow-[4px_0_24px_rgba(15,23,42,0.03)] relative z-20">
        {/* Sidebar Header: Brand + Current Filter Summary */}
        <div className="p-5 pb-4 border-b border-slate-100 space-y-4 shrink-0">
          <div className="flex items-center justify-between">
            <NoteBaseLogoToggle className="inline-flex items-center space-x-2.5 group px-1 py-0.5">
              <Image src="/logo.png?v=4" alt="NoteBase" width={32} height={32} className="w-8 h-8 object-contain transition-transform group-hover:scale-105" />
              <span className="text-xl font-black text-[#111827] tracking-tight">
                Note<span className="text-[#111827]">Base</span>
              </span>
            </NoteBaseLogoToggle>
            <span
              className={`text-[11px] font-bold px-2.5 py-1 rounded-full border ${
                type === 'Lectures'
                  ? 'bg-purple-50 text-purple-700 border-purple-200/80'
                  : type === 'PYQ'
                  ? 'bg-amber-50 text-amber-700 border-amber-200/80'
                  : type === 'Lab Manual'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80'
                  : 'bg-indigo-50 text-indigo-700 border-indigo-200/80'
              }`}
            >
              {type}
            </span>
          </div>

          <div className="rounded-2xl bg-slate-50/90 border border-slate-200/70 px-3.5 py-2.5 space-y-1">
            <p className="text-xs font-bold text-slate-800 leading-snug break-words" title={branch}>
              {branch}
            </p>
            <p className="text-[11px] font-medium text-slate-500">
              {year} • {semester}
            </p>
          </div>
        </div>

        {/* Sidebar Subjects Heading */}
        <div className="px-5 pt-4 pb-2 flex items-center justify-between shrink-0">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
            {isLabManual ? 'Labs' : 'Subjects'}
          </span>
          {subjectsList.length > 0 && (
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
              {subjectsList.length}
            </span>
          )}
        </div>

        {/* Scrollable Vertical Subject Selector */}
        <div className="flex-1 overflow-y-auto px-3.5 pb-4 space-y-1.5">
          {isLoadingSubjects && subjectsList.length === 0 ? (
            <div className="py-8 px-3 text-center rounded-2xl bg-slate-50/80 border border-slate-100 flex flex-col items-center justify-center space-y-2">
              <Loader2 className="w-5 h-5 text-slate-700 animate-spin" />
              <p className="text-xs font-semibold text-slate-500">
                Loading {isLabManual ? 'labs' : 'subjects'}...
              </p>
            </div>
          ) : subjectsList.length > 0 ? (
            <>
              <button
                type="button"
                onClick={() => handleSelectSubject('')}
                className={`w-full px-3.5 py-2.5 rounded-2xl text-[13px] font-semibold transition-all border flex items-center space-x-2.5 cursor-pointer ${
                  !activeSubject
                    ? 'bg-[#0B0D12] text-white border-[#0B0D12] shadow-[0_6px_16px_rgba(11,13,18,0.18)]'
                    : 'bg-white hover:bg-slate-50 text-slate-700 border-transparent hover:border-slate-200/80'
                }`}
              >
                <LayoutGrid className={`w-4 h-4 shrink-0 ${!activeSubject ? 'text-white' : 'text-slate-600'}`} />
                <span className="truncate">None</span>
              </button>

              {subjectsList.map((subj) => {
                const isSelected = activeSubject === subj.title;

                return (
                  <button
                    key={`sidebar-${subj.code}-${subj.title}`}
                    type="button"
                    onClick={() => handleSelectSubject(subj.title)}
                    className={`w-full px-3.5 py-2.5 rounded-2xl text-[13px] font-semibold transition-all border flex items-center space-x-2.5 text-left cursor-pointer ${
                      isSelected
                        ? 'bg-[#0B0D12] text-white border-[#0B0D12] shadow-[0_6px_16px_rgba(11,13,18,0.18)]'
                        : 'bg-white hover:bg-slate-50 text-slate-700 border-transparent hover:border-slate-200/80'
                    }`}
                  >
                    {renderSubjectIcon(subj.title, isSelected, subj.category === 'Lab')}
                    <span className="leading-snug line-clamp-2 flex-1">{subj.title}</span>
                  </button>
                );
              })}
            </>
          ) : (
            <div className="py-8 px-3 text-center rounded-2xl bg-slate-50 border border-slate-100 space-y-1.5">
              <BookOpen className="w-6 h-6 text-slate-400 mx-auto" />
              <p className="text-xs font-bold text-slate-700">
                {isLabManual ? 'No Labs Added' : 'No Subjects Added'}
              </p>
              <p className="text-[11px] text-slate-400">
                No {isLabManual ? 'labs' : 'curriculum subjects'} found for {semester}.
              </p>
            </div>
          )}
        </div>

        {/* Sidebar Bottom Action: Change Filters */}
        <div className="p-4 border-t border-slate-100 bg-slate-50/60 shrink-0">
          <Link
            href="/"
            className="w-full h-10 rounded-xl bg-white hover:bg-slate-100 border border-slate-200/80 text-slate-700 hover:text-slate-900 text-xs font-bold flex items-center justify-center space-x-2 transition-colors shadow-xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Change Search Filters</span>
          </Link>
        </div>
      </aside>

      {/* Main Container (Full scroll container on mobile/app; independent right pane on laptop/PC) */}
      <div className="w-full lg:flex-1 lg:h-full lg:overflow-y-auto lg:min-w-0 relative z-10">
      <div className="w-full max-w-4xl lg:max-w-5xl mx-auto space-y-3.5 sm:space-y-5 lg:space-y-6 pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),2rem)] px-3.5 sm:px-8 lg:py-8 lg:px-10">
        
        {/* Top NoteBase Branding (Mobile/App) & Desktop Context Header */}
        <div className="space-y-2.5 pt-1 px-0.5 lg:pt-0 lg:px-0">
          <div className="flex items-center justify-between lg:hidden">
            <NoteBaseLogoToggle className="inline-flex items-center space-x-2 group px-1 py-0.5">
              <Image src="/logo.png?v=4" alt="NoteBase" width={32} height={32} className="w-7 h-7 sm:w-8 sm:h-8 object-contain transition-transform group-hover:scale-105" />
              <span className="text-xl sm:text-2xl font-black text-[#111827] tracking-tight">
                Note<span className="text-[#111827]">Base</span>
              </span>
            </NoteBaseLogoToggle>
            <Link
              href="/"
              className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl bg-white/90 hover:bg-white border border-slate-200/80 text-slate-700 hover:text-slate-900 text-[11px] font-bold shadow-xs transition-colors"
            >
              <ArrowLeft className="w-3 h-3" />
              <span>Filters</span>
            </Link>
          </div>

          <div className="hidden lg:flex items-center justify-between gap-4 pb-1">
            <div className="min-w-0">
              <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight truncate">
                {activeSubject ||
                  `${
                    type === 'Lectures'
                      ? 'Video Lectures'
                      : type === 'PYQ'
                      ? 'Previous Year Papers'
                      : type === 'Lab Manual'
                      ? 'Lab Manuals'
                      : 'Study Notes'
                  }`}
              </h1>
              <p className="text-sm text-slate-500 font-medium truncate">
                {year} • {branch} • {semester} • {type}
              </p>
            </div>
            <Link
              href="/"
              className="shrink-0 inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-white/90 hover:bg-white border border-slate-200/80 text-slate-700 hover:text-slate-900 text-xs font-bold shadow-xs transition-all"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Change Filters</span>
            </Link>
          </div>

          {/* Offline Mode Indicator Banner (Android App shows saved count; browser shows simple notice) */}
          {isOffline && (
            <div className="bg-amber-500/15 border border-amber-500/30 rounded-2xl py-2.5 px-3.5 flex items-center justify-between gap-2 text-amber-900 text-xs font-bold animate-in fade-in duration-150">
              <div className="flex items-center space-x-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
                <span className="truncate">
                  {`Offline Mode Active • Showing cached subjects & lists (${allSavedOfflineDocs.length} opened file${allSavedOfflineDocs.length === 1 ? '' : 's'} saved)`}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* 1. SUBJECTS PILL STRIP (Clean Full-Width App-Style Selector — Mobile/App only, replaced by Sidebar on Laptop/PC) */}
        <div className="py-0.5 lg:hidden">
          {isLoadingSubjects && subjectsList.length === 0 ? (
            <div className="py-6 px-4 text-center rounded-2xl bg-white/70 border border-white flex flex-col items-center justify-center space-y-2 shadow-xs">
              <Loader2 className="w-5 h-5 text-slate-800 animate-spin" />
              <p className="text-xs font-semibold text-slate-600">
                Loading {isLabManual ? 'labs' : 'curriculum subjects'} for {branch}...
              </p>
            </div>
          ) : subjectsList.length > 0 ? (
            <div className="space-y-2.5">
              <div
                ref={subjectStripRef}
                onScroll={updateSubjectScrollBar}
                style={{ touchAction: 'pan-x pan-y', WebkitOverflowScrolling: 'touch' }}
                className="-mx-3.5 px-3.5 sm:mx-0 sm:px-0.5 flex flex-nowrap items-center gap-2 sm:gap-2.5 overflow-x-auto py-1 scroll-smooth [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
              >
                <button
                  type="button"
                  onClick={() => handleSelectSubject('')}
                  className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-full text-xs sm:text-[13px] font-semibold transition-all border inline-flex items-center space-x-2 cursor-pointer active:scale-[0.98] ${
                    !activeSubject
                      ? 'bg-[#0B0D12] text-white border-[#0B0D12] shadow-[0_6px_16px_rgba(11,13,18,0.22)]'
                      : 'bg-white/95 hover:bg-white text-slate-800 border-white hover:border-slate-200 shadow-[0_2px_10px_rgba(15,23,42,0.05)]'
                  }`}
                >
                  <LayoutGrid className={`w-3.5 h-3.5 shrink-0 ${!activeSubject ? 'text-white' : 'text-slate-700'}`} />
                  <span>None</span>
                </button>

                {subjectsList.map((subj) => {
                  const isSelected = activeSubject === subj.title;

                  return (
                    <button
                      key={`${subj.code}-${subj.title}`}
                      type="button"
                      onClick={() => handleSelectSubject(subj.title)}
                      className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-full text-xs sm:text-[13px] font-semibold transition-all border inline-flex items-center space-x-2 cursor-pointer active:scale-[0.98] ${
                        isSelected
                          ? 'bg-[#0B0D12] text-white border-[#0B0D12] shadow-[0_6px_16px_rgba(11,13,18,0.22)]'
                          : 'bg-white/95 hover:bg-white text-slate-800 border-white hover:border-slate-200 shadow-[0_2px_10px_rgba(15,23,42,0.05)]'
                      }`}
                    >
                      {renderSubjectIcon(subj.title, isSelected, subj.category === 'Lab')}
                      <span>{subj.title}</span>
                    </button>
                  );
                })}
              </div>

              {subjectScrollBar.scrollable && (
                <div className="w-full h-[3px] rounded-full bg-slate-900/10 overflow-hidden relative">
                  <div
                    className="h-full rounded-full bg-[#0B0D12] transition-[left,width] duration-75 ease-out absolute top-0"
                    style={{
                      width: `${subjectScrollBar.thumbPct}%`,
                      left: `${subjectScrollBar.leftPct}%`,
                    }}
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="py-10 px-4 text-center rounded-3xl bg-white/80 border border-white shadow-xs space-y-2">
              <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-sm font-bold text-slate-800">
                {isLabManual ? 'No Labs Added Yet' : 'No Subjects Added Yet'}
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                No {isLabManual ? 'labs' : 'subjects'} have been added by the coordinator for {branch} ({semester}).{' '}
                {isLabManual ? 'Labs' : 'Subjects'} will appear here once the branch coordinator adds them.
              </p>
            </div>
          )}
        </div>

        {/* 2. MAIN CONTENT SECTION: VIDEO LECTURES OR PDF DOCUMENTS */}
        {isLoadingSubjects ? (
          <div className="bg-white rounded-3xl border border-slate-100 p-10 sm:p-14 text-center shadow-sm space-y-3.5">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto shadow-sm">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
            </div>
            <div className="space-y-1">
              <h4 className="text-sm sm:text-base font-bold text-slate-800">
                Checking Available Notes & Materials...
              </h4>
              <p className="text-xs text-slate-400 max-w-sm mx-auto">
                Please wait a moment while we retrieve verified curriculum documents for {branch}.
              </p>
            </div>
          </div>
        ) : subjectsList.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-100 p-12 text-center shadow-sm space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
              <BookOpen className="w-6 h-6" />
            </div>
            <h4 className="text-base font-bold text-slate-800">
              {isLabManual ? 'No Lab Manuals Available' : 'No Materials Available'}
            </h4>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              {isLabManual
                ? 'Lab manuals will appear here as soon as the coordinator adds labs and uploads verified manuals.'
                : 'Materials will appear here as soon as the coordinator adds subjects and uploads verified lecture notes, PYQs, or videos.'}
            </p>
          </div>
        ) : !activeSubject ? (
          <div className="bg-white rounded-3xl border border-slate-100 p-10 sm:p-14 text-center shadow-sm space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-900 flex items-center justify-center mx-auto">
              <BookOpen className="w-6 h-6 stroke-[2]" />
            </div>
            <h4 className="text-base sm:text-lg font-extrabold text-slate-900">
              <span className="lg:hidden">Select a {isLabManual ? 'lab' : 'subject'} above</span>
              <span className="hidden lg:inline">Select a {isLabManual ? 'lab' : 'subject'} from the sidebar</span>
            </h4>
            <p className="text-xs sm:text-sm text-slate-500 max-w-sm mx-auto">
              <span className="lg:hidden">Tap any {isLabManual ? 'lab' : 'subject'} above to load its </span>
              <span className="hidden lg:inline">Click any {isLabManual ? 'lab' : 'subject'} in the left sidebar to load its </span>
              {type === 'Lectures'
                ? 'video lectures'
                : type === 'PYQ'
                ? 'PYQ papers'
                : type === 'Lab Manual'
                ? 'lab manuals & PDFs'
                : 'study notes & PDFs'}
              .
            </p>
          </div>
        ) : isLectures ? (
          <div className="space-y-4">
            {/* Section Sub-heading */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 px-1">
              <div className="flex items-center space-x-2 min-w-0">
                <span className="w-2.5 h-2.5 rounded-full bg-purple-600 shrink-0" />
                <h3 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  {activeSubject} - Video Lectures ({displayedLectures.length})
                </h3>
              </div>
              <span className="text-[11px] sm:text-xs text-slate-500 pl-4 sm:pl-0">
                Click any lecture to Watch or Open Link
              </span>
            </div>

            {/* Video Lectures Cards List */}
            <div className="space-y-3">
              {isLoadingLectures && displayedLectures.length === 0 && !(activeSubject in subjectLecturesCache) ? (
                <div className="bg-white rounded-3xl border border-slate-100 p-8 sm:p-12 text-center shadow-sm space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center mx-auto">
                    <Loader2 className="w-6 h-6 animate-spin text-purple-600" />
                  </div>
                  <h4 className="text-sm sm:text-base font-bold text-slate-800">
                    Checking Video Lectures for {activeSubject}...
                  </h4>
                  <p className="text-xs text-slate-400 max-w-sm mx-auto">
                    Connecting to verified lecture library...
                  </p>
                </div>
              ) : displayedLectures.length > 0 ? (
                displayedLectures.map((lec) => {
                  const isPlaylist = Boolean(extractYouTubePlaylistId(lec.link));
                  return (
                  <div
                    key={lec.id}
                    onClick={() => lec.link && openLectureModal(lec)}
                    className="bg-white rounded-3xl border border-slate-100/90 p-4 sm:p-6 shadow-[0_2px_14px_rgba(0,0,0,0.02)] hover:shadow-[0_8px_24px_rgba(147,51,234,0.08)] hover:border-purple-200 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4 group cursor-pointer"
                  >
                    {/* Left: Video / Playlist Icon & Title */}
                    <div className="flex items-center space-x-3.5 sm:space-x-4 min-w-0 flex-1">
                      <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-purple-50 text-purple-600 flex flex-col items-center justify-center font-bold text-xs tracking-wider shrink-0 border border-purple-100 group-hover:bg-purple-600 group-hover:text-white transition-colors shadow-sm">
                        {isPlaylist ? (
                          <ListVideo className="w-4 h-4 sm:w-5 sm:h-5 mb-0.5" />
                        ) : (
                          <Video className="w-4 h-4 sm:w-5 sm:h-5 mb-0.5" />
                        )}
                        <span className="text-[7px] sm:text-[8px] leading-none">
                          {isPlaylist ? 'PLAYLIST' : 'VIDEO'}
                        </span>
                      </div>

                      <div className="min-w-0 flex-1 space-y-0.5">
                        <h4 className="text-sm sm:text-base font-bold text-slate-900 group-hover:text-purple-600 transition-colors truncate" title={lec.title}>
                          {lec.title}
                        </h4>
                        <p className="text-[11px] sm:text-xs text-slate-500 font-medium truncate">
                          <strong className="text-slate-700 font-semibold">{lec.faculty || 'Department Faculty'}</strong>
                        </p>
                      </div>
                    </div>

                    {/* Right: Copy Link + Watch / In-App Play Button */}
                    <div className="flex items-center justify-end gap-2 sm:gap-2.5 shrink-0 w-full sm:w-auto pt-2.5 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                      {lec.link ? (
                        <>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleCopyLectureLink(lec);
                            }}
                            title="Copy YouTube Link"
                            className={`flex-1 sm:flex-none inline-flex items-center justify-center space-x-1.5 px-4 py-2.5 rounded-2xl border text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                              copiedLectureId === lec.id
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                : 'bg-slate-50 hover:bg-slate-100 border-slate-200/80 text-slate-700 hover:text-slate-900'
                            }`}
                          >
                            {copiedLectureId === lec.id ? (
                              <Check className="w-4 h-4 shrink-0" />
                            ) : (
                              <Copy className="w-4 h-4 shrink-0" />
                            )}
                            <span>{copiedLectureId === lec.id ? 'Copied!' : 'Copy Link'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openLectureModal(lec);
                            }}
                            className="flex-1 sm:flex-none sm:w-auto inline-flex items-center justify-center space-x-2 px-5 py-2.5 rounded-2xl bg-[#3b49df] hover:bg-[#323fc0] text-white text-xs sm:text-sm font-semibold transition-all shadow-sm hover:shadow cursor-pointer"
                          >
                            <Play className="w-4 h-4 fill-current" />
                            <span>{isPlaylist ? 'Open Playlist' : 'Watch in App'}</span>
                          </button>
                        </>
                      ) : (
                        <span className="px-4 py-2.5 rounded-2xl bg-slate-100 text-slate-500 text-xs font-semibold">
                          Link coming soon
                        </span>
                      )}
                    </div>
                  </div>
                  );
                })
              ) : lecturesFetchError && !isOffline ? (
                <div className="bg-white rounded-3xl border border-rose-100 p-8 sm:p-12 text-center shadow-sm space-y-3">
                  <p className="text-base font-bold text-slate-800">
                    Unable to Load Video Lectures
                  </p>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    {lecturesFetchError}
                  </p>
                  <button
                    type="button"
                    onClick={() => setRetryFetchNonce((n) => n + 1)}
                    className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-[#3b49df] text-white text-xs font-semibold hover:bg-[#323fc0] transition-colors cursor-pointer"
                  >
                    <span>Retry</span>
                  </button>
                </div>
              ) : (
                <div className="bg-white rounded-3xl border border-slate-100 p-8 sm:p-12 text-center shadow-sm space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center mx-auto">
                    <Video className="w-6 h-6" />
                  </div>
                  <h4 className="text-base font-bold text-slate-800">
                    {isOffline && !(activeSubject in subjectLecturesCache)
                      ? `Connect to Internet to Load ${activeSubject} Lectures`
                      : `No Video Lectures Uploaded Yet for ${activeSubject}`}
                  </h4>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    {isOffline && !(activeSubject in subjectLecturesCache)
                      ? 'This subject has not been opened online on this device yet. Connect once to load its lectures list.'
                      : 'Please check back soon or browse notes & PYQs for this subject.'}
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Section Sub-heading */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 px-1">
              <div className="flex items-center space-x-2 min-w-0">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-600 shrink-0" />
                <h3 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  {activeSubject} - {type === 'Notes' ? 'Study Notes' : type === 'Lab Manual' ? 'Lab Manual' : 'PYQ'} PDFs ({displayedDocuments.length})
                </h3>
              </div>
              <span className="text-[11px] sm:text-xs text-slate-500 pl-4 sm:pl-0">
                Click any PDF to Open & Read
              </span>
            </div>

            {/* Documents Cards List */}
            <div className="space-y-3">
              {isDocLoadingForActive ? (
                <div className="bg-white rounded-3xl border border-slate-100 p-8 sm:p-12 text-center shadow-sm space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
                    <Loader2 className="w-6 h-6 animate-spin" />
                  </div>
                  <h4 className="text-sm sm:text-base font-bold text-slate-800">
                    Loading {activeSubject} PDFs...
                  </h4>
                  <p className="text-xs text-slate-400 max-w-sm mx-auto">
                    Fetching {isLabManual ? 'lab manuals' : 'study notes and PYQs'} for {activeSubject}...
                  </p>
                </div>
              ) : displayedDocuments.length > 0 ? (
                displayedDocuments.map((doc) => {
                  const docMimeHint = offlineMimeMap[doc.id];
                  const docCategory = detectPreviewFileCategory(doc.title, doc.file_url, doc.file_path, docMimeHint);
                  const badgeStyle =
                    docCategory === 'image'
                      ? 'bg-emerald-50 text-emerald-600 border-emerald-100 group-hover:bg-emerald-600 group-hover:text-white'
                      : docCategory === 'html'
                      ? 'bg-indigo-50 text-indigo-600 border-indigo-100 group-hover:bg-indigo-600 group-hover:text-white'
                      : docCategory === 'pptx'
                      ? 'bg-orange-50 text-orange-600 border-orange-100 group-hover:bg-orange-600 group-hover:text-white'
                      : docCategory === 'excel'
                      ? 'bg-teal-50 text-teal-600 border-teal-100 group-hover:bg-teal-600 group-hover:text-white'
                      : docCategory === 'word'
                      ? 'bg-blue-50 text-blue-600 border-blue-100 group-hover:bg-blue-600 group-hover:text-white'
                      : docCategory === 'text'
                      ? 'bg-sky-50 text-sky-600 border-sky-100 group-hover:bg-sky-600 group-hover:text-white'
                      : 'bg-red-50 text-red-600 border-red-100 group-hover:bg-red-600 group-hover:text-white';
                  const badgeLabel = getDocumentBadgeLabel(doc.title, doc.file_url, doc.file_path, docMimeHint);

                  return (
                  <div
                    key={doc.id}
                    onClick={() => openDocModal(doc)}
                    className="bg-white rounded-3xl border border-slate-100/90 p-4 sm:p-6 shadow-[0_2px_14px_rgba(0,0,0,0.02)] hover:shadow-[0_8px_24px_rgba(79,70,229,0.08)] hover:border-indigo-200 transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4 group"
                  >
                    {/* Left: File Type Icon & Document Info */}
                    <div className="flex items-start sm:items-center space-x-3.5 sm:space-x-4 min-w-0 flex-1">
                      <div className={`w-11 h-11 sm:w-12 sm:h-12 rounded-2xl flex flex-col items-center justify-center font-bold text-xs tracking-wider shrink-0 border transition-colors shadow-sm ${badgeStyle}`}>
                        <FileText className="w-4 h-4 sm:w-5 sm:h-5 mb-0.5" />
                        <span className="text-[8px] sm:text-[9px] leading-none">{badgeLabel}</span>
                      </div>

                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex items-center space-x-2 min-w-0">
                          <h4 className="text-sm sm:text-base font-bold text-slate-900 group-hover:text-indigo-600 transition-colors line-clamp-2 sm:truncate">
                            {doc.title}
                          </h4>
                          {cachedPdfIds.has(doc.id) && (
                            <span
                              className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0 inline-block ring-2 ring-emerald-200"
                              title="Saved Offline"
                              aria-label="Saved Offline"
                            />
                          )}
                        </div>

                        <p className="text-[11px] sm:text-xs text-slate-500 font-medium flex items-center gap-x-1.5 gap-y-1 flex-wrap">
                          <strong className="text-slate-700 font-semibold">{doc.owner || 'Department Faculty'}</strong>
                          {(realPdfMeta[doc.id]?.pages || doc.pages) > 0 && (
                            <span>• {realPdfMeta[doc.id]?.pages || doc.pages} Pages</span>
                          )}
                          {(realPdfMeta[doc.id]?.size || doc.size) && (
                            <span>• {realPdfMeta[doc.id]?.size || doc.size}</span>
                          )}
                        </p>
                      </div>
                    </div>

                    {/* Right: Clickable Open & Download Buttons */}
                    <div className="flex items-center justify-end space-x-2.5 shrink-0 w-full sm:w-auto pt-2.5 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                      
                      {/* Quick Download */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDownload(doc);
                        }}
                        title="Download file"
                        className="w-10 h-10 rounded-2xl bg-slate-50 hover:bg-indigo-50 text-slate-500 hover:text-indigo-600 border border-slate-200/80 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                      >
                        <Download className="w-4 h-4" />
                      </button>

                      {/* Open & View File */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDocModal(doc);
                        }}
                        className="flex-1 sm:flex-none inline-flex items-center justify-center space-x-2 px-4 sm:px-5 py-2.5 rounded-2xl bg-[#3b49df] hover:bg-[#323fc0] text-white text-xs sm:text-sm font-semibold shadow-sm hover:shadow transition-all cursor-pointer"
                      >
                        <Eye className="w-4 h-4" />
                        <span>
                          {docCategory === 'image'
                            ? cachedPdfIds.has(doc.id)
                              ? 'Open Saved Image'
                              : 'View Image'
                            : docCategory === 'html'
                            ? cachedPdfIds.has(doc.id)
                              ? 'Open Saved HTML'
                              : 'Open HTML'
                            : docCategory === 'excel'
                            ? cachedPdfIds.has(doc.id)
                              ? 'Open Saved Sheet'
                              : 'Open Sheet'
                            : docCategory === 'pptx'
                            ? cachedPdfIds.has(doc.id)
                              ? 'Open Saved Slides'
                              : 'Open Slides'
                            : docCategory === 'word'
                            ? cachedPdfIds.has(doc.id)
                              ? 'Open Saved Word'
                              : 'Open Word'
                            : docCategory === 'text'
                            ? cachedPdfIds.has(doc.id)
                              ? 'Open Saved Text'
                              : 'Open Text'
                            : cachedPdfIds.has(doc.id)
                            ? 'Open Saved PDF'
                            : 'Open PDF'}
                        </span>
                      </button>

                    </div>
                  </div>
                  );
                })
              ) : docsFetchError && !isOffline ? (
                <div className="bg-white rounded-3xl border border-rose-100 p-8 sm:p-12 text-center shadow-sm space-y-3">
                  <p className="text-base font-bold text-slate-800">
                    Unable to Load {isLabManual ? 'Lab Manuals' : 'Documents'}
                  </p>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    {docsFetchError}
                  </p>
                  <button
                    type="button"
                    onClick={() => setRetryFetchNonce((n) => n + 1)}
                    className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-[#3b49df] text-white text-xs font-semibold hover:bg-[#323fc0] transition-colors cursor-pointer"
                  >
                    <span>Retry</span>
                  </button>
                </div>
              ) : (
                <div className="bg-white rounded-3xl border border-slate-100 p-8 sm:p-12 text-center shadow-sm space-y-3">
                  <p className="text-base font-bold text-slate-800">
                    {isOffline && !(activeSubject in subjectDocsCache)
                      ? `Connect to Internet to Load ${activeSubject}`
                      : `No documents found for this ${isLabManual ? 'lab' : 'subject'}`}
                  </p>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    {isOffline && !(activeSubject in subjectDocsCache) ? (
                      'This subject has not been opened online on this device yet. Connect once to load its list.'
                    ) : (
                      <>
                        <span className="lg:hidden">Please select another {isLabManual ? 'lab' : 'subject'} from above.</span>
                        <span className="hidden lg:inline">Please select another {isLabManual ? 'lab' : 'subject'} from the sidebar.</span>
                      </>
                    )}
                  </p>
                </div>
              )}
            </div>

          </div>
        )}

      </div>
      </div>

      {/* 3. FULL REAL PDF VIEWER MODAL (Shared Student/Coordinator/Admin Viewer) */}
      <PdfPreviewModal
        doc={previewModalDoc}
        isCached={activeDoc ? cachedPdfIds.has(activeDoc.id) : false}
        onClose={closeDocModal}
        onDownload={activeDoc ? () => handleDownload(activeDoc) : undefined}
        onNativeReady={(docId, _fromCache, pageCount, fileSizeBytes) => {
          if (typeof pageCount === 'number' || typeof fileSizeBytes === 'number') {
            saveRealPdfMeta(docId, pageCount || 0, fileSizeBytes || 0);
          }
          setCachedPdfIds((prev) => {
            if (prev.has(docId)) return prev;
            const next = new Set(prev);
            next.add(docId);
            try {
              localStorage.setItem('notebase_cached_pdf_ids', JSON.stringify(Array.from(next)));
            } catch {}
            return next;
          });
        }}
        onWebLoaded={(docId, isOfflineCached) => {
          if (isOfflineCached && docId) {
            setCachedPdfIds((prev) => {
              if (prev.has(docId)) return prev;
              const next = new Set(prev);
              next.add(docId);
              try {
                localStorage.setItem('notebase_cached_pdf_ids', JSON.stringify(Array.from(next)));
              } catch {}
              return next;
            });
          }
        }}
      />

      {/* 4. IN-APP YOUTUBE / VIDEO LECTURE & PLAYLIST PLAYER MODAL */}
      {activeLecture && (() => {
        const activePlaylistId = extractYouTubePlaylistId(activeLecture.link);
        const isPlaylistLecture = Boolean(activePlaylistId);
        const embedSrc = buildLectureEmbedUrl(activeLecture.link, selectedPlaylistVideoId);
        const highlightedVideoId = selectedPlaylistVideoId || playlistVideos[0]?.videoId || null;
        const activeVideoMeta = highlightedVideoId
          ? playlistVideos.find((v) => v.videoId === highlightedVideoId) || null
          : null;
        const playlistFilterLower = playlistSearch.trim().toLowerCase();
        const filteredPlaylistVideos = playlistFilterLower
          ? playlistVideos.filter(
              (v) =>
                v.title.toLowerCase().includes(playlistFilterLower) ||
                (v.channel || '').toLowerCase().includes(playlistFilterLower)
            )
          : playlistVideos;

        return (
        <div 
          ref={videoPlayerContainerRef}
          className="fixed inset-0 z-50 bg-slate-950/95 backdrop-blur-md flex items-center justify-center p-0 sm:p-4 md:p-0 animate-in fade-in duration-150"
        >
          <div
            className={`bg-slate-900 w-full flex flex-col overflow-hidden shadow-2xl animate-in zoom-in-95 duration-150 ${
              isPseudoFullscreen
                ? 'fixed inset-0 h-[100dvh] w-screen max-w-none rounded-none border-0 z-50'
                : `h-[100dvh] sm:h-auto sm:max-h-[92vh] md:h-[100dvh] md:max-h-none ${
                    isPlaylistLecture ? 'max-w-6xl md:max-w-none' : 'max-w-4xl md:max-w-none'
                  } rounded-none sm:rounded-3xl md:rounded-none border-0 sm:border md:border-0 border-slate-800 landscape:fixed landscape:inset-0 landscape:h-[100dvh] landscape:w-screen landscape:max-w-none landscape:rounded-none landscape:z-50 md:landscape:static md:landscape:h-[100dvh] md:landscape:max-h-none md:landscape:w-full md:landscape:rounded-none`
            }`}
          >
            
            {/* Modal Top Bar */}
            <div
              className={`pt-[max(env(safe-area-inset-top),1.5rem)] pb-2.5 px-4 sm:py-3.5 sm:px-6 border-b border-slate-800 items-center justify-between bg-slate-900 text-white gap-2 shrink-0 ${
                isPseudoFullscreen ? 'hidden' : 'flex landscape:hidden lg:landscape:flex'
              }`}
            >
              <div className="space-y-0.5 min-w-0 flex-1">
                <div className="flex items-center space-x-2 min-w-0">
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30 shrink-0">
                    {isPlaylistLecture
                      ? `📑 Playlist${playlistVideos.length > 0 ? ` • ${playlistVideos.length} Videos` : ''}`
                      : '🎬 Video Lecture'}
                  </span>
                  <span className="text-[11px] font-medium text-slate-400 truncate">
                    {activeLecture.subject} • {activeLecture.semester}
                  </span>
                </div>
                <h3 className="text-xs sm:text-base font-bold text-slate-100 truncate">
                  {activeVideoMeta?.title || playlistTitle || activeLecture.title}
                </h3>
              </div>

              <div className="flex items-center space-x-2 shrink-0">
                <button
                  type="button"
                  onClick={toggleVideoFullscreen}
                  className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-purple-600/30 hover:bg-purple-600/60 text-purple-200 border border-purple-500/40 text-xs font-semibold transition-all cursor-pointer"
                  title="Toggle Fullscreen"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                  <span>{isVideoFullscreen ? 'Exit Full Screen' : 'Full Screen'}</span>
                </button>

                <button
                  type="button"
                  onClick={closeLectureModal}
                  className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                  aria-label="Close Video"
                >
                  <X className="w-4 h-4 sm:w-5 sm:h-5" />
                </button>
              </div>
            </div>

            {/* Main Player + Optional Playlist Videos Panel */}
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
              {/* Video Player Container */}
              <div
                className={`relative bg-black flex items-center justify-center overflow-hidden ${
                  isPlaylistLecture && !isPseudoFullscreen
                    ? 'w-full aspect-video shrink-0 lg:shrink lg:flex-1 lg:aspect-auto lg:min-h-0 landscape:h-full landscape:flex-1 landscape:aspect-auto lg:landscape:h-auto'
                    : 'w-full flex-1 aspect-video landscape:aspect-auto landscape:h-full'
                }`}
              >
                {embedSrc ? (
                  <iframe
                    key={embedSrc}
                    src={embedSrc}
                    title={activeVideoMeta?.title || activeLecture.title}
                    className="w-full h-full border-0"
                    sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
                    allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                    allowFullScreen
                  />
                ) : (
                  <div className="p-6 text-center text-slate-300 text-xs sm:text-sm">
                    Invalid or unsafe video lecture URL.
                  </div>
                )}

                {/* Floating Close Button for Landscape / Pseudo-Fullscreen Mode */}
                <button
                  type="button"
                  onClick={() => {
                    const docFs = document as WebkitFullscreenDocument;
                    if (document.fullscreenElement || docFs.webkitFullscreenElement || isPseudoFullscreen) {
                      toggleVideoFullscreen();
                    } else {
                      closeLectureModal();
                    }
                  }}
                  className={`${
                    isPseudoFullscreen ? 'flex' : 'hidden landscape:flex lg:landscape:hidden'
                  } absolute top-[max(env(safe-area-inset-top),1rem)] right-[max(env(safe-area-inset-right),1rem)] z-30 w-10 h-10 rounded-full bg-black/60 hover:bg-black/90 text-white items-center justify-center backdrop-blur-md border border-white/20 transition-all shadow-xl cursor-pointer`}
                  aria-label="Exit Fullscreen Video"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Playlist Videos Drawer (Shown below video on Mobile, Right sidebar on Laptop/PC) */}
              {isPlaylistLecture && (
                <div
                  className={`flex-col bg-slate-950/90 border-t lg:border-t-0 lg:border-l border-slate-800 flex-1 min-h-0 lg:flex-none lg:w-80 xl:w-96 lg:h-full ${
                    isPseudoFullscreen ? 'hidden' : 'flex landscape:hidden lg:landscape:flex'
                  }`}
                >
                  <div className="p-3 sm:p-3.5 border-b border-slate-800/90 bg-slate-900/70 space-y-2 shrink-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center space-x-2 min-w-0">
                        <ListVideo className="w-4 h-4 text-purple-400 shrink-0" />
                        <span className="text-xs sm:text-sm font-bold text-slate-100 truncate">
                          Playlist Videos {playlistVideos.length > 0 ? `(${playlistVideos.length})` : ''}
                        </span>
                      </div>
                      {activeVideoMeta && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 border border-purple-500/30 shrink-0">
                          #{activeVideoMeta.index}
                        </span>
                      )}
                    </div>

                    {playlistVideos.length > 6 && (
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={playlistSearch}
                          onChange={(e) => setPlaylistSearch(e.target.value)}
                          placeholder="Search videos in playlist..."
                          className="w-full h-8 pl-8 pr-7 rounded-xl bg-slate-900 border border-slate-700/80 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-purple-500"
                        />
                        {playlistSearch && (
                          <button
                            type="button"
                            onClick={() => setPlaylistSearch('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer"
                            aria-label="Clear search"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
                    {isLoadingPlaylist ? (
                      <div className="py-10 px-4 flex flex-col items-center justify-center text-center space-y-2 text-slate-400">
                        <Loader2 className="w-5 h-5 animate-spin text-purple-400" />
                        <p className="text-xs font-semibold text-slate-300">Loading playlist videos...</p>
                      </div>
                    ) : filteredPlaylistVideos.length > 0 ? (
                      filteredPlaylistVideos.map((vid) => {
                        const isPlayingNow = highlightedVideoId === vid.videoId;
                        return (
                          <button
                            key={vid.videoId}
                            type="button"
                            onClick={() => setSelectedPlaylistVideoId(vid.videoId)}
                            className={`w-full p-2 rounded-2xl border text-left flex items-center gap-2.5 transition-all cursor-pointer ${
                              isPlayingNow
                                ? 'bg-purple-600/20 border-purple-500/60 shadow-sm'
                                : 'bg-slate-900/60 hover:bg-slate-800/80 border-slate-800/80 hover:border-slate-700'
                            }`}
                          >
                            <span
                              className={`text-[11px] font-bold w-5 text-center shrink-0 ${
                                isPlayingNow ? 'text-purple-300' : 'text-slate-500'
                              }`}
                            >
                              {isPlayingNow ? '▶' : vid.index}
                            </span>

                            <div className="relative w-24 h-14 rounded-xl overflow-hidden bg-slate-800 shrink-0">
                              <Image
                                src={vid.thumbnail}
                                alt={vid.title}
                                width={96}
                                height={56}
                                unoptimized
                                className="w-full h-full object-cover"
                              />
                              {vid.duration && (
                                <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 text-[9px] font-bold text-white leading-none">
                                  {vid.duration}
                                </span>
                              )}
                            </div>

                            <div className="min-w-0 flex-1 space-y-1">
                              <p
                                className={`text-xs font-semibold leading-snug line-clamp-2 ${
                                  isPlayingNow ? 'text-white' : 'text-slate-200'
                                }`}
                                title={vid.title}
                              >
                                {vid.title}
                              </p>
                              <div className="flex items-center gap-1.5">
                                {isPlayingNow ? (
                                  <span className="text-[10px] font-bold text-purple-300">Now Playing</span>
                                ) : (
                                  vid.channel && (
                                    <span className="text-[10px] text-slate-400 truncate">{vid.channel}</span>
                                  )
                                )}
                              </div>
                            </div>
                          </button>
                        );
                      })
                    ) : playlistVideos.length > 0 ? (
                      <div className="py-8 px-4 text-center text-xs text-slate-400">
                        No videos matched &quot;{playlistSearch}&quot;.
                      </div>
                    ) : (
                      <div className="py-8 px-4 text-center space-y-2.5 text-slate-400">
                        <p className="text-xs font-semibold text-slate-300">
                          {playlistError || 'Could not load individual videos from this playlist.'}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          You can watch directly in the player above or open the full playlist in YouTube.
                        </p>
                        {activeLecture.link && (
                          <button
                            type="button"
                            onClick={() => handleOpenInYouTubeApp(activeLecture.link, null, activePlaylistId)}
                            className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-red-600/80 hover:bg-red-600 text-white text-[11px] font-bold cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Open Playlist in YouTube</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Bottom Info Bar */}
            <div
              className={`p-3.5 sm:p-5 bg-slate-900 flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-400 border-t border-slate-800/80 pb-[max(env(safe-area-inset-bottom),1rem)] sm:pb-5 ${
                isPseudoFullscreen ? 'hidden' : 'flex landscape:hidden lg:landscape:flex'
              }`}
            >
              <div className="space-y-0.5 min-w-0">
                <p className="text-slate-200 font-semibold text-xs sm:text-sm truncate">
                  {activeLecture.faculty || 'Department Faculty'}
                </p>
                <p className="text-[11px] text-slate-500">
                  {activeLecture.date ? `Uploaded on ${activeLecture.date}` : 'Verified Curriculum Lecture'}
                </p>
              </div>

              <div className="flex items-center space-x-2 shrink-0">
                {activeLecture.link && (
                  <button
                    type="button"
                    onClick={() =>
                      handleOpenInYouTubeApp(activeLecture.link, highlightedVideoId, activePlaylistId)
                    }
                    className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl bg-[#cc0000] hover:bg-[#b00] active:scale-95 text-white text-xs font-bold transition-all shadow-md shadow-red-950/40 cursor-pointer"
                    title="Open directly in YouTube App"
                  >
                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                      <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>
                    </svg>
                    <span>Open in YouTube App</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeLectureModal}
                  className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors cursor-pointer"
                >
                  Close Player
                </button>
              </div>
            </div>

          </div>
        </div>
        );
      })()}

      {downloadSuccess && (
        <div className="fixed bottom-[max(env(safe-area-inset-bottom),1.25rem)] left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold shadow-lg pointer-events-none animate-in fade-in duration-150">
          Download started — saving to Downloads
        </div>
      )}
    </div>
  );
}

export default function ResultsPage() {
  return (
    <Suspense fallback={
      <div className="h-[100dvh] max-h-[100dvh] w-full bg-[#f3effb] flex items-center justify-center p-6 text-slate-600 text-sm font-medium overflow-y-auto">
        Loading matching documents...
      </div>
    }>
      <ResultsContent />
    </Suspense>
  );
}
