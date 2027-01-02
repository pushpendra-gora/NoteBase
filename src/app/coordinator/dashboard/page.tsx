'use client';

import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { 
  Home, 
  UploadCloud, 
  FileText, 
  FlaskConical,
  HelpCircle, 
  User, 
  Key,
  ChevronDown, 
  Layers, 
  Check, 
  Search, 
  Eye, 
  EyeOff,
  Edit3, 
  Trash2, 
  Plus, 
  X, 
  LogOut,
  Upload,
  Download,
  HardDrive,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Sparkles,
  Video,
  PlayCircle,
  BookOpen,
  RefreshCw,
  Menu,
  MoreVertical,
  Send,
  Loader2,
  MessageSquareWarning,
  MessageSquare,
  CheckCheck
} from 'lucide-react';
import { 
  getDocumentsFor, 
  getSubjectsFor, 
  saveSubjectsFor,
  addSubjectFor,
  deleteSubjectFor,
  updateSubjectFor,
  SubjectMeta,
  saveCustomUploadedDocument, 
  deleteCustomUploadedDocument, 
  YEAR_SEMESTER_MAP 
} from '../../../data/notesData';
import { BranchOption, NoteDocument, SemesterOption, YearOption, CoordinatorIssue, CoordinatorMessage } from '../../../types';
import { isSupabaseConfigured } from '../../../lib/supabase';
import { 
  deleteDocumentFromSupabase, 
  fetchDocumentsFromSupabase,
  insertSubjectToSupabase,
  updateSubjectInSupabase,
  deleteSubjectFromSupabase,
  fetchSubjectsFromSupabase,
  lastSubjectServiceError,
  insertLectureToSupabase,
  updateLectureInSupabase,
  deleteLectureFromSupabase,
  fetchLecturesFromSupabase
} from '../../../lib/supabaseService';
import {
  isBranchMatch,
  broadcastCombinationSync,
  subscribeCombinationSync,
  CombinationSyncScope,
} from '../../../lib/coordinatorService';
import { 
  uploadUnifiedPdf, 
  lastGoogleDriveError,
  deleteDocumentEverywhere,
  rollbackOrphanDriveUpload
} from '../../../lib/googleDriveService';
import {
  ALLOWED_FILE_INPUT_ACCEPT,
  detectPreviewFileCategory,
  getDocumentBadgeLabel,
  getFileExtension,
  isPdfFile,
  resolveDocumentFilename,
  validateFileMetadataOnly,
  validateUploadFileClient,
} from '../../../lib/fileValidation';
import { extractPdfPageCount, formatFileSize } from '../../../lib/pdfMetadata';
import { addNoteBaseLogoWatermark } from '../../../lib/pdfWatermark';
import { normalizeSafeExternalUrl } from '../../../lib/urlSafety';
import {
  NoteBaseWindow,
  getAllOfflineBlobIdsSafe,
  getDesktopCachedDocIds,
  getOfflineFileBlob,
  getSavedCachedIdSet,
  isAndroidBridgeReady,
  isAndroidStudentApp,
  isDesktopCacheBridgeActive,
  isDeviceOffline,
  markDocAsCachedOffline,
  removeOfflineFileBlob,
  saveOfflineFileBlob,
  unmarkDocCachedOffline,
  waitForAndroidBridgeReady,
} from '../../../lib/offlineCache';
import PdfPreviewModal from '../../../components/PdfPreviewModal';
import UploadProgressBar, { UploadProgressInfo } from '../../../components/UploadProgressBar';
import NoteBaseLogoToggle from '../../../components/NoteBaseLogoToggle';

interface CoordinatorFile {
  id: string;
  name: string;
  subject: string;
  semester: string;
  size: string;
  type: 'Notes' | 'PYQ' | 'Lab Manual';
  date: string;
  owner?: string;
  file_url?: string;
  file_path?: string;
}

interface LectureItem {
  id: string;
  title: string;
  subject: string;
  semester: string;
  faculty?: string;
  link?: string;
  videoFileName?: string;
  date: string;
}

function DashboardContent() {
  const router = useRouter();

  // Verified server-side coordinator session (NEVER stored in or read from URL query params)
  const [verifiedSession, setVerifiedSession] = useState<{
    id: string;
    name: string;
    year: YearOption;
    branch: BranchOption;
  } | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authCheckError, setAuthCheckError] = useState<string | null>(null);
  const verifiedSessionRef = useRef(verifiedSession);
  verifiedSessionRef.current = verifiedSession;
  const uploadedWatermarkedBlobsRef = useRef<Map<string, { blob: Blob; mime: string; title: string }>>(new Map());
  const openingPreviewIdRef = useRef<string | null>(null);
  const coordLoggingOutRef = useRef(false);
  const deleteConfirmInFlightRef = useRef(false);

  const performCoordinatorLogout = useCallback(
    async (timedOut = false) => {
      if (coordLoggingOutRef.current) return;
      coordLoggingOutRef.current = true;
      uploadedWatermarkedBlobsRef.current.clear();
      skipNextCoordHistoryBackRef.current = true;
      setIsMobileSidebarOpen(false);
      setShowUserMenu(false);
      setShowStorageModal(false);
      setShowChangePasswordModal(false);
      setEditingSubject(null);
      setEditingLecture(null);
      setPreviewFile(null);
      setEditingFile(null);
      if (!isDeletingConfirmRef.current) {
        setDeleteConfirm(null);
      }
      setVerifiedSession(null);
      setAuthChecked(false);
      await popCoordOverlayBeforeLeave();
      try {
        await fetch('/api/coordinator/auth', { method: 'DELETE', cache: 'no-store' });
      } catch {}
      try {
        sessionStorage.removeItem('notehub_active_coordinator');
        localStorage.removeItem('notebase_coord_last_activity');
        localStorage.removeItem('notehub_supabase_url');
        localStorage.removeItem('notehub_supabase_anon_key');
        localStorage.removeItem('notehub_gdrive_webhook_url');
        localStorage.removeItem('notehub_gdrive_folder_id');
        localStorage.removeItem('notebase_gdrive_server_configured');
      } catch {}
      router.replace(timedOut ? '/coordinator?timeout=1' : '/coordinator');
    },
    [router]
  );

  const verifyServerSession = useCallback(async (isMountedCheck?: () => boolean) => {
    try {
      setAuthCheckError(null);
      const res = await fetch('/api/coordinator/auth', { cache: 'no-store' });
      if (!res.ok && res.status !== 401) {
        if (!verifiedSessionRef.current && (!isMountedCheck || isMountedCheck())) {
          setAuthCheckError(`Server verification returned status ${res.status}. Please retry.`);
        }
        return;
      }
      const data = await res.json().catch(() => null);
      if (isMountedCheck && !isMountedCheck()) return;

      if (!data?.authenticated || !data?.coordinator?.year || !data?.coordinator?.branch) {
        setVerifiedSession(null);
        setAuthChecked(false);
        try {
          sessionStorage.removeItem('notehub_active_coordinator');
          localStorage.removeItem('notebase_coord_last_activity');
        } catch {}
        router.replace('/coordinator');
        return;
      }

      // Also enforce persisted last-activity timestamp across app sleep/reopen (1 hour inactivity limit)
      try {
        const savedTs = Number(localStorage.getItem('notebase_coord_last_activity') || '0');
        if (savedTs > 0 && Date.now() - savedTs >= 60 * 60 * 1000) {
          await performCoordinatorLogout(true);
          return;
        }
        localStorage.setItem('notebase_coord_last_activity', String(Date.now()));
      } catch {}

      const sess = {
        id: String(data.coordinator.id || ''),
        name: String(data.coordinator.name || 'Coordinator'),
        year: data.coordinator.year as YearOption,
        branch: data.coordinator.branch as BranchOption,
      };
      setVerifiedSession((prev) =>
        prev &&
        prev.id === sess.id &&
        prev.name === sess.name &&
        prev.year === sess.year &&
        prev.branch === sess.branch
          ? prev
          : sess
      );
      setAuthChecked(true);

      // Keep URL strictly clean with zero query parameters
      if (typeof window !== 'undefined' && window.location.search) {
        router.replace('/coordinator/dashboard');
      }
    } catch {
      if (!verifiedSessionRef.current && (!isMountedCheck || isMountedCheck())) {
        setAuthCheckError('Unable to reach server. Check your internet connection and retry.');
      }
    }
  }, [router, performCoordinatorLogout]);

  useEffect(() => {
    let active = true;
    verifyServerSession(() => active);

    // Re-verify immediately if restored from browser back/forward cache (bfcache) after logout
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        verifyServerSession(() => active);
      }
    };
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      active = false;
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [verifyServerSession]);

  // Auto-logout after 1 hour of inactivity + sliding session refresh while active
  useEffect(() => {
    if (!authChecked || !verifiedSession) return;
    const IDLE_LIMIT_MS = 60 * 60 * 1000; // 1 hour
    const TOUCH_INTERVAL_MS = 5 * 60 * 1000; // refresh server cookie every 5 min when active
    let lastActivityAt = Date.now();
    let lastServerTouchAt = Date.now();
    let lastStorageWriteAt = Date.now();

    const markActive = () => {
      const now = Date.now();
      lastActivityAt = now;
      if (now - lastStorageWriteAt >= 15_000) {
        lastStorageWriteAt = now;
        try {
          localStorage.setItem('notebase_coord_last_activity', String(now));
        } catch {}
      }
    };

    const checkIdleOrTouch = async () => {
      const now = Date.now();
      let latest = lastActivityAt;
      try {
        const stored = Number(localStorage.getItem('notebase_coord_last_activity') || '0');
        if (stored > latest) latest = stored;
      } catch {}

      if (now - latest >= IDLE_LIMIT_MS) {
        await performCoordinatorLogout(true);
        return;
      }

      if (latest > lastServerTouchAt && now - lastServerTouchAt >= TOUCH_INTERVAL_MS) {
        lastServerTouchAt = now;
        try {
          const res = await fetch('/api/coordinator/auth', { method: 'PUT' });
          if (res.status === 401) {
            await performCoordinatorLogout(true);
          }
        } catch {}
      } else if (now - lastServerTouchAt >= TOUCH_INTERVAL_MS) {
        lastServerTouchAt = now;
        try {
          const res = await fetch('/api/coordinator/auth', { cache: 'no-store' });
          if (res.status === 401) {
            await performCoordinatorLogout(true);
          } else if (res.ok) {
            const data = await res.json().catch(() => null);
            if (data && data.authenticated === false) {
              await performCoordinatorLogout(true);
            }
          }
        } catch {}
      }
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'notebase_coord_last_activity' && e.newValue === null) {
        void performCoordinatorLogout(false);
      }
    };

    const events: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'];
    events.forEach((ev) => window.addEventListener(ev, markActive, { passive: true }));
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkIdleOrTouch();
      }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', checkIdleOrTouch);
    document.addEventListener('visibilitychange', onVisibility);
    const timer = window.setInterval(checkIdleOrTouch, 30_000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, markActive));
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', checkIdleOrTouch);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(timer);
    };
  }, [authChecked, verifiedSession, performCoordinatorLogout]);

  // Always derive year, branch, and coordinator name strictly from verified server session
  const yearParam: YearOption = verifiedSession?.year || '2nd Year';
  const branchParam: BranchOption = verifiedSession?.branch || 'CSE(AI&ML)';
  const coordinatorDisplayName = verifiedSession?.name || 'Coordinator';

  // Left sidebar active navigation tab & mobile drawer state
  const [activeNav, setActiveNav] = useState<
    'Dashboard' | 'Upload' | 'Notes' | 'PYQs' | 'Lab Manual' | 'Lectures' | 'Add Subject' | 'Issues' | 'Talking Admin'
  >('Dashboard');
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  // Admin <-> Coordinator Direct Messages State (Stored in Supabase; only Admin can permanently delete)
  const [adminMessages, setAdminMessages] = useState<CoordinatorMessage[]>([]);
  const [isLoadingAdminMessages, setIsLoadingAdminMessages] = useState(false);
  const [adminMessagesError, setAdminMessagesError] = useState<string | null>(null);
  const [adminMessagesTableMissing, setAdminMessagesTableMissing] = useState(false);
  const [replyToAdminText, setReplyToAdminText] = useState('');
  const [isSendingAdminReply, setIsSendingAdminReply] = useState(false);
  const sendingAdminReplyRef = useRef(false);
  const autoMarkingSeenRef = useRef<Set<string>>(new Set());
  const lastMessagesRefreshRef = useRef<number>(0);
  const [isSyncingSeenStatus, setIsSyncingSeenStatus] = useState(false);

  // Coordinator Issues State (Stored in Supabase; only Admin can resolve/delete)
  const [myIssues, setMyIssues] = useState<CoordinatorIssue[]>([]);
  const [issueSubject, setIssueSubject] = useState('');
  const [issueDescription, setIssueDescription] = useState('');
  const [isLoadingIssues, setIsLoadingIssues] = useState(false);
  const [isSubmittingIssue, setIsSubmittingIssue] = useState(false);
  const submittingIssueRef = useRef(false);
  const [issuesError, setIssuesError] = useState<string | null>(null);

  // Lazy section tracking so Coordinator only fetches data for the specific tab they tap
  const loadedSectionsRef = useRef({
    counts: false,
    notes: false,
    pyqs: false,
    labManuals: false,
    lectures: false,
    subjects: false,
    issues: false,
    adminMessages: false,
    status: false,
  });
  const inFlightSectionsRef = useRef<Set<string>>(new Set());
  const [loadedFlags, setLoadedFlags] = useState({ notes: false, pyqs: false, labManuals: false });
  const [dashboardCounts, setDashboardCounts] = useState<{ notes: number; pyqs: number; labManuals: number }>({
    notes: 0,
    pyqs: 0,
    labManuals: 0,
  });
  const [isLoadingCounts, setIsLoadingCounts] = useState(false);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);
  const [isLoadingPyqs, setIsLoadingPyqs] = useState(false);
  const [isLoadingLabManuals, setIsLoadingLabManuals] = useState(false);
  const [isLoadingLectures, setIsLoadingLectures] = useState(false);

  const fetchMyIssues = useCallback(async (force = false, silent = false) => {
    if (!force && loadedSectionsRef.current.issues) return;
    if (inFlightSectionsRef.current.has('issues')) return;
    inFlightSectionsRef.current.add('issues');
    if (!silent) {
      setIsLoadingIssues(true);
      setIssuesError(null);
    }
    try {
      const res = await fetch('/api/issues?portal=coordinator', { cache: 'no-store' });
      if (res.status === 401) {
        await performCoordinatorLogout(false);
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success && Array.isArray(data.issues)) {
        loadedSectionsRef.current.issues = true;
        setMyIssues(data.issues);
        setIssuesError(null);
      } else if (!silent) {
        setIssuesError(data?.error || 'Could not load issues.');
      }
    } catch {
      if (!silent) {
        setIssuesError('Unable to reach server to load issues.');
      }
    } finally {
      inFlightSectionsRef.current.delete('issues');
      if (!silent) {
        setIsLoadingIssues(false);
      }
    }
  }, [performCoordinatorLogout]);

  const handleSubmitIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingIssueRef.current || isSubmittingIssue) return;
    if (!issueSubject.trim()) {
      showToast('Please enter an Issue Subject / Title.');
      return;
    }
    if (!issueDescription.trim()) {
      showToast('Please describe the issue before sending.');
      return;
    }

    submittingIssueRef.current = true;
    setIsSubmittingIssue(true);
    setIssuesError(null);
    try {
      const res = await fetch('/api/issues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          portal: 'coordinator',
          coordinator_name: coordinatorDisplayName,
          year: yearParam,
          branch: branchParam,
          subject: issueSubject.trim(),
          description: issueDescription.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success && data.issue) {
        setMyIssues((prev) => [data.issue, ...prev]);
        setIssueSubject('');
        setIssueDescription('');
        broadcastCombinationSync(yearParam, branchParam, 'issues');
        showToast('Issue sent to Admin and saved in database!');
      } else {
        setIssuesError(data?.error || 'Failed to submit issue.');
        showToast(data?.error || 'Failed to submit issue.');
      }
    } catch {
      setIssuesError('Network error while submitting issue.');
      showToast('Network error while submitting issue.');
    } finally {
      submittingIssueRef.current = false;
      setIsSubmittingIssue(false);
    }
  };

  const hasCoordinatorSeenMsg = useCallback(
    (msg: CoordinatorMessage, coordId?: string | null): boolean => {
      if (coordId && Array.isArray(msg.seen_receipts)) {
        return msg.seen_receipts.some((r) => r.coordinator_id === coordId);
      }
      return Boolean(msg.is_seen);
    },
    []
  );

  // Admin <-> Coordinator Messages Handlers
  const fetchAdminMessages = useCallback(async (force = false, silent = false) => {
    if (!force && loadedSectionsRef.current.adminMessages) return;
    if (inFlightSectionsRef.current.has('adminMessages')) return;
    inFlightSectionsRef.current.add('adminMessages');
    if (!silent) {
      setIsLoadingAdminMessages(true);
      setAdminMessagesError(null);
    }
    try {
      const res = await fetch('/api/coordinator-messages?portal=coordinator', { cache: 'no-store' });
      if (res.status === 401) {
        await performCoordinatorLogout(false);
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success && Array.isArray(data.messages)) {
        loadedSectionsRef.current.adminMessages = true;
        const myCoordId = verifiedSession?.id || '';
        setAdminMessages((prev) => {
          const locallySeenMap = new Map(
            prev
              .filter((m) => hasCoordinatorSeenMsg(m, myCoordId))
              .map((m) => {
                const mine = m.seen_receipts?.find((r) => r.coordinator_id === myCoordId);
                return [m.id, mine?.seen_at || m.seen_at];
              })
          );
          return (data.messages as CoordinatorMessage[]).map((m) => {
            const alreadySeenByMe = hasCoordinatorSeenMsg(m, myCoordId);
            if (!alreadySeenByMe && (locallySeenMap.has(m.id) || autoMarkingSeenRef.current.has(m.id))) {
              const seenAtVal = locallySeenMap.get(m.id) || m.seen_at || new Date().toISOString();
              const existingReceipts = Array.isArray(m.seen_receipts) ? m.seen_receipts : [];
              const nextReceipts =
                myCoordId && !existingReceipts.some((r) => r.coordinator_id === myCoordId)
                  ? [
                      ...existingReceipts,
                      {
                        coordinator_id: myCoordId,
                        coordinator_name: verifiedSession?.name || 'Coordinator',
                        seen_at: seenAtVal,
                      },
                    ]
                  : existingReceipts;
              return { ...m, is_seen: true, seen_at: seenAtVal, seen_receipts: nextReceipts };
            }
            return m;
          });
        });
        setAdminMessagesTableMissing(false);
        setAdminMessagesError(null);
      } else if (!silent) {
        setAdminMessagesTableMissing(Boolean(data?.tableMissing));
        setAdminMessagesError(data?.error || 'Could not load messages from Admin.');
      }
    } catch {
      if (!silent) {
        setAdminMessagesError('Unable to reach server to load messages.');
      }
    } finally {
      inFlightSectionsRef.current.delete('adminMessages');
      if (!silent) {
        setIsLoadingAdminMessages(false);
      }
    }
  }, [performCoordinatorLogout, verifiedSession?.id, verifiedSession?.name, hasCoordinatorSeenMsg]);

  const autoMarkAdminMessagesSeen = useCallback(async (idsToMark: string[]) => {
    const freshIds = idsToMark.filter((id) => id && !autoMarkingSeenRef.current.has(id));
    if (freshIds.length === 0) return;

    freshIds.forEach((id) => autoMarkingSeenRef.current.add(id));
    setIsSyncingSeenStatus(true);
    try {
      const res = await fetch('/api/coordinator-messages', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: freshIds, portal: 'coordinator' }),
      });
      if (res.status === 401) {
        await performCoordinatorLogout(false);
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success) {
        const updatedList: CoordinatorMessage[] = Array.isArray(data.messages) ? data.messages : [];
        const updatedMap = new Map(updatedList.map((m) => [m.id, m]));
        const fallbackSeenAt = new Date().toISOString();
        const myCoordId = verifiedSession?.id || '';
        setAdminMessages((prev) =>
          prev.map((m) => {
            const updatedRow = updatedMap.get(m.id);
            if (updatedRow) return updatedRow;
            if (freshIds.includes(m.id) && !hasCoordinatorSeenMsg(m, myCoordId)) {
              const existingReceipts = Array.isArray(m.seen_receipts) ? m.seen_receipts : [];
              const nextReceipts =
                myCoordId && !existingReceipts.some((r) => r.coordinator_id === myCoordId)
                  ? [
                      ...existingReceipts,
                      {
                        coordinator_id: myCoordId,
                        coordinator_name: verifiedSession?.name || 'Coordinator',
                        seen_at: fallbackSeenAt,
                      },
                    ]
                  : existingReceipts;
              return { ...m, is_seen: true, seen_at: m.seen_at || fallbackSeenAt, seen_receipts: nextReceipts };
            }
            return m;
          })
        );
      } else {
        freshIds.forEach((id) => autoMarkingSeenRef.current.delete(id));
      }
    } catch {
      freshIds.forEach((id) => autoMarkingSeenRef.current.delete(id));
    } finally {
      setIsSyncingSeenStatus(false);
    }
  }, [performCoordinatorLogout, verifiedSession?.id, verifiedSession?.name, hasCoordinatorSeenMsg]);

  const handleSendReplyToAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sendingAdminReplyRef.current || isSendingAdminReply) return;
    const cleanText = replyToAdminText.trim();
    if (!cleanText) {
      showToast('Please write a message before sending.');
      return;
    }

    sendingAdminReplyRef.current = true;
    setIsSendingAdminReply(true);
    setAdminMessagesError(null);
    try {
      const res = await fetch('/api/coordinator-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: cleanText, portal: 'coordinator' }),
      });
      const data = await res.json();
      if (res.ok && data?.success && data.message) {
        setAdminMessages((prev) => [data.message, ...prev]);
        setReplyToAdminText('');
        broadcastCombinationSync(yearParam, branchParam, 'messages');
        showToast('✅ Message sent to Admin and saved in database!');
      } else {
        setAdminMessagesError(data?.error || 'Failed to send message.');
        showToast(data?.error || 'Failed to send message.');
      }
    } catch {
      setAdminMessagesError('Network error while sending message.');
      showToast('Network error while sending message.');
    } finally {
      sendingAdminReplyRef.current = false;
      setIsSendingAdminReply(false);
    }
  };

  // Lecture Edit & Search State
  const [editingLecture, setEditingLecture] = useState<LectureItem | null>(null);
  const [newLectureEditTitle, setNewLectureEditTitle] = useState('');
  const [newLectureEditLink, setNewLectureEditLink] = useState('');
  const [lectureSearchQuery, setLectureSearchQuery] = useState('');

  // Add / Manage Subject & Lab State
  const [subjectSemester, setSubjectSemester] = useState<string>('');
  const [newSubjectTitle, setNewSubjectTitle] = useState('');
  const [newSubjectCode, setNewSubjectCode] = useState('');
  const [newSubjectCategory, setNewSubjectCategory] = useState<'Subject' | 'Lab'>('Subject');
  const [isAddingSubject, setIsAddingSubject] = useState(false);
  const mainContentRef = useRef<HTMLElement>(null);
  const [editingSubject, setEditingSubject] = useState<SubjectMeta | null>(null);
  const [editSubjectTitle, setEditSubjectTitle] = useState('');
  const [editSubjectCode, setEditSubjectCode] = useState('');
  const [editSubjectCategory, setEditSubjectCategory] = useState<'Subject' | 'Lab'>('Subject');
  const [subjectsVersion, setSubjectsVersion] = useState(0);

  // Sync dynamic subject updates
  useEffect(() => {
    const handleUpdate = () => setSubjectsVersion((v) => v + 1);
    window.addEventListener('notehub_subjects_changed', handleUpdate);
    return () => window.removeEventListener('notehub_subjects_changed', handleUpdate);
  }, []);

  // Top header popovers
  const userMenuRef = useRef<HTMLDivElement>(null);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showStorageModal, setShowStorageModal] = useState(false);
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [profileNameInput, setProfileNameInput] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentCoordPassword, setShowCurrentCoordPassword] = useState(false);
  const [showNewCoordPassword, setShowNewCoordPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Close user profile dropdown on click/tap outside
  useEffect(() => {
    function handleClickOutside(event: Event) {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setShowUserMenu(false);
      }
    }
    if (showUserMenu) {
      document.addEventListener('pointerdown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside);
    };
  }, [showUserMenu]);

  // Global action toast
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  const showToast = (msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMessage(msg);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 3200);
  };

  // Upload Form State
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadType, setUploadType] = useState<'Notes' | 'PYQ' | 'Lab Manual' | 'Lectures'>('Notes');
  const [uploadSemester, setUploadSemester] = useState<string>('');
  const [uploadSubject, setUploadSubject] = useState<string>('');
  const [uploadFileName, setUploadFileName] = useState('');
  const lastAutoUploadNameRef = useRef<string>('');
  const [uploadOwner, setUploadOwner] = useState('Department Faculty');
  const [selectedFileObj, setSelectedFileObj] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const isUploadingRef = useRef(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressInfo | null>(null);

  // Manage Material Search State
  const [searchQuery, setSearchQuery] = useState('');

  // Selected document for preview / edit modal & mobile 3-dot action menu
  const [previewFile, setPreviewFile] = useState<CoordinatorFile | null>(null);
  const [cachedPdfIds, setCachedPdfIds] = useState<Set<string>>(() => new Set<string>());

  const markCoordinatorDocCached = useCallback((docId: string) => {
    if (!docId) return;
    markDocAsCachedOffline(docId);
    setCachedPdfIds((prev) => {
      if (prev.has(docId)) return prev;
      const next = new Set(prev);
      next.add(docId);
      return next;
    });
  }, []);

  const openCoordinatorFilePreview = useCallback(
    async (file: CoordinatorFile) => {
      if (!file?.id) return;
      const pending = uploadedWatermarkedBlobsRef.current.get(file.id);
      const fileCat = detectPreviewFileCategory(file.name, file.file_url, file.file_path);
      const nativeBridge =
        typeof window !== 'undefined' && isAndroidStudentApp() && isAndroidBridgeReady()
          ? (window as NoteBaseWindow).NoteBaseAndroid || null
          : null;
      const usesNativePdfCache = Boolean(
        nativeBridge && fileCat === 'pdf' && typeof nativeBridge.openNativePdf === 'function'
      );

      // Persist watermarked upload blob to offline cache only when the Coordinator opens the file
      if (pending && !usesNativePdfCache) {
        if (openingPreviewIdRef.current === file.id) return;
        openingPreviewIdRef.current = file.id;
        try {
          const savedLocal = await saveOfflineFileBlob(
            file.id,
            pending.blob,
            pending.mime,
            pending.title
          ).catch(() => false);
          if (savedLocal) {
            uploadedWatermarkedBlobsRef.current.delete(file.id);
            markCoordinatorDocCached(file.id);
          }
        } finally {
          if (openingPreviewIdRef.current === file.id) {
            openingPreviewIdRef.current = null;
          }
        }
      }
      setPreviewFile(file);
    },
    [markCoordinatorDocCached]
  );

  useEffect(() => {
    setCachedPdfIds(getSavedCachedIdSet());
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

    const syncCachedIndicators = () => {
      getAllOfflineBlobIdsSafe()
        .catch(() => ({ ok: false, ids: [] as string[] }))
        .then((idbRes) => {
          if (!active || !idbRes.ok) return;
          const idbIds = idbRes.ids;
          const idbSet = new Set(idbIds);
          const bridge =
            typeof window !== 'undefined' && isAndroidStudentApp() && isAndroidBridgeReady()
              ? (window as NoteBaseWindow).NoteBaseAndroid || null
              : null;

          const toPrune: string[] = [];
          if (bridge && typeof bridge.isPdfCachedOnDisk === 'function') {
            for (const existingId of Array.from(getSavedCachedIdSet())) {
              if (!idbSet.has(existingId)) {
                try {
                  if (!bridge.isPdfCachedOnDisk(existingId)) {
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
            for (const id of idbIds) {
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

    window.addEventListener('notebase-native-pdf-evicted', handleNativePdfEvicted);
    window.addEventListener('notebase-bridge-ready', syncCachedIndicators);
    syncCachedIndicators();
    return () => {
      active = false;
      window.removeEventListener('notebase-native-pdf-evicted', handleNativePdfEvicted);
      window.removeEventListener('notebase-bridge-ready', syncCachedIndicators);
    };
  }, []);
  const [editingFile, setEditingFile] = useState<CoordinatorFile | null>(null);
  const [newEditName, setNewEditName] = useState('');
  const [openActionMenuId, setOpenActionMenuId] = useState<string | null>(null);

  useEffect(() => {
    if (!openActionMenuId) return;
    const closeMenu = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target && typeof target.closest === 'function' && target.closest('[data-action-menu="true"]')) {
        return;
      }
      setOpenActionMenuId(null);
    };
    document.addEventListener('pointerdown', closeMenu, true);
    document.addEventListener('touchstart', closeMenu, true);
    return () => {
      document.removeEventListener('pointerdown', closeMenu, true);
      document.removeEventListener('touchstart', closeMenu, true);
    };
  }, [openActionMenuId]);

  // Global Delete Confirmation Modal State
  const [deleteConfirm, setDeleteConfirm] = useState<{
    title: string;
    message: string;
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [isDeletingConfirm, setIsDeletingConfirm] = useState(false);
  const isDeletingConfirmRef = useRef(false);
  isDeletingConfirmRef.current = isDeletingConfirm;

  // Available semesters for this coordinator's assigned year
  const coordinatorSemesters = useMemo<SemesterOption[]>(() => {
    return YEAR_SEMESTER_MAP[yearParam] || ['Semester 3', 'Semester 4'];
  }, [yearParam]);

  // Active semester for Subject Management
  const activeSubjectSemester = useMemo<SemesterOption>(() => {
    return (subjectSemester as SemesterOption) || coordinatorSemesters[0] || 'Semester 1';
  }, [subjectSemester, coordinatorSemesters]);

  // Current list of subjects for activeSubjectSemester
  const currentSemesterSubjects = useMemo<SubjectMeta[]>(() => {
    void subjectsVersion;
    return getSubjectsFor(yearParam, branchParam, activeSubjectSemester);
  }, [yearParam, branchParam, activeSubjectSemester, subjectsVersion]);

  // Dynamic available subjects (or Labs for Lab Manual uploads) for the selected semester
  const availableSubjects = useMemo(() => {
    void subjectsVersion;
    if (!uploadSemester) return [];
    const subjs = getSubjectsFor(yearParam, branchParam, uploadSemester as SemesterOption);
    return subjs
      .filter((s) => (uploadType === 'Lab Manual' ? s.category === 'Lab' : s.category !== 'Lab'))
      .map((s) => s.title);
  }, [yearParam, branchParam, uploadSemester, uploadType, subjectsVersion]);

  const handleUploadTypeSelect = (nextType: 'Notes' | 'PYQ' | 'Lab Manual' | 'Lectures') => {
    if ((nextType === 'Lab Manual') !== (uploadType === 'Lab Manual')) {
      setUploadSubject('');
    }
    if (nextType === 'Lectures' && uploadType !== 'Lectures') {
      setSelectedFileObj(null);
      if (!uploadOwner.trim()) setUploadOwner('Department Faculty');
      if (fileInputRef.current) fileInputRef.current.value = '';
    } else if (nextType !== 'Lectures' && uploadType === 'Lectures') {
      setLectureLink('');
      if (!uploadOwner.trim()) setUploadOwner('Department Faculty');
    }
    setUploadType(nextType);
  };

  // Handle mobile native back button / gestures to close open modals & drawer smoothly
  const hasPushedCoordOverlayRef = useRef(false);
  const skipNextCoordHistoryBackRef = useRef(false);
  const ignoreNextCoordPopCountRef = useRef(0);
  const anyCoordOverlayOpen = Boolean(
    previewFile ||
      deleteConfirm ||
      showChangePasswordModal ||
      editingSubject ||
      editingLecture ||
      editingFile ||
      showStorageModal ||
      showUserMenu ||
      isMobileSidebarOpen
  );
  const anyCoordOverlayOpenRef = useRef(anyCoordOverlayOpen);
  anyCoordOverlayOpenRef.current = anyCoordOverlayOpen;

  const popCoordOverlayBeforeLeave = (): Promise<void> => {
    if (
      typeof window === 'undefined' ||
      !hasPushedCoordOverlayRef.current ||
      window.history.state?.modal !== 'coord-overlay'
    ) {
      hasPushedCoordOverlayRef.current = false;
      return Promise.resolve();
    }
    hasPushedCoordOverlayRef.current = false;
    ignoreNextCoordPopCountRef.current += 1;
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.removeEventListener('popstate', onPop);
        resolve();
      };
      const onPop = () => done();
      window.addEventListener('popstate', onPop, { once: true });
      setTimeout(done, 150);
      window.history.back();
    });
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (anyCoordOverlayOpen && !hasPushedCoordOverlayRef.current) {
      skipNextCoordHistoryBackRef.current = false;
      if (window.history.state?.modal !== 'coord-overlay') {
        window.history.pushState({ modal: 'coord-overlay' }, '');
      }
      hasPushedCoordOverlayRef.current = true;
    } else if (!anyCoordOverlayOpen && hasPushedCoordOverlayRef.current) {
      hasPushedCoordOverlayRef.current = false;
      const shouldSkipBack = skipNextCoordHistoryBackRef.current;
      skipNextCoordHistoryBackRef.current = false;
      if (!shouldSkipBack && window.history.state?.modal === 'coord-overlay') {
        ignoreNextCoordPopCountRef.current += 1;
        window.history.back();
      }
    }
  }, [anyCoordOverlayOpen]);

  useEffect(() => {
    const handlePopState = () => {
      if (ignoreNextCoordPopCountRef.current > 0) {
        ignoreNextCoordPopCountRef.current -= 1;
        if (anyCoordOverlayOpenRef.current && window.history.state?.modal !== 'coord-overlay') {
          window.history.pushState({ modal: 'coord-overlay' }, '');
          hasPushedCoordOverlayRef.current = true;
        }
        return;
      }
      if (isDeletingConfirmRef.current) {
        if (typeof window !== 'undefined' && window.history.state?.modal !== 'coord-overlay') {
          window.history.pushState({ modal: 'coord-overlay' }, '');
          hasPushedCoordOverlayRef.current = true;
        }
        return;
      }
      hasPushedCoordOverlayRef.current = false;
      setIsMobileSidebarOpen(false);
      setShowUserMenu(false);
      setShowStorageModal(false);
      setShowChangePasswordModal(false);
      setEditingSubject(null);
      setEditingLecture(null);
      setPreviewFile(null);
      setEditingFile(null);
      setDeleteConfirm(null);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  // On-demand Google Drive / Supabase readiness check (loaded ONLY when Upload tab is opened)
  const syncUploadStatus = useCallback(async (force = false) => {
    if (!authChecked || !verifiedSession) return;
    if (!force && loadedSectionsRef.current.status) return;
    if (inFlightSectionsRef.current.has('status')) return;
    inFlightSectionsRef.current.add('status');

    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem('notehub_supabase_url');
        localStorage.removeItem('notehub_supabase_anon_key');
        localStorage.removeItem('notehub_gdrive_webhook_url');
        localStorage.removeItem('notehub_gdrive_folder_id');
      } catch {}
    }

    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      const data = await res.json();
      loadedSectionsRef.current.status = true;
      if (typeof window !== 'undefined' && data?.googleDrive?.configured !== undefined) {
        localStorage.setItem(
          'notebase_gdrive_server_configured',
          data.googleDrive.configured ? 'true' : 'false'
        );
      }
    } catch {
    } finally {
      inFlightSectionsRef.current.delete('status');
    }
  }, [authChecked, verifiedSession]);

  // Lecture Video Link State (used in Upload form when Type === 'Lectures')
  const [lectureLink, setLectureLink] = useState('');

  const isCoordinatorUploadFormReady = Boolean(
    uploadSemester &&
      uploadType &&
      uploadSubject &&
      availableSubjects.includes(uploadSubject) &&
      uploadFileName.trim() &&
      uploadOwner.trim() &&
      (uploadType === 'Lectures'
        ? lectureLink.trim()
        : selectedFileObj)
  );

  // Lecture List State: only authentic real lectures uploaded for verified coordinator
  const [lecturesList, setLecturesList] = useState<LectureItem[]>([]);

  // Initial files generated corresponding to coordinator's year & branch
  const [files, setFiles] = useState<CoordinatorFile[]>([]);
  const filesRef = useRef<CoordinatorFile[]>([]);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  // 1. Lightweight Dashboard KPI counts only (0 full document/lecture/issue scans on login)
  const syncDashboardCounts = useCallback(async (force = false, silent = false) => {
    if (!authChecked || !verifiedSession) return;
    if (!force && loadedSectionsRef.current.counts) return;
    if (inFlightSectionsRef.current.has('counts')) return;
    inFlightSectionsRef.current.add('counts');
    if (!silent) setIsLoadingCounts(true);
    try {
      const query = new URLSearchParams({
        year: yearParam,
        branch: branchParam,
        countsOnly: '1',
      });
      const res = await fetch(`/api/documents?${query.toString()}`, {
        cache: 'no-store',
      });
      if (res.status === 401) {
        await performCoordinatorLogout(false);
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success) {
        loadedSectionsRef.current.counts = true;
        const nextCounts = {
          notes: Number(data.notesCount) || 0,
          pyqs: Number(data.pyqsCount) || 0,
          labManuals: Number(data.labManualsCount) || 0,
        };
        setDashboardCounts((prev) =>
          prev.notes === nextCounts.notes &&
          prev.pyqs === nextCounts.pyqs &&
          prev.labManuals === nextCounts.labManuals
            ? prev
            : nextCounts
        );
      }
    } catch {
      // Fallback safely to cached/local counts
    } finally {
      inFlightSectionsRef.current.delete('counts');
      if (!silent) setIsLoadingCounts(false);
    }
  }, [authChecked, verifiedSession, yearParam, branchParam, performCoordinatorLogout]);

  // 2. Sync subjects when Upload, Lectures, or Add Subject tab is active or refreshed
  const syncCoordinatorSubjects = useCallback(async (force = false) => {
    if (!authChecked || !verifiedSession) return;
    if (!force && loadedSectionsRef.current.subjects) return;
    if (inFlightSectionsRef.current.has('subjects')) return;
    inFlightSectionsRef.current.add('subjects');
    try {
      let changedAny = false;
      let allSucceeded = true;
      await Promise.all(
        coordinatorSemesters.map((sem) =>
          fetchSubjectsFromSupabase(yearParam, branchParam, sem)
            .then((cloudSubjs) => {
              if (Array.isArray(cloudSubjs)) {
                const currentSubjs = getSubjectsFor(yearParam, branchParam, sem);
                if (JSON.stringify(currentSubjs) !== JSON.stringify(cloudSubjs)) {
                  saveSubjectsFor(yearParam, branchParam, sem, cloudSubjs);
                  changedAny = true;
                }
              } else {
                allSucceeded = false;
              }
            })
            .catch(() => {
              allSucceeded = false;
            })
        )
      );
      if (allSucceeded) {
        loadedSectionsRef.current.subjects = true;
      }
      if (changedAny) {
        setSubjectsVersion((v) => v + 1);
      }
    } finally {
      inFlightSectionsRef.current.delete('subjects');
    }
  }, [authChecked, verifiedSession, yearParam, branchParam, coordinatorSemesters]);

  // 3. Sync Notes, PYQs, OR Lab Manual for the shared (year, branch) combination
  const syncDocumentsByType = useCallback(async (docType: 'Notes' | 'PYQ' | 'Lab Manual', force = false, silent = false) => {
    if (!authChecked || !verifiedSession) return;
    const sectionKey =
      docType === 'PYQ' ? 'pyqs' : docType === 'Lab Manual' ? 'labManuals' : 'notes';
    if (!force && loadedSectionsRef.current[sectionKey]) return;
    if (inFlightSectionsRef.current.has(sectionKey)) return;
    inFlightSectionsRef.current.add(sectionKey);

    if (!silent) {
      if (docType === 'PYQ') setIsLoadingPyqs(true);
      else if (docType === 'Lab Manual') setIsLoadingLabManuals(true);
      else setIsLoadingNotes(true);
    }

    const sem1 = coordinatorSemesters[0] || 'Semester 1';
    const sem2 = coordinatorSemesters[1] || 'Semester 2';

    try {
      let supaDocs: NoteDocument[] | null = null;
      if (isSupabaseConfigured()) {
        try {
          const [supa1, supa2] = await Promise.all([
            fetchDocumentsFromSupabase(yearParam, branchParam, sem1, docType),
            fetchDocumentsFromSupabase(yearParam, branchParam, sem2, docType),
          ]);
          supaDocs = [...supa1, ...supa2];
        } catch {
          supaDocs = null;
        }
      }

      if (supaDocs === null) {
        try {
          const query = new URLSearchParams({
            year: yearParam,
            branch: branchParam,
            type: docType,
          });
          const res = await fetch(`/api/documents?${query.toString()}`, {
            cache: 'no-store',
          });
          if (res.status === 401) {
            await performCoordinatorLogout(false);
            return;
          }
          if (res.ok) {
            const data = await res.json();
            if (data?.success && Array.isArray(data.documents)) {
              supaDocs = (data.documents as NoteDocument[]).filter(
                (d) => d.semester === sem1 || d.semester === sem2
              );
            }
          }
        } catch {}
      }

      if (supaDocs !== null) {
        loadedSectionsRef.current[sectionKey] = true;
        setLoadedFlags((prev) => (prev[sectionKey] ? prev : { ...prev, [sectionKey]: true }));

        if (typeof window !== 'undefined') {
          try {
            const raw = localStorage.getItem('notehub_custom_documents');
            const existing: NoteDocument[] = raw ? JSON.parse(raw) : [];
            const otherSlice = existing.filter(
              (d) =>
                !(
                  d.year === yearParam &&
                  isBranchMatch(d.branch, branchParam) &&
                  (d.semester === sem1 || d.semester === sem2) &&
                  (d.type === 'PYQ' ? 'PYQ' : d.type === 'Lab Manual' ? 'Lab Manual' : 'Notes') === docType
                )
            );
            const normalizedSupa: NoteDocument[] = supaDocs.map((d) => ({
              id: d.id,
              title: d.title,
              subject: d.subject,
              code:
                d.code ||
                (docType === 'PYQ' ? 'PYQ101' : docType === 'Lab Manual' ? 'LAB101' : 'DOC101'),
              year: d.year,
              branch: d.branch,
              semester: d.semester,
              type: docType,
              pages: typeof d.pages === 'number' && d.pages > 0 ? d.pages : 0,
              size: typeof d.size === 'string' ? d.size : '',
              owner: d.owner || 'Department Faculty',
              file_url: d.file_url || undefined,
              file_path: d.file_path || undefined,
              preview: d.preview || [],
            }));
            localStorage.setItem(
              'notehub_custom_documents',
              JSON.stringify([...normalizedSupa, ...otherSlice])
            );
          } catch {}
        }

        const mappedFiles: CoordinatorFile[] = supaDocs.map((d) => ({
          id: d.id,
          name: d.title,
          subject: d.subject,
          semester: d.semester,
          size: d.size,
          type: docType,
          date: d.created_at?.split('T')[0] || new Date().toISOString().split('T')[0],
          owner: d.owner,
          file_url: d.file_url,
          file_path: d.file_path,
        }));

        // Reconcile local cache state for currently loaded files of this type (clean server-deleted IDs & sync disk/IDB cache)
        const serverIds = new Set(mappedFiles.map((f) => f.id));
        const deletedIdsForType = filesRef.current
          .filter((f) => f.type === docType && !serverIds.has(f.id))
          .map((f) => f.id);

        try {
          const bridge = isAndroidStudentApp()
            ? isAndroidBridgeReady()
              ? (window as NoteBaseWindow).NoteBaseAndroid || null
              : await waitForAndroidBridgeReady(1500)
            : null;
          for (const delId of deletedIdsForType) {
            uploadedWatermarkedBlobsRef.current.delete(delId);
            unmarkDocCachedOffline(delId);
            void removeOfflineFileBlob(delId).catch(() => {});
            try {
              bridge?.removeCachedPdf?.(delId);
            } catch {}
          }
          const [idbResult, desktopIds] = await Promise.all([
            getAllOfflineBlobIdsSafe().catch(() => ({ ok: false, ids: [] as string[] })),
            !isAndroidStudentApp() && isDesktopCacheBridgeActive()
              ? getDesktopCachedDocIds().catch(() => [] as string[])
              : Promise.resolve([] as string[]),
          ]);
          const idbSet = new Set(idbResult.ids);
          const desktopSet = new Set(desktopIds);
          const hasDiskChecker = typeof bridge?.isPdfCachedOnDisk === 'function';
          const canCheckDesktop = !isAndroidStudentApp() && isDesktopCacheBridgeActive();
          setCachedPdfIds((prev) => {
            const next = new Set(prev);
            let changed = false;
            for (const delId of deletedIdsForType) {
              if (next.delete(delId)) changed = true;
            }
            for (const f of mappedFiles) {
              const onDisk = hasDiskChecker
                ? Boolean(bridge?.isPdfCachedOnDisk?.(f.id))
                : canCheckDesktop
                ? desktopSet.has(f.id)
                : false;
              const inIdb = idbSet.has(f.id);
              if (onDisk || inIdb) {
                if (!next.has(f.id)) {
                  next.add(f.id);
                  changed = true;
                }
              } else if (idbResult.ok && (!isAndroidStudentApp() || hasDiskChecker)) {
                unmarkDocCachedOffline(f.id);
                if (next.delete(f.id)) changed = true;
              }
            }
            return changed ? next : prev;
          });
        } catch {}

        setFiles((prev) => {
          const prevSlice = prev.filter((f) => f.type === docType);
          const sameSlice =
            prevSlice.length === mappedFiles.length &&
            prevSlice.every(
              (f, idx) =>
                f.id === mappedFiles[idx].id &&
                f.name === mappedFiles[idx].name &&
                f.subject === mappedFiles[idx].subject &&
                f.semester === mappedFiles[idx].semester &&
                f.file_url === mappedFiles[idx].file_url &&
                f.file_path === mappedFiles[idx].file_path &&
                f.owner === mappedFiles[idx].owner &&
                f.size === mappedFiles[idx].size
            );
          if (sameSlice) return prev;
          return [...mappedFiles, ...prev.filter((f) => f.type !== docType)];
        });
        setDashboardCounts((prev) =>
          prev[sectionKey] === mappedFiles.length
            ? prev
            : { ...prev, [sectionKey]: mappedFiles.length }
        );
      } else if (!loadedSectionsRef.current[sectionKey]) {
        const localScoped = [...getDocumentsFor(yearParam, branchParam, sem1), ...getDocumentsFor(yearParam, branchParam, sem2)]
          .filter((d) => (d.type === 'PYQ' ? 'PYQ' : d.type === 'Lab Manual' ? 'Lab Manual' : 'Notes') === docType)
          .map((d, i) => ({
            id: d.id || `coord-${i + 1}`,
            name: d.title,
            subject: d.subject,
            semester: d.semester,
            size: d.size,
            type: docType,
            date: '2024-11-20',
            owner: d.owner,
            file_url: d.file_url,
            file_path: d.file_path,
          }));
        setFiles((prev) => [...localScoped, ...prev.filter((f) => f.type !== docType)]);
      }
    } finally {
      inFlightSectionsRef.current.delete(sectionKey);
      if (!silent) {
        if (docType === 'PYQ') setIsLoadingPyqs(false);
        else if (docType === 'Lab Manual') setIsLoadingLabManuals(false);
        else setIsLoadingNotes(false);
      }
    }
  }, [authChecked, verifiedSession, yearParam, branchParam, coordinatorSemesters, performCoordinatorLogout]);

  const syncBranchLecturesToLocalStorage = (branchLectures: LectureItem[]) => {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem('notehub_custom_lectures');
      const existing: Array<LectureItem & { year?: string; branch?: string }> = raw ? JSON.parse(raw) : [];
      const otherBranch = Array.isArray(existing)
        ? existing.filter((item) => !(item.year === yearParam && isBranchMatch(item.branch || '', branchParam)))
        : [];
      const tagged = branchLectures.map((l) => ({
        ...l,
        year: yearParam,
        branch: branchParam,
      }));
      localStorage.setItem('notehub_custom_lectures', JSON.stringify([...tagged, ...otherBranch]));
    } catch {}
  };

  // 4. Sync Lectures for the shared (year, branch) combination
  const syncCoordinatorLectures = useCallback(async (force = false, silent = false) => {
    if (!authChecked || !verifiedSession) return;
    if (!force && loadedSectionsRef.current.lectures) return;
    if (inFlightSectionsRef.current.has('lectures')) return;
    inFlightSectionsRef.current.add('lectures');
    if (!silent) setIsLoadingLectures(true);
    try {
      const cloudLecs = await fetchLecturesFromSupabase(yearParam, branchParam);
      if (Array.isArray(cloudLecs)) {
        loadedSectionsRef.current.lectures = true;
        const formattedCloud: LectureItem[] = cloudLecs.map((l) => ({
          id: l.id,
          title: l.title,
          subject: l.subject,
          semester: l.semester,
          faculty: l.faculty,
          link: l.link,
          date: l.date,
        }));
        setLecturesList((prev) => {
          const sameLecs =
            prev.length === formattedCloud.length &&
            prev.every(
              (l, idx) =>
                l.id === formattedCloud[idx].id &&
                l.title === formattedCloud[idx].title &&
                l.subject === formattedCloud[idx].subject &&
                l.semester === formattedCloud[idx].semester &&
                l.faculty === formattedCloud[idx].faculty &&
                l.link === formattedCloud[idx].link &&
                l.date === formattedCloud[idx].date
            );
          return sameLecs ? prev : formattedCloud;
        });
        if (typeof window !== 'undefined') {
          try {
            const raw = localStorage.getItem('notehub_custom_lectures');
            const existing: Array<LectureItem & { year?: string; branch?: string }> = raw ? JSON.parse(raw) : [];
            const otherBranch = existing.filter(
              (item) => !(item.year === yearParam && isBranchMatch(item.branch || '', branchParam))
            );
            localStorage.setItem('notehub_custom_lectures', JSON.stringify([...cloudLecs, ...otherBranch]));
          } catch {}
        }
      } else if (!loadedSectionsRef.current.lectures && typeof window !== 'undefined') {
        try {
          const raw = localStorage.getItem('notehub_custom_lectures');
          const parsed: Array<LectureItem & { year?: string; branch?: string }> = raw ? JSON.parse(raw) : [];
          if (Array.isArray(parsed)) {
            const cachedLecs: LectureItem[] = parsed
              .filter((item) => item && item.year === yearParam && isBranchMatch(item.branch || '', branchParam))
              .map((l) => ({
                id: l.id,
                title: l.title,
                subject: l.subject,
                semester: l.semester,
                faculty: l.faculty,
                link: l.link,
                date: l.date,
              }));
            setLecturesList(cachedLecs);
          }
        } catch {}
      }
    } catch {
      if (!loadedSectionsRef.current.lectures && typeof window !== 'undefined') {
        try {
          const raw = localStorage.getItem('notehub_custom_lectures');
          const parsed: Array<LectureItem & { year?: string; branch?: string }> = raw ? JSON.parse(raw) : [];
          if (Array.isArray(parsed)) {
            const cachedLecs: LectureItem[] = parsed
              .filter((item) => item && item.year === yearParam && isBranchMatch(item.branch || '', branchParam))
              .map((l) => ({
                id: l.id,
                title: l.title,
                subject: l.subject,
                semester: l.semester,
                faculty: l.faculty,
                link: l.link,
                date: l.date,
              }));
            setLecturesList(cachedLecs);
          }
        } catch {}
      }
    } finally {
      inFlightSectionsRef.current.delete('lectures');
      if (!silent) setIsLoadingLectures(false);
    }
  }, [authChecked, verifiedSession, yearParam, branchParam]);

  // Unified active-tab sync helper so tab switches, focus, and live polling keep all same-combination coordinators in sync
  const syncActiveSection = useCallback(
    (force = true, silent = true) => {
      if (!authChecked || !verifiedSession) return;
      if (activeNav === 'Dashboard') {
        syncDashboardCounts(force, silent && loadedSectionsRef.current.counts);
      } else if (activeNav === 'Upload') {
        syncCoordinatorSubjects(force);
        syncUploadStatus();
      } else if (activeNav === 'Notes') {
        syncDocumentsByType('Notes', force, silent && loadedSectionsRef.current.notes);
      } else if (activeNav === 'PYQs') {
        syncDocumentsByType('PYQ', force, silent && loadedSectionsRef.current.pyqs);
      } else if (activeNav === 'Lab Manual') {
        syncDocumentsByType('Lab Manual', force, silent && loadedSectionsRef.current.labManuals);
      } else if (activeNav === 'Lectures') {
        syncCoordinatorLectures(force, silent && loadedSectionsRef.current.lectures);
        syncCoordinatorSubjects(force);
      } else if (activeNav === 'Add Subject') {
        syncCoordinatorSubjects(force);
      } else if (activeNav === 'Issues') {
        fetchMyIssues(force, silent && loadedSectionsRef.current.issues);
      } else if (activeNav === 'Talking Admin') {
        fetchAdminMessages(force, silent && loadedSectionsRef.current.adminMessages);
      }
    },
    [
      authChecked,
      verifiedSession,
      activeNav,
      syncDashboardCounts,
      syncCoordinatorSubjects,
      syncUploadStatus,
      syncDocumentsByType,
      syncCoordinatorLectures,
      fetchMyIssues,
      fetchAdminMessages,
    ]
  );

  // Per-tab loader: loads immediately on first visit and avoids redundant API hits when returning within cooldown
  const lastSectionSyncAtRef = useRef<Record<string, number>>({});
  const lastMessagesSyncAtRef = useRef<number>(0);

  useEffect(() => {
    if (!authChecked || !verifiedSession) return;
    const now = Date.now();
    if (
      !loadedSectionsRef.current.adminMessages &&
      activeNav !== 'Talking Admin' &&
      now - lastMessagesSyncAtRef.current >= 60_000
    ) {
      lastMessagesSyncAtRef.current = now;
      fetchAdminMessages(false, true);
    }
    const lastSync = lastSectionSyncAtRef.current[activeNav] || 0;
    const cooldownMs = activeNav === 'Talking Admin' ? 5_000 : 45_000;
    const hasLoaded =
      (activeNav === 'Dashboard' && loadedSectionsRef.current.counts) ||
      (activeNav === 'Upload' && loadedSectionsRef.current.subjects && loadedSectionsRef.current.status) ||
      (activeNav === 'Notes' && loadedSectionsRef.current.notes) ||
      (activeNav === 'PYQs' && loadedSectionsRef.current.pyqs) ||
      (activeNav === 'Lab Manual' && loadedSectionsRef.current.labManuals) ||
      (activeNav === 'Lectures' && loadedSectionsRef.current.lectures && loadedSectionsRef.current.subjects) ||
      (activeNav === 'Add Subject' && loadedSectionsRef.current.subjects) ||
      (activeNav === 'Issues' && loadedSectionsRef.current.issues) ||
      (activeNav === 'Talking Admin' && loadedSectionsRef.current.adminMessages);

    if (!hasLoaded || now - lastSync >= cooldownMs) {
      lastSectionSyncAtRef.current[activeNav] = now;
      if (activeNav === 'Talking Admin') {
        lastMessagesSyncAtRef.current = now;
      }
      syncActiveSection(true, true);
    }
  }, [authChecked, verifiedSession, activeNav, fetchAdminMessages, syncActiveSection]);

  // Live cross-coordinator & Admin synchronization: focus/visibility (20s cooldown), adaptive background poll, and same-browser BroadcastChannel
  const lastLiveSyncRef = useRef<number>(0);
  useEffect(() => {
    if (!authChecked || !verifiedSession) return;

    const triggerLiveSync = (respectCooldown = true, forceMessages = false) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      const focusCooldownMs = activeNav === 'Talking Admin' ? 12_000 : 20_000;
      if (respectCooldown && now - lastLiveSyncRef.current < focusCooldownMs) return;
      lastLiveSyncRef.current = now;
      lastSectionSyncAtRef.current[activeNav] = now;
      syncActiveSection(true, true);
      if (activeNav !== 'Talking Admin' && (forceMessages || now - lastMessagesSyncAtRef.current >= 90_000)) {
        lastMessagesSyncAtRef.current = now;
        fetchAdminMessages(true, true);
      }
    };

    const onFocusOrVisible = () => triggerLiveSync(true, false);
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    // Light background interval (45s on live chat/issues tabs, 90s on document tabs) to keep Vercel invocations minimal
    const pollIntervalMs = activeNav === 'Talking Admin' || activeNav === 'Issues' ? 45_000 : 90_000;
    const pollTimer = window.setInterval(() => {
      triggerLiveSync(true, false);
    }, pollIntervalMs);

    const unsubscribeBroadcast = subscribeCombinationSync(
      yearParam,
      branchParam,
      (scope: CombinationSyncScope) => {
        if (scope === 'subjects' || scope === 'all') {
          if (activeNav !== 'Upload' && activeNav !== 'Lectures' && activeNav !== 'Add Subject') {
            loadedSectionsRef.current.subjects = false;
          }
          syncCoordinatorSubjects(true);
        }
        if (scope === 'documents' || scope === 'all') {
          if (activeNav !== 'Dashboard') loadedSectionsRef.current.counts = false;
          if (activeNav !== 'Notes') loadedSectionsRef.current.notes = false;
          if (activeNav !== 'PYQs') loadedSectionsRef.current.pyqs = false;
          if (activeNav !== 'Lab Manual') loadedSectionsRef.current.labManuals = false;
          syncDashboardCounts(true, true);
          setLoadedFlags((prev) => ({
            ...prev,
            notes: activeNav === 'Notes' ? prev.notes : false,
            pyqs: activeNav === 'PYQs' ? prev.pyqs : false,
            labManuals: activeNav === 'Lab Manual' ? prev.labManuals : false,
          }));
          if (activeNav === 'Notes') syncDocumentsByType('Notes', true, true);
          if (activeNav === 'PYQs') syncDocumentsByType('PYQ', true, true);
          if (activeNav === 'Lab Manual') syncDocumentsByType('Lab Manual', true, true);
        }
        if (scope === 'lectures' || scope === 'all') {
          if (activeNav === 'Lectures') {
            syncCoordinatorLectures(true, true);
          } else {
            loadedSectionsRef.current.lectures = false;
          }
        }
        if (scope === 'issues' || scope === 'all') {
          if (activeNav === 'Issues') {
            fetchMyIssues(true, true);
          } else {
            loadedSectionsRef.current.issues = false;
          }
        }
        if (scope === 'messages' || scope === 'all') {
          if (activeNav === 'Talking Admin') {
            fetchAdminMessages(true, true);
          } else {
            loadedSectionsRef.current.adminMessages = false;
          }
        }
      }
    );

    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.clearInterval(pollTimer);
      unsubscribeBroadcast();
    };
  }, [
    authChecked,
    verifiedSession,
    yearParam,
    branchParam,
    activeNav,
    syncActiveSection,
    syncCoordinatorSubjects,
    syncDashboardCounts,
    syncDocumentsByType,
    syncCoordinatorLectures,
    fetchMyIssues,
    fetchAdminMessages,
  ]);

  const unseenAdminMessagesCount = useMemo(
    () =>
      adminMessages.filter(
        (m) => m.sender_role === 'admin' && !hasCoordinatorSeenMsg(m, verifiedSession?.id)
      ).length,
    [adminMessages, verifiedSession?.id, hasCoordinatorSeenMsg]
  );

  const adminMessagesRef = useRef(adminMessages);
  adminMessagesRef.current = adminMessages;

  // Automatically mark unseen Admin messages as Seen in DB when Coordinator views "Talk to Admin"
  useEffect(() => {
    if (!authChecked || !verifiedSession || activeNav !== 'Talking Admin') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    const unseenIds = adminMessages
      .filter(
        (m) =>
          m.sender_role === 'admin' &&
          !hasCoordinatorSeenMsg(m, verifiedSession.id) &&
          !autoMarkingSeenRef.current.has(m.id)
      )
      .map((m) => m.id);
    if (unseenIds.length > 0) {
      autoMarkAdminMessagesSeen(unseenIds);
    }
  }, [authChecked, verifiedSession, activeNav, adminMessages, autoMarkAdminMessagesSeen, hasCoordinatorSeenMsg]);

  // Refresh & auto-mark Admin messages when returning to visible "Talk to Admin" tab
  useEffect(() => {
    if (!authChecked || !verifiedSession || activeNav !== 'Talking Admin') return;

    const handleTabReturn = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const unseenIds = adminMessagesRef.current
        .filter(
          (m) =>
            m.sender_role === 'admin' &&
            !hasCoordinatorSeenMsg(m, verifiedSession.id) &&
            !autoMarkingSeenRef.current.has(m.id)
        )
        .map((m) => m.id);
      if (unseenIds.length > 0) {
        autoMarkAdminMessagesSeen(unseenIds);
      }
      const now = Date.now();
      if (now - lastMessagesRefreshRef.current >= 12_000 && now - lastLiveSyncRef.current >= 2000) {
        lastMessagesRefreshRef.current = now;
        fetchAdminMessages(true, true);
      }
    };

    document.addEventListener('visibilitychange', handleTabReturn);
    window.addEventListener('focus', handleTabReturn);
    return () => {
      document.removeEventListener('visibilitychange', handleTabReturn);
      window.removeEventListener('focus', handleTabReturn);
    };
  }, [authChecked, verifiedSession, activeNav, autoMarkAdminMessagesSeen, fetchAdminMessages, hasCoordinatorSeenMsg]);

  // Statistics (uses lightweight server counts until full tab list is loaded, then stays exact)
  const notesCount = loadedFlags.notes
    ? files.filter((f) => f.type === 'Notes').length
    : dashboardCounts.notes;
  const pyqsCount = loadedFlags.pyqs
    ? files.filter((f) => f.type === 'PYQ').length
    : dashboardCounts.pyqs;
  const labManualsCount = loadedFlags.labManuals
    ? files.filter((f) => f.type === 'Lab Manual').length
    : dashboardCounts.labManuals;
  const totalFilesCount = notesCount + pyqsCount + labManualsCount;
  const storageUsedMB = (totalFilesCount * 6.8).toFixed(0);

  // Filtered files in Manage Material card
  const filteredFiles = useMemo(() => {
    const targetType =
      activeNav === 'PYQs' ? 'PYQ' : activeNav === 'Lab Manual' ? 'Lab Manual' : 'Notes';
    return files.filter((f) => {
      if (f.type !== targetType) return false;
      if (searchQuery.trim() !== '') {
        const q = searchQuery.toLowerCase();
        return f.name.toLowerCase().includes(q) || f.subject.toLowerCase().includes(q) || f.semester.toLowerCase().includes(q);
      }
      return true;
    });
  }, [files, activeNav, searchQuery]);

  // Filtered lectures in Manage Lectures card
  const filteredLectures = useMemo(() => {
    return lecturesList.filter((lec) => {
      if (lectureSearchQuery.trim() !== '') {
        const q = lectureSearchQuery.toLowerCase();
        return (
          lec.title.toLowerCase().includes(q) ||
          lec.subject.toLowerCase().includes(q) ||
          lec.semester.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [lecturesList, lectureSearchQuery]);

  // Handle system file browse picker (validates .pdf and 500 MB Google Drive limit)
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const validation = await validateUploadFileClient(file);
    if (!validation.valid) {
      showToast(
        `⚠️ ${validation.error || 'Only valid PDF, Image, HTML, Word (.docx/.doc), PPTX/PPT, Excel, or TXT files (up to 500 MB) are allowed.'}`
      );
      e.target.value = '';
      setSelectedFileObj(null);
      setUploadFileName('');
      return;
    }
    setSelectedFileObj(file);
    const nextAutoTitle = isPdfFile(file.name, file.type)
      ? file.name.replace(/\.pdf$/i, '')
      : file.name;
    const currentTrimmed = uploadFileName.trim();
    if (!currentTrimmed || currentTrimmed === lastAutoUploadNameRef.current) {
      setUploadFileName(nextAutoTitle);
      lastAutoUploadNameRef.current = nextAutoTitle;
    }
    showToast(`Selected file: "${file.name}"`);
  };

  // Handle Upload
  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUploading || isUploadingRef.current) return;
    if (!uploadSemester) {
      showToast('⚠️ Please select Semester.');
      return;
    }
    if (!uploadSubject || !availableSubjects.includes(uploadSubject)) {
      showToast(uploadType === 'Lab Manual' ? '⚠️ Please select Lab.' : '⚠️ Please select Subject.');
      return;
    }
    const cleanTitle = uploadFileName.trim();
    if (!cleanTitle) {
      showToast(uploadType === 'Lectures' ? '⚠️ Please enter the Lecture Title.' : '⚠️ Please enter the Display Title for the document.');
      return;
    }
    if (uploadType !== 'Lectures' && !selectedFileObj) {
      showToast('⚠️ Please attach a valid PDF, Image, HTML, Word (.docx/.doc), PPTX, Excel, or TXT file before uploading.');
      return;
    }

    const finalSem = uploadSemester as SemesterOption;
    const finalSubject = uploadSubject;

    // SPECIAL CASE: LECTURES
    if (uploadType === 'Lectures') {
      const cleanLink = lectureLink.trim();
      const safeUrl = normalizeSafeExternalUrl(cleanLink);
      if (!cleanLink || !safeUrl) {
        showToast('⚠️ Please paste a valid http:// or https:// video link.');
        return;
      }

      isUploadingRef.current = true;
      setIsUploading(true);
      try {
        const finalFaculty = uploadOwner.trim() || 'Department Faculty';
        const newLec: LectureItem = {
          id: `lec-${Date.now()}`,
          title: cleanTitle,
          subject: finalSubject,
          semester: finalSem,
          faculty: finalFaculty,
          link: safeUrl,
          date: new Date().toISOString().split('T')[0]
        };

        const ok = await insertLectureToSupabase(newLec, yearParam, branchParam);
        if (!ok) {
          showToast('⚠️ Could not publish lecture to database. Please check link and try again.');
          return;
        }

        setLecturesList((prev) => {
          const updated = [newLec, ...prev];
          syncBranchLecturesToLocalStorage(updated);
          return updated;
        });

        setUploadFileName('');
        setUploadSubject('');
        setLectureLink('');
        setUploadOwner('Department Faculty');
        broadcastCombinationSync(yearParam, branchParam, 'lectures');
        showToast(`🎬 Lecture "${cleanTitle}" published successfully!`);
        setActiveNav('Lectures');
      } catch (err) {
        console.error('Lecture upload error:', err);
        showToast('⚠️ Error publishing lecture. Please try again.');
      } finally {
        isUploadingRef.current = false;
        setIsUploading(false);
      }
      return;
    }

    // REGULAR CASE: NOTES, PYQS, OR LAB MANUAL
    const cleanOwner = uploadOwner.trim();
    if (!cleanOwner) {
      showToast('⚠️ Please enter Faculty / Student Name.');
      return;
    }

    const finalType: 'Notes' | 'PYQ' | 'Lab Manual' =
      uploadType === 'PYQ' ? 'PYQ' : uploadType === 'Lab Manual' ? 'Lab Manual' : 'Notes';
    const fileMeta = selectedFileObj
      ? validateFileMetadataOnly(selectedFileObj.name, selectedFileObj.type, selectedFileObj.size)
      : null;
    const rawExt = selectedFileObj ? getFileExtension(selectedFileObj.name) : '';
    const resolvedExt = (fileMeta?.extension || rawExt || '').toLowerCase();
    const isNonPdfUpload = Boolean(resolvedExt && resolvedExt !== 'pdf');
    const sourceHintName =
      selectedFileObj && resolvedExt && (!rawExt || rawExt !== resolvedExt)
        ? `${selectedFileObj.name}.${resolvedExt}`
        : selectedFileObj?.name;
    const finalDisplayName =
      isNonPdfUpload && sourceHintName
        ? resolveDocumentFilename(cleanTitle, sourceHintName)
        : cleanTitle;
    const finalOwner = cleanOwner;

    const isPdfUpload = Boolean(
      selectedFileObj && (isPdfFile(selectedFileObj.name, selectedFileObj.type) || resolvedExt === 'pdf')
    );
    let uploadStartedAt = Date.now();
    isUploadingRef.current = true;
    setIsUploading(true);
    setUploadProgress(
      selectedFileObj
        ? {
            percent: 1,
            loadedBytes: 0,
            totalBytes: selectedFileObj.size,
            stageLabel: isPdfUpload
              ? 'Applying NoteBase watermark to PDF...'
              : 'Starting upload...',
            startedAt: uploadStartedAt,
          }
        : null
    );

    let uploadedFileUrl: string | undefined = undefined;
    let uploadedFilePath: string | undefined = undefined;
    let uploadedRollbackToken: string | undefined = undefined;
    let uploadedDocProofToken: string | undefined = undefined;

    try {
      let fileToUpload = selectedFileObj;
      if (fileToUpload && isPdfUpload) {
        const originalPdfSize = fileToUpload.size;
        fileToUpload = await addNoteBaseLogoWatermark(fileToUpload, {
          onProgress: (donePages, totalPages) =>
            setUploadProgress({
              percent: Math.max(1, Math.min(3, Math.round((donePages / Math.max(1, totalPages)) * 3))),
              loadedBytes: 0,
              totalBytes: originalPdfSize,
              stageLabel: `Watermarking PDF (${donePages}/${totalPages} pages)...`,
              startedAt: uploadStartedAt,
            }),
        });
      }

      // Reset timer right after watermarking so speed measurement tracks actual network transfer
      uploadStartedAt = Date.now();

      // 1. Upload watermarked PDF (or untouched Image/HTML) directly from browser to Google Drive (0 bytes through Vercel)
      if (fileToUpload) {
        showToast('☁️ Uploading file directly to Google Drive...');
        const uploadResult = await uploadUnifiedPdf(fileToUpload, undefined, {
          title: finalDisplayName,
          year: yearParam,
          branch: branchParam,
          semester: finalSem,
          onProgressDetail: (detail) =>
            setUploadProgress({
              percent: detail.percent >= 100 ? 99 : detail.percent,
              loadedBytes: detail.loadedBytes,
              totalBytes: detail.totalBytes,
              stageLabel:
                detail.percent >= 100
                  ? 'Saving document record to database...'
                  : detail.stageLabel,
              startedAt: uploadStartedAt,
            }),
        });
        if (uploadResult && uploadResult.publicUrl) {
          uploadedFileUrl = uploadResult.publicUrl;
          uploadedFilePath = uploadResult.filePath;
          uploadedRollbackToken = uploadResult.rollbackToken;
          uploadedDocProofToken = uploadResult.docProofToken;
          showToast('✅ Saved to Google Drive! Public link saved to database.');
        } else {
          isUploadingRef.current = false;
          setIsUploading(false);
          setUploadProgress(null);
          const errDetail = lastGoogleDriveError || 'Google Drive Web App URL is not configured or failed to upload.';
          showToast(`⚠️ Google Drive upload failed: ${errDetail}`);
          alert(`Google Drive Upload Error:\n${errDetail}\n\nPlease check your Google Apps Script deployment in Admin -> Statistics.`);
          return;
        }
      }

      const calculatedSize = fileToUpload ? formatFileSize(fileToUpload.size) : '';
      const realPageCount =
        fileToUpload && isPdfUpload
          ? await extractPdfPageCount(fileToUpload)
          : 0;

      const newId = `doc-${Date.now()}`;

      const newFile: CoordinatorFile = {
        id: newId,
        name: finalDisplayName,
        subject: finalSubject,
        semester: finalSem,
        size: calculatedSize,
        type: finalType,
        date: new Date().toISOString().split('T')[0],
        owner: finalOwner,
        file_url: uploadedFileUrl,
        file_path: uploadedFilePath
      };

      const noteDoc: NoteDocument = {
        id: newFile.id,
        title: newFile.name,
        subject: finalSubject,
        code: (finalSubject.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'SUB') + '101',
        year: yearParam,
        branch: branchParam,
        semester: finalSem,
        type: finalType,
        pages: realPageCount,
        size: calculatedSize,
        owner: finalOwner,
        file_url: uploadedFileUrl,
        file_path: uploadedFilePath,
        preview: [
          `Document prepared by: ${finalOwner}`,
          `Verified academic ${finalType} for ${finalSubject} (${finalSem}) in ${branchParam}.`,
          uploadedFileUrl ? 'Official verified PDF hosted on NoteBase Cloud Repository.' : 'Official department curriculum resource ready for viewing and download.'
        ]
      };

      // 2. Insert record into Supabase database strictly via authenticated server API
      try {
        const docRes = await fetch('/api/documents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...noteDoc,
            ...((uploadedDocProofToken || uploadedRollbackToken)
              ? { driveProofToken: uploadedDocProofToken || uploadedRollbackToken }
              : {}),
          }),
        });
        const docData = await docRes.json();
        if (!docRes.ok || !docData.success) {
          throw new Error(docData?.error || 'Failed to save document metadata on server.');
        }
      } catch (dbErr) {
        await rollbackOrphanDriveUpload(uploadedFileUrl, uploadedFilePath, uploadedRollbackToken);
        throw dbErr;
      }

      if (fileToUpload) {
        setUploadProgress({
          percent: 100,
          loadedBytes: fileToUpload.size,
          totalBytes: fileToUpload.size,
          stageLabel: 'Upload complete!',
          startedAt: uploadStartedAt,
        });
        await new Promise((resolve) => setTimeout(resolve, 450));
      }

      saveCustomUploadedDocument(noteDoc);

      // Keep watermarked File blob in memory only — cache to offline storage only when the Coordinator opens the file
      if (fileToUpload) {
        const mime =
          fileMeta?.canonicalMime ||
          fileToUpload.type ||
          (isPdfFile(fileToUpload.name, fileToUpload.type) ? 'application/pdf' : 'application/octet-stream');
        if (uploadedWatermarkedBlobsRef.current.size >= 20) {
          const oldestKey = uploadedWatermarkedBlobsRef.current.keys().next().value;
          if (oldestKey) uploadedWatermarkedBlobsRef.current.delete(oldestKey);
        }
        uploadedWatermarkedBlobsRef.current.set(newId, {
          blob: fileToUpload,
          mime,
          title: finalDisplayName,
        });
      }

      const countKey =
        finalType === 'PYQ' ? 'pyqs' : finalType === 'Lab Manual' ? 'labManuals' : 'notes';
      setFiles((prev) => [newFile, ...prev]);
      setDashboardCounts((prev) => ({
        ...prev,
        [countKey]: prev[countKey] + 1,
      }));
      setUploadFileName('');
      lastAutoUploadNameRef.current = '';
      setUploadSubject('');
      setUploadOwner('Department Faculty');
      setSelectedFileObj(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      isUploadingRef.current = false;
      setIsUploading(false);
      setUploadProgress(null);
      broadcastCombinationSync(yearParam, branchParam, 'documents');

      if (uploadedFileUrl) {
        showToast(`✅ "${newFile.name}" stored in Supabase & uploaded to ${finalSem}!`);
      } else {
        showToast(`✅ "${newFile.name}" by ${finalOwner} uploaded to ${finalSem}!`);
      }
      
      setActiveNav(
        finalType === 'PYQ' ? 'PYQs' : finalType === 'Lab Manual' ? 'Lab Manual' : 'Notes'
      );
    } catch (err: unknown) {
      console.error('Upload error:', err);
      isUploadingRef.current = false;
      setIsUploading(false);
      setUploadProgress(null);
      showToast(`⚠️ ${err instanceof Error && err.message ? err.message : 'Error uploading document.'}`);
    }
  };

  // Handle Delete (Deletes from Database AND Google Drive)
  const handleDelete = (id: string, name: string) => {
    setDeleteConfirm({
      title: 'Delete File',
      message: `Are you sure you want to delete "${name}"? This will remove it from the database and Google Drive.`,
      onConfirm: async () => {
        const fileToDelete = files.find((f) => f.id === id);

        const result = await deleteDocumentEverywhere({
          id,
          type: fileToDelete?.type,
          fileUrl: fileToDelete?.file_url,
          filePath: fileToDelete?.file_path,
          supabaseFallback: () =>
            isSupabaseConfigured() && fileToDelete
              ? deleteDocumentFromSupabase(id, fileToDelete.file_path, fileToDelete.type)
              : Promise.resolve(false),
        });

        if (!result.success) {
          showToast(`⚠️ ${result.error || `Failed to delete "${name}" from database.`}`);
          return;
        }

        setFiles((prev) => prev.filter((f) => f.id !== id));
        if (fileToDelete) {
          const countKey =
            fileToDelete.type === 'PYQ'
              ? 'pyqs'
              : fileToDelete.type === 'Lab Manual'
              ? 'labManuals'
              : 'notes';
          setDashboardCounts((prev) => ({
            ...prev,
            [countKey]: Math.max(0, prev[countKey] - 1),
          }));
        }
        deleteCustomUploadedDocument(id);
        uploadedWatermarkedBlobsRef.current.delete(id);
        unmarkDocCachedOffline(id);
        void removeOfflineFileBlob(id).catch(() => {});
        try {
          const bridge = isAndroidStudentApp() && isAndroidBridgeReady() ? (window as NoteBaseWindow).NoteBaseAndroid || null : null;
          bridge?.removeCachedPdf?.(id);
        } catch {}
        setCachedPdfIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        broadcastCombinationSync(yearParam, branchParam, 'documents');

        if (result.driveDeleted) {
          showToast(`🗑️ "${name}" deleted from Database & Google Drive!`);
        } else if (result.driveNeedsScriptUpdate) {
          showToast(`⚠️ "${name}" removed from DB. Re-deploy Google Apps Script (Manage deployments -> New version) for Drive delete.`);
        } else if (result.driveAttempted && result.driveError) {
          showToast(`⚠️ "${name}" removed from DB, Drive error: ${result.driveError}`);
        } else {
          showToast(`🗑️ "${name}" removed from repository.`);
        }
      }
    });
  };

  // Handle Edit Save (Persists to Supabase first, then updates local state & storage)
  const handleSaveEdit = async () => {
    if (isSavingEdit || !editingFile || !newEditName.trim()) return;
    const formatted = newEditName.trim();
    const targetId = editingFile.id;
    const targetType = editingFile.type;
    const originalCategory = detectPreviewFileCategory(
      editingFile.name,
      editingFile.file_url,
      editingFile.file_path
    );
    const isOriginalPdf = originalCategory === 'pdf';
    const pdfSafeTitle = formatted.replace(/\.pdf$/i, '').trim() || formatted;
    const editedExt = getFileExtension(pdfSafeTitle);
    const finalEditedName = isOriginalPdf
      ? editedExt
        ? resolveDocumentFilename(pdfSafeTitle, 'document.pdf')
        : pdfSafeTitle
      : resolveDocumentFilename(
          formatted,
          editingFile.name || editingFile.file_url || editingFile.file_path
        );

    setIsSavingEdit(true);
    try {
      const res = await fetch('/api/documents', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: targetId, title: finalEditedName, type: targetType }),
      });
      if (res.status === 401) {
        await performCoordinatorLogout(true);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        showToast(`⚠️ ${data?.error || 'Failed to rename document on server.'}`);
        return;
      }

      setFiles((prev) =>
        prev.map((f) => (f.id === targetId ? { ...f, name: finalEditedName } : f))
      );

      if (typeof window !== 'undefined') {
        try {
          const raw = localStorage.getItem('notehub_custom_documents');
          if (raw) {
            const docs: NoteDocument[] = JSON.parse(raw);
            const updated = docs.map((d) => (d.id === targetId ? { ...d, title: finalEditedName } : d));
            localStorage.setItem('notehub_custom_documents', JSON.stringify(updated));
          }
        } catch {}
      }

      showToast(`✏️ Renamed to "${finalEditedName}"`);
      broadcastCombinationSync(yearParam, branchParam, 'documents');
      setEditingFile(null);
      setNewEditName('');
    } catch {
      showToast('⚠️ Network error while renaming document on server.');
    } finally {
      setIsSavingEdit(false);
    }
  };

  // Handle Profile Name & Password Change (Processed securely on server via PATCH /api/coordinator/auth)
  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUpdatingPassword) return;
    setPasswordError('');

    const cleanName = profileNameInput.trim();
    const cleanCurrent = currentPassword.trim();
    const cleanNew = newPassword.trim();
    const cleanConfirm = confirmPassword.trim();

    if (cleanName.length < 2 || cleanName.length > 80) {
      setPasswordError('Coordinator Name must be between 2 and 80 characters.');
      return;
    }

    if (!cleanCurrent) {
      setPasswordError('Please enter your current password.');
      return;
    }

    const isNameChanging = cleanName !== coordinatorDisplayName.trim();
    const isPasswordChanging = cleanNew.length > 0 || cleanConfirm.length > 0;

    if (!isNameChanging && !isPasswordChanging) {
      setPasswordError('Please update your Name or enter a New Password.');
      return;
    }

    if (isPasswordChanging) {
      if (cleanNew.length < 8) {
        setPasswordError('New password must be at least 8 characters long.');
        return;
      }
      if (cleanNew !== cleanConfirm) {
        setPasswordError('New password and confirm password do not match.');
        return;
      }
    }

    setIsUpdatingPassword(true);
    try {
      const res = await fetch('/api/coordinator/auth', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: cleanCurrent,
          newName: cleanName,
          ...(cleanNew ? { newPassword: cleanNew } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setPasswordError(data.error || 'Failed to update Coordinator profile.');
        return;
      }

      const updatedName = data.coordinator?.name || cleanName;
      setVerifiedSession((prev) => (prev ? { ...prev, name: updatedName } : prev));
      try {
        const storedRaw = sessionStorage.getItem('notehub_active_coordinator');
        if (storedRaw) {
          const parsed = JSON.parse(storedRaw);
          if (parsed && typeof parsed === 'object') {
            sessionStorage.setItem(
              'notehub_active_coordinator',
              JSON.stringify({ ...parsed, name: updatedName })
            );
          }
        }
      } catch {}

      setShowChangePasswordModal(false);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      showToast(`🔐 ${data.message || 'Coordinator profile updated in Supabase database!'}`);
    } catch {
      setPasswordError('Network error while updating profile.');
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  // Handle PDF Download / Direct Open (Uses local cache when available, else Google Drive)
  const handleDownloadFile = async (file: CoordinatorFile) => {
    const safeTitle = (file.name || 'document').replace(/[/\\?%*:|"<>]/g, '_');

    if (isAndroidStudentApp() && !isAndroidBridgeReady()) {
      await waitForAndroidBridgeReady(1200);
    }

    // 1. If already cached in local IndexedDB (uploaded/opened earlier), save directly with 0 network
    let localCached: Awaited<ReturnType<typeof getOfflineFileBlob>> = null;
    try {
      localCached = await getOfflineFileBlob(file.id);
    } catch {}
    const filename = resolveDocumentFilename(safeTitle, file.file_url || file.file_path, localCached?.mimeType);

    try {
      if (localCached) {
        const bridge =
          typeof window !== 'undefined' && isAndroidStudentApp() && isAndroidBridgeReady()
            ? (window as NoteBaseWindow).NoteBaseAndroid || null
            : null;
        if (isAndroidStudentApp()) {
          if (bridge?.saveBase64ToDownloads && localCached.blob.size <= 15 * 1024 * 1024) {
            const buf = await localCached.blob.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunkSize = 0x8000;
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
            }
            const saved = bridge.saveBase64ToDownloads(
              btoa(binary),
              filename,
              localCached.mimeType || 'application/octet-stream'
            );
            if (saved) {
              showToast(`📥 Saved "${filename}" from cache!`);
              return;
            }
            if (bridge.needsStoragePermission?.()) {
              return;
            }
          }
          if (isDeviceOffline()) {
            showToast(
              localCached.blob.size > 15 * 1024 * 1024
                ? '⚠️ Offline direct export is limited to 15 MB. Connect to internet to download.'
                : '⚠️ Could not export offline file. Please allow Storage permission or reconnect.'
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
          showToast(`📥 Saved "${filename}" from cache!`);
          return;
        }
      }
    } catch {}

    const safeSource =
      normalizeSafeExternalUrl(file.file_url) || normalizeSafeExternalUrl(file.file_path);
    if (safeSource) {
      let downloadUrl = safeSource;
      if (safeSource.includes('docs.google.com/spreadsheets/d/')) {
        const sheetId = safeSource.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/)?.[1];
        if (sheetId) downloadUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`;
      } else if (safeSource.includes('docs.google.com/presentation/d/')) {
        const slideId = safeSource.match(/\/presentation\/d\/([a-zA-Z0-9_-]+)/)?.[1];
        if (slideId) downloadUrl = `https://docs.google.com/presentation/d/${slideId}/export?format=pptx`;
      } else if (safeSource.includes('docs.google.com/document/d/')) {
        const docMatch = safeSource.match(/\/document\/d\/([a-zA-Z0-9_-]+)/)?.[1];
        if (docMatch) downloadUrl = `https://docs.google.com/document/d/${docMatch}/export?format=pdf`;
      } else {
        const fileIdMatch =
          safeSource.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
          (safeSource.includes('drive.google.com') ? safeSource.match(/[?&]id=([a-zA-Z0-9_-]+)/) : null);

        if (fileIdMatch && fileIdMatch[1]) {
          downloadUrl = `https://drive.google.com/uc?export=download&confirm=t&id=${fileIdMatch[1]}&filename=${encodeURIComponent(filename)}&title=${encodeURIComponent(filename)}`;
        }
      }
      const verifiedDownloadUrl = normalizeSafeExternalUrl(downloadUrl);
      if (!verifiedDownloadUrl) {
        showToast(`⚠️ Blocked unsafe file URL for "${file.name}".`);
        return;
      }

      const bridge =
        typeof window !== 'undefined' && isAndroidBridgeReady() ? (window as NoteBaseWindow).NoteBaseAndroid || null : null;
      if (bridge?.downloadPdf) {
        try {
          bridge.downloadPdf(file.id, verifiedDownloadUrl, filename);
          showToast(`📥 Downloading "${filename}"...`);
          return;
        } catch {}
      }

      const link = document.createElement('a');
      link.href = verifiedDownloadUrl;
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

      showToast(`📥 Downloading "${filename}"...`);
      return;
    }
    showToast(`⚠️ No valid PDF file attached for "${file.name}".`);
  };

  // Handle Delete Lecture
  const handleDeleteLecture = (id: string, title: string) => {
    setDeleteConfirm({
      title: 'Delete Video Lecture',
      message: `Are you sure you want to delete lecture "${title}"?`,
      onConfirm: async () => {
        const ok = await deleteLectureFromSupabase(id);
        if (!ok) {
          showToast(`⚠️ Could not delete lecture "${title}" from database.`);
          return;
        }
        setLecturesList((prev) => {
          const updated = prev.filter((l) => l.id !== id);
          syncBranchLecturesToLocalStorage(updated);
          return updated;
        });
        broadcastCombinationSync(yearParam, branchParam, 'lectures');
        showToast(`🗑️ Lecture "${title}" deleted.`);
      }
    });
  };

  // Handle Save Lecture Edit
  const handleSaveLectureEdit = async () => {
    if (isSavingEdit || !editingLecture || !newLectureEditTitle.trim()) return;
    const cleanTitle = newLectureEditTitle.trim();
    const rawLink = newLectureEditLink.trim();
    const cleanLink = rawLink ? normalizeSafeExternalUrl(rawLink) || undefined : undefined;
    if (rawLink && !cleanLink) {
      showToast('⚠️ Invalid lecture URL. Only http:// or https:// links are allowed.');
      return;
    }

    setIsSavingEdit(true);
    try {
      const ok = await updateLectureInSupabase(editingLecture.id, cleanTitle, cleanLink ?? '');
      if (!ok) {
        showToast('⚠️ Failed to update lecture on server.');
        return;
      }

      setLecturesList((prev) => {
        const updated = prev.map((l) =>
          l.id === editingLecture.id ? { ...l, title: cleanTitle, link: cleanLink } : l
        );
        syncBranchLecturesToLocalStorage(updated);
        return updated;
      });

      showToast(`✏️ Renamed lecture to "${cleanTitle}"`);
      broadcastCombinationSync(yearParam, branchParam, 'lectures');
      setEditingLecture(null);
      setNewLectureEditTitle('');
      setNewLectureEditLink('');
    } finally {
      setIsSavingEdit(false);
    }
  };

  // Handle Add Subject / Lab Submit
  const handleAddSubjectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAddingSubject) return;
    const cleanTitle = newSubjectTitle.trim();
    if (!cleanTitle) {
      showToast(`⚠️ Please enter ${newSubjectCategory === 'Lab' ? 'lab' : 'subject'} title!`);
      return;
    }
    const alphaPrefix = cleanTitle.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || (newSubjectCategory === 'Lab' ? 'LAB' : 'SUB');
    const cleanCode = newSubjectCode.trim() || `${alphaPrefix}101`;

    const newSubj: SubjectMeta = {
      title: cleanTitle,
      code: cleanCode,
      category: newSubjectCategory,
      unitSnippets: [
        `${cleanTitle} Unit 1 fundamental concepts, definitions, and theory.`,
        `${cleanTitle} Unit 2 analytical models, problem solving, and derivations.`,
        `${cleanTitle} Unit 3 practical implementations, architectures, and applications.`
      ],
      pyqSnippets: [
        `Explain the fundamental architecture and principles of ${cleanTitle}.`,
        `Derive the key governing formulas and equations for ${cleanTitle}.`,
        `Comprehensive 10-mark examination problem for ${cleanTitle}.`
      ]
    };

    const existingSubjs = getSubjectsFor(yearParam, branchParam, activeSubjectSemester);
    if (existingSubjs.some((s) => s.title.toLowerCase() === cleanTitle.toLowerCase())) {
      showToast(`⚠️ "${cleanTitle}" already exists in ${activeSubjectSemester}!`);
      return;
    }

    setIsAddingSubject(true);
    try {
      const ok = await insertSubjectToSupabase(yearParam, branchParam, activeSubjectSemester, newSubj);
      if (!ok) {
        showToast(`⚠️ ${lastSubjectServiceError || `Could not add "${cleanTitle}" to server database.`}`);
        return;
      }

      addSubjectFor(yearParam, branchParam, activeSubjectSemester, newSubj);
      setNewSubjectTitle('');
      setNewSubjectCode('');
      setNewSubjectCategory('Subject');
      setSubjectsVersion((v) => v + 1);
      broadcastCombinationSync(yearParam, branchParam, 'subjects');
      showToast(
        `✅ ${newSubjectCategory === 'Lab' ? 'Lab' : 'Subject'} "${cleanTitle}" added to ${activeSubjectSemester}!`
      );
    } finally {
      setIsAddingSubject(false);
    }
  };

  // Handle Delete Subject
  const handleDeleteSubject = (subjTitle: string) => {
    setDeleteConfirm({
      title: 'Delete Subject',
      message: `Are you sure you want to delete subject "${subjTitle}" from ${activeSubjectSemester}?`,
      onConfirm: async () => {
        const ok = await deleteSubjectFromSupabase(yearParam, branchParam, activeSubjectSemester, subjTitle);
        if (!ok) {
          showToast(`⚠️ ${lastSubjectServiceError || `Could not delete "${subjTitle}" from server database.`}`);
          return;
        }
        deleteSubjectFor(yearParam, branchParam, activeSubjectSemester, subjTitle);
        if (uploadSemester === activeSubjectSemester && uploadSubject === subjTitle) {
          setUploadSubject('');
        }
        setSubjectsVersion((v) => v + 1);
        broadcastCombinationSync(yearParam, branchParam, 'subjects');
        showToast(`🗑️ Subject "${subjTitle}" deleted from ${activeSubjectSemester}!`);
      }
    });
  };

  // Handle Save Subject Edit
  const handleSaveSubjectEdit = async () => {
    if (isSavingEdit || !editingSubject || !editSubjectTitle.trim()) return;
    const oldTitle = editingSubject.title;
    const cleanTitle = editSubjectTitle.trim();
    const existingSubjs = getSubjectsFor(yearParam, branchParam, activeSubjectSemester);
    const duplicate = existingSubjs.find(
      (s) => s.title !== oldTitle && s.title.toLowerCase() === cleanTitle.toLowerCase()
    );
    if (duplicate) {
      showToast(`⚠️ "${duplicate.title}" already exists in ${activeSubjectSemester}!`);
      return;
    }

    const alphaPrefix =
      cleanTitle.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) ||
      (editSubjectCategory === 'Lab' ? 'LAB' : 'SUB');
    const cleanCode = editSubjectCode.trim() || `${alphaPrefix}101`;

    setIsSavingEdit(true);
    try {
      const ok = await updateSubjectInSupabase(
        yearParam,
        branchParam,
        activeSubjectSemester,
        oldTitle,
        cleanTitle,
        cleanCode,
        editSubjectCategory
      );
      if (!ok) {
        showToast(`⚠️ ${lastSubjectServiceError || 'Failed to update subject on server database.'}`);
        return;
      }

      updateSubjectFor(yearParam, branchParam, activeSubjectSemester, oldTitle, {
        title: cleanTitle,
        code: cleanCode,
        category: editSubjectCategory,
      });

      if (uploadSemester === activeSubjectSemester && uploadSubject === oldTitle) {
        setUploadSubject('');
      }

      // Update files & lectures in memory if subject was renamed
      if (oldTitle !== cleanTitle) {
        setFiles((prev) => prev.map((f) => (f.subject === oldTitle && f.semester === activeSubjectSemester ? { ...f, subject: cleanTitle } : f)));
        setLecturesList((prev) => prev.map((l) => (l.subject === oldTitle && l.semester === activeSubjectSemester ? { ...l, subject: cleanTitle } : l)));
      }

      setSubjectsVersion((v) => v + 1);
      broadcastCombinationSync(yearParam, branchParam, 'subjects');
      showToast(`✏️ ${editSubjectCategory === 'Lab' ? 'Lab' : 'Subject'} updated to "${cleanTitle}" in database!`);
      setEditingSubject(null);
      setEditSubjectTitle('');
      setEditSubjectCode('');
      setEditSubjectCategory('Subject');
    } finally {
      setIsSavingEdit(false);
    }
  };

  // Navigation handlers
  const navigateToSection = (
    section:
      | 'Dashboard'
      | 'Upload'
      | 'Notes'
      | 'PYQs'
      | 'Lab Manual'
      | 'Lectures'
      | 'Add Subject'
      | 'Issues'
      | 'Talking Admin'
  ) => {
    setActiveNav(section);
    setIsMobileSidebarOpen(false);
    mainContentRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Allow Android hardware back press to dismiss open modals or mobile drawer gracefully
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const nbWin = window as NoteBaseWindow;
    nbWin.__closeNoteBaseModalIfOpen = () => {
      if (previewFile) {
        try {
          if (isAndroidBridgeReady()) {
            nbWin.NoteBaseAndroid?.closeNativePdf?.();
          }
        } catch {}
        setPreviewFile(null);
        return true;
      }
      if (deleteConfirm && !isDeletingConfirm) {
        setDeleteConfirm(null);
        return true;
      }
      if (showChangePasswordModal) {
        setShowChangePasswordModal(false);
        return true;
      }
      if (editingSubject) {
        setEditingSubject(null);
        return true;
      }
      if (editingLecture) {
        setEditingLecture(null);
        return true;
      }
      if (editingFile) {
        setEditingFile(null);
        return true;
      }
      if (showStorageModal) {
        setShowStorageModal(false);
        return true;
      }
      if (showUserMenu) {
        setShowUserMenu(false);
        return true;
      }
      if (isMobileSidebarOpen) {
        setIsMobileSidebarOpen(false);
        return true;
      }
      return false;
    };
    return () => {
      delete nbWin.__closeNoteBaseModalIfOpen;
    };
  }, [
    previewFile,
    deleteConfirm,
    isDeletingConfirm,
    showChangePasswordModal,
    editingSubject,
    editingLecture,
    editingFile,
    showStorageModal,
    showUserMenu,
    isMobileSidebarOpen,
  ]);

  if (!authChecked || !verifiedSession) {
    return (
      <div className="h-[100dvh] w-full bg-[#f8fafc] flex flex-col items-center justify-center p-6 text-center space-y-4">
        {authCheckError ? (
          <div className="max-w-sm w-full bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4">
            <div className="w-11 h-11 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-extrabold text-slate-900">Session Verification Paused</h2>
              <p className="text-xs text-slate-500">{authCheckError}</p>
            </div>
            <div className="flex items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => void verifyServerSession()}
                className="px-4 py-2 rounded-xl bg-[#3b49df] hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => router.replace('/coordinator')}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Coordinator Login
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center space-x-2 text-slate-500 text-sm font-semibold">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
            <span>Verifying coordinator session...</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="h-[100dvh] max-h-[100dvh] w-full bg-[#f8fafc] flex flex-col md:flex-row text-slate-800 selection:bg-purple-200 overflow-hidden">

      {/* MOBILE COMPACT TOP BAR (Minimized Sidebar Header on Mobile) */}
      <div className="md:hidden bg-white border-b border-slate-100 px-4 pt-[max(env(safe-area-inset-top),0.75rem)] pb-3 flex items-center justify-between shrink-0 z-30 shadow-xs">
        <NoteBaseLogoToggle className="flex items-center space-x-2.5 group px-1 py-0.5">
          <Image src="/logo.png?v=4" alt="NoteBase Logo" width={32} height={32} className="w-8 h-8 object-contain transition-transform group-hover:scale-105" />
          <span className="text-lg font-extrabold tracking-tight text-[#111827]">
            Note<span className="text-[#111827]">Base</span>
          </span>
        </NoteBaseLogoToggle>
        <div className="flex items-center space-x-2">
          <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
            {activeNav}
          </span>
          <button
            type="button"
            onClick={() => setIsMobileSidebarOpen((v) => !v)}
            aria-label={isMobileSidebarOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="w-10 h-10 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center transition-colors cursor-pointer"
          >
            {isMobileSidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* MOBILE BACKDROP OVERLAY */}
      {isMobileSidebarOpen && (
        <div
          onClick={() => setIsMobileSidebarOpen(false)}
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px] z-40 md:hidden"
        />
      )}

      {/* 1. LEFT SIDEBAR (Collapsible Drawer on Mobile, Static Sidebar on Desktop) */}
      <aside className={`fixed inset-y-0 left-0 z-50 w-72 md:w-64 md:static bg-white border-r border-slate-100 px-6 pt-[max(env(safe-area-inset-top),1.5rem)] pb-[max(env(safe-area-inset-bottom),1.5rem)] flex flex-col justify-between shrink-0 shadow-xl md:shadow-sm overflow-y-auto transition-transform duration-200 ease-out ${
        isMobileSidebarOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
      }`}>
        
        <div className="space-y-8">
          {/* Top Logo + Mobile Close Button */}
          <div className="flex items-center justify-between">
            <NoteBaseLogoToggle className="flex items-center space-x-3 group px-1 py-0.5">
              <div className="w-10 h-10 flex items-center justify-center transition-transform group-hover:scale-105">
                <Image
                  src="/logo.png?v=4"
                  alt="NoteBase Logo"
                  width={40}
                  height={40}
                  className="w-10 h-10 object-contain"
                />
              </div>
              <span className="text-2xl font-extrabold tracking-tight text-[#111827]">
                Note<span className="text-[#111827]">Base</span>
              </span>
            </NoteBaseLogoToggle>
            <button
              type="button"
              onClick={() => setIsMobileSidebarOpen(false)}
              aria-label="Minimize sidebar"
              className="md:hidden w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Navigation Links - All 100% Clickable with Active Highlighting */}
          <nav className="space-y-1.5">
            {/* 1. Dashboard */}
            <button
              onClick={() => navigateToSection('Dashboard')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl text-sm font-semibold transition-all cursor-pointer ${
                activeNav === 'Dashboard'
                  ? 'bg-[#3b49df] text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <Home className="w-5 h-5" />
              <span>Dashboard</span>
            </button>

            {/* 2. Upload */}
            <button
              onClick={() => navigateToSection('Upload')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl text-sm font-semibold transition-all cursor-pointer ${
                activeNav === 'Upload'
                  ? 'bg-[#3b49df] text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <UploadCloud className="w-5 h-5" />
              <span>Upload</span>
            </button>

            {/* 3. Notes */}
            <button
              onClick={() => navigateToSection('Notes')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl text-sm font-semibold transition-all cursor-pointer ${
                activeNav === 'Notes'
                  ? 'bg-[#3b49df] text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <FileText className="w-5 h-5" />
              <span>Notes</span>
            </button>

            {/* 5. PYQs */}
            <button
              onClick={() => navigateToSection('PYQs')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl text-sm font-semibold transition-all cursor-pointer ${
                activeNav === 'PYQs'
                  ? 'bg-[#3b49df] text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <HelpCircle className="w-5 h-5" />
              <span>PYQs</span>
            </button>

            {/* 6. Lab Manual */}
            <button
              onClick={() => navigateToSection('Lab Manual')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl text-sm font-semibold transition-all cursor-pointer ${
                activeNav === 'Lab Manual'
                  ? 'bg-[#3b49df] text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <FlaskConical className="w-5 h-5" />
              <span>Lab Manual</span>
            </button>

            {/* 6. Lectures */}
            <button
              onClick={() => navigateToSection('Lectures')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl text-sm font-semibold transition-all cursor-pointer ${
                activeNav === 'Lectures'
                  ? 'bg-[#3b49df] text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <PlayCircle className="w-5 h-5" />
              <span>Lectures</span>
            </button>

            {/* 7. Add Subject */}
            <button
              onClick={() => navigateToSection('Add Subject')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl text-sm font-semibold transition-all cursor-pointer ${
                activeNav === 'Add Subject'
                  ? 'bg-[#3b49df] text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <BookOpen className="w-5 h-5" />
              <span>Add Subject</span>
            </button>

            {/* 8. Report Issue to Admin */}
            <button
              onClick={() => navigateToSection('Issues')}
              className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl text-sm font-semibold transition-all cursor-pointer ${
                activeNav === 'Issues'
                  ? 'bg-[#3b49df] text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center space-x-3.5">
                <MessageSquareWarning className="w-5 h-5" />
                <span>Report Issue</span>
              </span>
              {myIssues.filter((i) => i.status === 'Open').length > 0 && (
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  activeNav === 'Issues'
                    ? 'bg-white/20 text-white'
                    : 'bg-amber-100 text-amber-800'
                }`}>
                  {myIssues.filter((i) => i.status === 'Open').length}
                </span>
              )}
            </button>

            {/* 9. Talk to Admin (Messages from Admin + Seen Confirmation) */}
            <button
              onClick={() => navigateToSection('Talking Admin')}
              className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl text-sm font-semibold transition-all cursor-pointer ${
                activeNav === 'Talking Admin'
                  ? 'bg-[#3b49df] text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center space-x-3.5">
                <MessageSquare className="w-5 h-5" />
                <span>Talk to Admin</span>
              </span>
              {unseenAdminMessagesCount > 0 && (
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  activeNav === 'Talking Admin'
                    ? 'bg-white/20 text-white'
                    : 'bg-red-100 text-red-700'
                }`}>
                  {unseenAdminMessagesCount}
                </span>
              )}
            </button>
          </nav>
        </div>

        {/* Bottom Profile Widget with Quick Logout & Details */}
        <div className="pt-6 border-t border-slate-100 flex items-center justify-between">
          <button 
            onClick={() => {
              const nextOpen = !showUserMenu;
              setShowUserMenu(nextOpen);
              setIsMobileSidebarOpen(false);
              if (nextOpen) {
                mainContentRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
              }
            }}
            className="flex items-center space-x-3 text-left hover:opacity-80 transition-opacity cursor-pointer flex-1"
          >
            <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
              <User className="w-5 h-5" />
            </div>
            <div className="overflow-hidden">
              <div className="text-sm font-bold text-slate-900 truncate max-w-[130px]" title={coordinatorDisplayName}>
                {coordinatorDisplayName}
              </div>
              <div className="text-xs text-indigo-600 font-medium truncate max-w-[120px]">
                {branchParam}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => performCoordinatorLogout(false)}
            title="Logout / Change Branch"
            className="w-9 h-9 rounded-xl hover:bg-red-50 text-slate-400 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>

      </aside>

      {/* 2. MAIN CONTENT AREA */}
      <main ref={mainContentRef} className="flex-1 p-4 sm:p-6 md:p-10 pb-[max(env(safe-area-inset-bottom),1.5rem)] space-y-6 overflow-y-auto overflow-x-hidden relative min-w-0">
        
        {/* Top Header Bar */}
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-3.5">
            <div className="w-11 h-11 rounded-2xl bg-[#3b49df] text-white flex items-center justify-center shadow-sm">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                Branch Coordinator
              </h1>
              <p className="text-xs sm:text-sm text-slate-500">
                Manage Notes, PYQs, Lab Manuals &amp; Lectures for your Branch
              </p>
            </div>
          </div>

          {/* Right Header Controls (Profile Popover) */}
          <div className="flex items-center space-x-3 sm:space-x-4 relative">
            
            {/* Profile Button */}
            <div ref={userMenuRef} className="relative">
              <button
                onClick={() => setShowUserMenu(!showUserMenu)}
                title="Coordinator Account"
                className="w-10 h-10 rounded-full bg-white border border-slate-200/80 hover:bg-slate-50 flex items-center justify-center text-slate-700 hover:text-slate-900 transition-colors shadow-sm cursor-pointer"
              >
                <User className="w-4 h-4 text-slate-600" />
              </button>

              {/* Profile Menu Dropdown */}
              {showUserMenu && (
                <div className="absolute right-0 mt-3 w-64 bg-white rounded-3xl shadow-2xl border border-slate-100 p-4 z-40 animate-in fade-in zoom-in-95 duration-150 space-y-3">
                  <div className="border-b border-slate-100 pb-3">
                    <p className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Active Coordinator</p>
                    <p className="text-sm font-bold text-slate-900 mt-0.5 truncate" title={coordinatorDisplayName}>{coordinatorDisplayName}</p>
                    <p className="text-xs text-indigo-600 font-medium truncate">{yearParam} • {branchParam}</p>
                  </div>
                  <div className="space-y-1 text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => {
                        setShowUserMenu(false);
                        setPasswordError('');
                        setProfileNameInput(coordinatorDisplayName);
                        setCurrentPassword('');
                        setNewPassword('');
                        setConfirmPassword('');
                        setShowCurrentCoordPassword(false);
                        setShowNewCoordPassword(false);
                        setShowChangePasswordModal(true);
                      }}
                      className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer text-left"
                    >
                      <Key className="w-3.5 h-3.5 text-slate-500" />
                      <span>Change Name &amp; Password</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowUserMenu(false);
                        setShowStorageModal(true);
                      }}
                      className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer text-left"
                    >
                      <HardDrive className="w-3.5 h-3.5 text-amber-500" />
                      <span>Storage Breakdown</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowUserMenu(false);
                        performCoordinatorLogout(false);
                      }}
                      className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-red-600 hover:bg-red-50 transition-colors cursor-pointer text-left"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

          </div>
        </div>

        {/* Banner Card (Branch Specific Access Banner matching reference) */}
        <div className="bg-gradient-to-r from-[#eef2ff] via-[#f5f3ff] to-[#faf5ff] border border-indigo-100/80 rounded-3xl p-6 sm:p-7 shadow-[0_4px_20px_rgba(79,70,229,0.04)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center space-x-4">
            <div className="w-12 h-12 rounded-2xl bg-white border border-indigo-100 flex items-center justify-center text-indigo-600 shadow-sm shrink-0">
              <Layers className="w-6 h-6 stroke-[2.2]" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-bold text-slate-900">
                {branchParam}
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 font-medium">
                Branch Access: Only {branchParam} • Assigned: <strong className="text-indigo-700">{yearParam}</strong>
              </p>
            </div>
          </div>

          <div className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-2xl bg-white text-indigo-700 border border-indigo-200/60 text-xs font-bold shadow-sm self-start sm:self-auto">
            <Check className="w-4 h-4 text-indigo-600 stroke-[2.5]" />
            <span>Coordinator</span>
          </div>
        </div>

        {/* =========================================================================
            VIEW 1: DASHBOARD (Shows ONLY 4 KPI Stat Cards + Quick Action Portals)
            (Upload and Manage boxes are completely removed from here!)
           ========================================================================= */}
        {activeNav === 'Dashboard' && (
          <div className="space-y-6 animate-in fade-in duration-200">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Repository Overview
              </span>
              <button
                type="button"
                onClick={() => {
                  loadedSectionsRef.current.notes = false;
                  loadedSectionsRef.current.pyqs = false;
                  loadedSectionsRef.current.labManuals = false;
                  setLoadedFlags({ notes: false, pyqs: false, labManuals: false });
                  syncDashboardCounts(true);
                }}
                disabled={isLoadingCounts}
                className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200/80 hover:bg-slate-50 text-slate-700 text-xs font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingCounts ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
            
            {/* 4 Stat KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
              
              {/* 1. Notes Stat -> Clickable: Navigates to Notes view */}
              <button
                onClick={() => navigateToSection('Notes')}
                className="bg-white rounded-3xl border border-slate-100 p-5 sm:p-6 shadow-[0_2px_12px_rgba(0,0,0,0.03)] hover:shadow-md hover:border-indigo-200 transition-all text-left flex items-center space-x-4 cursor-pointer group"
              >
                <div className="w-12 h-12 rounded-2xl bg-indigo-50/80 group-hover:bg-indigo-600 group-hover:text-white text-indigo-600 flex items-center justify-center shrink-0 transition-colors">
                  <FileText className="w-6 h-6" />
                </div>
                <div>
                  <span className="text-xs text-slate-500 font-medium block group-hover:text-indigo-600 transition-colors">Notes</span>
                  <span className="text-2xl sm:text-3xl font-extrabold text-slate-900">
                    {isLoadingCounts && !loadedFlags.notes ? '...' : notesCount}
                  </span>
                </div>
              </button>

              {/* 2. PYQs Stat -> Clickable: Navigates to PYQs view */}
              <button
                onClick={() => navigateToSection('PYQs')}
                className="bg-white rounded-3xl border border-slate-100 p-5 sm:p-6 shadow-[0_2px_12px_rgba(0,0,0,0.03)] hover:shadow-md hover:border-blue-200 transition-all text-left flex items-center space-x-4 cursor-pointer group"
              >
                <div className="w-12 h-12 rounded-2xl bg-blue-50/80 group-hover:bg-blue-600 group-hover:text-white text-blue-600 flex items-center justify-center shrink-0 transition-colors">
                  <HelpCircle className="w-6 h-6" />
                </div>
                <div>
                  <span className="text-xs text-slate-500 font-medium block group-hover:text-blue-600 transition-colors">PYQs</span>
                  <span className="text-2xl sm:text-3xl font-extrabold text-slate-900">
                    {isLoadingCounts && !loadedFlags.pyqs ? '...' : pyqsCount}
                  </span>
                </div>
              </button>

              {/* 3. Lab Manuals Stat -> Clickable: Navigates to Lab Manual view */}
              <button
                onClick={() => navigateToSection('Lab Manual')}
                className="bg-white rounded-3xl border border-slate-100 p-5 sm:p-6 shadow-[0_2px_12px_rgba(0,0,0,0.03)] hover:shadow-md hover:border-teal-200 transition-all text-left flex items-center space-x-4 cursor-pointer group"
              >
                <div className="w-12 h-12 rounded-2xl bg-teal-50/80 group-hover:bg-teal-600 group-hover:text-white text-teal-600 flex items-center justify-center shrink-0 transition-colors">
                  <FlaskConical className="w-6 h-6" />
                </div>
                <div>
                  <span className="text-xs text-slate-500 font-medium block group-hover:text-teal-600 transition-colors">Lab Manuals</span>
                  <span className="text-2xl sm:text-3xl font-extrabold text-slate-900">
                    {isLoadingCounts && !loadedFlags.labManuals ? '...' : labManualsCount}
                  </span>
                </div>
              </button>

              {/* 4. Total Files Stat -> Clickable: Navigates to Notes view */}
              <button
                onClick={() => navigateToSection('Notes')}
                className="bg-white rounded-3xl border border-slate-100 p-5 sm:p-6 shadow-[0_2px_12px_rgba(0,0,0,0.03)] hover:shadow-md hover:border-emerald-200 transition-all text-left flex items-center space-x-4 cursor-pointer group"
              >
                <div className="w-12 h-12 rounded-2xl bg-emerald-50/80 group-hover:bg-emerald-600 group-hover:text-white text-emerald-600 flex items-center justify-center shrink-0 transition-colors">
                  <Layers className="w-6 h-6" />
                </div>
                <div>
                  <span className="text-xs text-slate-500 font-medium block group-hover:text-emerald-600 transition-colors">Total Files</span>
                  <span className="text-2xl sm:text-3xl font-extrabold text-slate-900">
                    {isLoadingCounts && !loadedFlags.notes && !loadedFlags.pyqs && !loadedFlags.labManuals ? '...' : totalFilesCount}
                  </span>
                </div>
              </button>

            </div>

            {/* Quick Action Portals */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
              
              {/* Upload Card Shortcut */}
              <div className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-7 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex flex-col justify-between space-y-4 hover:border-indigo-200 transition-all">
                <div className="space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                    <UploadCloud className="w-6 h-6" />
                  </div>
                  <h3 className="text-lg font-bold text-slate-900">Upload New Material</h3>
                  <p className="text-xs sm:text-sm text-slate-500 leading-relaxed">
                    Upload handwritten notes, lab manuals, university PYQs, and video lectures for {branchParam} ({yearParam}).
                  </p>
                </div>
                <button
                  onClick={() => navigateToSection('Upload')}
                  className="w-full py-3.5 px-4 bg-[#3b49df] hover:bg-[#323fc0] text-white rounded-2xl text-xs sm:text-sm font-bold flex items-center justify-center space-x-2 transition-all shadow-sm cursor-pointer"
                >
                  <UploadCloud className="w-4 h-4" />
                  <span>Go to Upload Section</span>
                </button>
              </div>

              {/* Notes & PYQs Quick Card Shortcut */}
              <div className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-7 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex flex-col justify-between space-y-4 hover:border-indigo-200 transition-all">
                <div className="space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                    <FileText className="w-6 h-6" />
                  </div>
                  <h3 className="text-lg font-bold text-slate-900">Materials Repository</h3>
                  <p className="text-xs sm:text-sm text-slate-500 leading-relaxed">
                    Browse, search, preview, rename, and download your branch&apos;s {totalFilesCount} active documents.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                  <button
                    onClick={() => navigateToSection('Notes')}
                    className="py-3 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-2xl text-xs font-bold flex items-center justify-center space-x-1.5 transition-all shadow-sm cursor-pointer"
                  >
                    <FileText className="w-4 h-4" />
                    <span>Notes</span>
                  </button>
                  <button
                    onClick={() => navigateToSection('PYQs')}
                    className="py-3 px-3 bg-[#3b49df] hover:bg-[#323fc0] text-white rounded-2xl text-xs font-bold flex items-center justify-center space-x-1.5 transition-all shadow-sm cursor-pointer"
                  >
                    <HelpCircle className="w-4 h-4" />
                    <span>PYQs</span>
                  </button>
                  <button
                    onClick={() => navigateToSection('Lab Manual')}
                    className="py-3 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl text-xs font-bold flex items-center justify-center space-x-1.5 transition-all shadow-sm cursor-pointer"
                  >
                    <FlaskConical className="w-4 h-4" />
                    <span>Lab Manual</span>
                  </button>
                </div>
              </div>

            </div>

          </div>
        )}

        {/* =========================================================================
            VIEW 2: UPLOAD VIEW (Shows ONLY the Upload New Material Box)
           ========================================================================= */}
        {activeNav === 'Upload' && (
          <div className="max-w-2xl mx-auto w-full animate-in fade-in duration-200">
            <div id="upload-section" className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-8 shadow-[0_2px_16px_rgba(0,0,0,0.03)] space-y-6">
              
              {/* Header */}
              <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                <div className="flex items-center space-x-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                    <UploadCloud className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">Upload New Material</h3>
                    <p className="text-xs text-slate-500">Upload PDF documents for {branchParam}</p>
                  </div>
                </div>
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-600">
                  {yearParam}
                </span>
              </div>

              {/* Upload Form */}
              <form onSubmit={handleUploadSubmit} className="space-y-4">
                
                {/* 1. Semester Dropdown */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">
                    Semester <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <select
                      required
                      value={uploadSemester}
                      onChange={(e) => {
                        setUploadSemester(e.target.value);
                        setUploadSubject('');
                      }}
                      className="w-full h-13 px-4 bg-white border border-slate-200/90 rounded-2xl text-sm font-medium text-slate-800 appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent cursor-pointer pr-10 shadow-sm"
                    >
                      <option value="">Select Semester</option>
                      {coordinatorSemesters.map((sem) => (
                        <option key={sem} value={sem}>{sem}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* 2. Material Type Dropdown (Notes, PYQ, Lab Manual, or Lectures) */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">
                    Type <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <select
                      required
                      value={uploadType}
                      onChange={(e) => {
                        handleUploadTypeSelect(e.target.value as 'Notes' | 'PYQ' | 'Lab Manual' | 'Lectures');
                      }}
                      className="w-full h-13 px-4 bg-white border border-slate-200/90 rounded-2xl text-sm font-medium text-slate-800 appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent cursor-pointer pr-10 shadow-sm"
                    >
                      <option value="Notes">Notes</option>
                      <option value="PYQ">PYQ</option>
                      <option value="Lab Manual">Lab Manual</option>
                      <option value="Lectures">Lectures</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* 3. Subject / Lab Dropdown */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">
                    {uploadType === 'Lab Manual' ? 'Lab' : 'Subject'} <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <select
                      required
                      disabled={!uploadSemester}
                      value={uploadSubject}
                      onChange={(e) => setUploadSubject(e.target.value)}
                      className={`w-full h-13 px-4 border rounded-2xl text-sm font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent pr-10 shadow-sm ${
                        !uploadSemester
                          ? 'bg-slate-100/70 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-70'
                          : 'bg-white border-slate-200/90 text-slate-800 cursor-pointer'
                      }`}
                    >
                      <option value="">
                        {!uploadSemester
                          ? 'Select Semester First'
                          : uploadType === 'Lab Manual'
                          ? availableSubjects.length === 0
                            ? 'No Labs added for this semester yet'
                            : 'Select Lab'
                          : availableSubjects.length === 0
                          ? 'No Subjects added for this semester yet'
                          : 'Select Subject'}
                      </option>
                      {availableSubjects.map((subj) => (
                        <option key={subj} value={subj}>{subj}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  {uploadType === 'Lab Manual' && uploadSemester && availableSubjects.length === 0 && (
                    <p className="text-[11px] text-amber-600 font-medium">
                      Tip: Add a Lab in &ldquo;Add Subject&rdquo; first by selecting Category = Lab.
                    </p>
                  )}
                </div>

                {/* If Lectures -> Video Class Link; Else -> PDF File Attachment Box */}
                {uploadType === 'Lectures' ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-700 block">
                        Video Class Link (YouTube / Google Drive URL) <span className="text-red-500">*</span>
                      </label>
                      <span className="text-[11px] text-slate-400">Paste direct public video link</span>
                    </div>
                    <div className="relative">
                      <Video className="w-4 h-4 text-purple-600 absolute left-4 top-1/2 -translate-y-1/2" />
                      <input
                        type="url"
                        required
                        value={lectureLink}
                        onChange={(e) => setLectureLink(e.target.value)}
                        placeholder="e.g. https://www.youtube.com/watch?v=... or Google Drive URL"
                        className="w-full h-12 pl-11 pr-4 bg-white border border-slate-200/90 rounded-2xl text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent shadow-sm"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5 min-w-0 w-full">
                    <label className="text-xs font-semibold text-slate-700 block">
                      File Attachment (PDF, Image, HTML, Word, PPTX, Excel, or TXT) <span className="text-red-500">*</span>
                    </label>
                    
                    {/* Hidden File Input */}
                    <input
                      type="file"
                      ref={fileInputRef}
                      accept={ALLOWED_FILE_INPUT_ACCEPT}
                      onChange={handleFileChange}
                      className="hidden"
                    />

                    <div 
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full max-w-full min-w-0 overflow-hidden border-2 border-dashed border-slate-200 hover:border-indigo-400 rounded-2xl p-4 sm:p-5 text-center cursor-pointer bg-slate-50/50 hover:bg-indigo-50/20 transition-all space-y-1.5"
                    >
                      <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto shrink-0">
                        <Upload className="w-5 h-5" />
                      </div>
                      <div
                        className="w-full max-w-full text-xs font-bold text-slate-800 break-words [overflow-wrap:anywhere] px-1 leading-relaxed"
                        title={selectedFileObj?.name}
                      >
                        {selectedFileObj ? selectedFileObj.name : 'Click to Browse File from Computer'}
                      </div>
                      <div className="text-[11px] text-slate-400 font-medium break-words">
                        {selectedFileObj 
                          ? `${(selectedFileObj.size / (1024 * 1024)).toFixed(2)} MB • Ready for Direct Drive Upload (Max 500 MB)` 
                          : 'Accepts PDF, Image, HTML, Word (.docx, .doc), PPTX/PPT, Excel (.xlsx, .xls, .csv), or TXT up to 500 MB (uploads directly to Google Drive)'}
                      </div>
                    </div>
                  </div>
                )}

                {/* File Title / Document Name */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-700 block">
                      {uploadType === 'Lectures' ? 'Lecture Title' : 'Display Title'} <span className="text-red-500">*</span>
                    </label>
                    <span className="text-[11px] text-slate-400">Users will see this exact name</span>
                  </div>
                  <input
                    type="text"
                    required
                    placeholder={
                      uploadType === 'Lectures'
                        ? 'e.g. Lecture 01: Core Theoretical Concepts & Introduction'
                        : 'e.g. Unit 1 Complete Handwritten Notes'
                    }
                    value={uploadFileName}
                    onChange={(e) => setUploadFileName(e.target.value)}
                    className="w-full h-12 px-4 bg-white border border-slate-200/90 rounded-2xl text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent shadow-sm"
                  />
                </div>

                {/* Name / Faculty / Owner (Shown for all types including Lectures; defaults to Department Faculty) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-700 block">
                      Name <span className="text-red-500">*</span>
                    </label>
                    <span className="text-[11px] text-slate-400">Faculty / Student Name</span>
                  </div>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Department Faculty"
                    value={uploadOwner}
                    onChange={(e) => setUploadOwner(e.target.value)}
                    className="w-full h-12 px-4 bg-white border border-slate-200/90 rounded-2xl text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent shadow-sm"
                  />
                </div>

                {/* Real-Time File Upload Progress Bar */}
                {isUploading && uploadProgress !== null && uploadType !== 'Lectures' && (
                  <UploadProgressBar
                    progress={uploadProgress}
                    fileName={selectedFileObj?.name || uploadFileName}
                  />
                )}

                {/* Required Fields Notice */}
                {!isCoordinatorUploadFormReady && (
                  <p className="text-[11px] font-medium text-amber-600">
                    Please fill all required (<span className="text-red-500 font-bold">*</span>) fields before uploading.
                  </p>
                )}

                {/* Big Upload Button */}
                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={isUploading || !isCoordinatorUploadFormReady}
                    className="w-full h-14 bg-[#3b49df] hover:bg-[#323fc0] active:scale-[0.99] text-white rounded-2xl font-bold text-sm sm:text-base flex items-center justify-center space-x-2 shadow-md hover:shadow-lg transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isUploading ? (
                      <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    ) : (
                      uploadType === 'Lectures' ? <Video className="w-5 h-5" /> : <UploadCloud className="w-5 h-5" />
                    )}
                    <span>
                      {isUploading
                        ? (uploadType === 'Lectures'
                            ? 'Publishing Lecture...'
                            : uploadProgress !== null
                            ? `Uploading (${uploadProgress.percent}%)...`
                            : 'Saving...')
                        : (uploadType === 'Lectures' ? 'Publish Video Lecture' : uploadType === 'PYQ' ? 'Upload PYQ Paper' : uploadType === 'Lab Manual' ? 'Upload Lab Manual' : 'Upload Notes')}
                    </span>
                  </button>
                </div>

              </form>

            </div>
          </div>
        )}

        {/* =========================================================================
            VIEW 3: NOTES / PYQS / LAB MANUAL REPOSITORY
           ========================================================================= */}
        {(activeNav === 'Notes' || activeNav === 'PYQs' || activeNav === 'Lab Manual') && (
          <div className="w-full animate-in fade-in duration-200">
            <div id="manage-section" className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-8 shadow-[0_2px_16px_rgba(0,0,0,0.03)] space-y-6">
              
              {/* Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="flex items-center space-x-2.5">
                  <div className={`w-10 h-10 rounded-2xl flex items-center justify-center ${
                    activeNav === 'Lab Manual'
                      ? 'bg-emerald-50 text-emerald-600'
                      : 'bg-indigo-50 text-indigo-600'
                  }`}>
                    {activeNav === 'Notes' ? (
                      <FileText className="w-5 h-5" />
                    ) : activeNav === 'Lab Manual' ? (
                      <FlaskConical className="w-5 h-5" />
                    ) : (
                      <HelpCircle className="w-5 h-5" />
                    )}
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">
                      {activeNav === 'Notes'
                        ? 'Manage Notes Repository'
                        : activeNav === 'Lab Manual'
                        ? 'Manage Lab Manuals Repository'
                        : 'Manage PYQs Repository'}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {branchParam} • {yearParam}
                    </p>
                  </div>
                </div>

                <div className="flex items-center space-x-2 sm:space-x-3 flex-wrap">
                  <button
                    type="button"
                    onClick={() =>
                      syncDocumentsByType(
                        activeNav === 'PYQs' ? 'PYQ' : activeNav === 'Lab Manual' ? 'Lab Manual' : 'Notes',
                        true
                      )
                    }
                    disabled={
                      activeNav === 'PYQs'
                        ? isLoadingPyqs
                        : activeNav === 'Lab Manual'
                        ? isLoadingLabManuals
                        : isLoadingNotes
                    }
                    className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        (
                          activeNav === 'PYQs'
                            ? isLoadingPyqs
                            : activeNav === 'Lab Manual'
                            ? isLoadingLabManuals
                            : isLoadingNotes
                        )
                          ? 'animate-spin'
                          : ''
                      }`}
                    />
                    <span>Refresh</span>
                  </button>
                  <button
                    onClick={() => {
                      if (activeNav === 'Lab Manual') handleUploadTypeSelect('Lab Manual');
                      else if (activeNav === 'PYQs') handleUploadTypeSelect('PYQ');
                      else handleUploadTypeSelect('Notes');
                      navigateToSection('Upload');
                    }}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Upload New</span>
                  </button>
                  <span className="text-xs font-semibold text-slate-400">
                    {filteredFiles.length} file{filteredFiles.length === 1 ? '' : 's'} listed
                  </span>
                </div>
              </div>

              {/* Search Input with Clear Button */}
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search by subject or filename..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full h-12 pl-11 pr-10 bg-slate-50 border border-slate-200/80 rounded-2xl text-xs sm:text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400 transition-all"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Files List */}
              <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1 pb-32 sm:pb-10">
                {(
                  activeNav === 'PYQs'
                    ? isLoadingPyqs
                    : activeNav === 'Lab Manual'
                    ? isLoadingLabManuals
                    : isLoadingNotes
                ) && filteredFiles.length === 0 ? (
                  <div className="p-10 text-center text-slate-500 text-xs bg-slate-50 rounded-2xl flex flex-col items-center justify-center space-y-2">
                    <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
                    <span>
                      Loading {activeNav === 'PYQs' ? 'PYQs' : activeNav === 'Lab Manual' ? 'Lab Manuals' : 'Notes'}...
                    </span>
                  </div>
                ) : filteredFiles.length > 0 ? (
                  filteredFiles.map((file, idx) => {
                    const fileCat = detectPreviewFileCategory(file.name, file.file_url, file.file_path);
                    const fileBadgeClass =
                      fileCat === 'image'
                        ? 'bg-emerald-50 text-emerald-600 border-emerald-100 group-hover:bg-emerald-600 group-hover:text-white'
                        : fileCat === 'html'
                        ? 'bg-indigo-50 text-indigo-600 border-indigo-100 group-hover:bg-indigo-600 group-hover:text-white'
                        : fileCat === 'pptx'
                        ? 'bg-orange-50 text-orange-600 border-orange-100 group-hover:bg-orange-600 group-hover:text-white'
                        : fileCat === 'excel'
                        ? 'bg-teal-50 text-teal-600 border-teal-100 group-hover:bg-teal-600 group-hover:text-white'
                        : fileCat === 'word'
                        ? 'bg-blue-50 text-blue-600 border-blue-100 group-hover:bg-blue-600 group-hover:text-white'
                        : fileCat === 'text'
                        ? 'bg-sky-50 text-sky-600 border-sky-100 group-hover:bg-sky-600 group-hover:text-white'
                        : 'bg-red-50 text-red-600 border-red-100 group-hover:bg-red-600 group-hover:text-white';
                    const fileBadgeText = getDocumentBadgeLabel(file.name, file.file_url, file.file_path);

                    return (
                    <div
                      key={file.id}
                      className={`p-3.5 sm:p-4 rounded-2xl border border-slate-100 hover:border-indigo-200 bg-white hover:bg-slate-50/70 transition-all flex items-center justify-between gap-2.5 sm:gap-3 shadow-[0_1px_4px_rgba(0,0,0,0.02)] group relative ${
                        openActionMenuId === file.id ? 'z-30' : 'z-0'
                      }`}
                    >
                      {/* Left: File Type Icon + Details (Clickable to preview) */}
                      <div 
                        onClick={() => {
                          void openCoordinatorFilePreview(file);
                        }}
                        className="flex items-center space-x-3 sm:space-x-3.5 min-w-0 flex-1 cursor-pointer"
                        title="Click to preview file"
                      >
                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-[10px] tracking-wider shrink-0 border transition-colors ${fileBadgeClass}`}>
                          {fileBadgeText}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center space-x-1.5 min-w-0">
                            <span className="text-xs sm:text-sm font-bold text-slate-900 truncate group-hover:text-indigo-600 transition-colors" title={file.name}>
                              {file.name}
                            </span>
                            {cachedPdfIds.has(file.id) && (
                              <span
                                className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 inline-block ring-2 ring-emerald-200"
                                title="Cached locally (opens without re-downloading)"
                                aria-label="Cached locally"
                              />
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 font-medium truncate flex items-center space-x-1.5">
                            <span>{file.semester} • {file.subject}{file.size ? ` • ${file.size}` : ''}</span>
                            {file.owner && (
                              <span className="text-indigo-600 font-semibold hidden sm:inline">• 👤 {file.owner}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Right (PC / Desktop Mode): Unchanged inline Actions (Download, View, Edit, Delete) */}
                      <div className="hidden sm:flex items-center space-x-1 shrink-0">
                        
                        {/* Download */}
                        <button
                          type="button"
                          onClick={() => handleDownloadFile(file)}
                          title="Download Document"
                          className="w-8 h-8 rounded-xl hover:bg-indigo-50 text-slate-400 hover:text-indigo-600 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                        </button>

                        {/* View */}
                        <button
                          type="button"
                          onClick={() => {
                            void openCoordinatorFilePreview(file);
                          }}
                          title="View Document"
                          className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Eye className="w-4 h-4" />
                        </button>

                        {/* Edit */}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingFile(file);
                            setNewEditName(file.name);
                          }}
                          title="Edit Document Name"
                          className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>

                        {/* Delete */}
                        <button
                          type="button"
                          onClick={() => handleDelete(file.id, file.name)}
                          title="Delete Document"
                          className="w-8 h-8 rounded-xl hover:bg-red-50 text-slate-400 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Right (Mobile Mode): Single 3-Dot Menu Button so filename gets full width */}
                      <div
                        data-action-menu="true"
                        className="sm:hidden relative shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenActionMenuId((prev) => (prev === file.id ? null : file.id));
                          }}
                          aria-label="File actions"
                          aria-expanded={openActionMenuId === file.id}
                          className="w-9 h-9 rounded-xl bg-slate-50 hover:bg-slate-100 active:bg-slate-200 text-slate-600 flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>

                        {openActionMenuId === file.id && (
                          <div
                            data-action-menu="true"
                            onClick={(e) => e.stopPropagation()}
                            className={`absolute right-0 w-44 bg-white rounded-2xl border border-slate-200 shadow-xl py-1.5 z-50 ${
                              idx >= filteredFiles.length - 1 && filteredFiles.length > 1
                                ? 'bottom-full mb-1.5'
                                : 'top-full mt-1.5'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenActionMenuId(null);
                                void openCoordinatorFilePreview(file);
                              }}
                              className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 active:bg-slate-100 flex items-center space-x-2.5 cursor-pointer touch-manipulation"
                            >
                              <Eye className="w-3.5 h-3.5 text-indigo-600" />
                              <span>Preview</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenActionMenuId(null);
                                handleDownloadFile(file);
                              }}
                              className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 active:bg-slate-100 flex items-center space-x-2.5 cursor-pointer touch-manipulation"
                            >
                              <Download className="w-3.5 h-3.5 text-emerald-600" />
                              <span>Download</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenActionMenuId(null);
                                setEditingFile(file);
                                setNewEditName(file.name);
                              }}
                              className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 active:bg-slate-100 flex items-center space-x-2.5 cursor-pointer touch-manipulation"
                            >
                              <Edit3 className="w-3.5 h-3.5 text-amber-600" />
                              <span>Edit Name</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenActionMenuId(null);
                                handleDelete(file.id, file.name);
                              }}
                              className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-red-600 hover:bg-red-50 active:bg-red-100 flex items-center space-x-2.5 border-t border-slate-100 mt-1 cursor-pointer touch-manipulation"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        )}
                      </div>

                    </div>
                    );
                  })
                ) : (
                  <div className="p-8 text-center text-slate-400 text-xs bg-slate-50 rounded-2xl space-y-2">
                    <p>
                      No{' '}
                      {activeNav === 'Notes'
                        ? 'Notes'
                        : activeNav === 'PYQs'
                        ? 'PYQ'
                        : activeNav === 'Lab Manual'
                        ? 'Lab Manual'
                        : ''}{' '}
                      files found matching your search.
                    </p>
                    {searchQuery && (
                      <button
                        onClick={() => setSearchQuery('')}
                        className="text-indigo-600 font-semibold hover:underline"
                      >
                        Clear Search
                      </button>
                    )}
                  </div>
                )}
              </div>

            </div>
          </div>
        )}

        {/* =========================================================================
            VIEW 4: LECTURES REPOSITORY (Manage all lectures: edit, delete, watch)
           ========================================================================= */}
        {activeNav === 'Lectures' && (
          <div className="w-full animate-in fade-in duration-200">
            <div id="lectures-manage-section" className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-8 shadow-[0_2px_16px_rgba(0,0,0,0.03)] space-y-6">
              
              {/* Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                    <PlayCircle className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">Manage Lectures</h3>
                    <p className="text-xs text-slate-500">
                      Search, preview, rename, and delete uploaded video lectures for {branchParam} ({yearParam})
                    </p>
                  </div>
                </div>

                <div className="flex items-center space-x-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => syncCoordinatorLectures(true)}
                    disabled={isLoadingLectures}
                    className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLectures ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                  <span className="text-xs font-semibold px-3 py-1.5 rounded-full bg-indigo-50 text-indigo-700">
                    {filteredLectures.length} of {lecturesList.length} lectures
                  </span>
                  <button
                    onClick={() => {
                      handleUploadTypeSelect('Lectures');
                      navigateToSection('Upload');
                    }}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl bg-[#3b49df] hover:bg-[#323fc0] text-white text-xs font-semibold transition-all cursor-pointer shadow-sm"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Upload Lecture</span>
                  </button>
                </div>
              </div>

              {/* Search Bar */}
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={lectureSearchQuery}
                  onChange={(e) => setLectureSearchQuery(e.target.value)}
                  placeholder="Search lectures by title, subject, or semester..."
                  className="w-full h-11 pl-11 pr-4 bg-slate-50/70 border border-slate-200/80 rounded-2xl text-xs sm:text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:bg-white transition-all shadow-sm"
                />
                {lectureSearchQuery && (
                  <button
                    onClick={() => setLectureSearchQuery('')}
                    className="text-xs text-slate-400 hover:text-slate-600 absolute right-4 top-1/2 -translate-y-1/2 font-semibold cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>

              {/* Lectures List */}
              <div className="divide-y divide-slate-100 pb-24 sm:pb-0">
                {isLoadingLectures && filteredLectures.length === 0 ? (
                  <div className="py-12 text-center text-slate-500 text-xs flex flex-col items-center justify-center space-y-2">
                    <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
                    <span>Loading lectures...</span>
                  </div>
                ) : filteredLectures.length === 0 ? (
                  <div className="text-center py-12 text-slate-400 text-sm space-y-2">
                    <p>No lectures found matching your search.</p>
                    <button
                      onClick={() => {
                        handleUploadTypeSelect('Lectures');
                        navigateToSection('Upload');
                      }}
                      className="text-indigo-600 font-semibold text-xs hover:underline cursor-pointer"
                    >
                      + Upload a new lecture now
                    </button>
                  </div>
                ) : (
                  filteredLectures.map((lec, idx) => (
                    <div
                      key={lec.id}
                      className={`py-3.5 sm:py-4 flex items-center justify-between gap-2.5 sm:gap-3 hover:bg-slate-50/60 p-3 rounded-2xl transition-colors group relative ${
                        openActionMenuId === lec.id ? 'z-30' : 'z-0'
                      }`}
                    >
                      {/* Left: Video Icon & Details */}
                      <div className="flex items-center space-x-3 sm:space-x-3.5 min-w-0 flex-1">
                        <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0 group-hover:bg-indigo-600 group-hover:text-white transition-colors shadow-sm">
                          <Video className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <h5 className="text-xs sm:text-sm font-bold text-slate-800 truncate" title={lec.title}>
                            {lec.title}
                          </h5>
                          <div className="flex items-center space-x-2 text-[11px] sm:text-xs text-slate-400 truncate">
                            <span>{lec.semester}</span>
                            <span>•</span>
                            <span className="text-slate-600 font-medium truncate">{lec.subject}</span>
                            <span className="text-indigo-600 font-semibold hidden sm:inline truncate">• 👤 {lec.faculty || 'Department Faculty'}</span>
                            <span className="hidden sm:inline">•</span>
                            <span className="hidden sm:inline">{lec.date}</span>
                          </div>
                        </div>
                      </div>

                      {/* Right (PC / Desktop Mode): Unchanged inline Actions (Watch, Edit, Delete) */}
                      <div className="hidden sm:flex items-center space-x-1.5 shrink-0">
                        {/* Watch / Open Link */}
                        {normalizeSafeExternalUrl(lec.link) ? (
                          <a
                            href={normalizeSafeExternalUrl(lec.link)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Watch Lecture Link"
                            className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold transition-colors cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Watch</span>
                          </a>
                        ) : null}

                        {/* Edit Name & Link */}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingLecture(lec);
                            setNewLectureEditTitle(lec.title);
                            setNewLectureEditLink(lec.link || '');
                          }}
                          title="Edit Lecture Name & Link"
                          className="w-9 h-9 rounded-xl hover:bg-slate-100 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>

                        {/* Delete */}
                        <button
                          type="button"
                          onClick={() => handleDeleteLecture(lec.id, lec.title)}
                          title="Delete Lecture"
                          className="w-9 h-9 rounded-xl hover:bg-red-50 text-slate-400 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Right (Mobile Mode): Single 3-Dot Menu Button */}
                      <div
                        data-action-menu="true"
                        className="sm:hidden relative shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenActionMenuId((prev) => (prev === lec.id ? null : lec.id));
                          }}
                          aria-label="Lecture actions"
                          aria-expanded={openActionMenuId === lec.id}
                          className="w-9 h-9 rounded-xl bg-slate-50 hover:bg-slate-100 active:bg-slate-200 text-slate-600 flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>

                        {openActionMenuId === lec.id && (
                          <div
                            data-action-menu="true"
                            onClick={(e) => e.stopPropagation()}
                            className={`absolute right-0 w-44 bg-white rounded-2xl border border-slate-200 shadow-xl py-1.5 z-50 ${
                              idx >= filteredLectures.length - 1 && filteredLectures.length > 1
                                ? 'bottom-full mb-1.5'
                                : 'top-full mt-1.5'
                            }`}
                          >
                            {normalizeSafeExternalUrl(lec.link) && (
                              <a
                                href={normalizeSafeExternalUrl(lec.link)!}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenActionMenuId(null);
                                }}
                                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-indigo-700 hover:bg-indigo-50 active:bg-indigo-100 flex items-center space-x-2.5 cursor-pointer touch-manipulation"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Watch</span>
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenActionMenuId(null);
                                setEditingLecture(lec);
                                setNewLectureEditTitle(lec.title);
                                setNewLectureEditLink(lec.link || '');
                              }}
                              className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 active:bg-slate-100 flex items-center space-x-2.5 cursor-pointer touch-manipulation"
                            >
                              <Edit3 className="w-3.5 h-3.5 text-amber-600" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenActionMenuId(null);
                                handleDeleteLecture(lec.id, lec.title);
                              }}
                              className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-red-600 hover:bg-red-50 active:bg-red-100 flex items-center space-x-2.5 border-t border-slate-100 mt-1 cursor-pointer touch-manipulation"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

            </div>
          </div>
        )}

        {/* =========================================================================
            VIEW 6: ADD & MANAGE SUBJECTS VIEW
           ========================================================================= */}
        {activeNav === 'Add Subject' && (
          <div className="max-w-4xl mx-auto w-full space-y-6 animate-in fade-in duration-200">
            {/* Top Container: Semester Selector & Add Subject Card */}
            <div className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-8 shadow-[0_2px_16px_rgba(0,0,0,0.03)] space-y-6">
              
              {/* Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                    <BookOpen className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">Manage Semester Subjects &amp; Labs</h3>
                    <p className="text-xs text-slate-500">
                      Add subjects or labs for {branchParam} ({yearParam}). Labs appear cleanly under Student Lab Manual search.
                    </p>
                  </div>
                </div>
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 self-start sm:self-center">
                  {yearParam}
                </span>
              </div>

              {/* Step 1: Semester Selector Tabs */}
              <div className="space-y-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Select Semester to Manage
                </label>
                <div className="flex items-center gap-2 flex-wrap">
                  {coordinatorSemesters.map((sem) => {
                    const isSelected = activeSubjectSemester === sem;
                    return (
                      <button
                        key={sem}
                        type="button"
                        onClick={() => setSubjectSemester(sem)}
                        className={`px-4 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-[#3b49df] text-white shadow-md shadow-indigo-100'
                            : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200/80'
                        }`}
                      >
                        {sem}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 2: Add New Subject or Lab Form */}
              <form onSubmit={handleAddSubjectSubmit} className="pt-2 border-t border-slate-100 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Add New {newSubjectCategory} to {activeSubjectSemester}
                  </h4>
                  <div className="inline-flex rounded-xl bg-slate-100 p-1 self-start sm:self-auto">
                    <button
                      type="button"
                      onClick={() => setNewSubjectCategory('Subject')}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center space-x-1.5 ${
                        newSubjectCategory === 'Subject'
                          ? 'bg-white text-indigo-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Subject</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewSubjectCategory('Lab')}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center space-x-1.5 ${
                        newSubjectCategory === 'Lab'
                          ? 'bg-white text-emerald-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <FlaskConical className="w-3.5 h-3.5" />
                      <span>Lab</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-xs font-semibold text-slate-700 block">
                      {newSubjectCategory === 'Lab' ? 'Lab Name' : 'Subject Name'} <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={newSubjectTitle}
                      onChange={(e) => setNewSubjectTitle(e.target.value)}
                      placeholder={
                        newSubjectCategory === 'Lab'
                          ? 'e.g. Data Structures & Algorithms Lab'
                          : 'e.g. Artificial Intelligence & Expert Systems'
                      }
                      className="w-full h-12 px-4 bg-white border border-slate-200/90 rounded-2xl text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent shadow-sm"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 block">
                      {newSubjectCategory === 'Lab' ? 'Lab Code (Optional)' : 'Subject Code (Optional)'}
                    </label>
                    <input
                      type="text"
                      value={newSubjectCode}
                      onChange={(e) => setNewSubjectCode(e.target.value)}
                      placeholder={newSubjectCategory === 'Lab' ? 'e.g. CS351' : 'e.g. CS501'}
                      className="w-full h-12 px-4 bg-white border border-slate-200/90 rounded-2xl text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent shadow-sm"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isAddingSubject}
                  className={`px-6 py-3 rounded-2xl disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-md hover:shadow-lg transition-all inline-flex items-center space-x-2 cursor-pointer ${
                    newSubjectCategory === 'Lab'
                      ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-100'
                      : 'bg-[#3b49df] hover:bg-[#323fc0] shadow-indigo-100'
                  }`}
                >
                  <Plus className="w-4 h-4" />
                  <span>
                    {isAddingSubject
                      ? `Adding ${newSubjectCategory}...`
                      : `Add ${newSubjectCategory} to ${activeSubjectSemester}`}
                  </span>
                </button>
              </form>
            </div>

            {/* List of Active Subjects & Labs for selected semester */}
            <div className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-8 shadow-[0_2px_16px_rgba(0,0,0,0.03)] space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center space-x-2">
                  <BookOpen className="w-5 h-5 text-indigo-600" />
                  <h4 className="text-base font-bold text-slate-900">
                    Active Subjects &amp; Labs in {activeSubjectSemester} ({currentSemesterSubjects.length})
                  </h4>
                </div>
                <span className="text-xs text-slate-500 font-medium">
                  {branchParam}
                </span>
              </div>

              {currentSemesterSubjects.length === 0 ? (
                <div className="text-center py-10 text-slate-400 text-sm">
                  No subjects or labs in this semester yet. Use the form above to add one!
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {currentSemesterSubjects.map((subj) => {
                    const isLabItem = subj.category === 'Lab';
                    return (
                    <div
                      key={subj.code + subj.title}
                      className="p-4 rounded-2xl bg-slate-50/70 hover:bg-white border border-slate-200/80 hover:border-indigo-300 transition-all shadow-sm flex items-center justify-between gap-3 group"
                    >
                      <div className="flex items-center space-x-3 overflow-hidden">
                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-[10px] shrink-0 border ${
                          isLabItem
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-indigo-50 text-indigo-700 border-indigo-100'
                        }`}>
                          {isLabItem ? <FlaskConical className="w-4 h-4" /> : subj.code.slice(0, 3)}
                        </div>
                        <div className="overflow-hidden">
                          <div className="flex items-center space-x-1.5">
                            <h5 className="text-sm font-bold text-slate-800 truncate" title={subj.title}>
                              {subj.title}
                            </h5>
                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded uppercase shrink-0 ${
                              isLabItem
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-slate-200/70 text-slate-600'
                            }`}>
                              {isLabItem ? 'Lab' : 'Subject'}
                            </span>
                          </div>
                          <span className="text-xs text-slate-400 font-semibold">{subj.code}</span>
                        </div>
                      </div>

                      <div className="flex items-center space-x-1 shrink-0">
                        {/* Edit Subject */}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSubject(subj);
                            setEditSubjectTitle(subj.title);
                            setEditSubjectCode(subj.code);
                            setEditSubjectCategory(subj.category === 'Lab' ? 'Lab' : 'Subject');
                          }}
                          title={`Edit ${subj.title}`}
                          className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>

                        {/* Delete Subject */}
                        <button
                          type="button"
                          onClick={() => handleDeleteSubject(subj.title)}
                          title={`Delete ${subj.title}`}
                          className="w-8 h-8 rounded-xl hover:bg-red-50 text-slate-400 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* =================================================================
            VIEW 7: REPORT ISSUE TO ADMIN VIEW
           ================================================================= */}
        {activeNav === 'Issues' && (
          <div className="space-y-6 animate-in fade-in duration-200">
            {/* Submit New Issue Form */}
            <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                    <MessageSquareWarning className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">Report an Issue to Admin</h3>
                    <p className="text-xs text-slate-400">
                      Facing a technical, upload, or subject problem? Write it below to notify the Admin directly.
                    </p>
                  </div>
                </div>
                <span className="self-start sm:self-auto text-[11px] font-bold px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                  {yearParam} • {branchParam}
                </span>
              </div>

              <form onSubmit={handleSubmitIssue} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700 block">Issue Subject / Title</label>
                  <input
                    type="text"
                    value={issueSubject}
                    onChange={(e) => setIssueSubject(e.target.value)}
                    placeholder="e.g., Unable to upload PDF for Semester 3 / Missing Subject"
                    className="w-full h-12 px-4 rounded-2xl border border-slate-200 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700 block">Issue Details</label>
                  <textarea
                    rows={4}
                    value={issueDescription}
                    onChange={(e) => setIssueDescription(e.target.value)}
                    placeholder="Explain the issue clearly so the Admin can solve it quickly..."
                    className="w-full p-4 rounded-2xl border border-slate-200 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 resize-y"
                  />
                </div>

                {issuesError && (
                  <div className="flex items-center space-x-2 text-xs text-red-700 bg-red-50 p-3 rounded-xl border border-red-100">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{issuesError}</span>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={isSubmittingIssue}
                    className="inline-flex items-center space-x-2 px-6 py-3 rounded-2xl bg-[#3b49df] hover:bg-[#323fc0] disabled:opacity-70 disabled:cursor-not-allowed disabled:pointer-events-none text-white text-xs sm:text-sm font-bold shadow-sm transition-all cursor-pointer"
                  >
                    {isSubmittingIssue ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Sending to Admin...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-4 h-4" />
                        <span>Send Issue to Admin</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>

            {/* Sent Issues List */}
            <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                <div>
                  <h4 className="text-base font-bold text-slate-900">
                    Department Issues ({yearParam} • {branchParam}) ({myIssues.length})
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => fetchMyIssues(true)}
                  disabled={isLoadingIssues}
                  className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingIssues ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {isLoadingIssues && myIssues.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400 font-medium">
                  Loading issues from database...
                </div>
              ) : myIssues.length > 0 ? (
                <div className="space-y-3">
                  {myIssues.map((issue) => (
                    <div
                      key={issue.id}
                      className="p-4 sm:p-5 rounded-2xl border border-slate-200/80 bg-slate-50/50 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-0.5 min-w-0 flex-1">
                          <h5 className="text-sm sm:text-base font-bold text-slate-900 break-words">
                            {issue.subject}
                          </h5>
                          <p className="text-[11px] text-slate-400 font-medium">
                            By {issue.coordinator_name || coordinatorDisplayName} • Submitted on {new Date(issue.created_at).toLocaleString()}
                          </p>
                        </div>
                        <span
                          className={`inline-flex items-center space-x-1 text-[11px] font-bold px-2.5 py-1 rounded-full border shrink-0 ${
                            issue.status === 'Resolved'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-amber-50 text-amber-700 border-amber-200'
                          }`}
                        >
                          {issue.status === 'Resolved' ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <AlertCircle className="w-3 h-3" />
                          )}
                          <span>{issue.status === 'Resolved' ? 'Solved by Admin' : 'Pending / Open'}</span>
                        </span>
                      </div>

                      <p className="text-xs sm:text-sm text-slate-700 whitespace-pre-wrap break-words leading-relaxed">
                        {issue.description}
                      </p>

                      {issue.admin_reply && (
                        <div className="mt-2 p-3 rounded-xl bg-indigo-50/80 border border-indigo-100 text-xs text-indigo-900 space-y-0.5">
                          <div className="font-bold text-indigo-700">Admin Reply:</div>
                          <div className="whitespace-pre-wrap break-words">{issue.admin_reply}</div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-10 text-center space-y-1.5">
                  <p className="text-sm font-bold text-slate-700">No issues reported yet</p>
                  <p className="text-xs text-slate-400">
                    Use the form above if you need help from the Admin.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* =================================================================
            VIEW 8: TALK TO ADMIN (Receive Admin Messages, Mark Seen, Reply)
           ================================================================= */}
        {activeNav === 'Talking Admin' && (
          <div className="space-y-6 animate-in fade-in duration-200">
            {/* Header & Admin Messages List */}
            <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                    <MessageSquare className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">
                      Messages with Admin
                    </h3>
                  </div>
                </div>

                <div className="flex items-center space-x-2 self-start sm:self-auto">
                  <span className="text-[11px] font-bold px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                    {unseenAdminMessagesCount} Unseen
                  </span>
                  <button
                    type="button"
                    onClick={() => fetchAdminMessages(true)}
                    disabled={isLoadingAdminMessages}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingAdminMessages ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>
              </div>

              {adminMessagesTableMissing && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start space-x-2.5">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    The <code className="font-mono font-bold">coordinator_messages</code> table has not been created in Supabase yet. Ask the Super Admin to run its table SQL in Supabase SQL Editor.
                  </span>
                </div>
              )}

              {adminMessagesError && !adminMessagesTableMissing && (
                <div className="flex items-center space-x-2 text-xs text-red-700 bg-red-50 p-3 rounded-xl border border-red-100">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{adminMessagesError}</span>
                </div>
              )}

              {/* Messages Feed */}
              {isLoadingAdminMessages && adminMessages.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400 font-medium">
                  Loading messages from database...
                </div>
              ) : adminMessages.length > 0 ? (
                <div className="space-y-3">
                  {adminMessages.map((msg) => {
                    const isFromAdmin = msg.sender_role === 'admin';
                    const myCoordId = verifiedSession?.id || '';
                    const isSeenByMe = isFromAdmin ? hasCoordinatorSeenMsg(msg, myCoordId) : msg.is_seen;
                    const myReceipt = myCoordId
                      ? msg.seen_receipts?.find((r) => r.coordinator_id === myCoordId)
                      : undefined;
                    const otherSeenCount = Array.isArray(msg.seen_receipts)
                      ? msg.seen_receipts.filter((r) => r.coordinator_id !== myCoordId).length
                      : 0;
                    const displaySeenAt = myReceipt?.seen_at || msg.seen_at;
                    return (
                      <div
                        key={msg.id}
                        className={`p-4 sm:p-5 rounded-2xl border space-y-3 transition-colors ${
                          isFromAdmin && !isSeenByMe
                            ? 'border-indigo-200 bg-indigo-50/40'
                            : isFromAdmin
                            ? 'border-slate-200/80 bg-slate-50/50'
                            : 'border-emerald-200/70 bg-emerald-50/30'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                                isFromAdmin
                                  ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                                  : 'bg-emerald-100 text-emerald-800 border-emerald-200'
                              }`}
                            >
                              {isFromAdmin
                                ? 'From Admin'
                                : (msg.coordinator_id && verifiedSession?.id
                                    ? msg.coordinator_id === verifiedSession.id
                                    : msg.sender_name === coordinatorDisplayName)
                                  ? `You (${msg.sender_name || coordinatorDisplayName})`
                                  : `Co-Coordinator (${msg.sender_name || 'Team'})`}
                            </span>
                            <span className="text-[11px] text-slate-400 font-medium">
                              {new Date(msg.created_at).toLocaleString()}
                            </span>
                          </div>

                          {isFromAdmin && (
                            isSeenByMe ? (
                              <span className="inline-flex items-center space-x-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <CheckCheck className="w-3.5 h-3.5" />
                                <span>
                                  Seen{displaySeenAt ? ` • ${new Date(displaySeenAt).toLocaleString()}` : ''}
                                  {otherSeenCount > 0 ? ` (+${otherSeenCount} co-coord)` : ''}
                                </span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center space-x-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                                <Loader2 className={`w-3.5 h-3.5 ${isSyncingSeenStatus ? 'animate-spin' : ''}`} />
                                <span>{isSyncingSeenStatus ? 'Updating Seen...' : 'Marking Seen...'}</span>
                              </span>
                            )
                          )}
                        </div>

                        <p className="text-xs sm:text-sm text-slate-800 whitespace-pre-wrap break-words leading-relaxed">
                          {msg.message}
                        </p>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-10 text-center">
                  <p className="text-sm font-bold text-slate-700">No messages from Admin yet</p>
                </div>
              )}
            </div>

            {/* Reply / Message to Admin Form */}
            <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-4">
              <div>
                <h4 className="text-base font-bold text-slate-900">Send a Message / Reply to Admin</h4>
                <p className="text-xs text-slate-400">
                  Write directly to the Super Admin on behalf of {yearParam} • {branchParam}.
                </p>
              </div>
              <form onSubmit={handleSendReplyToAdmin} className="space-y-3">
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={replyToAdminText}
                  onChange={(e) => setReplyToAdminText(e.target.value)}
                  placeholder="Write your reply or message to Admin..."
                  className="w-full p-4 rounded-2xl border border-slate-200 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 resize-y"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={isSendingAdminReply || !replyToAdminText.trim()}
                    className="inline-flex items-center space-x-2 px-6 py-3 rounded-2xl bg-[#3b49df] hover:bg-[#323fc0] disabled:opacity-60 disabled:cursor-not-allowed disabled:pointer-events-none text-white text-xs sm:text-sm font-bold shadow-sm transition-all cursor-pointer"
                  >
                    {isSendingAdminReply ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Sending...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-4 h-4" />
                        <span>Send Message to Admin</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

      </main>

      {/* STORAGE DETAILS MODAL (Opened from Storage KPI Card) */}
      {showStorageModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 overflow-y-auto">
          <div className="my-auto bg-white rounded-3xl p-6 sm:p-7 max-w-md w-full shadow-2xl border border-slate-100 space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center space-x-2.5 text-slate-900 font-bold text-base">
                <HardDrive className="w-5 h-5 text-amber-500" />
                <span>Department Storage Breakdown</span>
              </div>
              <button onClick={() => setShowStorageModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs sm:text-sm">
              <div className="flex justify-between items-center py-2 border-b border-slate-50">
                <span className="text-slate-500">Assigned Branch:</span>
                <span className="font-bold text-slate-800">{branchParam}</span>
              </div>
              <div className="flex justify-between items-center py-2 border-b border-slate-50">
                <span className="text-slate-500">Notes Volume:</span>
                <span className="font-bold text-indigo-600">{notesCount} files (~{(notesCount * 6.8).toFixed(1)} MB)</span>
              </div>
              <div className="flex justify-between items-center py-2 border-b border-slate-50">
                <span className="text-slate-500">PYQ Papers Volume:</span>
                <span className="font-bold text-blue-600">{pyqsCount} files (~{(pyqsCount * 6.8).toFixed(1)} MB)</span>
              </div>
              <div className="flex justify-between items-center py-2 border-b border-slate-50">
                <span className="text-slate-500">Lab Manuals Volume:</span>
                <span className="font-bold text-emerald-600">{labManualsCount} files (~{(labManualsCount * 6.8).toFixed(1)} MB)</span>
              </div>
              <div className="flex justify-between items-center py-2 border-b border-slate-50">
                <span className="text-slate-500">Current Total:</span>
                <span className="font-extrabold text-slate-900">{storageUsedMB} MB of 10,000 MB (10 GB)</span>
              </div>
            </div>

            {/* Storage Progress Bar */}
            <div className="space-y-1.5">
              <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
                <div 
                  className="h-full bg-gradient-to-r from-indigo-500 to-amber-500 rounded-full"
                  style={{ width: `${Math.min(100, Math.max(3, parseFloat(storageUsedMB) / 100))}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-400 text-right">97.2% Cloud Capacity Available</p>
            </div>

            <div className="flex justify-end pt-2">
              <button
                onClick={() => setShowStorageModal(false)}
                className="px-5 py-2.5 rounded-xl text-xs font-semibold bg-[#3b49df] text-white hover:bg-indigo-700 shadow-sm cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}


      {/* Edit Modal */}
      {editingFile && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 overflow-y-auto">
          <div className="my-auto bg-white rounded-3xl p-6 max-w-md w-full shadow-2xl border border-slate-100 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h4 className="text-base font-bold text-slate-900">Edit Document Name</h4>
              <button onClick={() => setEditingFile(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-700">Filename</label>
              <input
                type="text"
                value={newEditName}
                onChange={(e) => setNewEditName(e.target.value)}
                className="w-full h-12 px-4 rounded-2xl border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>
            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                disabled={isSavingEdit}
                onClick={() => setEditingFile(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingEdit}
                onClick={handleSaveEdit}
                className="px-5 py-2 rounded-xl text-xs font-semibold bg-[#3b49df] text-white hover:bg-indigo-700 shadow-sm cursor-pointer disabled:opacity-60"
              >
                {isSavingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}


      {/* Edit Lecture Modal */}
      {editingLecture && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 overflow-y-auto">
          <div className="my-auto bg-white rounded-3xl p-6 sm:p-7 max-w-md w-full shadow-2xl border border-slate-100 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center space-x-2">
                <Edit3 className="w-4 h-4 text-indigo-600" />
                <h4 className="text-base font-bold text-slate-900">Edit Lecture</h4>
              </div>
              <button onClick={() => setEditingLecture(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">Lecture Title</label>
                <input
                  type="text"
                  value={newLectureEditTitle}
                  onChange={(e) => setNewLectureEditTitle(e.target.value)}
                  placeholder="Lecture Title"
                  className="w-full h-12 px-4 rounded-2xl border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">Video Class Link (Optional)</label>
                <input
                  type="url"
                  value={newLectureEditLink}
                  onChange={(e) => setNewLectureEditLink(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="w-full h-12 px-4 rounded-2xl border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
              </div>
            </div>
            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                disabled={isSavingEdit}
                onClick={() => setEditingLecture(null)}
                className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingEdit}
                onClick={handleSaveLectureEdit}
                className="px-5 py-2.5 rounded-xl text-xs font-semibold bg-[#3b49df] text-white hover:bg-indigo-700 shadow-sm cursor-pointer disabled:opacity-60"
              >
                {isSavingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Subject Modal */}
      {editingSubject && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 overflow-y-auto">
          <div className="my-auto bg-white rounded-3xl p-6 sm:p-7 max-w-md w-full shadow-2xl border border-slate-100 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center space-x-2">
                {editSubjectCategory === 'Lab' ? (
                  <FlaskConical className="w-4 h-4 text-emerald-600" />
                ) : (
                  <BookOpen className="w-4 h-4 text-indigo-600" />
                )}
                <h4 className="text-base font-bold text-slate-900">
                  Edit {editSubjectCategory}
                </h4>
              </div>
              <button onClick={() => setEditingSubject(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">Category</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setEditSubjectCategory('Subject')}
                    className={`h-10 rounded-xl border text-xs font-bold flex items-center justify-center space-x-1.5 cursor-pointer transition-all ${
                      editSubjectCategory === 'Subject'
                        ? 'bg-indigo-50 border-indigo-400 text-indigo-700'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Subject</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditSubjectCategory('Lab')}
                    className={`h-10 rounded-xl border text-xs font-bold flex items-center justify-center space-x-1.5 cursor-pointer transition-all ${
                      editSubjectCategory === 'Lab'
                        ? 'bg-emerald-50 border-emerald-400 text-emerald-700'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    <span>Lab</span>
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">
                  {editSubjectCategory === 'Lab' ? 'Lab Name' : 'Subject Name'}
                </label>
                <input
                  type="text"
                  value={editSubjectTitle}
                  onChange={(e) => setEditSubjectTitle(e.target.value)}
                  placeholder={editSubjectCategory === 'Lab' ? 'Lab Name' : 'Subject Name'}
                  className="w-full h-12 px-4 rounded-2xl border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">
                  {editSubjectCategory === 'Lab' ? 'Lab Code' : 'Subject Code'}
                </label>
                <input
                  type="text"
                  value={editSubjectCode}
                  onChange={(e) => setEditSubjectCode(e.target.value)}
                  placeholder={editSubjectCategory === 'Lab' ? 'e.g. CS351' : 'e.g. CS501'}
                  className="w-full h-12 px-4 rounded-2xl border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
              </div>
            </div>
            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                disabled={isSavingEdit}
                onClick={() => setEditingSubject(null)}
                className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingEdit}
                onClick={handleSaveSubjectEdit}
                className="px-5 py-2.5 rounded-xl text-xs font-semibold bg-[#3b49df] text-white hover:bg-indigo-700 shadow-sm cursor-pointer disabled:opacity-60"
              >
                {isSavingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}


      {/* View Preview Modal (Exact same Student PDF Viewer with 4-sided border, static header & pinch zoom) */}
      <PdfPreviewModal
        doc={
          previewFile
            ? {
                id: previewFile.id,
                title: previewFile.name,
                type: previewFile.type,
                subtitle: [
                  yearParam,
                  branchParam,
                  previewFile.semester,
                  previewFile.subject,
                  previewFile.size,
                ]
                  .filter(Boolean)
                  .join(' • '),
                file_url: previewFile.file_url,
                file_path: previewFile.file_path,
                missingAttachmentMessage: 'This record was created without an attached Google Drive PDF.',
              }
            : null
        }
        isCached={previewFile ? cachedPdfIds.has(previewFile.id) : false}
        onClose={() => setPreviewFile(null)}
        onDownload={previewFile ? () => handleDownloadFile(previewFile) : undefined}
        onNativeReady={(docId) => {
          uploadedWatermarkedBlobsRef.current.delete(docId);
          markCoordinatorDocCached(docId);
        }}
        onWebLoaded={(docId, isOfflineCached) => {
          if (isOfflineCached) {
            uploadedWatermarkedBlobsRef.current.delete(docId);
            markCoordinatorDocCached(docId);
          }
        }}
      />


      {/* Change Coordinator Name & Password Modal */}
      {showChangePasswordModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 overflow-y-auto">
          <div className="bg-white rounded-3xl p-6 sm:p-7 max-w-md w-full my-auto shadow-2xl border border-slate-100 space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center space-x-2.5 text-slate-900 font-bold text-base">
                <div className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Key className="w-4 h-4" />
                </div>
                <div>
                  <span className="block text-sm font-bold text-slate-900">Change Name &amp; Password</span>
                  <span className="block text-[11px] font-medium text-slate-400">{yearParam} • {branchParam}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowChangePasswordModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleChangePasswordSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">
                  Coordinator Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  placeholder="Enter your display name"
                  value={profileNameInput}
                  onChange={(e) => setProfileNameInput(e.target.value)}
                  className="w-full h-11 px-4 rounded-2xl border border-slate-200 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">
                  Current Password <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showCurrentCoordPassword ? 'text' : 'password'}
                    required
                    placeholder="Enter current password to verify"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="w-full h-11 pl-4 pr-11 rounded-2xl border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentCoordPassword(!showCurrentCoordPassword)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    {showCurrentCoordPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">
                  New Password <span className="text-slate-400 font-normal">(Optional)</span>
                </label>
                <div className="relative">
                  <input
                    type={showNewCoordPassword ? 'text' : 'password'}
                    placeholder="Leave blank to keep current (min. 8 chars)"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full h-11 pl-4 pr-11 rounded-2xl border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewCoordPassword(!showNewCoordPassword)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    {showNewCoordPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">
                  Confirm New Password {newPassword.trim().length > 0 && <span className="text-red-500">*</span>}
                </label>
                <input
                  type="password"
                  required={newPassword.trim().length > 0}
                  placeholder="Re-enter new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full h-11 px-4 rounded-2xl border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
              </div>

              {passwordError && (
                <div className="p-3 bg-red-50 text-red-600 rounded-xl text-xs font-semibold border border-red-200 flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{passwordError}</span>
                </div>
              )}

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isUpdatingPassword}
                  onClick={() => setShowChangePasswordModal(false)}
                  className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUpdatingPassword}
                  className="px-5 py-2.5 rounded-xl text-xs font-semibold bg-[#3b49df] text-white hover:bg-[#323fc0] shadow-sm cursor-pointer disabled:opacity-60"
                >
                  {isUpdatingPassword ? 'Updating...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE CONFIRMATION POPUP MODAL */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 overflow-y-auto animate-in fade-in duration-150">
          <div className="my-auto bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-slate-100 space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center space-x-3">
              <div className="w-11 h-11 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">{deleteConfirm.title}</h3>
                <p className="text-xs text-slate-500 mt-0.5">Confirmation required before deleting</p>
              </div>
            </div>

            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed bg-slate-50 p-3.5 rounded-2xl border border-slate-100">
              {deleteConfirm.message}
            </p>

            <div className="flex items-center justify-end space-x-2.5 pt-2">
              <button
                type="button"
                disabled={isDeletingConfirm}
                onClick={() => setDeleteConfirm(null)}
                className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingConfirm}
                onClick={async () => {
                  if (deleteConfirmInFlightRef.current) return;
                  deleteConfirmInFlightRef.current = true;
                  setIsDeletingConfirm(true);
                  try {
                    await deleteConfirm.onConfirm();
                  } catch (err: unknown) {
                    showToast(`⚠️ ${err instanceof Error && err.message ? err.message : 'Action failed. Please try again.'}`);
                  } finally {
                    deleteConfirmInFlightRef.current = false;
                    setIsDeletingConfirm(false);
                    setDeleteConfirm(null);
                  }
                }}
                className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer flex items-center space-x-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isDeletingConfirm ? 'Deleting...' : 'Allow & Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* GLOBAL TOAST NOTIFICATION (Rendered above all modals) */}
      {toastMessage && (
        <div className="fixed bottom-[max(env(safe-area-inset-bottom),1.25rem)] left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-[60] bg-slate-900 text-white px-4 py-3.5 rounded-2xl shadow-2xl flex items-center space-x-3 text-xs sm:text-sm font-semibold border border-slate-700 animate-in slide-in-from-bottom-5 duration-200">
          <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{toastMessage}</span>
          <button
            onClick={() => setToastMessage(null)}
            className="ml-2 text-slate-400 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

    </div>
  );
}

export default function CoordinatorDashboardPage() {
  return <DashboardContent />;
}
