'use client';

import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import Image from 'next/image';
import { 
  BookOpen, 
  Home, 
  Users, 
  Layers, 
  UploadCloud, 
  Calendar, 
  GitBranch, 
  BarChart3, 
  Crown, 
  User, 
  ChevronDown, 
  Zap, 
  Plus, 
  Trash2, 
  Download, 
  Search, 
  FileText, 
  FlaskConical,
  Eye, 
  EyeOff,
  Key,
  Edit3, 
  ArrowRight, 
  Lock, 
  Check, 
  LogOut, 
  AlertCircle,
  FileCheck,
  X,
  CheckCircle2,
  ExternalLink,
  ShieldCheck,
  RotateCcw,
  Upload,
  Video,
  Link2,
  Database,
  HardDrive,
  Cloud,
  Copy,
  RefreshCw,
  Loader2,
  Menu,
  MessageSquareWarning,
  GraduationCap,
  History,
  Send,
  MessageSquare,
  CheckCheck,
  Phone,
  TrendingUp
} from 'lucide-react';
import { 
  getSubjectsFor, 
  saveSubjectsFor, 
  addSubjectFor,
  updateSubjectFor,
  deleteSubjectFor,
  saveCustomUploadedDocument, 
  deleteCustomUploadedDocument,
  YEAR_SEMESTER_MAP,
  FIRST_YEAR_GROUPS,
  STANDARD_BRANCHES,
  YEARS
} from '../../data/notesData';
import { YearOption, BranchOption, SemesterOption, NoteDocument, SubjectMeta, CoordinatorIssue, StudentIssue, CoordinatorLoginLog, CoordinatorMessage } from '../../types';
import { 
  deleteDocumentFromSupabase,
  insertLectureToSupabase,
  updateLectureInSupabase,
  deleteLectureFromSupabase,
  CoordinatorRecord,
  LectureRecord,
  fetchAllDocumentsFromSupabase,
  fetchAllLecturesFromSupabase,
  fetchAllSubjectsFromSupabase,
  fetchLecturesFromSupabase,
  fetchSubjectsFromSupabase,
  insertSubjectToSupabase,
  updateSubjectInSupabase,
  deleteSubjectFromSupabase,
  lastSubjectServiceError
} from '../../lib/supabaseService';
import {
  isSupabaseConfigured
} from '../../lib/supabase';
import { copyToClipboard } from '../../lib/clipboard';
import {
  saveStoredCoordinators,
  isBranchMatch,
  broadcastCombinationSync,
} from '../../lib/coordinatorService';
import {
  isGoogleDriveConfigured,
  uploadPdfToGoogleDrive,
  uploadUnifiedPdf,
  GOOGLE_APPS_SCRIPT_TEMPLATE,
  lastGoogleDriveError,
  deleteDocumentEverywhere,
  rollbackOrphanDriveUpload
} from '../../lib/googleDriveService';
import {
  ALLOWED_FILE_INPUT_ACCEPT,
  detectPreviewFileCategory,
  getDocumentBadgeLabel,
  getFileExtension,
  isPdfFile,
  resolveDocumentFilename,
  validateFileMetadataOnly,
  validateUploadFileClient,
} from '../../lib/fileValidation';
import { extractPdfPageCount, formatFileSize } from '../../lib/pdfMetadata';
import { addNoteBaseLogoWatermark } from '../../lib/pdfWatermark';
import { normalizeSafeExternalUrl, openSafeExternalUrl } from '../../lib/urlSafety';
import { NoteBaseWindow, fetchViaDesktopCache, isAndroidBridgeReady, removeOfflineFileBlob, unmarkDocCachedOffline } from '../../lib/offlineCache';
import { ZipEntryInput, createZipBlob, triggerBlobDownload } from '../../lib/zipExport';
import PdfPreviewModal from '../../components/PdfPreviewModal';
import AdminStudentAnalyticsPanel from '../../components/AdminStudentAnalyticsPanel';
import UploadProgressBar, { UploadProgressInfo } from '../../components/UploadProgressBar';
import PortalAboutMenu from '../../components/PortalAboutMenu';
import AdminIssuesPanel from '../../components/AdminIssuesPanel';
import NoteBaseLogoToggle from '../../components/NoteBaseLogoToggle';
import PortalLegalFooter from '../../components/PortalLegalFooter';

interface AdminMaterial {
  id: string;
  fileName: string;
  year: string;
  branch: string;
  semester?: string;
  subject: string;
  type: 'Notes' | 'PYQs' | 'Lab Manual' | 'Lectures';
  uploadedBy: string;
  link?: string;
  file_url?: string;
  file_path?: string;
}

type CoordinatorItem = CoordinatorRecord;

interface DriveStorageQuotaItem {
  id: string;
  name: string;
  source: 'env' | 'database';
  isActive: boolean;
  limitBytes: number | null;
  usedBytes: number | null;
  usageInDriveBytes: number | null;
  usageInDriveTrashBytes: number | null;
  freeBytes: number | null;
  usedPercent: number | null;
  unlimited: boolean;
  error?: string;
}

function formatStorageBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  const decimals = idx === 0 ? 0 : val >= 100 ? 1 : 2;
  return `${val.toFixed(decimals)} ${units[idx]}`;
}

function formatCoordinatorCreatedDate(createdAt?: string, id?: string): string | null {
  let dt: Date | null = null;
  if (createdAt && typeof createdAt === 'string') {
    const parsed = new Date(createdAt);
    if (!Number.isNaN(parsed.getTime())) dt = parsed;
  }
  if (!dt && id && typeof id === 'string') {
    const match = id.match(/^coord-(\d{13})(?:-|$)/);
    if (match?.[1]) {
      const parsed = new Date(Number(match[1]));
      if (!Number.isNaN(parsed.getTime())) dt = parsed;
    }
  }
  if (!dt) return null;
  return dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export default function AdminPage() {
  // Authentication State
  const [authChecked, setAuthChecked] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [adminId, setAdminId] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Admin Stored ID with LocalStorage persistence (deferred to effect to avoid SSR hydration mismatch)
  const [storedAdminId, setStoredAdminId] = useState<string>('admin');
  useEffect(() => {
    try {
      const saved = localStorage.getItem('notehub_admin_id');
      if (saved) setStoredAdminId(saved);
    } catch {}
  }, []);

  // Admin Profile / Change ID & Password Modal State
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
  const [changePasswordForm, setChangePasswordForm] = useState({
    newAdminId: '',
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  });
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [passwordChangeError, setPasswordChangeError] = useState('');

  // Active Navigation Tab State & Mobile Drawer Toggle
  const [activeNav, setActiveNav] = useState<
    'Dashboard' | 'Coordinators' | 'Coordinator Login Logs' | 'Issues' | 'Student Issues' | 'Talking Coordinator' | 'All Materials' | 'Upload Material' | 'Add Subject' | 'Manage by Year' | 'Manage by Branch' | 'Statistics' | 'Student Analytics' | 'Settings'
  >('Dashboard');
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [portalLinksOpen, setPortalLinksOpen] = useState(false);

  const selectAdminNav = (
    nav: 'Dashboard' | 'Coordinators' | 'Coordinator Login Logs' | 'Issues' | 'Student Issues' | 'Talking Coordinator' | 'All Materials' | 'Upload Material' | 'Add Subject' | 'Manage by Year' | 'Manage by Branch' | 'Statistics' | 'Student Analytics' | 'Settings'
  ) => {
    setActiveNav(nav);
    setIsMobileSidebarOpen(false);
  };

  // Talking Coordinator State (Admin <-> Coordinator Direct Messages, Admin-only permanent delete)
  const [coordinatorMessages, setCoordinatorMessages] = useState<CoordinatorMessage[]>([]);
  const [talkCoordinators, setTalkCoordinators] = useState<
    Array<{ id: string; name: string; year: string; branch: string; status?: string }>
  >([]);
  const [isLoadingCoordinatorMessages, setIsLoadingCoordinatorMessages] = useState(false);
  const [coordinatorMessagesTableMissing, setCoordinatorMessagesTableMissing] = useState(false);
  const [seenReceiptsSetupMissing, setSeenReceiptsSetupMissing] = useState(false);
  const [coordinatorMessagesError, setCoordinatorMessagesError] = useState<string | null>(null);
  const [talkTargetYear, setTalkTargetYear] = useState<YearOption>('1st Year');
  const [talkTargetBranch, setTalkTargetBranch] = useState<BranchOption>('ABCD Group');
  const [talkMessageText, setTalkMessageText] = useState('');
  const [isSendingCoordinatorMessage, setIsSendingCoordinatorMessage] = useState(false);
  const sendingCoordinatorMsgRef = useRef(false);
  const [talkFilterYear, setTalkFilterYear] = useState<'All' | YearOption>('All');
  const [talkFilterStatus, setTalkFilterStatus] = useState<'All' | 'Unseen' | 'Seen'>('All');
  const [isBusyMessageId, setIsBusyMessageId] = useState<string | null>(null);
  const busyMessageIdsRef = useRef<Set<string>>(new Set());

  // Coordinator Issues Management State (Stored in Supabase; permanently deleted only by Admin)
  const [adminIssues, setAdminIssues] = useState<CoordinatorIssue[]>([]);
  const [isLoadingIssues, setIsLoadingIssues] = useState(false);
  const [issuesTableMissing, setIssuesTableMissing] = useState(false);
  const [issuesError, setIssuesError] = useState<string | null>(null);
  const [issueStatusFilter, setIssueStatusFilter] = useState<'All' | 'Open' | 'Resolved'>('All');
  const [issueReplyDrafts, setIssueReplyDrafts] = useState<Record<string, string>>({});
  const [issueBusyId, setIssueBusyId] = useState<string | null>(null);
  const busyIssueIdsRef = useRef<Set<string>>(new Set());

  // Student Issues Management State (Admin-only read/solve/delete; never exposed to students)
  const [studentIssues, setStudentIssues] = useState<StudentIssue[]>([]);
  const [isLoadingStudentIssues, setIsLoadingStudentIssues] = useState(false);
  const [studentIssuesTableMissing, setStudentIssuesTableMissing] = useState(false);
  const [studentIssuesError, setStudentIssuesError] = useState<string | null>(null);
  const [studentIssueStatusFilter, setStudentIssueStatusFilter] = useState<'All' | 'Open' | 'Resolved'>('All');
  const [studentIssueReplyDrafts, setStudentIssueReplyDrafts] = useState<Record<string, string>>({});
  const [studentIssueBusyId, setStudentIssueBusyId] = useState<string | null>(null);

  // Coordinator Login Logs State (Displays latest 10 logs only; older logs remain in DB; supports date-range delete)
  const [coordinatorLogs, setCoordinatorLogs] = useState<CoordinatorLoginLog[]>([]);
  const [coordinatorLogsTotalInDb, setCoordinatorLogsTotalInDb] = useState(0);
  const [isLoadingCoordinatorLogs, setIsLoadingCoordinatorLogs] = useState(false);
  const [coordinatorLogsTableMissing, setCoordinatorLogsTableMissing] = useState(false);
  const [coordinatorLogsError, setCoordinatorLogsError] = useState<string | null>(null);
  const [logDeleteFromDate, setLogDeleteFromDate] = useState('');
  const [logDeleteToDate, setLogDeleteToDate] = useState('');

  // Manage by Year / Manage by Branch View State
  const [selectedManageYear, setSelectedManageYear] = useState<YearOption>('1st Year');
  const [selectedManageBranch, setSelectedManageBranch] = useState<BranchOption>('CSE(AI&ML)');

  // Admin Add / Manage Subjects & Labs State
  const [subjYear, setSubjYear] = useState<YearOption | ''>('');
  const [subjBranch, setSubjBranch] = useState<BranchOption | ''>('');
  const [subjSemester, setSubjSemester] = useState<SemesterOption | ''>('');
  const [newAdminSubjectTitle, setNewAdminSubjectTitle] = useState('');
  const [newAdminSubjectCode, setNewAdminSubjectCode] = useState('');
  const [newAdminSubjectCategory, setNewAdminSubjectCategory] = useState<'Subject' | 'Lab'>('Subject');
  const [isAddingAdminSubject, setIsAddingAdminSubject] = useState(false);
  const [adminSubjectsVersion, setAdminSubjectsVersion] = useState(0);
  const [editingAdminSubject, setEditingAdminSubject] = useState<SubjectMeta | null>(null);
  const [editAdminSubjTitle, setEditAdminSubjTitle] = useState('');
  const [editAdminSubjCode, setEditAdminSubjCode] = useState('');
  const [editAdminSubjCategory, setEditAdminSubjCategory] = useState<'Subject' | 'Lab'>('Subject');

  // Real Supabase Server Health & Connection State
  const [supabaseHealth, setSupabaseHealth] = useState<{
    checked: boolean;
    connected: boolean;
    error: string | null;
  }>({ checked: false, connected: false, error: null });

  // Global Delete Confirmation Modal State
  const [deleteConfirm, setDeleteConfirm] = useState<{
    title: string;
    message: string;
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [isDeletingConfirm, setIsDeletingConfirm] = useState(false);
  const isDeletingConfirmRef = useRef(false);
  isDeletingConfirmRef.current = isDeletingConfirm;
  const lastAutoUploadTitleRef = useRef<string>('');

  // Real Materials List State & Lazy Cache Tracking (fetch ONLY the section Admin clicks!)
  const [materials, setMaterials] = useState<AdminMaterial[]>([]);
  const [recentMaterials, setRecentMaterials] = useState<AdminMaterial[]>([]);
  const [hasMoreRecent, setHasMoreRecent] = useState(false);
  const [isLoadingRecent, setIsLoadingRecent] = useState(false);
  const [isLoadingMoreRecent, setIsLoadingMoreRecent] = useState(false);
  const [counterColumnMissing, setCounterColumnMissing] = useState(false);
  const [isLoadingMaterials, setIsLoadingMaterials] = useState(false);
  const [hasSyncedAllMaterials, setHasSyncedAllMaterials] = useState(false);
  const [isLoadingCoordinators, setIsLoadingCoordinators] = useState(false);
  const [isLoadingSummary, setIsLoadingSummary] = useState(false);
  const [dashboardSummary, setDashboardSummary] = useState<{
    notes: number;
    pyqs: number;
    labManuals?: number;
    lectures: number;
    totalFiles: number;
    coordinators: number;
    openIssues: number;
    openStudentIssues?: number;
    years: Record<string, number>;
  } | null>(null);

  const loadedResourcesRef = useRef<{
    summary: boolean;
    materials: boolean;
    coordinators: boolean;
    issues: boolean;
    studentIssues: boolean;
    coordinatorLogs: boolean;
    coordinatorMessages: boolean;
    subjects: boolean;
    drives: boolean;
    driveQuotas: boolean;
    status: boolean;
  }>({
    summary: false,
    materials: false,
    coordinators: false,
    issues: false,
    studentIssues: false,
    coordinatorLogs: false,
    coordinatorMessages: false,
    subjects: false,
    drives: false,
    driveQuotas: false,
    status: false,
  });

  const unauthorizedLogoutRef = useRef<() => void>(() => {});
  const adminMainRef = useRef<HTMLElement>(null);
  const summarySeqRef = useRef<number>(0);

  // 1. Lightweight Dashboard summary read from single `material_counts` DB column (0 full table scans!)
  const syncDashboardSummary = useCallback(async (force = false, recompute = false) => {
    if (!isLoggedIn) return;
    if (!force && loadedResourcesRef.current.summary) return;
    const reqSeq = ++summarySeqRef.current;
    setIsLoadingSummary(true);
    try {
      const res = await fetch('/api/admin/summary', {
        method: recompute ? 'POST' : 'GET',
        cache: 'no-store',
      });
      if (reqSeq !== summarySeqRef.current) return;
      if (res.status === 401) {
        unauthorizedLogoutRef.current();
        return;
      }
      const data = await res.json();
      if (reqSeq !== summarySeqRef.current) return;
      setCounterColumnMissing(Boolean(data?.counterColumnMissing));
      if (res.ok && data?.success && data.counts) {
        loadedResourcesRef.current.summary = true;
        setDashboardSummary(data.counts);
        setSupabaseHealth({
          checked: true,
          connected: Boolean(data.connected),
          error: data.error || null,
        });
      } else if (data?.connected !== undefined) {
        setSupabaseHealth({
          checked: true,
          connected: Boolean(data.connected),
          error: data.error || null,
        });
      }
    } catch {
      // Keep UI responsive on transient error
    } finally {
      if (reqSeq === summarySeqRef.current) {
        setIsLoadingSummary(false);
      }
    }
  }, [isLoggedIn]);

  // 2. Sync authoritative uploaded materials ONLY when Admin clicks Materials / Manage views (or Refresh)
  const syncAllMaterials = useCallback(async (force = false) => {
    if (!isLoggedIn) return;
    if (!force && loadedResourcesRef.current.materials) return;
    setIsLoadingMaterials(true);
    try {
      let cloudDocs: NoteDocument[] | null = null;
      let cloudLecs: LectureRecord[] | null = null;

      if (isSupabaseConfigured()) {
        try {
          cloudDocs = await fetchAllDocumentsFromSupabase();
        } catch (err) {
          console.warn('Could not load documents directly from Supabase:', err);
          cloudDocs = null;
        }
      }

      if (cloudDocs === null) {
        try {
          const res = await fetch('/api/documents', { cache: 'no-store' });
          if (res.ok) {
            const data = await res.json();
            if (data?.success && Array.isArray(data.documents)) {
              cloudDocs = data.documents;
            }
          }
        } catch {
          cloudDocs = null;
        }
      }

      try {
        cloudLecs = await fetchAllLecturesFromSupabase();
      } catch (err) {
        console.warn('Could not load lectures from Supabase:', err);
      }

      if (cloudDocs === null && cloudLecs === null) return;

      if (cloudDocs !== null && cloudLecs !== null) {
        loadedResourcesRef.current.materials = true;
        setHasSyncedAllMaterials(true);
      }

      if (cloudDocs !== null && typeof window !== 'undefined') {
        try {
          const normalizedDocs: NoteDocument[] = cloudDocs.map((d) => ({
            id: d.id,
            title: d.title,
            subject: d.subject,
            code:
              d.code ||
              (d.type === 'PYQ' || (d.type as string) === 'PYQs'
                ? 'PYQ101'
                : d.type === 'Lab Manual'
                ? 'LAB101'
                : 'DOC101'),
            year: d.year,
            branch: d.branch,
            semester: d.semester,
            type: (d.type === 'PYQ' || (d.type as string) === 'PYQs'
              ? 'PYQ'
              : d.type === 'Lab Manual'
              ? 'Lab Manual'
              : 'Notes') as 'Notes' | 'PYQ' | 'Lab Manual',
            pages: typeof d.pages === 'number' && d.pages > 0 ? d.pages : 0,
            size: typeof d.size === 'string' ? d.size : '',
            owner: d.owner || 'Department Faculty',
            file_url: d.file_url || undefined,
            file_path: d.file_path || undefined,
            preview: d.preview || [],
            created_at: d.created_at,
          }));
          localStorage.setItem('notehub_custom_documents', JSON.stringify(normalizedDocs));
        } catch {}
      }

      if (cloudLecs !== null && typeof window !== 'undefined') {
        try {
          localStorage.setItem('notehub_custom_lectures', JSON.stringify(cloudLecs));
        } catch {}
      }

      const newDocs: AdminMaterial[] | null =
        cloudDocs !== null
          ? cloudDocs.map((d) => ({
              id: d.id,
              fileName: resolveDocumentFilename(d.title || 'document', d.file_url || d.file_path),
              year: d.year,
              branch: d.branch,
              semester: d.semester,
              subject: d.subject,
              type: (d.type === 'PYQ' || (d.type as string) === 'PYQs'
                ? 'PYQs'
                : d.type === 'Lab Manual'
                ? 'Lab Manual'
                : 'Notes') as 'Notes' | 'PYQs' | 'Lab Manual',
              uploadedBy: d.owner || 'Department',
              file_url: d.file_url,
              file_path: d.file_path,
            }))
          : null;

      const newLecs: AdminMaterial[] | null =
        cloudLecs !== null
          ? cloudLecs.map((l) => ({
              id: l.id,
              fileName: l.title,
              year: l.year || '2nd Year',
              branch: l.branch || 'CSE(AI&ML)',
              semester: l.semester,
              subject: l.subject,
              type: 'Lectures' as const,
              uploadedBy: l.faculty || 'Department Faculty',
              link: l.link,
            }))
          : null;

      setMaterials((prev) => {
        const docsPart = newDocs !== null ? newDocs : prev.filter((m) => m.type !== 'Lectures');
        const lecsPart = newLecs !== null ? newLecs : prev.filter((m) => m.type === 'Lectures');
        return [...docsPart, ...lecsPart];
      });
    } finally {
      setIsLoadingMaterials(false);
    }
  }, [isLoggedIn]);

  const buildAdminSupabaseHeaders = (withJson = false) => {
    const headers: Record<string, string> = {};
    if (withJson) headers['Content-Type'] = 'application/json';
    return headers;
  };

  // 3. Sync Coordinator Issues ONLY when Admin opens Issues tab (or Refresh)
  const syncAdminIssues = useCallback(async (force = false) => {
    if (!isLoggedIn) return;
    if (!force && loadedResourcesRef.current.issues) return;
    setIsLoadingIssues(true);
    setIssuesError(null);
    try {
      const res = await fetch('/api/issues', {
        cache: 'no-store',
        headers: buildAdminSupabaseHeaders(),
      });
      if (res.status === 401) {
        unauthorizedLogoutRef.current();
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success && Array.isArray(data.issues)) {
        loadedResourcesRef.current.issues = true;
        setAdminIssues(data.issues);
        setIssuesTableMissing(false);
      } else {
        setIssuesTableMissing(Boolean(data?.tableMissing));
        setIssuesError(data?.error || 'Could not load coordinator issues.');
      }
    } catch {
      setIssuesError('Unable to reach server to fetch issues.');
    } finally {
      setIsLoadingIssues(false);
    }
  }, [isLoggedIn]);

  // 3B. Sync Student Issues ONLY when Admin opens Students Issues tab (or Refresh)
  const syncAdminStudentIssues = useCallback(async (force = false) => {
    if (!isLoggedIn) return;
    if (!force && loadedResourcesRef.current.studentIssues) return;
    setIsLoadingStudentIssues(true);
    setStudentIssuesError(null);
    try {
      const res = await fetch('/api/student-issues', {
        cache: 'no-store',
        headers: buildAdminSupabaseHeaders(),
      });
      if (res.status === 401) {
        unauthorizedLogoutRef.current();
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success && Array.isArray(data.issues)) {
        loadedResourcesRef.current.studentIssues = true;
        setStudentIssues(data.issues);
        setStudentIssuesTableMissing(false);
      } else {
        setStudentIssuesTableMissing(Boolean(data?.tableMissing));
        setStudentIssuesError(data?.error || 'Could not load student issues.');
      }
    } catch {
      setStudentIssuesError('Unable to reach server to fetch student issues.');
    } finally {
      setIsLoadingStudentIssues(false);
    }
  }, [isLoggedIn]);

  // 3C. Sync Coordinator Login Logs (fetches strictly latest 10 logs only; older logs remain in DB)
  const syncCoordinatorLogs = useCallback(async (force = false) => {
    if (!isLoggedIn) return;
    if (!force && loadedResourcesRef.current.coordinatorLogs) return;
    setIsLoadingCoordinatorLogs(true);
    setCoordinatorLogsError(null);
    try {
      const res = await fetch('/api/coordinator-logs', {
        cache: 'no-store',
        headers: buildAdminSupabaseHeaders(),
      });
      if (res.status === 401) {
        unauthorizedLogoutRef.current();
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success && Array.isArray(data.logs)) {
        loadedResourcesRef.current.coordinatorLogs = true;
        setCoordinatorLogs(data.logs.slice(0, 10));
        setCoordinatorLogsTotalInDb(
          typeof data.totalInDatabase === 'number' ? data.totalInDatabase : data.logs.length
        );
        setCoordinatorLogsTableMissing(false);
      } else {
        setCoordinatorLogsTableMissing(Boolean(data?.tableMissing));
        setCoordinatorLogsError(data?.error || 'Could not load coordinator login logs.');
      }
    } catch {
      setCoordinatorLogsError('Unable to reach server to fetch coordinator login logs.');
    } finally {
      setIsLoadingCoordinatorLogs(false);
    }
  }, [isLoggedIn]);

  const handleDeleteCoordinatorLogsRange = () => {
    if (!logDeleteFromDate || !logDeleteToDate) {
      showToast('Please select both From Date and To Date.', 'error');
      return;
    }
    if (logDeleteFromDate > logDeleteToDate) {
      showToast('From Date cannot be after To Date.', 'error');
      return;
    }
    const fromBoundary = new Date(`${logDeleteFromDate}T00:00:00.000`).toISOString();
    const toBoundary = new Date(`${logDeleteToDate}T23:59:59.999`).toISOString();

    setDeleteConfirm({
      title: 'Delete Coordinator Login Logs',
      message: `Permanently delete all coordinator login logs from ${logDeleteFromDate} to ${logDeleteToDate} from the Supabase database?`,
      onConfirm: async () => {
        const res = await fetch(
          `/api/coordinator-logs?from=${encodeURIComponent(fromBoundary)}&to=${encodeURIComponent(toBoundary)}`,
          {
            method: 'DELETE',
            headers: buildAdminSupabaseHeaders(),
          }
        );
        const data = await res.json();
        if (res.ok && data?.success) {
          const count = typeof data.deletedCount === 'number' ? data.deletedCount : 0;
          showToast(`Deleted ${count} coordinator login log(s) from database!`, 'success');
          await syncCoordinatorLogs(true);
        } else {
          showToast(data?.error || 'Failed to delete logs from database.', 'error');
        }
      },
    });
  };

  // 3D. Sync Admin <-> Coordinator Messages ("Talking Coordinator")
  const syncCoordinatorMessages = useCallback(async (force = false) => {
    if (!isLoggedIn) return;
    if (!force && loadedResourcesRef.current.coordinatorMessages) return;
    setIsLoadingCoordinatorMessages(true);
    setCoordinatorMessagesError(null);
    try {
      const res = await fetch('/api/coordinator-messages?portal=admin', {
        cache: 'no-store',
        headers: buildAdminSupabaseHeaders(),
      });
      if (res.status === 401) {
        unauthorizedLogoutRef.current();
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success && Array.isArray(data.messages)) {
        loadedResourcesRef.current.coordinatorMessages = true;
        setCoordinatorMessages(data.messages);
        if (Array.isArray(data.coordinatorsList)) {
          setTalkCoordinators(data.coordinatorsList);
        }
        setSeenReceiptsSetupMissing(Boolean(data?.seenReceiptsSetupMissing));
        setCoordinatorMessagesTableMissing(false);
      } else {
        setCoordinatorMessagesTableMissing(Boolean(data?.tableMissing));
        setCoordinatorMessagesError(data?.error || 'Could not load coordinator messages.');
      }
    } catch {
      setCoordinatorMessagesError('Unable to reach server to fetch coordinator messages.');
    } finally {
      setIsLoadingCoordinatorMessages(false);
    }
  }, [isLoggedIn]);

  const handleSendCoordinatorMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sendingCoordinatorMsgRef.current || isSendingCoordinatorMessage) return;
    const cleanText = talkMessageText.trim();
    if (!cleanText) {
      showToast('Please write a message before sending.', 'error');
      return;
    }

    sendingCoordinatorMsgRef.current = true;
    setIsSendingCoordinatorMessage(true);
    setCoordinatorMessagesError(null);
    try {
      const allBranchCoords = coordinators.filter(
        (c) => c.year === talkTargetYear && isBranchMatch(c.branch, talkTargetBranch)
      );
      const activeBranchCoords = allBranchCoords.filter((c) => c.status !== 'Inactive');
      const matchedCoords = activeBranchCoords.length > 0 ? activeBranchCoords : allBranchCoords;
      const coordIds = matchedCoords.map((c) => c.id).join(',') || null;
      const coordNames =
        matchedCoords.map((c) => c.name).join(', ') || `${talkTargetBranch} Coordinator`;

      const res = await fetch('/api/coordinator-messages?portal=admin', {
        method: 'POST',
        headers: buildAdminSupabaseHeaders(true),
        body: JSON.stringify({
          portal: 'admin',
          year: talkTargetYear,
          branch: talkTargetBranch,
          coordinator_id: coordIds,
          coordinator_name: coordNames,
          message: cleanText,
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success && data.message) {
        loadedResourcesRef.current.coordinatorMessages = true;
        setCoordinatorMessages((prev) => [data.message, ...prev]);
        setTalkMessageText('');
        setCoordinatorMessagesTableMissing(false);
        broadcastCombinationSync(talkTargetYear, talkTargetBranch, 'messages');
        showToast(`✅ Message sent to ${talkTargetYear} • ${talkTargetBranch}!`, 'success');
      } else {
        setCoordinatorMessagesTableMissing(Boolean(data?.tableMissing));
        setCoordinatorMessagesError(data?.error || 'Failed to send message.');
        showToast(data?.error || 'Failed to send message.', 'error');
      }
    } catch {
      setCoordinatorMessagesError('Network error while sending message.');
      showToast('Network error while sending message.', 'error');
    } finally {
      sendingCoordinatorMsgRef.current = false;
      setIsSendingCoordinatorMessage(false);
    }
  };

  const handleMarkCoordinatorReplySeen = async (msgId: string) => {
    if (!msgId || isBusyMessageId || busyMessageIdsRef.current.has(msgId)) return;
    busyMessageIdsRef.current.add(msgId);
    setIsBusyMessageId(msgId);
    try {
      const res = await fetch('/api/coordinator-messages?portal=admin', {
        method: 'PATCH',
        headers: buildAdminSupabaseHeaders(true),
        body: JSON.stringify({ id: msgId, portal: 'admin' }),
      });
      const data = await res.json();
      if (res.ok && data?.success && data.message) {
        setCoordinatorMessages((prev) => prev.map((m) => (m.id === msgId ? data.message : m)));
        showToast('✅ Reply marked as Seen.', 'success');
      } else {
        showToast(data?.error || 'Failed to update message status.', 'error');
      }
    } catch {
      showToast('Network error while updating message status.', 'error');
    } finally {
      busyMessageIdsRef.current.delete(msgId);
      setIsBusyMessageId(null);
    }
  };

  const handleDeleteSingleCoordinatorMessage = (msg: CoordinatorMessage) => {
    setDeleteConfirm({
      title: 'Delete Message Permanently',
      message: `Permanently delete this message for ${msg.year} • ${msg.branch} from the Supabase database? The coordinator will no longer see it.`,
      onConfirm: async () => {
        const res = await fetch(`/api/coordinator-messages?id=${encodeURIComponent(msg.id)}`, {
          method: 'DELETE',
          headers: buildAdminSupabaseHeaders(),
        });
        const data = await res.json();
        if (res.ok && data?.success) {
          setCoordinatorMessages((prev) => prev.filter((m) => m.id !== msg.id));
          showToast('🗑️ Message permanently deleted from database!', 'success');
        } else {
          showToast(data?.error || 'Failed to delete message from database.', 'error');
        }
      },
    });
  };

  const handleDeleteBulkCoordinatorMessages = (scope: 'seen' | 'all') => {
    const yearQuery = talkFilterYear !== 'All' ? `&year=${encodeURIComponent(talkFilterYear)}` : '';
    const scopeLabel =
      scope === 'seen'
        ? `all Seen messages${talkFilterYear !== 'All' ? ` in ${talkFilterYear}` : ''}`
        : `ALL coordinator messages${talkFilterYear !== 'All' ? ` in ${talkFilterYear}` : ''}`;

    setDeleteConfirm({
      title: scope === 'seen' ? 'Delete Seen Messages' : 'Delete All Messages',
      message: `Permanently delete ${scopeLabel} from the Supabase database? This action cannot be undone.`,
      onConfirm: async () => {
        const res = await fetch(`/api/coordinator-messages?scope=${scope}${yearQuery}`, {
          method: 'DELETE',
          headers: buildAdminSupabaseHeaders(),
        });
        const data = await res.json();
        if (res.ok && data?.success) {
          const count = typeof data.deletedCount === 'number' ? data.deletedCount : 0;
          showToast(`🗑️ Permanently deleted ${count} message(s) from database!`, 'success');
          await syncCoordinatorMessages(true);
        } else {
          showToast(data?.error || 'Failed to delete messages from database.', 'error');
        }
      },
    });
  };

  // 4. Sync All Subjects ONLY when Manage by Year / Manage by Branch is clicked
  const syncAllSubjects = useCallback(async (force = false) => {
    if (!isLoggedIn) return;
    if (!force && loadedResourcesRef.current.subjects) return;
    try {
      const allSubjs = await fetchAllSubjectsFromSupabase();
      if (Array.isArray(allSubjs)) {
        loadedResourcesRef.current.subjects = true;
        const nextMap: Record<string, SubjectMeta[]> = {};
        const canonicalBranches = [...FIRST_YEAR_GROUPS, ...STANDARD_BRANCHES];
        allSubjs.forEach(({ year, branch, semester, subject }) => {
          const canonicalBranch =
            canonicalBranches.find((b) => isBranchMatch(b, branch)) || branch;
          const key = `${year}___${canonicalBranch}___${semester}`;
          if (!nextMap[key]) {
            nextMap[key] = [];
          }
          if (!nextMap[key].some((s) => s.title === subject.title)) {
            nextMap[key].push(subject);
          }
        });
        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem('notehub_custom_subjects_v1', JSON.stringify(nextMap));
            window.dispatchEvent(new Event('notehub_subjects_changed'));
          } catch {}
        }
        setAdminSubjectsVersion((v) => v + 1);
      }
    } catch {}
  }, [isLoggedIn]);

  const toggleIssueStatusByEndpoint = async <T extends { id: string; subject: string; admin_reply?: string | null }>(
    endpoint: '/api/issues' | '/api/student-issues',
    issue: T,
    nextStatus: 'Open' | 'Resolved',
    replyDrafts: Record<string, string>,
    setBusy: (id: string | null) => void,
    setList: React.Dispatch<React.SetStateAction<T[]>>,
    onClearDraft?: (id: string) => void
  ) => {
    const busyKey = `${endpoint}:${issue.id}`;
    if (busyIssueIdsRef.current.has(busyKey)) return;
    busyIssueIdsRef.current.add(busyKey);
    setBusy(issue.id);
    try {
      const draft = replyDrafts[issue.id];
      const finalReply = draft !== undefined ? draft : issue.admin_reply || '';
      const res = await fetch(endpoint, {
        method: 'PATCH',
        headers: buildAdminSupabaseHeaders(true),
        body: JSON.stringify({
          id: issue.id,
          status: nextStatus,
          admin_reply: finalReply,
        }),
      });
      if (res.status === 401) {
        unauthorizedLogoutRef.current();
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success && data.issue) {
        setList((prev) => prev.map((it) => (it.id === issue.id ? data.issue : it)));
        onClearDraft?.(issue.id);
        showToast(
          nextStatus === 'Resolved'
            ? `Issue "${issue.subject}" marked as Solved!`
            : `Issue "${issue.subject}" reopened.`
        );
      } else {
        showToast(data?.error || 'Failed to update issue status.', 'error');
      }
    } catch {
      showToast('Network error while updating issue.', 'error');
    } finally {
      busyIssueIdsRef.current.delete(busyKey);
      const nextRemaining = Array.from(busyIssueIdsRef.current)
        .find((k) => k.startsWith(`${endpoint}:`))
        ?.slice(endpoint.length + 1);
      setBusy(nextRemaining || null);
    }
  };

  const deleteSingleIssueByEndpoint = <T extends { id: string; subject: string }>(
    endpoint: '/api/issues' | '/api/student-issues',
    issue: T,
    warningTail: string,
    setList: React.Dispatch<React.SetStateAction<T[]>>
  ) => {
    setDeleteConfirm({
      title: 'Delete Issue',
      message: `Are you sure you want to delete "${issue.subject}" permanently from the database? ${warningTail}`,
      onConfirm: async () => {
        const res = await fetch(`${endpoint}?id=${encodeURIComponent(issue.id)}`, {
          method: 'DELETE',
          headers: buildAdminSupabaseHeaders(),
        });
        const data = await res.json();
        if (res.ok && data?.success) {
          setList((prev) => prev.filter((it) => it.id !== issue.id));
          showToast(`Issue "${issue.subject}" permanently deleted from database!`, 'success');
        } else {
          showToast(data?.error || 'Failed to delete issue from database.', 'error');
        }
      },
    });
  };

  const bulkDeleteIssuesByEndpoint = <T extends { status: 'Open' | 'Resolved' }>(
    endpoint: '/api/issues' | '/api/student-issues',
    list: T[],
    labelPrefix: string,
    mode: 'resolved' | 'all',
    setList: React.Dispatch<React.SetStateAction<T[]>>
  ) => {
    const targetCount =
      mode === 'resolved'
        ? list.filter((i) => i.status === 'Resolved').length
        : list.length;
    if (targetCount === 0) {
      showToast(mode === 'resolved' ? 'No solved issues to delete.' : 'No issues to delete.', 'error');
      return;
    }
    setDeleteConfirm({
      title: mode === 'resolved' ? `Delete ${targetCount} Solved Issue(s)` : `Delete All ${targetCount} Issue(s)`,
      message:
        mode === 'resolved'
          ? `Delete all ${targetCount} solved ${labelPrefix} issue(s) permanently from database?`
          : `Delete ALL ${targetCount} ${labelPrefix} issue(s) permanently from database?`,
      onConfirm: async () => {
        const res = await fetch(`${endpoint}?mode=${mode}`, {
          method: 'DELETE',
          headers: buildAdminSupabaseHeaders(),
        });
        const data = await res.json();
        if (res.ok && data?.success) {
          setList((prev) =>
            mode === 'all' ? [] : prev.filter((it) => it.status !== 'Resolved')
          );
          showToast(
            mode === 'all'
              ? 'All issues permanently deleted from database!'
              : 'All solved issues permanently deleted from database!',
            'success'
          );
        } else {
          showToast(data?.error || 'Failed to delete issues.', 'error');
        }
      },
    });
  };

  const handleToggleResolveIssue = (issue: CoordinatorIssue, nextStatus: 'Open' | 'Resolved') =>
    toggleIssueStatusByEndpoint(
      '/api/issues',
      issue,
      nextStatus,
      issueReplyDrafts,
      setIssueBusyId,
      setAdminIssues,
      (id) =>
        setIssueReplyDrafts((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        })
    );

  const handleDeleteSingleIssue = (issue: CoordinatorIssue) =>
    deleteSingleIssueByEndpoint(
      '/api/issues',
      issue,
      `Once deleted, it will no longer appear for ${issue.coordinator_name} or Admin.`,
      setAdminIssues
    );

  const handleBulkDeleteIssues = (mode: 'resolved' | 'all') =>
    bulkDeleteIssuesByEndpoint('/api/issues', adminIssues, 'coordinator', mode, setAdminIssues);

  const handleToggleResolveStudentIssue = (issue: StudentIssue, nextStatus: 'Open' | 'Resolved') =>
    toggleIssueStatusByEndpoint(
      '/api/student-issues',
      issue,
      nextStatus,
      studentIssueReplyDrafts,
      setStudentIssueBusyId,
      setStudentIssues,
      (id) =>
        setStudentIssueReplyDrafts((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        })
    );

  const handleDeleteSingleStudentIssue = (issue: StudentIssue) =>
    deleteSingleIssueByEndpoint(
      '/api/student-issues',
      issue,
      `Submitted by ${issue.student_name} (${issue.year} • ${issue.branch}).`,
      setStudentIssues
    );

  const handleBulkDeleteStudentIssues = (mode: 'resolved' | 'all') =>
    bulkDeleteIssuesByEndpoint('/api/student-issues', studentIssues, 'student', mode, setStudentIssues);

  useEffect(() => {
    let active = true;
    const verifyAdminSession = (isBfcacheRestore = false) => {
      fetch('/api/admin/auth', { cache: 'no-store' })
        .then((res) => res.json())
        .then((data) => {
          if (!active) return;
          if (data && data.authenticated) {
            setIsLoggedIn(true);
            if (data.adminId) {
              setStoredAdminId(data.adminId);
              try {
                localStorage.setItem('notehub_admin_id', data.adminId);
              } catch {}
            }
          } else if (isBfcacheRestore) {
            setIsLoggedIn(false);
          }
          setAuthChecked(true);
        })
        .catch(() => {
          if (active) setAuthChecked(true);
        });
    };

    verifyAdminSession(false);

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        verifyAdminSession(true);
      }
    };
    window.addEventListener('pageshow', handlePageShow);

    // Clear any legacy secret keys/URLs from browser localStorage so nothing sensitive is inspectable
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem('notehub_supabase_url');
        localStorage.removeItem('notehub_supabase_anon_key');
        localStorage.removeItem('notehub_gdrive_webhook_url');
        localStorage.removeItem('notehub_gdrive_folder_id');
      } catch {}
    }

    return () => {
      active = false;
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  // Sequential Cascading Filters (Year -> Branch -> Semester -> Subject)
  const [typeFilter, setTypeFilter] = useState<'All' | 'Notes' | 'PYQs' | 'Lab Manual' | 'Lectures'>('All');
  const [yearFilter, setYearFilter] = useState<string>('All');
  const [branchFilter, setBranchFilter] = useState<string>('All');
  const [semesterFilter, setSemesterFilter] = useState<string>('All');
  const [subjectFilter, setSubjectFilter] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedMaterialIds, setSelectedMaterialIds] = useState<string[]>([]);
  const [isBulkDownloading, setIsBulkDownloading] = useState<boolean>(false);
  const [bulkDownloadProgress, setBulkDownloadProgress] = useState<string>('');
  const isBulkDownloadingRef = useRef<boolean>(false);
  const [showAllUnfiltered, setShowAllUnfiltered] = useState<boolean>(false);

  // Edit Note Name State
  const [editingMaterial, setEditingMaterial] = useState<AdminMaterial | null>(null);
  const [editMaterialName, setEditMaterialName] = useState<string>('');

  // Admin Upload Form State (Allows Admin to upload for any Year, Branch, Semester, and Subject)
  const [uploadYear, setUploadYear] = useState<YearOption | ''>('');
  const [uploadBranch, setUploadBranch] = useState<BranchOption | ''>('');
  const [uploadSemester, setUploadSemester] = useState<SemesterOption | ''>('');
  const [uploadSubject, setUploadSubject] = useState<string>('');
  const [uploadType, setUploadType] = useState<'Notes' | 'PYQ' | 'Lab Manual' | 'Lectures' | ''>('');
  const [uploadDisplayTitle, setUploadDisplayTitle] = useState<string>('');
  const [uploadLectureLink, setUploadLectureLink] = useState<string>('');
  const [uploadOwnerName, setUploadOwnerName] = useState<string>('Department Faculty');
  const [selectedUploadFile, setSelectedUploadFile] = useState<File | null>(null);
  const [isUploadingMaterial, setIsUploadingMaterial] = useState<boolean>(false);
  const isUploadingMaterialRef = useRef(false);
  const isSavingCoordRef = useRef(false);
  const isUpdatingPasswordRef = useRef(false);
  const [adminUploadProgress, setAdminUploadProgress] = useState<UploadProgressInfo | null>(null);
  const uploadFileInputRef = useRef<HTMLInputElement>(null);
  const recentServerOffsetRef = useRef<number>(0);
  const recentMaterialsSeqRef = useRef<number>(0);
  const recentMaterialsAbortRef = useRef<AbortController | null>(null);

  // Coordinators List State (Populated strictly after authenticated Admin verification)
  const [coordinators, setCoordinators] = useState<CoordinatorItem[]>([]);

  // 5. Sync Coordinators ONLY when Coordinators / Manage by Year / Manage by Branch is clicked
  const syncCoordinators = useCallback(async (force = false) => {
    if (!isLoggedIn) return;
    if (!force && loadedResourcesRef.current.coordinators) return;
    setIsLoadingCoordinators(true);
    try {
      const res = await fetch('/api/coordinators', { cache: 'no-store' });
      if (res.status === 401) {
        unauthorizedLogoutRef.current();
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success && Array.isArray(data.coordinators)) {
        loadedResourcesRef.current.coordinators = true;
        setCoordinators(data.coordinators);
        saveStoredCoordinators(data.coordinators);
      }
    } catch {
      // Ignore error
    } finally {
      setIsLoadingCoordinators(false);
    }
  }, [isLoggedIn]);

  // Interactive Modals and Popups State
  const [previewMaterial, setPreviewMaterial] = useState<AdminMaterial | null>(null);
  const [isAddCoordOpen, setIsAddCoordOpen] = useState(false);
  const [editingCoord, setEditingCoord] = useState<CoordinatorItem | null>(null);
  const [isSavingCoord, setIsSavingCoord] = useState(false);
  const [coordModalError, setCoordModalError] = useState<string | null>(null);
  const [coordForm, setCoordForm] = useState({
    name: '',
    mobile_number: '',
    branch: 'CSE(AI&ML)',
    year: '2nd Year',
    password: '',
    status: 'Active' as 'Active' | 'Inactive'
  });
  const [showCoordPassword, setShowCoordPassword] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const [isSavingMaterialEdit, setIsSavingMaterialEdit] = useState(false);
  const [isSavingAdminSubjectEdit, setIsSavingAdminSubjectEdit] = useState(false);
  const [toast, setToast] = useState<{ message: string; type?: 'success' | 'info' | 'error' } | null>(null);

  // Server Env Health & Test States (zero credentials stored or shown in client)
  const [isSupabaseTesting, setIsSupabaseTesting] = useState(false);

  // Close Admin Profile menu on outside click/tap
  useEffect(() => {
    function handleClickOutside(event: Event) {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target as Node)) {
        setShowProfileMenu(false);
      }
    }
    if (showProfileMenu) {
      document.addEventListener('pointerdown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside);
    };
  }, [showProfileMenu]);

  // Dynamic available branches for Coordinator modal (Only the 7 approved branches)
  const modalAvailableBranches = useMemo(() => {
    if (coordForm.year === '1st Year') {
      return ['ABCD Group', 'EFGH Group'];
    }
    return [
      'CSE(AI&ML)',
      'Petroleum Engineering',
      'Chemical Engineering',
      'Civil Engineering',
      'Mechanical Engineering',
      'Electrical Engineering',
      'Electronics & Communication Engineering',
    ];
  }, [coordForm.year]);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedScriptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const adminLoggingOutRef = useRef(false);
  const adminDeleteInFlightRef = useRef(false);
  const allMatchedLecturesRef = useRef<AdminMaterial[]>([]);
  const recentLecturesOffsetRef = useRef(0);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (copiedScriptTimerRef.current) {
        clearTimeout(copiedScriptTimerRef.current);
        copiedScriptTimerRef.current = null;
      }
    };
  }, []);

  // Helper for Floating Toast Notifications
  const showToast = (message: string, type: 'success' | 'info' | 'error' = 'success') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, type });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  };

  // Google Drive Multi-Drive Server Registry State (never exposes secret URLs or Folder IDs in UI/Inspect)
  const [driveServerConfigured, setDriveServerConfigured] = useState(false);
  const [driveList, setDriveList] = useState<
    Array<{ id: string; name: string; source: 'env' | 'database'; hasCustomFolder: boolean; isActive: boolean }>
  >([]);
  const [driveQuotas, setDriveQuotas] = useState<DriveStorageQuotaItem[]>([]);
  const [isLoadingDriveQuotas, setIsLoadingDriveQuotas] = useState(false);
  const [driveQuotaError, setDriveQuotaError] = useState<string | null>(null);
  const [nextEnvSlotNumber, setNextEnvSlotNumber] = useState<number>(2);
  const [driveSchemaNeedsMigration, setDriveSchemaNeedsMigration] = useState(false);
  const [isSwitchingDriveId, setIsSwitchingDriveId] = useState<string | null>(null);
  const [isAddDriveModalOpen, setIsAddDriveModalOpen] = useState(false);
  const [addDriveMode, setAddDriveMode] = useState<'env' | 'vault'>('env');
  const [newDriveForm, setNewDriveForm] = useState({
    name: '',
    webhookUrl: '',
    folderId: '',
    setActive: true,
  });
  const [isSavingNewDrive, setIsSavingNewDrive] = useState(false);
  const [addDriveError, setAddDriveError] = useState<string | null>(null);
  const [isGdriveTesting, setIsGdriveTesting] = useState(false);
  const [testingDriveId, setTestingDriveId] = useState<string | null>(null);
  const [gdriveTestResult, setGdriveTestResult] = useState<{ success: boolean; message: string; fileUrl?: string } | null>(null);
  const [showScriptCode, setShowScriptCode] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);

  // Sync live Google Drive storage quota (Total / Used / Free) alongside multi-drive registry
  const syncDriveStorageQuotas = useCallback(async (force = false) => {
    if (!isLoggedIn || typeof window === 'undefined') return;
    if (!force && loadedResourcesRef.current.driveQuotas) return;
    setIsLoadingDriveQuotas(true);
    setDriveQuotaError(null);
    try {
      const res = await fetch('/api/admin/config?includeQuota=1', { cache: 'no-store' });
      if (res.status === 401) {
        unauthorizedLogoutRef.current();
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        loadedResourcesRef.current.drives = true;
        loadedResourcesRef.current.driveQuotas = true;
        setDriveServerConfigured(Boolean(data.configured));
        setDriveList(Array.isArray(data.drives) ? data.drives : []);
        if (typeof data.nextEnvSlotNumber === 'number') {
          setNextEnvSlotNumber(data.nextEnvSlotNumber);
        }
        setDriveSchemaNeedsMigration(Boolean(data.schemaNeedsMigration));
        setDriveQuotas(Array.isArray(data.driveQuotas) ? data.driveQuotas : []);
      } else {
        setDriveQuotaError(data?.error || `Failed to load Google Drive storage info (HTTP ${res.status}).`);
      }
    } catch {
      setDriveQuotaError('Network error while fetching Google Drive storage space.');
    } finally {
      setIsLoadingDriveQuotas(false);
    }
  }, [isLoggedIn]);

  // Sync Google Drive multi-drive registry ONLY when Upload Material or Statistics is clicked (or Refresh)
  const syncDriveRegistry = useCallback(async (force = false) => {
    if (!isLoggedIn || typeof window === 'undefined') return;
    if (!force && loadedResourcesRef.current.drives) return;
    try {
      const res = await fetch('/api/admin/config', { cache: 'no-store' });
      if (res.status === 401) {
        unauthorizedLogoutRef.current();
        return;
      }
      const data = await res.json();
      if (data?.success !== undefined) {
        loadedResourcesRef.current.drives = true;
        const configured = Boolean(data.configured);
        setDriveServerConfigured(configured);
        setDriveList(Array.isArray(data.drives) ? data.drives : []);
        if (typeof data.nextEnvSlotNumber === 'number') {
          setNextEnvSlotNumber(data.nextEnvSlotNumber);
        }
        setDriveSchemaNeedsMigration(Boolean(data.schemaNeedsMigration));
        localStorage.setItem('notebase_gdrive_server_configured', configured ? 'true' : 'false');
      }
    } catch {}
  }, [isLoggedIn]);

  // Live counts helper: uses loaded materials/coordinators if fetched, otherwise lightweight summary counts
  const liveCounts = useMemo(() => {
    if (hasSyncedAllMaterials) {
      const notes = materials.filter((m) => m.type === 'Notes').length;
      const pyqs = materials.filter((m) => m.type === 'PYQs').length;
      const labManuals = materials.filter((m) => m.type === 'Lab Manual').length;
      const lectures = materials.filter((m) => m.type === 'Lectures').length;
      return {
        notes,
        pyqs,
        labManuals,
        lectures,
        totalFiles: materials.length,
        years: {
          '1st Year': materials.filter((m) => m.year?.includes('1st')).length,
          '2nd Year': materials.filter((m) => m.year?.includes('2nd')).length,
          '3rd Year': materials.filter((m) => m.year?.includes('3rd')).length,
          '4th Year': materials.filter((m) => m.year?.includes('4th')).length,
        },
      };
    }
    return {
      notes: dashboardSummary?.notes ?? 0,
      pyqs: dashboardSummary?.pyqs ?? 0,
      labManuals: dashboardSummary?.labManuals ?? 0,
      lectures: dashboardSummary?.lectures ?? 0,
      totalFiles: dashboardSummary?.totalFiles ?? 0,
      years: dashboardSummary?.years ?? {
        '1st Year': 0,
        '2nd Year': 0,
        '3rd Year': 0,
        '4th Year': 0,
      },
    };
  }, [hasSyncedAllMaterials, materials, dashboardSummary]);

  const liveCoordinatorsCount = loadedResourcesRef.current.coordinators
    ? coordinators.length
    : (dashboardSummary?.coordinators ?? 0);

  const liveOpenIssuesCount = loadedResourcesRef.current.issues
    ? adminIssues.filter((i) => i.status === 'Open').length
    : (dashboardSummary?.openIssues ?? 0);

  const liveOpenStudentIssuesCount = loadedResourcesRef.current.studentIssues
    ? studentIssues.filter((i) => i.status === 'Open').length
    : (dashboardSummary?.openStudentIssues ?? 0);

  const handleSetActiveDrive = async (driveId: string, driveName: string) => {
    setIsSwitchingDriveId(driveId);
    setGdriveTestResult(null);
    try {
      const res = await fetch('/api/admin/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set-active', driveId }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        await syncDriveRegistry(true);
        setDriveQuotas((prev) => prev.map((d) => ({ ...d, isActive: d.id === driveId })));
        showToast(`✅ New uploads will now go to "${driveName}"!`, 'success');
      } else {
        if (data?.schemaNeedsMigration) setDriveSchemaNeedsMigration(true);
        showToast(`⚠️ ${data?.error || 'Could not switch active upload drive.'}`, 'error');
      }
    } catch {
      showToast('Network error while switching active Google Drive.', 'error');
    } finally {
      setIsSwitchingDriveId(null);
    }
  };

  const handleAddNewDriveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingNewDrive) return;
    setAddDriveError(null);

    const trimmedName = newDriveForm.name.trim();
    const trimmedUrl = newDriveForm.webhookUrl.trim();
    const trimmedFolder = newDriveForm.folderId.trim();

    if (!trimmedName) {
      setAddDriveError('Please enter a Drive Name (e.g. Drive 2).');
      return;
    }
    if (!trimmedUrl.startsWith('https://script.google.com/') || trimmedUrl.includes('/edit') || trimmedUrl.endsWith('/dev') || !trimmedUrl.endsWith('/exec')) {
      setAddDriveError('Paste the deployed Web App URL starting with https://script.google.com/ and ending with /exec (not /edit or /dev).');
      return;
    }

    setIsSavingNewDrive(true);
    try {
      const res = await fetch('/api/admin/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add-drive',
          name: trimmedName,
          webhookUrl: trimmedUrl,
          folderId: trimmedFolder,
          setActive: newDriveForm.setActive,
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setNewDriveForm({ name: '', webhookUrl: '', folderId: '', setActive: true });
        setAddDriveError(null);
        setGdriveTestResult(null);
        setIsAddDriveModalOpen(false);
        loadedResourcesRef.current.driveQuotas = false;
        await syncDriveStorageQuotas(true);
        showToast(`✅ "${trimmedName}" added securely on server!`, 'success');
      } else {
        if (data?.schemaNeedsMigration) setDriveSchemaNeedsMigration(true);
        const errMsg = data?.error || 'Could not add new Google Drive.';
        setAddDriveError(errMsg);
        showToast(`⚠️ ${errMsg}`, 'error');
      }
    } catch {
      const netMsg = 'Network error while adding Google Drive.';
      setAddDriveError(netMsg);
      showToast(netMsg, 'error');
    } finally {
      setIsSavingNewDrive(false);
    }
  };

  const handleRemoveDbDrive = (driveId: string, driveName: string) => {
    setDeleteConfirm({
      title: 'Disconnect Google Drive',
      message: `Remove "${driveName}" from active upload configuration? Existing files already stored in "${driveName}" will remain readable for students and coordinators.`,
      onConfirm: async () => {
        const res = await fetch('/api/admin/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'remove-drive', driveId }),
        });
        const data = await res.json();
        if (res.ok && data?.success) {
          loadedResourcesRef.current.driveQuotas = false;
          await syncDriveStorageQuotas(true);
          showToast(`Removed "${driveName}" from upload rotation.`, 'success');
        } else {
          showToast(data?.error || 'Failed to remove drive.', 'error');
        }
      },
    });
  };

  const copyWithToast = async (text: string, successMessage: string, toastType: 'success' | 'info' = 'success') => {
    const ok = await copyToClipboard(text);
    if (ok) {
      showToast(successMessage, toastType);
    } else {
      showToast('Clipboard copy is unsupported in this browser context.', 'error');
    }
    return ok;
  };

  const handleCopyMultiDriveSql = () => {
    const sql = `alter table public.admin_credentials add column if not exists active_drive_id text;\nalter table public.admin_credentials add column if not exists gdrive_drives jsonb default '[]'::jsonb;`;
    void copyWithToast(sql, '📋 Multi-Drive SQL copied to clipboard!', 'success');
  };

  // Test Supabase Connection & Table Availability (via Server Env Variables)
  const handleTestSupabaseConnection = async (silentToast = false) => {
    setIsSupabaseTesting(true);
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      const data = await res.json();
      loadedResourcesRef.current.status = true;
      setSupabaseHealth({
        checked: true,
        connected: Boolean(data.connected),
        error: data.error || null
      });
      if (data?.googleDrive?.configured !== undefined) {
        const driveOk = Boolean(data.googleDrive.configured);
        setDriveServerConfigured(driveOk);
        if (typeof window !== 'undefined') {
          localStorage.setItem('notebase_gdrive_server_configured', driveOk ? 'true' : 'false');
        }
      }
      if (!silentToast) {
        if (data.connected) {
          showToast('✅ Supabase database is connected via Server Env Variables!', 'success');
        } else {
          showToast(`⚠️ Supabase: ${data.error || 'Connection failed'}`, 'error');
        }
      }
    } catch {
      if (!silentToast) {
        showToast('⚠️ Could not run Supabase connection check.', 'error');
      }
    } finally {
      setIsSupabaseTesting(false);
    }
  };

  const handleTestSupabaseConnectionRef = useRef(handleTestSupabaseConnection);
  handleTestSupabaseConnectionRef.current = handleTestSupabaseConnection;

  // STRICT ON-CLICK DATA LOADER: Fetches ONLY the clicked Admin section's data once (saves DB load!)
  useEffect(() => {
    if (!isLoggedIn) return;
    if (activeNav === 'Dashboard') {
      if (!loadedResourcesRef.current.summary) {
        syncDashboardSummary(true);
      }
      if (loadedResourcesRef.current.materials && !loadedResourcesRef.current.summary) {
        syncAllMaterials(true);
      }
    } else if (activeNav === 'Coordinators') {
      syncCoordinators();
    } else if (activeNav === 'Issues') {
      syncAdminIssues();
    } else if (activeNav === 'Student Issues') {
      syncAdminStudentIssues();
    } else if (activeNav === 'Talking Coordinator') {
      syncCoordinatorMessages(true);
      syncCoordinators();
    } else if (activeNav === 'Coordinator Login Logs') {
      syncCoordinatorLogs();
    } else if (activeNav === 'Manage by Year' || activeNav === 'Manage by Branch') {
      if (!loadedResourcesRef.current.summary) {
        syncDashboardSummary();
      }
      syncCoordinators();
      syncAllSubjects();
    } else if (activeNav === 'Upload Material') {
      syncDriveRegistry();
    } else if (activeNav === 'Statistics') {
      syncDriveStorageQuotas();
      syncAllMaterials();
      syncCoordinators();
      if (!loadedResourcesRef.current.status) {
        handleTestSupabaseConnectionRef.current(true);
      }
    }
  }, [
    activeNav,
    isLoggedIn,
    syncDashboardSummary,
    syncCoordinators,
    syncAdminIssues,
    syncAdminStudentIssues,
    syncCoordinatorMessages,
    syncCoordinatorLogs,
    syncAllMaterials,
    syncAllSubjects,
    syncDriveRegistry,
    syncDriveStorageQuotas,
  ]);

  // Refresh Talking Coordinator feed when Admin returns to an active visible tab (15s cooldown saves server hits)
  useEffect(() => {
    if (!isLoggedIn || activeNav !== 'Talking Coordinator') return;
    let lastRefreshAt = Date.now();
    const refreshIfVisible = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastRefreshAt < 15_000) return;
      lastRefreshAt = now;
      syncCoordinatorMessages(true);
    };
    window.addEventListener('focus', refreshIfVisible);
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      window.removeEventListener('focus', refreshIfVisible);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [isLoggedIn, activeNav, syncCoordinatorMessages]);

  // Copy SQL to create coordinators table
  const handleCopyCoordinatorsSql = () => {
    const sql = `-- Run this in Supabase Dashboard -> SQL Editor -> New Query -> Run\ncreate table if not exists public.coordinators (\n  id text primary key,\n  name text not null,\n  branch text not null,\n  year text not null,\n  password text not null default '',\n  initials text default '',\n  mobile_number text default '',\n  status text not null default 'Active',\n  active_session_id text,\n  session_expires_at timestamp with time zone,\n  created_at timestamp with time zone default timezone('utc'::text, now()) not null\n);\n\nalter table public.coordinators add column if not exists password text not null default '';\nalter table public.coordinators add column if not exists initials text default '';\nalter table public.coordinators add column if not exists mobile_number text default '';\nalter table public.coordinators add column if not exists status text not null default 'Active';\nalter table public.coordinators add column if not exists active_session_id text;\nalter table public.coordinators add column if not exists session_expires_at timestamp with time zone;\n\ncreate index if not exists idx_coordinators_lookup on public.coordinators(year, branch);\n\nalter table public.coordinators enable row level security;\n\ndrop policy if exists "Allow all for coordinators" on public.coordinators;\ndrop policy if exists "Deny anon for coordinators" on public.coordinators;\ncreate policy "Deny anon for coordinators" on public.coordinators for all to anon, authenticated using (false) with check (false);`;
    void copyWithToast(sql, '📋 SQL for "coordinators" table copied to clipboard!', 'success');
  };

  // Test Google Drive Upload (Active Drive or a specific selected Drive slot)
  const handleTestGoogleDriveUpload = async (targetDriveId?: string) => {
    if (!driveServerConfigured && !isGoogleDriveConfigured()) {
      showToast('Google Drive is not configured in Vercel/server environment variables.', 'error');
      return;
    }
    setIsGdriveTesting(true);
    setTestingDriveId(targetDriveId || null);
    setGdriveTestResult(null);

    try {
      const testContent = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\nxref\n0 4\ntrailer\n<< /Root 1 0 R >>\n%%EOF';
      const testFile = new File([testContent], `test_drive_connection_${Date.now()}.pdf`, { type: 'application/pdf' });
      
      const res = await uploadPdfToGoogleDrive(testFile, undefined, targetDriveId);
      if (res.success && res.fileUrl) {
        const usedLabel = res.driveUsedName || 'Active Google Drive';
        // Clean up temporary test PDF from the exact Drive tested so test runs leave zero orphan files behind
        let cleanedUp = false;
        if (res.fileId) {
          try {
            const delRes = await fetch('/api/upload-drive', {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                fileId: res.fileId,
                driveId: res.driveUsedId || targetDriveId || undefined,
              }),
            });
            const delData = await delRes.json().catch(() => ({}));
            cleanedUp = Boolean(delRes.ok && delData?.deleted);
          } catch {}
        }
        setGdriveTestResult({
          success: true,
          message: cleanedUp
            ? `Connection verified! Test PDF uploaded & removed cleanly on "${usedLabel}" (Direct 500 MB Ready).`
            : `Connection verified! Test PDF uploaded to "${usedLabel}" (Direct 500 MB Ready).`,
          ...(cleanedUp ? {} : { fileUrl: res.fileUrl }),
        });
        showToast(`Google Drive "${usedLabel}" verified successfully!`, 'success');
      } else {
        setGdriveTestResult({
          success: false,
          message: res.error || 'Upload failed. Check if Web App access is set to "Anyone" and script is authorized.'
        });
        showToast('Google Drive connection failed.', 'error');
      }
    } catch (err: unknown) {
      setGdriveTestResult({
        success: false,
        message: err instanceof Error && err.message ? err.message : 'Error communicating with Google Drive Web App'
      });
      showToast('Error testing Google Drive connection.', 'error');
    } finally {
      setIsGdriveTesting(false);
      setTestingDriveId(null);
    }
  };

  // Copy Google Apps Script code to clipboard
  const handleCopyScriptCode = () => {
    void copyWithToast(GOOGLE_APPS_SCRIPT_TEMPLATE, 'Google Apps Script code copied to clipboard!', 'success').then(
      (ok) => {
        if (ok) {
          setCopiedScript(true);
          if (copiedScriptTimerRef.current) clearTimeout(copiedScriptTimerRef.current);
          copiedScriptTimerRef.current = setTimeout(() => {
            setCopiedScript(false);
            copiedScriptTimerRef.current = null;
          }, 3000);
        }
      }
    );
  };

  // 1. Available branches dynamically computed based on selected Year (7 approved branches)
  const availableBranches = useMemo(() => {
    if (yearFilter === '1st Year') {
      return ['ABCD Group', 'EFGH Group'];
    }
    return [
      'CSE(AI&ML)',
      'Petroleum Engineering',
      'Chemical Engineering',
      'Civil Engineering',
      'Mechanical Engineering',
      'Electrical Engineering',
      'Electronics & Communication Engineering',
    ];
  }, [yearFilter]);

  // 2. Available semesters dynamically computed based on selected Year
  const availableSemesters = useMemo(() => {
    if (yearFilter === '1st Year') return ['Semester 1', 'Semester 2'];
    if (yearFilter === '2nd Year') return ['Semester 3', 'Semester 4'];
    if (yearFilter === '3rd Year') return ['Semester 5', 'Semester 6'];
    if (yearFilter === '4th Year') return ['Semester 7', 'Semester 8'];
    return [];
  }, [yearFilter]);

  // 3. Available subjects dynamically computed based on Year + Branch + Semester
  const availableSubjects = useMemo(() => {
    void adminSubjectsVersion;
    if (semesterFilter === 'All') return [];
    
    const subjectSet = new Set<string>();

    // Try to get canonical subjects from notes data
    if (yearFilter !== 'All' && branchFilter !== 'All') {
      try {
        const subs = getSubjectsFor(
          yearFilter as YearOption,
          branchFilter as BranchOption,
          semesterFilter as SemesterOption
        );
        if (subs && subs.length > 0) {
          subs.forEach(s => subjectSet.add(s.title));
        }
      } catch {
        // fallback
      }
    }

    // Add subjects from loaded materials matching current filters
    [...materials, ...recentMaterials].forEach(m => {
      const matchYear = yearFilter === 'All' || m.year.replace(' Year', '') === yearFilter.replace(' Year', '');
      const matchBranch = branchFilter === 'All' || isBranchMatch(m.branch, branchFilter);
      const matchSem = !m.semester || m.semester === semesterFilter;
      if (matchYear && matchBranch && matchSem && m.subject) {
        subjectSet.add(m.subject);
      }
    });

    return Array.from(subjectSet);
  }, [yearFilter, branchFilter, semesterFilter, materials, recentMaterials, adminSubjectsVersion]);

  // Sync subjects ONLY for the chosen (Year, Branch, Semester) so 4th dropdown shows cloud subjects without fetching files
  useEffect(() => {
    if (!isLoggedIn || activeNav !== 'All Materials') return;
    if (yearFilter === 'All' || branchFilter === 'All' || semesterFilter === 'All') return;
    fetchSubjectsFromSupabase(
      yearFilter as YearOption,
      branchFilter as BranchOption,
      semesterFilter as SemesterOption
    )
      .then((cloudSubjs) => {
        if (Array.isArray(cloudSubjs)) {
          saveSubjectsFor(
            yearFilter as YearOption,
            branchFilter as BranchOption,
            semesterFilter as SemesterOption,
            cloudSubjs
          );
          setAdminSubjectsVersion((v) => v + 1);
        }
      })
      .catch(() => {});
  }, [isLoggedIn, activeNav, yearFilter, branchFilter, semesterFilter]);

  const areAllFourFiltersSelected =
    yearFilter !== 'All' &&
    branchFilter !== 'All' &&
    semesterFilter !== 'All' &&
    subjectFilter !== 'All';

  const canFetchMaterials =
    areAllFourFiltersSelected || searchQuery.trim().length > 0 || showAllUnfiltered;

  // Paginated 5-by-5 Recent Materials loader for All Materials view (never scans whole DB upfront!)
  const fetchRecentMaterialsPage = useCallback(
    async (opts?: { reset?: boolean; offsetOverride?: number }) => {
      if (!isLoggedIn) return;
      const reset = opts?.reset ?? false;
      const requestSeq = ++recentMaterialsSeqRef.current;
      if (recentMaterialsAbortRef.current) {
        recentMaterialsAbortRef.current.abort();
      }
      const controller = new AbortController();
      recentMaterialsAbortRef.current = controller;

      const offset = reset ? 0 : (opts?.offsetOverride ?? recentServerOffsetRef.current);
      if (reset) {
        recentServerOffsetRef.current = 0;
        recentLecturesOffsetRef.current = 0;
        allMatchedLecturesRef.current = [];
        setRecentMaterials([]);
        setHasMoreRecent(false);
        setIsLoadingRecent(true);
      } else {
        setIsLoadingMoreRecent(true);
      }

      try {
        if (typeFilter === 'Lectures') {
          let lecRows: LectureRecord[] | null = null;
          if (isSupabaseConfigured()) {
            try {
              const directRows = await fetchLecturesFromSupabase(
                yearFilter !== 'All' ? yearFilter : undefined,
                branchFilter !== 'All' ? branchFilter : undefined,
                semesterFilter !== 'All' ? semesterFilter : undefined,
                subjectFilter !== 'All' ? subjectFilter : undefined
              );
              if (Array.isArray(directRows)) {
                lecRows = directRows;
              }
            } catch {}
          }
          if (requestSeq !== recentMaterialsSeqRef.current) return;

          if (lecRows === null) {
            const lq = new URLSearchParams();
            if (yearFilter !== 'All') lq.set('year', yearFilter);
            if (branchFilter !== 'All') lq.set('branch', branchFilter);
            if (semesterFilter !== 'All') lq.set('semester', semesterFilter);
            if (subjectFilter !== 'All') lq.set('subject', subjectFilter);

            const res = await fetch(`/api/lectures${lq.toString() ? `?${lq.toString()}` : ''}`, {
              cache: 'no-store',
              signal: controller.signal,
            });
            const data = await res.json();
            if (requestSeq !== recentMaterialsSeqRef.current) return;
            if (res.status === 401) {
              unauthorizedLogoutRef.current();
              return;
            }
            if (!res.ok || !data?.success || !Array.isArray(data.lectures)) {
              if (reset) setRecentMaterials([]);
              setHasMoreRecent(false);
              showToast(data?.error || 'Failed to load lectures.', 'error');
              return;
            }
            lecRows = data.lectures;
          }

          const resolvedLecs = lecRows ?? [];
          const qStr = searchQuery.trim().toLowerCase();
          const allMatched: AdminMaterial[] = resolvedLecs
            .filter((l) => {
              if (!qStr) return true;
              return (
                String(l.title || '').toLowerCase().includes(qStr) ||
                String(l.subject || '').toLowerCase().includes(qStr) ||
                String(l.faculty || '').toLowerCase().includes(qStr)
              );
            })
            .map((l) => ({
              id: l.id,
              fileName: l.title,
              year: l.year || '2nd Year',
              branch: l.branch || 'CSE(AI&ML)',
              semester: l.semester,
              subject: l.subject,
              type: 'Lectures' as const,
              uploadedBy: l.faculty || 'Department Faculty',
              link: l.link,
            }));
          const nextSlice = allMatched.slice(offset, offset + 5);
          recentServerOffsetRef.current = offset + nextSlice.length;
          setHasMoreRecent(allMatched.length > offset + 5);
          if (reset) {
            setRecentMaterials(nextSlice);
          } else {
            setRecentMaterials((prev) => {
              const seen = new Set(prev.map((p) => p.id));
              return [...prev, ...nextSlice.filter((m) => !seen.has(m.id))];
            });
          }
          return;
        }

        const q = new URLSearchParams({
          limit: '5',
          offset: String(offset),
        });
        if (typeFilter === 'Notes') q.set('type', 'Notes');
        else if (typeFilter === 'PYQs') q.set('type', 'PYQ');
        else if (typeFilter === 'Lab Manual') q.set('type', 'Lab Manual');
        else q.set('type', 'All');

        if (yearFilter !== 'All') q.set('year', yearFilter);
        if (branchFilter !== 'All') q.set('branch', branchFilter);
        if (semesterFilter !== 'All') q.set('semester', semesterFilter);
        if (subjectFilter !== 'All') q.set('subject', subjectFilter);
        if (searchQuery.trim()) q.set('search', searchQuery.trim());

        const lq = new URLSearchParams();
        if (yearFilter !== 'All') lq.set('year', yearFilter);
        if (branchFilter !== 'All') lq.set('branch', branchFilter);
        if (semesterFilter !== 'All') lq.set('semester', semesterFilter);
        if (subjectFilter !== 'All') lq.set('subject', subjectFilter);

        const [res, lecRes] = await Promise.all([
          fetch(`/api/documents?${q.toString()}`, { cache: 'no-store', signal: controller.signal }),
          typeFilter === 'All' && reset
            ? fetch(`/api/lectures${lq.toString() ? `?${lq.toString()}` : ''}`, {
                cache: 'no-store',
                signal: controller.signal,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);

        if (requestSeq !== recentMaterialsSeqRef.current) return;
        if (res.status === 401) {
          unauthorizedLogoutRef.current();
          return;
        }
        const data = await res.json();
        const lecData = lecRes ? await lecRes.json().catch(() => null) : null;
        if (requestSeq !== recentMaterialsSeqRef.current) return;

        if (res.ok && data?.success && Array.isArray(data.documents)) {
          const mappedDocs: AdminMaterial[] = (data.documents as NoteDocument[]).map((d) => ({
            id: d.id,
            fileName: resolveDocumentFilename(d.title || 'document', d.file_url || d.file_path),
            year: d.year,
            branch: d.branch,
            semester: d.semester,
            subject: d.subject,
            type: (d.type === 'PYQ' || (d.type as string) === 'PYQs'
              ? 'PYQs'
              : d.type === 'Lab Manual'
              ? 'Lab Manual'
              : 'Notes') as 'Notes' | 'PYQs' | 'Lab Manual',
            uploadedBy: d.owner || 'Department',
            file_url: d.file_url,
            file_path: d.file_path,
          }));

          let mappedLectures: AdminMaterial[] = [];
          if (typeFilter === 'All') {
            if (reset && lecRes?.ok && lecData?.success && Array.isArray(lecData.lectures)) {
              const qStr = searchQuery.trim().toLowerCase();
              const filteredLectures = (lecData.lectures as LectureRecord[])
                .filter((l) => {
                  if (!qStr) return true;
                  return (
                    String(l.title || '').toLowerCase().includes(qStr) ||
                    String(l.subject || '').toLowerCase().includes(qStr) ||
                    String(l.faculty || '').toLowerCase().includes(qStr)
                  );
                })
                .map((l) => ({
                  id: l.id,
                  fileName: l.title,
                  year: l.year || '2nd Year',
                  branch: l.branch || 'CSE(AI&ML)',
                  semester: l.semester,
                  subject: l.subject,
                  type: 'Lectures' as const,
                  uploadedBy: l.faculty || 'Department Faculty',
                  link: l.link,
                }));
              allMatchedLecturesRef.current = filteredLectures;
              if (showAllUnfiltered) {
                mappedLectures = filteredLectures;
                recentLecturesOffsetRef.current = filteredLectures.length;
              } else {
                mappedLectures = filteredLectures.slice(0, 5);
                recentLecturesOffsetRef.current = mappedLectures.length;
              }
            } else if (!reset && !showAllUnfiltered) {
              const startLec = recentLecturesOffsetRef.current;
              mappedLectures = allMatchedLecturesRef.current.slice(startLec, startLec + 5);
              recentLecturesOffsetRef.current = startLec + mappedLectures.length;
            }
          }

          recentServerOffsetRef.current = offset + mappedDocs.length;
          const hasMoreLectures =
            typeFilter === 'All' &&
            !showAllUnfiltered &&
            recentLecturesOffsetRef.current < allMatchedLecturesRef.current.length;
          setHasMoreRecent(Boolean(data.hasMore) || hasMoreLectures);
          if (reset) {
            setRecentMaterials([...mappedDocs, ...mappedLectures]);
          } else {
            setRecentMaterials((prev) => {
              const seen = new Set(prev.map((p) => p.id));
              const newDocs = mappedDocs.filter((m) => !seen.has(m.id));
              const newLecs = mappedLectures.filter((m) => !seen.has(m.id));
              const existingDocs = prev.filter((p) => p.type !== 'Lectures');
              const existingLectures = prev.filter((p) => p.type === 'Lectures');
              return [...existingDocs, ...newDocs, ...existingLectures, ...newLecs];
            });
          }
        } else {
          if (reset) setRecentMaterials([]);
          setHasMoreRecent(false);
          showToast(data?.error || 'Failed to load materials.', 'error');
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') return;
        if (reset) setRecentMaterials([]);
        setHasMoreRecent(false);
        showToast('Network error while loading materials.', 'error');
      } finally {
        if (requestSeq === recentMaterialsSeqRef.current) {
          setIsLoadingRecent(false);
          setIsLoadingMoreRecent(false);
        }
      }
    },
    [
      isLoggedIn,
      showAllUnfiltered,
      typeFilter,
      yearFilter,
      branchFilter,
      semesterFilter,
      subjectFilter,
      searchQuery,
    ]
  );

  useEffect(() => {
    setSelectedMaterialIds([]);
    if (!isLoggedIn || activeNav !== 'All Materials') return;
    if (!canFetchMaterials) {
      recentMaterialsAbortRef.current?.abort();
      recentMaterialsSeqRef.current += 1;
      allMatchedLecturesRef.current = [];
      recentLecturesOffsetRef.current = 0;
      setRecentMaterials([]);
      setHasMoreRecent(false);
      setIsLoadingRecent(false);
      return;
    }
    const timer = setTimeout(() => {
      fetchRecentMaterialsPage({ reset: true });
    }, searchQuery.trim() ? 250 : 0);
    return () => clearTimeout(timer);
  }, [
    isLoggedIn,
    activeNav,
    canFetchMaterials,
    searchQuery,
    fetchRecentMaterialsPage,
  ]);

  // All Materials view displays files ONLY after all 4 filters (or Search / explicit recent) are active
  const isFilterActive = canFetchMaterials;
  const filteredMaterials = canFetchMaterials ? recentMaterials : [];

  // Edit Note Name Handlers
  const handleOpenEditMaterial = (m: AdminMaterial) => {
    setEditingMaterial(m);
    setEditMaterialName(m.fileName);
  };

  const handleSaveMaterialEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMaterial || isSavingMaterialEdit) return;
    if (!editMaterialName.trim()) {
      showToast('Note name cannot be empty', 'error');
      return;
    }
    const rawNewName = editMaterialName.trim();
    const targetId = editingMaterial.id;
    const targetType = editingMaterial.type;

    setIsSavingMaterialEdit(true);
    try {
      if (targetType === 'Lectures') {
        const ok = await updateLectureInSupabase(targetId, rawNewName, editingMaterial.link);
        if (!ok) {
          showToast('Failed to update lecture name on server.', 'error');
          return;
        }
        setMaterials((prev) => prev.map((m) => (m.id === targetId ? { ...m, fileName: rawNewName } : m)));
        setRecentMaterials((prev) => prev.map((m) => (m.id === targetId ? { ...m, fileName: rawNewName } : m)));
        if (typeof window !== 'undefined') {
          try {
            const raw = localStorage.getItem('notehub_custom_lectures');
            if (raw) {
              const lecs = JSON.parse(raw) as Array<{ id?: string; [key: string]: unknown }>;
              localStorage.setItem(
                'notehub_custom_lectures',
                JSON.stringify(lecs.map((l) => (l.id === targetId ? { ...l, title: rawNewName } : l)))
              );
            }
          } catch {}
        }
        showToast(`Lecture renamed to "${rawNewName}"`, 'success');
        broadcastCombinationSync(editingMaterial.year, editingMaterial.branch, 'lectures');
        setEditingMaterial(null);
        return;
      }

      const originalCategory = detectPreviewFileCategory(
        editingMaterial.fileName,
        editingMaterial.file_url,
        editingMaterial.file_path
      );
      const isPdfDoc = originalCategory === 'pdf';
      const strippedPdfTitle = rawNewName.replace(/\.pdf$/i, '').trim() || rawNewName;
      const pdfTitleExt = getFileExtension(strippedPdfTitle);
      const dbTitle = isPdfDoc
        ? pdfTitleExt
          ? resolveDocumentFilename(strippedPdfTitle, 'document.pdf')
          : strippedPdfTitle
        : resolveDocumentFilename(rawNewName, editingMaterial.fileName);
      const displayFileName = resolveDocumentFilename(
        dbTitle,
        editingMaterial.file_url || editingMaterial.file_path || editingMaterial.fileName
      );

      try {
        const res = await fetch('/api/documents', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: targetId,
            title: dbTitle,
            type:
              targetType === 'PYQs'
                ? 'PYQ'
                : targetType === 'Lab Manual'
                ? 'Lab Manual'
                : 'Notes',
          }),
        });
        if (res.status === 401) {
          unauthorizedLogoutRef.current();
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success) {
          showToast(data?.error || 'Failed to rename document on server.', 'error');
          return;
        }
      } catch {
        showToast('Network error while renaming document on server.', 'error');
        return;
      }

      setMaterials((prev) => prev.map((m) => (m.id === targetId ? { ...m, fileName: displayFileName } : m)));
      setRecentMaterials((prev) => prev.map((m) => (m.id === targetId ? { ...m, fileName: displayFileName } : m)));

      if (typeof window !== 'undefined') {
        try {
          const raw = localStorage.getItem('notehub_custom_documents');
          if (raw) {
            const docs: NoteDocument[] = JSON.parse(raw);
            const updated = docs.map((d) => (d.id === targetId ? { ...d, title: dbTitle } : d));
            localStorage.setItem('notehub_custom_documents', JSON.stringify(updated));
          }
        } catch {}
      }

      showToast(`Material renamed to "${displayFileName}"`, 'success');
      broadcastCombinationSync(editingMaterial.year, editingMaterial.branch, 'documents');
      setEditingMaterial(null);
    } finally {
      setIsSavingMaterialEdit(false);
    }
  };

  // =========================================================================
  // ADMIN SUBJECT MANAGEMENT HELPERS & HANDLERS
  // =========================================================================
  const subjAvailableBranches = useMemo<BranchOption[]>(() => {
    if (!subjYear) return [];
    return subjYear === '1st Year' ? FIRST_YEAR_GROUPS : STANDARD_BRANCHES;
  }, [subjYear]);

  const subjAvailableSemesters = useMemo<SemesterOption[]>(() => {
    if (!subjYear) return [];
    return YEAR_SEMESTER_MAP[subjYear] || [];
  }, [subjYear]);

  const currentAdminSubjects = useMemo<SubjectMeta[]>(() => {
    void adminSubjectsVersion;
    if (!subjYear || !subjBranch || !subjSemester) return [];
    return getSubjectsFor(subjYear, subjBranch, subjSemester);
  }, [subjYear, subjBranch, subjSemester, adminSubjectsVersion]);

  // Sync subjects from Supabase whenever selected Year/Branch/Semester changes in Add Subject view
  useEffect(() => {
    if (activeNav === 'Add Subject' && isLoggedIn && subjYear && subjBranch && subjSemester) {
      fetchSubjectsFromSupabase(subjYear, subjBranch, subjSemester).then((cloudSubjs) => {
        if (cloudSubjs) {
          saveSubjectsFor(subjYear, subjBranch, subjSemester, cloudSubjs);
          setAdminSubjectsVersion((v) => v + 1);
        }
      }).catch(() => {});
    }
  }, [activeNav, isLoggedIn, subjYear, subjBranch, subjSemester]);

  const handleAdminAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAddingAdminSubject) return;
    if (!subjYear || !subjBranch || !subjSemester) {
      showToast('Please select Year, Branch, and Semester first.', 'error');
      return;
    }
    const cleanTitle = newAdminSubjectTitle.trim();
    if (!cleanTitle) {
      showToast(`Please enter ${newAdminSubjectCategory === 'Lab' ? 'Lab' : 'Subject'} Name.`, 'error');
      return;
    }

    const alphaPrefix =
      cleanTitle.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) ||
      (newAdminSubjectCategory === 'Lab' ? 'LAB' : 'SUB');
    const cleanCode = newAdminSubjectCode.trim() || `${alphaPrefix}101`;
    const newSubj: SubjectMeta = {
      title: cleanTitle,
      code: cleanCode,
      category: newAdminSubjectCategory,
      unitSnippets: [
        `${cleanTitle} Unit 1 fundamental concepts, definitions, and theory.`,
        `${cleanTitle} Unit 2 analytical models, problem solving, and derivations.`,
        `${cleanTitle} Unit 3 practical implementations, architectures, and applications.`
      ],
      pyqSnippets: [
        `Explain the core theoretical concepts and applications of ${cleanTitle}.`,
        `Solve university numerical / analytical problem based on ${cleanTitle}.`
      ]
    };

    const existingSubjs = getSubjectsFor(subjYear, subjBranch, subjSemester);
    if (existingSubjs.some((s) => s.title.toLowerCase() === cleanTitle.toLowerCase())) {
      showToast(`"${cleanTitle}" already exists in ${subjBranch} (${subjSemester}).`, 'error');
      return;
    }

    setIsAddingAdminSubject(true);
    try {
      const ok = await insertSubjectToSupabase(subjYear, subjBranch, subjSemester, newSubj);
      if (!ok) {
        showToast(lastSubjectServiceError || `Failed to save "${cleanTitle}" to server database.`, 'error');
        return;
      }

      addSubjectFor(subjYear, subjBranch, subjSemester, newSubj);
      setNewAdminSubjectTitle('');
      setNewAdminSubjectCode('');
      setNewAdminSubjectCategory('Subject');
      setAdminSubjectsVersion((v) => v + 1);
      broadcastCombinationSync(subjYear, subjBranch, 'subjects');
      showToast(
        `✅ ${newAdminSubjectCategory} "${cleanTitle}" added for ${subjYear} • ${subjBranch} (${subjSemester})!`,
        'success'
      );
    } finally {
      setIsAddingAdminSubject(false);
    }
  };

  const handleAdminSaveSubjectEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAdminSubject || isSavingAdminSubjectEdit || !subjYear || !subjBranch || !subjSemester) return;
    const newTitle = editAdminSubjTitle.trim();
    const newCode = editAdminSubjCode.trim() || editingAdminSubject.code;
    if (!newTitle) {
      showToast(`${editAdminSubjCategory} Name cannot be empty.`, 'error');
      return;
    }

    const oldTitle = editingAdminSubject.title;
    const existingSubjs = getSubjectsFor(subjYear, subjBranch, subjSemester);
    const duplicateMatch = existingSubjs.find(
      (s) => s.title !== oldTitle && s.title.toLowerCase() === newTitle.toLowerCase()
    );
    if (duplicateMatch) {
      showToast(`"${duplicateMatch.title}" already exists in ${subjBranch} (${subjSemester}).`, 'error');
      return;
    }

    setIsSavingAdminSubjectEdit(true);
    try {
      const ok = await updateSubjectInSupabase(
        subjYear,
        subjBranch,
        subjSemester,
        oldTitle,
        newTitle,
        newCode,
        editAdminSubjCategory
      );
      if (!ok) {
        showToast(
          lastSubjectServiceError ||
            `Failed to update ${editAdminSubjCategory.toLowerCase()} on server database.`,
          'error'
        );
        return;
      }

      updateSubjectFor(subjYear, subjBranch, subjSemester, oldTitle, {
        title: newTitle,
        code: newCode,
        category: editAdminSubjCategory,
      });

      if (
        uploadYear === subjYear &&
        uploadBranch === subjBranch &&
        uploadSemester === subjSemester &&
        uploadSubject === oldTitle
      ) {
        setUploadSubject('');
      }

      // Update materials list state in memory if subject was renamed
      if (oldTitle !== newTitle) {
        const renameMatch = (m: AdminMaterial) =>
          m.year === subjYear &&
          isBranchMatch(m.branch, subjBranch) &&
          m.semester === subjSemester &&
          m.subject === oldTitle
            ? { ...m, subject: newTitle }
            : m;
        setMaterials((prev) => prev.map(renameMatch));
        setRecentMaterials((prev) => prev.map(renameMatch));
      }

      setEditingAdminSubject(null);
      setEditAdminSubjCategory('Subject');
      setAdminSubjectsVersion((v) => v + 1);
      broadcastCombinationSync(subjYear, subjBranch, 'subjects');
      showToast(`✅ ${editAdminSubjCategory} updated to "${newTitle}" in Supabase & Coordinator portals!`, 'success');
    } finally {
      setIsSavingAdminSubjectEdit(false);
    }
  };

  const handleAdminDeleteSubject = (title: string) => {
    if (!subjYear || !subjBranch || !subjSemester) return;
    const targetYear = subjYear;
    const targetBranch = subjBranch;
    const targetSemester = subjSemester;
    setDeleteConfirm({
      title: 'Delete Subject',
      message: `Are you sure you want to delete "${title}" from ${targetBranch} (${targetSemester})?`,
      onConfirm: async () => {
        const ok = await deleteSubjectFromSupabase(targetYear, targetBranch, targetSemester, title);
        if (!ok) {
          showToast(lastSubjectServiceError || `Failed to delete subject "${title}" from server database.`, 'error');
          return;
        }
        deleteSubjectFor(targetYear, targetBranch, targetSemester, title);
        if (
          uploadYear === targetYear &&
          uploadBranch === targetBranch &&
          uploadSemester === targetSemester &&
          uploadSubject === title
        ) {
          setUploadSubject('');
        }
        setAdminSubjectsVersion((v) => v + 1);
        broadcastCombinationSync(targetYear, targetBranch, 'subjects');
        showToast(`Subject "${title}" deleted.`, 'success');
      }
    });
  };

  // Available Branches for Admin Upload (Dynamically updates based on Year - 7 branches)
  const uploadBranches = useMemo<BranchOption[]>(() => {
    if (!uploadYear) return [];
    if (uploadYear === '1st Year') {
      return ['ABCD Group', 'EFGH Group'] as BranchOption[];
    }
    return [
      'CSE(AI&ML)',
      'Petroleum Engineering',
      'Chemical Engineering',
      'Civil Engineering',
      'Mechanical Engineering',
      'Electrical Engineering',
      'Electronics & Communication Engineering',
    ] as BranchOption[];
  }, [uploadYear]);

  // Available Semesters for Admin Upload
  const uploadSemesters = useMemo<SemesterOption[]>(() => {
    if (!uploadYear) return [];
    return YEAR_SEMESTER_MAP[uploadYear] || [];
  }, [uploadYear]);

  // Available Subjects for Admin Upload (strictly coordinator-added or real custom subjects)
  const uploadSubjects = useMemo<string[]>(() => {
    void adminSubjectsVersion;
    if (!uploadYear || !uploadBranch || !uploadSemester) return [];
    try {
      const subs = getSubjectsFor(uploadYear, uploadBranch, uploadSemester);
      if (subs && subs.length > 0) {
        if (uploadType === 'Lab Manual') {
          return subs.filter((s) => s.category === 'Lab').map((s) => s.title);
        }
        if (uploadType) {
          return subs.filter((s) => s.category !== 'Lab').map((s) => s.title);
        }
        return subs.map((s) => s.title);
      }
    } catch {
      // Ignore
    }
    return [];
  }, [uploadYear, uploadBranch, uploadSemester, uploadType, adminSubjectsVersion]);

  const isAdminUploadFormReady = Boolean(
    uploadYear &&
      uploadBranch &&
      uploadSemester &&
      uploadType &&
      uploadSubject &&
      uploadSubjects.includes(uploadSubject) &&
      uploadDisplayTitle.trim() &&
      uploadOwnerName.trim() &&
      (uploadType === 'Lectures'
        ? uploadLectureLink.trim()
        : selectedUploadFile)
  );

  // Sync subjects from Supabase whenever Upload Material Year/Branch/Semester are selected
  useEffect(() => {
    if (!isLoggedIn || activeNav !== 'Upload Material') return;
    if (!uploadYear || !uploadBranch || !uploadSemester) return;
    fetchSubjectsFromSupabase(uploadYear, uploadBranch, uploadSemester)
      .then((cloudSubjs) => {
        if (Array.isArray(cloudSubjs)) {
          saveSubjectsFor(uploadYear, uploadBranch, uploadSemester, cloudSubjs);
          setAdminSubjectsVersion((v) => v + 1);
        }
      })
      .catch(() => {});
  }, [isLoggedIn, activeNav, uploadYear, uploadBranch, uploadSemester]);

  // Change Year: reset downstream fields without auto-filling
  const handleUploadYearChange = (newYear: YearOption | '') => {
    setUploadYear(newYear);
    setUploadBranch('');
    setUploadSemester('');
    setUploadSubject('');
  };

  const handleUploadBranchChange = (newBranch: BranchOption | '') => {
    setUploadBranch(newBranch);
    setUploadSemester('');
    setUploadSubject('');
  };

  const handleUploadSemesterChange = (newSem: SemesterOption | '') => {
    setUploadSemester(newSem);
    setUploadSubject('');
  };

  const handleUploadFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const validation = await validateUploadFileClient(file);
    if (!validation.valid) {
      showToast(
        validation.error || 'Only valid PDF, Image, HTML, Word (.docx/.doc), PPTX/PPT, Excel, or TXT files (up to 500 MB) are allowed.',
        'error'
      );
      e.target.value = '';
      setSelectedUploadFile(null);
      setUploadDisplayTitle('');
      return;
    }
    setSelectedUploadFile(file);
    const nextAutoTitle = isPdfFile(file.name, file.type)
      ? file.name.replace(/\.pdf$/i, '')
      : file.name;
    const currentTrimmed = uploadDisplayTitle.trim();
    if (!currentTrimmed || currentTrimmed === lastAutoUploadTitleRef.current) {
      setUploadDisplayTitle(nextAutoTitle);
      lastAutoUploadTitleRef.current = nextAutoTitle;
    }
  };

  const handleAdminUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUploadingMaterial || isUploadingMaterialRef.current) return;

    if (!uploadYear) {
      showToast('Please select Year.', 'error');
      return;
    }
    if (!uploadBranch) {
      showToast('Please select Branch.', 'error');
      return;
    }
    if (!uploadSemester) {
      showToast('Please select Semester.', 'error');
      return;
    }
    if (!uploadType) {
      showToast('Please select Material Type.', 'error');
      return;
    }
    if (!uploadSubject || !uploadSubjects.includes(uploadSubject)) {
      showToast(uploadType === 'Lab Manual' ? 'Please select Lab.' : 'Please select Subject.', 'error');
      return;
    }

    const cleanTitle = uploadDisplayTitle.trim();
    if (!cleanTitle) {
      showToast(uploadType === 'Lectures' ? 'Please enter the Lecture Title.' : 'Please enter the Display Title for the document.', 'error');
      return;
    }

    const finalSubject = uploadSubject;

    // SPECIAL CASE: LECTURES
    if (uploadType === 'Lectures') {
      const cleanLink = uploadLectureLink.trim();
      const safeLectureUrl = normalizeSafeExternalUrl(cleanLink);
      if (!cleanLink || !safeLectureUrl) {
        showToast('Please paste a valid http:// or https:// video link URL.', 'error');
        return;
      }

      isUploadingMaterialRef.current = true;
      setIsUploadingMaterial(true);
      try {
        const docId = `lec-admin-${Date.now()}`;
        const finalFaculty = uploadOwnerName.trim() || 'Department Faculty';
        const newLec = {
          id: docId,
          title: cleanTitle,
          subject: finalSubject,
          semester: uploadSemester,
          faculty: finalFaculty,
          link: safeLectureUrl,
          date: new Date().toISOString().split('T')[0]
        };

        const lecSaved = await insertLectureToSupabase(newLec, uploadYear, uploadBranch);
        if (!lecSaved) {
          showToast('Failed to publish lecture. Please ensure link is a valid http/https URL.', 'error');
          return;
        }

        // Save to localStorage so student lecture view sees it
        if (typeof window !== 'undefined') {
          try {
            const raw = localStorage.getItem('notehub_custom_lectures');
            const parsed = raw ? JSON.parse(raw) : [];
            const existing = Array.isArray(parsed) ? parsed : [];
            localStorage.setItem(
              'notehub_custom_lectures',
              JSON.stringify([{ ...newLec, year: uploadYear, branch: uploadBranch }, ...existing])
            );
          } catch {}
        }

        // Add to Admin materials list
        const newAdminMat: AdminMaterial = {
          id: docId,
          fileName: cleanTitle,
          year: uploadYear,
          branch: uploadBranch,
          semester: uploadSemester,
          subject: finalSubject,
          type: 'Lectures',
          uploadedBy: finalFaculty,
          link: safeLectureUrl
        };

        setMaterials(prev => [newAdminMat, ...prev]);
        setRecentMaterials(prev => [newAdminMat, ...prev]);
        loadedResourcesRef.current.summary = false;
        broadcastCombinationSync(uploadYear, uploadBranch, 'lectures');
        showToast(`Lecture "${cleanTitle}" published successfully!`, 'success');

        setUploadDisplayTitle('');
        setUploadSubject('');
        setUploadLectureLink('');
        setUploadOwnerName('Department Faculty');
      } catch (err) {
        console.error(err);
        showToast('Error publishing lecture. Please try again.', 'error');
      } finally {
        isUploadingMaterialRef.current = false;
        setIsUploadingMaterial(false);
      }
      return;
    }

    // REGULAR CASE: NOTES, PYQS, OR LAB MANUAL
    if (!selectedUploadFile) {
      showToast('Please attach a valid PDF, Image, or HTML file before uploading.', 'error');
      return;
    }

    const finalOwner = uploadOwnerName.trim();
    if (!finalOwner) {
      showToast('Please enter Faculty / Student Name.', 'error');
      return;
    }
    const fileMeta = selectedUploadFile
      ? validateFileMetadataOnly(selectedUploadFile.name, selectedUploadFile.type, selectedUploadFile.size)
      : null;
    const rawExt = selectedUploadFile ? getFileExtension(selectedUploadFile.name) : '';
    const resolvedExt = (fileMeta?.extension || rawExt || '').toLowerCase();
    const isNonPdfUpload = Boolean(resolvedExt && resolvedExt !== 'pdf');
    const sourceHintName =
      selectedUploadFile && resolvedExt && (!rawExt || rawExt !== resolvedExt)
        ? `${selectedUploadFile.name}.${resolvedExt}`
        : selectedUploadFile?.name;
    const resolvedDocTitle = isNonPdfUpload && sourceHintName
      ? resolveDocumentFilename(cleanTitle, sourceHintName)
      : cleanTitle;
    const finalFileName = resolveDocumentFilename(cleanTitle, sourceHintName);
    const finalType: 'Notes' | 'PYQ' | 'Lab Manual' =
      uploadType === 'PYQ' ? 'PYQ' : uploadType === 'Lab Manual' ? 'Lab Manual' : 'Notes';
    let calculatedSize = selectedUploadFile ? formatFileSize(selectedUploadFile.size) : '';
    const isPdfUpload = Boolean(
      selectedUploadFile && (isPdfFile(selectedUploadFile.name, selectedUploadFile.type) || resolvedExt === 'pdf')
    );
    let uploadStartedAt = Date.now();
    isUploadingMaterialRef.current = true;
    setIsUploadingMaterial(true);
    setAdminUploadProgress(
      selectedUploadFile
        ? {
            percent: 1,
            loadedBytes: 0,
            totalBytes: selectedUploadFile.size,
            stageLabel: isPdfUpload
              ? 'Applying NoteBase watermark to PDF...'
              : 'Preparing file...',
            startedAt: uploadStartedAt,
          }
        : null
    );

    try {
      let fileToUpload = selectedUploadFile;
      if (fileToUpload && isPdfUpload) {
        fileToUpload = await addNoteBaseLogoWatermark(fileToUpload, {
          onProgress: (donePages, totalPages) =>
            setAdminUploadProgress({
              percent: Math.max(1, Math.min(3, Math.round((donePages / Math.max(1, totalPages)) * 3))),
              loadedBytes: 0,
              totalBytes: selectedUploadFile.size,
              stageLabel: `Watermarking PDF (${donePages}/${totalPages} pages)...`,
              startedAt: uploadStartedAt,
            }),
        });
        calculatedSize = formatFileSize(fileToUpload.size);
      }

      const realPageCount =
        fileToUpload && isPdfUpload
          ? await extractPdfPageCount(fileToUpload)
          : 0;
      uploadStartedAt = Date.now();
      let uploadedFileUrl: string | undefined = undefined;
      let uploadedFilePath: string | undefined = undefined;

      // 1. Upload watermarked PDF (or untouched Image/HTML) directly from browser to Google Drive (0 bytes through Vercel)
      if (fileToUpload) {
        showToast('Uploading file directly to Google Drive...', 'info');
        const uploadResult = await uploadUnifiedPdf(fileToUpload, undefined, {
          title: resolvedDocTitle,
          year: uploadYear,
          branch: uploadBranch,
          semester: uploadSemester,
          onProgressDetail: (detail) =>
            setAdminUploadProgress({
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
          showToast('Saved to Google Drive! Public shareable link stored in database.', 'success');
        } else {
          setIsUploadingMaterial(false);
          setAdminUploadProgress(null);
          const errDetail = lastGoogleDriveError || 'Google Drive Web App URL is not set or upload failed.';
          showToast(`⚠️ Google Drive upload failed: ${errDetail}`, 'error');
          alert(`Google Drive Upload Error:\n${errDetail}\n\nPlease check your Google Apps Script deployment in Statistics.`);
          return;
        }
      }

      // 2. Save note doc metadata strictly via server API
      const docId = `doc-admin-${Date.now()}`;
      const alphaPrefix =
        finalSubject.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) ||
        (finalType === 'Lab Manual' ? 'LAB' : 'SUB');
      const noteDoc: NoteDocument = {
        id: docId,
        title: resolvedDocTitle,
        subject: finalSubject,
        code: `${alphaPrefix}101`,
        year: uploadYear,
        branch: uploadBranch,
        semester: uploadSemester,
        type: finalType,
        pages: realPageCount,
        size: calculatedSize,
        owner: finalOwner,
        file_url: uploadedFileUrl,
        file_path: uploadedFilePath,
        preview: [
          `Uploaded by: ${finalOwner}`,
          `Verified academic resource for ${finalSubject} (${uploadSemester}) in ${uploadBranch} (${uploadYear}).`,
          uploadedFileUrl ? 'Official verified PDF hosted on Google Drive.' : 'Academic curriculum resource ready for viewing and download.'
        ]
      };

      try {
        const docRes = await fetch('/api/documents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(noteDoc),
        });
        const docData = await docRes.json();
        if (!docRes.ok || !docData.success) {
          throw new Error(docData?.error || 'Failed to save document metadata to database.');
        }
      } catch (dbErr) {
        await rollbackOrphanDriveUpload(uploadedFileUrl, uploadedFilePath);
        throw dbErr;
      }

      if (fileToUpload) {
        setAdminUploadProgress({
          percent: 100,
          loadedBytes: fileToUpload.size,
          totalBytes: fileToUpload.size,
          stageLabel: 'Upload complete!',
          startedAt: uploadStartedAt,
        });
        await new Promise((resolve) => setTimeout(resolve, 450));
      }

      saveCustomUploadedDocument(noteDoc);

      // 3. Add to materials table state in Admin portal
      const newAdminMat: AdminMaterial = {
        id: docId,
        fileName: finalFileName,
        year: uploadYear,
        branch: uploadBranch,
        semester: uploadSemester,
        subject: finalSubject,
        type: finalType === 'PYQ' ? 'PYQs' : finalType === 'Lab Manual' ? 'Lab Manual' : 'Notes',
        uploadedBy: finalOwner,
        file_url: uploadedFileUrl,
        file_path: uploadedFilePath
      };

      setMaterials(prev => [newAdminMat, ...prev]);
      setRecentMaterials(prev => [newAdminMat, ...prev]);
      loadedResourcesRef.current.summary = false;
      broadcastCombinationSync(uploadYear, uploadBranch, 'documents');

      showToast(`Material "${cleanTitle}" uploaded successfully for ${uploadYear}!`, 'success');

      // Reset form
      setUploadDisplayTitle('');
      setUploadSubject('');
      setUploadOwnerName('Department Faculty');
      setSelectedUploadFile(null);
      if (uploadFileInputRef.current) {
        uploadFileInputRef.current.value = '';
      }
    } catch (err: unknown) {
      console.error(err);
      showToast(err instanceof Error && err.message ? err.message : 'Error uploading document. Please try again.', 'error');
    } finally {
      isUploadingMaterialRef.current = false;
      setIsUploadingMaterial(false);
      setAdminUploadProgress(null);
    }
  };

  // Checkbox helpers (capped at 80 files to protect server preview/ZIP relay rate limit)
  const MAX_BULK_SELECT_COUNT = 80;
  const maxSelectableInView = Math.min(filteredMaterials.length, MAX_BULK_SELECT_COUNT);
  const isAllSelected =
    maxSelectableInView > 0 &&
    filteredMaterials.slice(0, MAX_BULK_SELECT_COUNT).every((m) => selectedMaterialIds.includes(m.id));

  const toggleSelectAll = () => {
    if (isAllSelected || selectedMaterialIds.length >= MAX_BULK_SELECT_COUNT) {
      setSelectedMaterialIds([]);
    } else {
      const cappedIds = filteredMaterials.slice(0, MAX_BULK_SELECT_COUNT).map((m) => m.id);
      setSelectedMaterialIds(cappedIds);
      if (filteredMaterials.length > MAX_BULK_SELECT_COUNT) {
        showToast(`Selected first ${MAX_BULK_SELECT_COUNT} files (maximum ${MAX_BULK_SELECT_COUNT} allowed at once).`, 'info');
      }
    }
  };

  const toggleSelectOne = (id: string) => {
    if (selectedMaterialIds.includes(id)) {
      setSelectedMaterialIds(selectedMaterialIds.filter(item => item !== id));
    } else {
      if (selectedMaterialIds.length >= MAX_BULK_SELECT_COUNT) {
        showToast(`Maximum ${MAX_BULK_SELECT_COUNT} files can be selected at once.`, 'info');
        return;
      }
      setSelectedMaterialIds([...selectedMaterialIds, id]);
    }
  };

  const buildAdminDirectDownloadUrl = (m: AdminMaterial): string | null => {
    const raw = m.file_url || m.file_path || m.link;
    if (!raw) return null;
    if (raw.includes('docs.google.com/spreadsheets/d/')) {
      const sheetId = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/)?.[1];
      if (sheetId) return `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`;
    } else if (raw.includes('docs.google.com/presentation/d/')) {
      const slideId = raw.match(/\/presentation\/d\/([a-zA-Z0-9_-]+)/)?.[1];
      if (slideId) return `https://docs.google.com/presentation/d/${slideId}/export?format=pptx`;
    } else if (raw.includes('docs.google.com/document/d/')) {
      const docId = raw.match(/\/document\/d\/([a-zA-Z0-9_-]+)/)?.[1];
      if (docId) return `https://docs.google.com/document/d/${docId}/export?format=pdf`;
    }
    const gdriveMatch = raw.match(/^gdrive:\/\/([a-zA-Z0-9_-]+)/);
    const driveMatch =
      gdriveMatch ||
      raw.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
      (raw.includes('drive.google.com') ? raw.match(/[?&]id=([a-zA-Z0-9_-]+)/) : null);
    if (driveMatch?.[1] && (m.file_url || m.file_path)) {
      const safeTitle = (m.fileName || 'document').replace(/[/\\?%*:|"<>]/g, '_');
      const filename = resolveDocumentFilename(safeTitle, m.file_url || m.file_path);
      return `https://drive.google.com/uc?export=download&id=${driveMatch[1]}&filename=${encodeURIComponent(filename)}&title=${encodeURIComponent(filename)}`;
    }
    return raw;
  };

  // Action Handlers (Opens validated HTTP/HTTPS/Drive PDF / external link with noopener,noreferrer)
  const handleDownloadSingle = (m: AdminMaterial) => {
    const downloadTarget = buildAdminDirectDownloadUrl(m);
    if ((m.file_url || m.file_path) && downloadTarget) {
      if (!openSafeExternalUrl(downloadTarget)) {
        showToast(`Blocked unsafe attachment URL for "${m.fileName}".`, 'error');
        return;
      }
      showToast(`Downloading "${m.fileName}"...`, 'success');
      return;
    }
    if (m.link) {
      if (!openSafeExternalUrl(m.link)) {
        showToast(`Blocked unsafe lecture URL for "${m.fileName}".`, 'error');
        return;
      }
      showToast(`Opening lecture link for "${m.fileName}"...`, 'success');
      return;
    }
    showToast(`No file attachment available for "${m.fileName}".`, 'error');
  };

  const handleDeleteSingle = (id: string, fileName: string) => {
    setDeleteConfirm({
      title: 'Delete Material',
      message: `Are you sure you want to delete "${fileName}" from database and Google Drive?`,
      onConfirm: async () => {
        const target =
          recentMaterials.find(m => m.id === id) ||
          materials.find(m => m.id === id);

        if (target?.type === 'Lectures') {
          const ok = await deleteLectureFromSupabase(id);
          if (!ok) {
            showToast(`Failed to delete "${fileName}" from database.`, 'error');
            return;
          }
          if (typeFilter === 'Lectures' && recentMaterials.some(m => m.id === id)) {
            recentServerOffsetRef.current = Math.max(0, recentServerOffsetRef.current - 1);
          }
          setMaterials(prev => prev.filter(m => m.id !== id));
          setRecentMaterials(prev => prev.filter(m => m.id !== id));
          setSelectedMaterialIds(prev => prev.filter(item => item !== id));
          loadedResourcesRef.current.summary = false;
          if (typeof window !== 'undefined') {
            try {
              const raw = localStorage.getItem('notehub_custom_lectures');
              if (raw) {
                const lecs = JSON.parse(raw) as Array<{ id: string }>;
                localStorage.setItem('notehub_custom_lectures', JSON.stringify(lecs.filter((l) => l.id !== id)));
              }
            } catch {}
          }
          showToast(`"${fileName}" deleted from database!`, 'success');
          if (target) broadcastCombinationSync(target.year, target.branch, 'lectures');
          return;
        }

        const docType =
          target?.type === 'PYQs'
            ? 'PYQ'
            : target?.type === 'Lab Manual'
            ? 'Lab Manual'
            : 'Notes';
        const res = await deleteDocumentEverywhere({
          id,
          type: target?.type,
          fileUrl: target?.file_url,
          filePath: target?.file_path,
          supabaseFallback: () =>
            isSupabaseConfigured()
              ? deleteDocumentFromSupabase(id, undefined, docType)
              : Promise.resolve(false),
        });

        if (!res.success) {
          showToast(res.error || `Failed to delete "${fileName}" from database.`, 'error');
          return;
        }

        if (recentMaterials.some(m => m.id === id)) {
          recentServerOffsetRef.current = Math.max(0, recentServerOffsetRef.current - 1);
        }
        setMaterials(prev => prev.filter(m => m.id !== id));
        setRecentMaterials(prev => prev.filter(m => m.id !== id));
        setSelectedMaterialIds(prev => prev.filter(item => item !== id));
        loadedResourcesRef.current.summary = false;
        deleteCustomUploadedDocument(id);
        unmarkDocCachedOffline(id);
        void removeOfflineFileBlob(id).catch(() => {});
        if (target) broadcastCombinationSync(target.year, target.branch, 'documents');

        if (res.driveDeleted) {
          showToast(`"${fileName}" deleted from Database & Google Drive!`, 'success');
        } else if (res.driveNeedsScriptUpdate) {
          showToast(`"${fileName}" deleted from DB. Re-deploy Google Apps Script (Manage deployments -> New version) for Drive delete.`, 'info');
        } else if (res.driveAttempted && res.driveError) {
          showToast(`"${fileName}" deleted from DB, Drive error: ${res.driveError}`, 'error');
        } else {
          showToast(`"${fileName}" deleted from database!`, 'success');
        }
      }
    });
  };

  const handleBulkDownload = async () => {
    if (isBulkDownloadingRef.current) return;
    if (selectedMaterialIds.length === 0) {
      showToast('Please select at least one file to download.', 'error');
      return;
    }
    const mergedPool = Array.from(
      new Map([...recentMaterials, ...materials].map((m) => [m.id, m])).values()
    );
    const targets = mergedPool.filter(m => selectedMaterialIds.includes(m.id));
    const downloadable = targets.filter(m => m.file_url || m.file_path || m.link);
    if (downloadable.length === 0) {
      showToast('None of the selected files have downloadable attachments.', 'error');
      return;
    }

    // Single selected item: keep direct single-file download for instant UX
    if (downloadable.length === 1) {
      handleDownloadSingle(downloadable[0]);
      return;
    }

    const docItems = downloadable.filter((m) => m.type !== 'Lectures' && Boolean(m.file_url || m.file_path));
    const lectureItems = downloadable.filter((m) => m.type === 'Lectures' && Boolean(m.link));

    isBulkDownloadingRef.current = true;
    setIsBulkDownloading(true);
    setBulkDownloadProgress(`0/${docItems.length}`);
    showToast(`Preparing ZIP for ${downloadable.length} selected item(s)...`, 'info');

    try {
      const entries: ZipEntryInput[] = [];
      const skipped: Array<{ name: string; reason: string }> = [];
      let completedCount = 0;

      const fetchSingleDocBytes = async (m: AdminMaterial): Promise<void> => {
        const safeBaseTitle = (m.fileName || 'document').replace(/[/\\?%*:|"<>]/g, '_');
        let bytes: Uint8Array | null = null;
        let mimeHint = '';
        let failReason = 'Download failed';

        try {
          const detectedCat = detectPreviewFileCategory(m.fileName, m.file_url, m.file_path);
          const expectedParam = detectedCat !== 'pdf' ? `&expected=${encodeURIComponent(detectedCat)}` : '';
          const res = await fetch(`/api/preview-file?docId=${encodeURIComponent(m.id)}${expectedParam}`, {
            method: 'GET',
            cache: 'no-store',
          });
          if (res.ok) {
            const buf = await res.arrayBuffer();
            if (buf.byteLength > 0) {
              bytes = new Uint8Array(buf);
              mimeHint = (res.headers.get('content-type') || '').split(';')[0].trim();
            }
          } else if (res.status === 413) {
            failReason = 'Exceeds 25 MB browser ZIP limit';
          } else {
            failReason = `HTTP ${res.status}`;
          }
        } catch {
          failReason = 'Network error';
        }

        // Fallback via Windows Desktop bridge if available (handles >25 MB files too)
        if (!bytes) {
          try {
            const desktopRes = await fetchViaDesktopCache(m.id, m.file_url || m.file_path || '');
            if (desktopRes && desktopRes.blob.size > 0) {
              bytes = new Uint8Array(await desktopRes.blob.arrayBuffer());
              mimeHint = desktopRes.mimeType || mimeHint;
            }
          } catch {}
        }

        if (bytes && bytes.byteLength > 0) {
          const resolvedName = resolveDocumentFilename(
            safeBaseTitle,
            m.file_url || m.file_path,
            mimeHint || undefined
          );
          entries.push({ name: resolvedName, data: bytes });
        } else {
          skipped.push({ name: m.fileName, reason: failReason });
        }

        completedCount += 1;
        setBulkDownloadProgress(`${completedCount}/${docItems.length}`);
      };

      // Fetch up to 3 files concurrently to stay fast without flooding connections
      const concurrency = Math.min(3, Math.max(1, docItems.length));
      let nextIdx = 0;
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (nextIdx < docItems.length) {
            const current = docItems[nextIdx];
            nextIdx += 1;
            await fetchSingleDocBytes(current);
          }
        })
      );

      if (lectureItems.length > 0) {
        const encoder = new TextEncoder();
        const lectureText = lectureItems
          .map(
            (l, i) =>
              `${i + 1}. ${l.fileName}\n   Subject: ${l.subject} (${l.year} • ${l.branch}${l.semester ? ` • ${l.semester}` : ''})\n   Faculty: ${l.uploadedBy || 'Department Faculty'}\n   Link: ${l.link || ''}`
          )
          .join('\n\n');
        entries.push({
          name: 'Lectures_Links.txt',
          data: encoder.encode(lectureText),
        });
      }

      if (entries.length === 0) {
        showToast(
          `Could not download selected files (${skipped[0]?.reason || 'check file availability'}).`,
          'error'
        );
        return;
      }

      const includedCount = entries.length;
      if (skipped.length > 0) {
        const encoder = new TextEncoder();
        const summary = [
          `NoteBase Bulk ZIP Download Summary (${new Date().toLocaleString()})`,
          `Included: ${includedCount} item(s)`,
          `Skipped: ${skipped.length} file(s)`,
          '',
          ...skipped.map((s) => `- ${s.name}: ${s.reason} (use single Download button for large files)`),
        ].join('\n');
        entries.push({
          name: '_Skipped_Files.txt',
          data: encoder.encode(summary),
        });
      }

      const zipBlob = createZipBlob(entries);
      const todayYmd = new Date().toISOString().split('T')[0];
      const zipName = `NoteBase-Materials-${todayYmd}.zip`;
      triggerBlobDownload(zipBlob, zipName);

      if (skipped.length > 0) {
        showToast(
          `Downloaded ${includedCount} file(s) in ${zipName} (${skipped.length} skipped).`,
          'info'
        );
      } else {
        showToast(
          `Downloaded all ${downloadable.length} selected item(s) in ${zipName}!`,
          'success'
        );
      }
    } catch (err) {
      console.error('Bulk ZIP download error:', err);
      showToast('Failed to create ZIP archive for selected files.', 'error');
    } finally {
      isBulkDownloadingRef.current = false;
      setIsBulkDownloading(false);
      setBulkDownloadProgress('');
    }
  };

  const handleBulkDelete = () => {
    if (selectedMaterialIds.length === 0) {
      showToast('Please select at least one file to delete.', 'error');
      return;
    }
    const count = selectedMaterialIds.length;
    setDeleteConfirm({
      title: `Delete ${count} Files`,
      message: `Are you sure you want to delete ${count} selected files from the database?`,
      onConfirm: async () => {
        const mergedPool = Array.from(
          new Map([...recentMaterials, ...materials].map((m) => [m.id, m])).values()
        );
        const targets = mergedPool.filter(m => selectedMaterialIds.includes(m.id));

        const results = await Promise.all(
          targets.map(async (t) => {
            if (t.type === 'Lectures') {
              const ok = await deleteLectureFromSupabase(t.id);
              return { id: t.id, type: t.type, success: ok, driveDeleted: false, driveNeedsScriptUpdate: false };
            }
            const docType =
              t.type === 'PYQs'
                ? 'PYQ'
                : t.type === 'Lab Manual'
                ? 'Lab Manual'
                : 'Notes';
            const res = await deleteDocumentEverywhere({
              id: t.id,
              type: t.type,
              fileUrl: t.file_url,
              filePath: t.file_path,
              skipCount: true,
              supabaseFallback: () =>
                isSupabaseConfigured()
                  ? deleteDocumentFromSupabase(t.id, undefined, docType)
                  : Promise.resolve(false),
            });
            return { id: t.id, type: t.type, ...res };
          })
        );

        const deletedIds = new Set(results.filter((r) => r.success).map((r) => r.id));
        const failedCount = results.length - deletedIds.size;

        if (deletedIds.size > 0) {
          const removedFromRecentCount = recentMaterials.filter(
            (m) => deletedIds.has(m.id) && (typeFilter === 'Lectures' ? m.type === 'Lectures' : m.type !== 'Lectures')
          ).length;
          if (removedFromRecentCount > 0) {
            recentServerOffsetRef.current = Math.max(0, recentServerOffsetRef.current - removedFromRecentCount);
          }
          setMaterials(prev => prev.filter(m => !deletedIds.has(m.id)));
          setRecentMaterials(prev => prev.filter(m => !deletedIds.has(m.id)));
          setSelectedMaterialIds(prev => prev.filter(id => !deletedIds.has(id)));
          loadedResourcesRef.current.summary = false;

          results.forEach(r => {
            if (r.success && r.type !== 'Lectures') {
              deleteCustomUploadedDocument(r.id);
              unmarkDocCachedOffline(r.id);
              void removeOfflineFileBlob(r.id).catch(() => {});
            }
          });
          if (typeof window !== 'undefined' && results.some(r => r.success && r.type === 'Lectures')) {
            try {
              const raw = localStorage.getItem('notehub_custom_lectures');
              if (raw) {
                const lecs = JSON.parse(raw) as Array<{ id: string }>;
                localStorage.setItem('notehub_custom_lectures', JSON.stringify(lecs.filter((l) => !deletedIds.has(l.id))));
              }
            } catch {}
          }

          // Recompute single-column counter atomically once after bulk deletion
          await syncDashboardSummary(true, true).catch(() => {});
          const syncedCombos = new Set<string>();
          targets.forEach((t) => {
            if (!deletedIds.has(t.id)) return;
            const scope = t.type === 'Lectures' ? 'lectures' : 'documents';
            const k = `${t.year}:::${t.branch}:::${scope}`;
            if (!syncedCombos.has(k)) {
              syncedCombos.add(k);
              broadcastCombinationSync(t.year, t.branch, scope);
            }
          });
        }

        const driveDeletedCount = results.filter((r) => r.success && r.driveDeleted).length;
        const needsScriptUpdate = results.some((r) => r.success && r.driveNeedsScriptUpdate);

        if (failedCount > 0) {
          showToast(`Deleted ${deletedIds.size} file(s); ${failedCount} failed to delete from database.`, 'error');
        } else if (driveDeletedCount > 0) {
          showToast(`${deletedIds.size} files deleted from Database & ${driveDeletedCount} from Google Drive!`, 'success');
        } else if (needsScriptUpdate) {
          showToast(`${deletedIds.size} files deleted from DB. Re-deploy Google Apps Script (Statistics) for Drive delete.`, 'info');
        } else {
          showToast(`${deletedIds.size} files deleted from database!`, 'success');
        }
      }
    });
  };

  const handleSaveCoordinator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingCoord || isSavingCoordRef.current) return;
    setCoordModalError(null);

    if (!coordForm.name.trim()) {
      setCoordModalError('Please enter Coordinator Full Name.');
      showToast('Please enter Coordinator Full Name.', 'error');
      return;
    }

    const rawMobile = coordForm.mobile_number.trim().replace(/\s+/g, ' ');
    const compactMobile = rawMobile.replace(/[\s\-()]/g, '');
    const isMobileValid = /^\+?\d{10,15}$/.test(compactMobile);
    if (!editingCoord && (!rawMobile || !isMobileValid)) {
      setCoordModalError('Please enter a valid Coordinator Mobile Number (10-15 digits).');
      showToast('Please enter a valid Coordinator Mobile Number (10-15 digits).', 'error');
      return;
    }
    if (editingCoord) {
      if (rawMobile && !isMobileValid) {
        setCoordModalError('Please enter a valid 10-15 digit Mobile Number.');
        showToast('Please enter a valid 10-15 digit Mobile Number.', 'error');
        return;
      }
      if (!rawMobile && editingCoord.mobile_number) {
        setCoordModalError('Mobile Number cannot be left blank once assigned. Enter 10-15 digits.');
        showToast('Mobile Number cannot be left blank once assigned.', 'error');
        return;
      }
    }

    if (!editingCoord && !coordForm.password.trim()) {
      setCoordModalError('Please set a Login Password for this coordinator.');
      showToast('Please set a Login Password for this coordinator.', 'error');
      return;
    }
    if (coordForm.password.trim() && coordForm.password.trim().length < 8) {
      setCoordModalError('Coordinator password must be at least 8 characters long.');
      showToast('Coordinator password must be at least 8 characters long.', 'error');
      return;
    }

    const cleanName = coordForm.name.trim();
    const cleanPassword = coordForm.password.trim();
    const cleanMobile = rawMobile;
    const initials = cleanName
      .split(' ')
      .map(n => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2) || 'CO';

    isSavingCoordRef.current = true;
    setIsSavingCoord(true);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    try {
      if (editingCoord) {
        const updatedItem: CoordinatorItem = {
          ...editingCoord,
          name: cleanName,
          mobile_number: cleanMobile || editingCoord.mobile_number || '',
          branch: coordForm.branch,
          year: coordForm.year,
          status: coordForm.status,
          initials
        };

        const putPayload: Record<string, unknown> = {
          id: editingCoord.id,
          name: cleanName,
          branch: coordForm.branch,
          year: coordForm.year,
          status: coordForm.status,
          initials,
        };
        if (cleanMobile) {
          putPayload.mobile_number = cleanMobile;
        }
        if (cleanPassword) {
          putPayload.password = cleanPassword;
        }

        let saved = false;
        let lastError = '';

        try {
          const res = await fetch('/api/coordinators', {
            method: 'PUT',
            headers,
            body: JSON.stringify(putPayload),
          });
          const data = await res.json();
          if (res.ok && data.success) {
            saved = true;
          } else {
            lastError = data.error || 'Failed to update coordinator on server.';
          }
        } catch (err: unknown) {
          lastError = err instanceof Error && err.message ? err.message : 'Server request failed.';
        }

        if (!saved) {
          const errorMsg = lastError || 'Could not sync coordinator update to Supabase cloud. Please verify your Admin session and Supabase connection.';
          setCoordModalError(errorMsg);
          showToast(`⚠️ Supabase Error: ${errorMsg}`, 'error');
          setIsSavingCoord(false);
          return;
        }

        const updatedList = coordinators.map(c => c.id === editingCoord.id ? updatedItem : c);
        setCoordinators(updatedList);
        saveStoredCoordinators(updatedList);

        showToast(`Coordinator "${cleanName}" & password updated in Supabase!`, 'success');
      } else {
        const newCoord: CoordinatorItem = {
          id: `coord-${Date.now()}`,
          name: cleanName,
          mobile_number: cleanMobile,
          branch: coordForm.branch,
          year: coordForm.year,
          password: cleanPassword,
          status: coordForm.status,
          initials
        };

        let saved = false;
        let lastError = '';
        let createdAtFromServer: string | undefined;

        try {
          const res = await fetch('/api/coordinators', {
            method: 'POST',
            headers,
            body: JSON.stringify(newCoord),
          });
          const data = await res.json();
          if (res.ok && data.success) {
            saved = true;
            if (typeof data?.coordinator?.created_at === 'string') {
              createdAtFromServer = data.coordinator.created_at;
            }
          } else {
            lastError = data.error || 'Failed to save coordinator on server.';
          }
        } catch (err: unknown) {
          lastError = err instanceof Error && err.message ? err.message : 'Server request failed.';
        }

        if (!saved) {
          const errorMsg = lastError || 'Could not save coordinator to Supabase cloud. Please verify your Admin session and Supabase connection.';
          setCoordModalError(errorMsg);
          showToast(`⚠️ Supabase Error: ${errorMsg}`, 'error');
          setIsSavingCoord(false);
          return;
        }

        const safeNewCoord: CoordinatorItem = {
          ...newCoord,
          created_at: createdAtFromServer || new Date().toISOString(),
        };
        delete safeNewCoord.password;
        const updatedList = [safeNewCoord, ...coordinators];
        setCoordinators(updatedList);
        saveStoredCoordinators(updatedList);

        showToast(`Coordinator "${cleanName}" saved directly to Supabase cloud!`, 'success');
      }

      setIsAddCoordOpen(false);
      setEditingCoord(null);
      setShowCoordPassword(false);
      setCoordModalError(null);
      setCoordForm({
        name: '',
        mobile_number: '',
        branch: 'CSE(AI&ML)',
        year: '2nd Year',
        password: '',
        status: 'Active'
      });
    } catch (err: unknown) {
      setCoordModalError(err instanceof Error && err.message ? err.message : 'An unexpected error occurred.');
      showToast('⚠️ Error saving coordinator.', 'error');
    } finally {
      isSavingCoordRef.current = false;
      setIsSavingCoord(false);
    }
  };

  const handleDeleteCoordinator = (id: string, name: string) => {
    setDeleteConfirm({
      title: 'Delete Coordinator',
      message: `Are you sure you want to remove coordinator "${name}"? They will no longer be able to log in.`,
      onConfirm: async () => {
        try {
          const res = await fetch(`/api/coordinators?id=${encodeURIComponent(id)}`, {
            method: 'DELETE',
          });
          const data = await res.json();
          if (!res.ok || !data.success) {
            showToast(`⚠️ ${data?.error || 'Failed to delete coordinator from server.'}`, 'error');
            return;
          }
        } catch {
          showToast('⚠️ Network error while removing coordinator.', 'error');
          return;
        }

        const updatedList = coordinators.filter(c => c.id !== id);
        setCoordinators(updatedList);
        saveStoredCoordinators(updatedList);
        showToast(`Coordinator "${name}" removed from Supabase.`, 'success');
      }
    });
  };

  // Handle Login Submit (Securely verified via server-side /api/admin/auth)
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminId.trim() || !password.trim()) {
      setLoginError('Please enter both Admin ID and Password.');
      return;
    }

    setIsSubmitting(true);
    setLoginError('');

    try {
      const response = await fetch('/api/admin/auth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'login',
          id: adminId.trim(),
          password: password.trim(),
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        setIsSubmitting(false);
        setLoginError(data.error || 'Invalid Admin ID or Password.');
        return;
      }

      setIsSubmitting(false);
      setPassword('');
      setShowLoginPassword(false);
      setLoginError('');
      setIsLoggedIn(true);
      if (data.adminId) {
        setStoredAdminId(data.adminId);
        if (typeof window !== 'undefined') {
          localStorage.setItem('notehub_admin_id', data.adminId);
        }
      }
    } catch (err: unknown) {
      setIsSubmitting(false);
      setLoginError(err instanceof Error && err.message ? err.message : 'Failed to connect to authentication service.');
    }
  };

  // Handle Admin Logout (Clears secure server session cookie and resets in-memory admin data)
  const handleAdminLogout = async () => {
    if (adminLoggingOutRef.current) return;
    adminLoggingOutRef.current = true;
    try {
      setIsLoggedIn(false);
      skipNextOverlayHistoryBackRef.current = true;
      setIsMobileSidebarOpen(false);
      setShowProfileMenu(false);
      setPreviewMaterial(null);
      setDeleteConfirm(null);
      setIsDeletingConfirm(false);
      setIsChangePasswordOpen(false);
      setIsAddCoordOpen(false);
      setIsAddDriveModalOpen(false);
      setEditingAdminSubject(null);
      setEditingMaterial(null);
      await popAdminOverlayBeforeLeave();
      try {
        await fetch('/api/admin/auth', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'logout' }),
        });
      } catch {}
      setAdminId('');
      setPassword('');
      setShowLoginPassword(false);
      setLoginError('');
      recentMaterialsAbortRef.current?.abort();
      recentMaterialsSeqRef.current += 1;
      setMaterials([]);
      setHasSyncedAllMaterials(false);
      setRecentMaterials([]);
      recentServerOffsetRef.current = 0;
      summarySeqRef.current += 1;
      setHasMoreRecent(false);
      setAdminIssues([]);
      setStudentIssues([]);
      setCoordinatorLogs([]);
      setCoordinatorLogsTotalInDb(0);
      setCoordinatorMessages([]);
      setTalkCoordinators([]);
      setSeenReceiptsSetupMissing(false);
      setCoordinators([]);
      setDriveList([]);
      setDriveQuotas([]);
      setDriveQuotaError(null);
      setIsLoadingDriveQuotas(false);
      setDashboardSummary(null);
      if (typeof window !== 'undefined') {
        try {
          localStorage.removeItem('notehub_admin_id');
          localStorage.removeItem('notehub_coordinators');
          localStorage.removeItem('notehub_supabase_url');
          localStorage.removeItem('notehub_supabase_anon_key');
          localStorage.removeItem('notehub_gdrive_webhook_url');
          localStorage.removeItem('notehub_gdrive_folder_id');
        } catch {}
      }
      setEditingCoord(null);
      setShowCoordPassword(false);
      setCoordModalError(null);
      setCoordForm({
        name: '',
        mobile_number: '',
        branch: 'CSE(AI&ML)',
        year: '2nd Year',
        password: '',
        status: 'Active',
      });
      setSubjYear('');
      setSubjBranch('');
      setSubjSemester('');
      setUploadYear('');
      setUploadBranch('');
      setUploadSemester('');
      setUploadType('');
      setUploadSubject('');
      setUploadDisplayTitle('');
      setUploadLectureLink('');
      setUploadOwnerName('Department Faculty');
      setSelectedUploadFile(null);
      if (uploadFileInputRef.current) {
        uploadFileInputRef.current.value = '';
      }
      loadedResourcesRef.current = {
        summary: false,
        materials: false,
        coordinators: false,
        issues: false,
        studentIssues: false,
        coordinatorLogs: false,
        coordinatorMessages: false,
        subjects: false,
        drives: false,
        driveQuotas: false,
        status: false,
      };
    } finally {
      adminLoggingOutRef.current = false;
    }
  };

  unauthorizedLogoutRef.current = handleAdminLogout;

  // Support Android hardware back press & browser back navigation to close Admin modals or mobile sidebar
  useEffect(() => {
    if (typeof window === 'undefined' || !isLoggedIn) return;
    const nbWin = window as NoteBaseWindow;
    nbWin.__closeNoteBaseModalIfOpen = () => {
      if (previewMaterial) {
        try {
          if (isAndroidBridgeReady()) {
            nbWin.NoteBaseAndroid?.closeNativePdf?.();
          }
        } catch {}
        setPreviewMaterial(null);
        return true;
      }
      if (deleteConfirm && !isDeletingConfirm) {
        setDeleteConfirm(null);
        return true;
      }
      if (isChangePasswordOpen) {
        setIsChangePasswordOpen(false);
        return true;
      }
      if (isAddCoordOpen) {
        setIsAddCoordOpen(false);
        return true;
      }
      if (isAddDriveModalOpen) {
        setIsAddDriveModalOpen(false);
        return true;
      }
      if (editingAdminSubject) {
        setEditingAdminSubject(null);
        return true;
      }
      if (editingMaterial) {
        setEditingMaterial(null);
        return true;
      }
      if (showProfileMenu) {
        setShowProfileMenu(false);
        return true;
      }
      if (isMobileSidebarOpen) {
        setIsMobileSidebarOpen(false);
        return true;
      }
      return false;
    };

    const handlePopState = () => {
      if (ignoreNextAdminPopCountRef.current > 0) {
        ignoreNextAdminPopCountRef.current -= 1;
        if (anyAdminOverlayOpenRef.current && window.history.state?.modal !== 'admin-overlay') {
          window.history.pushState({ modal: 'admin-overlay' }, '');
          hasPushedAdminOverlayRef.current = true;
        }
        return;
      }
      if (isDeletingConfirmRef.current) {
        if (typeof window !== 'undefined' && window.history.state?.modal !== 'admin-overlay') {
          window.history.pushState({ modal: 'admin-overlay' }, '');
          hasPushedAdminOverlayRef.current = true;
        }
        return;
      }
      hasPushedAdminOverlayRef.current = false;
      setShowProfileMenu(false);
      setIsMobileSidebarOpen(false);
      setPreviewMaterial(null);
      setEditingMaterial(null);
      setEditingAdminSubject(null);
      setIsAddCoordOpen(false);
      setIsAddDriveModalOpen(false);
      setIsChangePasswordOpen(false);
      setDeleteConfirm(null);
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      delete nbWin.__closeNoteBaseModalIfOpen;
      window.removeEventListener('popstate', handlePopState);
    };
  }, [
    isLoggedIn,
    previewMaterial,
    deleteConfirm,
    isDeletingConfirm,
    isChangePasswordOpen,
    isAddCoordOpen,
    isAddDriveModalOpen,
    editingAdminSubject,
    editingMaterial,
    showProfileMenu,
    isMobileSidebarOpen,
  ]);

  const hasPushedAdminOverlayRef = useRef(false);
  const skipNextOverlayHistoryBackRef = useRef(false);
  const ignoreNextAdminPopCountRef = useRef(0);
  const anyAdminOverlayOpen = Boolean(
    previewMaterial ||
      deleteConfirm ||
      isChangePasswordOpen ||
      isAddCoordOpen ||
      isAddDriveModalOpen ||
      editingAdminSubject ||
      editingMaterial ||
      showProfileMenu ||
      isMobileSidebarOpen
  );
  const anyAdminOverlayOpenRef = useRef(anyAdminOverlayOpen);
  anyAdminOverlayOpenRef.current = anyAdminOverlayOpen;

  const popAdminOverlayBeforeLeave = (): Promise<void> => {
    if (
      typeof window === 'undefined' ||
      !hasPushedAdminOverlayRef.current ||
      window.history.state?.modal !== 'admin-overlay'
    ) {
      hasPushedAdminOverlayRef.current = false;
      return Promise.resolve();
    }
    hasPushedAdminOverlayRef.current = false;
    ignoreNextAdminPopCountRef.current += 1;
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
    if (anyAdminOverlayOpen && !hasPushedAdminOverlayRef.current) {
      skipNextOverlayHistoryBackRef.current = false;
      if (window.history.state?.modal !== 'admin-overlay') {
        window.history.pushState({ modal: 'admin-overlay' }, '');
      }
      hasPushedAdminOverlayRef.current = true;
    } else if (!anyAdminOverlayOpen && hasPushedAdminOverlayRef.current) {
      hasPushedAdminOverlayRef.current = false;
      const shouldSkipBack = skipNextOverlayHistoryBackRef.current;
      skipNextOverlayHistoryBackRef.current = false;
      if (!shouldSkipBack && window.history.state?.modal === 'admin-overlay') {
        ignoreNextAdminPopCountRef.current += 1;
        window.history.back();
      }
    }
  }, [anyAdminOverlayOpen]);

  if (!authChecked) {
    return (
      <div className="h-[100dvh] w-full bg-[#f3effb] flex items-center justify-center text-slate-600 text-sm font-semibold">
        Verifying admin session...
      </div>
    );
  }

  // Handle Admin ID & Password Change Submit (Processed securely on server without client password storage)
  const handleAdminPasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUpdatingPassword || isUpdatingPasswordRef.current) return;
    setPasswordChangeError('');

    const cleanNewId = changePasswordForm.newAdminId.trim();
    const cleanCurrentPass = changePasswordForm.currentPassword.trim();
    const cleanNewPass = changePasswordForm.newPassword.trim();
    const cleanConfirmPass = changePasswordForm.confirmPassword.trim();

    if (cleanNewId.length < 3 || cleanNewId.length > 64) {
      setPasswordChangeError('Admin ID must be between 3 and 64 characters.');
      return;
    }

    if (!cleanCurrentPass) {
      setPasswordChangeError('Please enter your current password.');
      return;
    }

    const isIdChanging = cleanNewId !== storedAdminId.trim();
    const isPasswordChanging = cleanNewPass.length > 0 || cleanConfirmPass.length > 0;

    if (!isIdChanging && !isPasswordChanging) {
      setPasswordChangeError('Please enter a new Admin ID or a new password.');
      return;
    }

    if (isPasswordChanging) {
      if (cleanNewPass.length < 8) {
        setPasswordChangeError('New password must be at least 8 characters long.');
        return;
      }
      if (cleanNewPass !== cleanConfirmPass) {
        setPasswordChangeError('New password and confirm password do not match.');
        return;
      }
    }

    isUpdatingPasswordRef.current = true;
    setIsUpdatingPassword(true);

    try {
      const response = await fetch('/api/admin/auth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'update-profile',
          newId: cleanNewId,
          currentPassword: cleanCurrentPass,
          ...(cleanNewPass ? { newPassword: cleanNewPass } : {}),
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        setPasswordChangeError(data.error || 'Failed to update Admin credentials.');
        return;
      }

      const nextAdminId = data.adminId || cleanNewId;
      setStoredAdminId(nextAdminId);
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('notehub_admin_id', nextAdminId);
        } catch {}
      }

      setIsChangePasswordOpen(false);
      setChangePasswordForm({
        newAdminId: nextAdminId,
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      });
      showToast(`🔐 ${data.message || 'Admin credentials updated in cloud database!'}`, 'success');
    } catch (err: unknown) {
      console.error('Error updating admin credentials:', err);
      setPasswordChangeError(err instanceof Error && err.message ? err.message : 'Failed to update credentials in database.');
    } finally {
      isUpdatingPasswordRef.current = false;
      setIsUpdatingPassword(false);
    }
  };

  // =========================================================================
  // VIEW 1: ADMIN LOGIN SCREEN
  // =========================================================================
  if (!isLoggedIn) {
    return (
      <div className="h-[100dvh] max-h-[100dvh] w-full bg-[#f3effb] relative flex flex-col items-center justify-start pt-[max(env(safe-area-inset-top),1.25rem)] pb-[max(env(safe-area-inset-bottom),1.25rem)] px-4 sm:p-6 overflow-y-auto overflow-x-hidden selection:bg-purple-200">
        
        {/* Ambient Background Glows */}
        <div className="fixed inset-0 overflow-hidden pointer-events-none">
          <div className="absolute top-[-100px] left-[-100px] w-96 h-96 bg-[#e8dcfa]/70 rounded-full blur-3xl" />
          <div className="absolute bottom-[-100px] right-[-100px] w-[500px] h-[500px] bg-[#dfd4f6]/60 rounded-full blur-3xl" />
        </div>

        {/* Login Box & Legal Footer */}
        <div className="w-full max-w-md mx-auto my-auto flex flex-col items-center relative z-10 py-2 sm:py-4">
          <div className="bg-white rounded-3xl border border-slate-100/90 shadow-[0_12px_40px_rgba(79,70,229,0.08)] w-full p-6 sm:p-8 space-y-6 relative animate-in fade-in zoom-in-95 duration-200">
          
          {/* Top-Right 3-Dot Menu */}
          <PortalAboutMenu />

          {/* Brand Header (Click logo to toggle Dark / Light mode) */}
          <div className="text-center space-y-2">
            <NoteBaseLogoToggle className="inline-flex flex-col items-center group px-3 py-1">
              <div className="w-16 h-16 flex items-center justify-center mx-auto transition-transform group-hover:scale-105">
                <Image
                  src="/logo.png?v=4"
                  alt="NoteBase Logo"
                  width={64}
                  height={64}
                  className="w-full h-full object-contain"
                />
              </div>
              <h1 className="text-2xl font-black text-[#111827] tracking-tight mt-1">
                Note<span className="text-[#111827]">Base</span>
              </h1>
            </NoteBaseLogoToggle>
            <p className="text-xs sm:text-sm text-slate-500 font-medium">
              Administrator Management Sign In
            </p>
          </div>

          {/* Login Form */}
          <form onSubmit={handleLoginSubmit} className="space-y-4">
            
            {/* Admin ID */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 block">
                Admin ID / Username <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  placeholder="Enter Admin ID"
                  value={adminId}
                  onChange={(e) => setAdminId(e.target.value)}
                  className="w-full h-12 px-4 bg-slate-50/60 border border-slate-200/90 rounded-2xl text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all shadow-sm"
                />
              </div>
            </div>

            {/* Password */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 block">
                Password <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <input
                  type={showLoginPassword ? 'text' : 'password'}
                  required
                  placeholder="Enter admin password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-12 pl-4 pr-11 bg-slate-50/60 border border-slate-200/90 rounded-2xl text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all shadow-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPassword(!showLoginPassword)}
                  className="p-1 rounded-md text-slate-400 hover:text-slate-600 absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer transition-colors"
                >
                  {showLoginPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Error Message */}
            {loginError && (
              <div className="p-3 bg-red-50 border border-red-200 text-red-600 rounded-xl text-xs font-semibold flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{loginError}</span>
              </div>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full h-12 rounded-2xl bg-[#3b49df] hover:bg-[#323fc0] active:scale-[0.99] text-white text-sm font-bold shadow-md shadow-indigo-200/50 hover:shadow-lg transition-all flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-60"
            >
              {isSubmitting ? (
                <div className="flex items-center space-x-2">
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Signing in...</span>
                </div>
              ) : (
                <>
                  <span>Sign In as Admin</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          </div>

          <PortalLegalFooter />
        </div>

      </div>
    );
  }

  // =========================================================================
  // VIEW 2: ADMIN DASHBOARD (Primary overview after Admin login)
  // =========================================================================
  return (
    <div className="h-[100dvh] max-h-[100dvh] w-full bg-[#f8fafc] text-slate-800 flex flex-col md:flex-row antialiased selection:bg-purple-100 overflow-hidden">
      
      {/* MOBILE COMPACT TOP BAR (Minimized Sidebar Header on Mobile) */}
      <div className="md:hidden bg-white border-b border-slate-100 px-4 pt-[max(env(safe-area-inset-top),0.75rem)] pb-3 flex items-center justify-between shrink-0 z-30 shadow-xs">
        <NoteBaseLogoToggle className="flex items-center space-x-2.5 group px-1 py-0.5">
          <Image src="/logo.png?v=4" alt="NoteBase Logo" width={32} height={32} className="w-8 h-8 object-contain transition-transform group-hover:scale-105" />
          <span className="text-lg font-black text-[#111827] tracking-tight">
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

      {/* -------------------------------------------------------------------
          LEFT SIDEBAR (Collapsible Drawer on Mobile, Static Sidebar on Desktop)
         ------------------------------------------------------------------- */}
      <aside className={`fixed inset-y-0 left-0 z-50 w-72 md:w-64 md:static bg-white border-r border-slate-100/90 flex flex-col justify-between shrink-0 pt-[max(env(safe-area-inset-top),1.25rem)] pb-[max(env(safe-area-inset-bottom),1.25rem)] px-5 md:py-6 md:px-5 space-y-6 shadow-xl md:shadow-none overflow-y-auto transition-transform duration-200 ease-out ${
        isMobileSidebarOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
      }`}>
        
        {/* Top: Brand Logo + Mobile Minimize Button */}
        <div className="space-y-6">
          <div className="flex items-center justify-between px-2">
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
              <span className="text-xl font-black text-[#111827] tracking-tight">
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

          {/* Navigation Menu Links */}
          <nav className="space-y-1.5 text-xs font-semibold">
            
            {/* 1. Dashboard */}
            <button
              type="button"
              onClick={() => selectAdminNav('Dashboard')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Dashboard'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Home className="w-4 h-4 stroke-[2.2]" />
              <span>Dashboard</span>
            </button>

            {/* 2. Coordinators */}
            <button
              type="button"
              onClick={() => selectAdminNav('Coordinators')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Coordinators'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Users className="w-4 h-4" />
              <span>Coordinators</span>
            </button>

            {/* 2A. Coordinator Login Logs */}
            <button
              type="button"
              onClick={() => selectAdminNav('Coordinator Login Logs')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Coordinator Login Logs'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <History className="w-4 h-4" />
              <span>Coordinator Login Logs</span>
            </button>

            {/* 2B. Coordinator Issues */}
            <button
              type="button"
              onClick={() => selectAdminNav('Issues')}
              className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Issues'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center space-x-3.5">
                <MessageSquareWarning className="w-4 h-4" />
                <span>Coordinator Issues</span>
              </span>
              {liveOpenIssuesCount > 0 && (
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  activeNav === 'Issues'
                    ? 'bg-white/20 text-white'
                    : 'bg-amber-100 text-amber-800'
                }`}>
                  {liveOpenIssuesCount}
                </span>
              )}
            </button>

            {/* 2C. Students Issues */}
            <button
              type="button"
              onClick={() => selectAdminNav('Student Issues')}
              className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Student Issues'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center space-x-3.5">
                <GraduationCap className="w-4 h-4" />
                <span>Students Issues</span>
              </span>
              {liveOpenStudentIssuesCount > 0 && (
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  activeNav === 'Student Issues'
                    ? 'bg-white/20 text-white'
                    : 'bg-amber-100 text-amber-800'
                }`}>
                  {liveOpenStudentIssuesCount}
                </span>
              )}
            </button>

            {/* 2D. Talking Coordinator */}
            <button
              type="button"
              onClick={() => selectAdminNav('Talking Coordinator')}
              className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Talking Coordinator'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center space-x-3.5">
                <MessageSquare className="w-4 h-4" />
                <span>Talking Coordinator</span>
              </span>
              {coordinatorMessages.filter((m) => m.sender_role === 'coordinator' && !m.is_seen).length > 0 && (
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  activeNav === 'Talking Coordinator'
                    ? 'bg-white/20 text-white'
                    : 'bg-emerald-100 text-emerald-800'
                }`}>
                  {coordinatorMessages.filter((m) => m.sender_role === 'coordinator' && !m.is_seen).length}
                </span>
              )}
            </button>

            {/* 3. All Materials */}
            <button
              type="button"
              onClick={() => selectAdminNav('All Materials')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'All Materials'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Layers className="w-4 h-4" />
              <span>All Materials</span>
            </button>

            {/* 4. Upload Material */}
            <button
              type="button"
              onClick={() => selectAdminNav('Upload Material')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Upload Material'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <UploadCloud className="w-4 h-4" />
              <span>Upload Material</span>
            </button>

            {/* 5. Add Subject */}
            <button
              type="button"
              onClick={() => selectAdminNav('Add Subject')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Add Subject'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <BookOpen className="w-4 h-4" />
              <span>Add Subject</span>
            </button>

            {/* 5. Manage by Year */}
            <button
              type="button"
              onClick={() => selectAdminNav('Manage by Year')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Manage by Year'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Calendar className="w-4 h-4" />
              <span>Manage by Year</span>
            </button>

            {/* 6. Manage by Branch */}
            <button
              type="button"
              onClick={() => selectAdminNav('Manage by Branch')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Manage by Branch'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <GitBranch className="w-4 h-4" />
              <span>Manage by Branch</span>
            </button>

            {/* 7. Statistics */}
            <button
              type="button"
              onClick={() => selectAdminNav('Statistics')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Statistics'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <BarChart3 className="w-4 h-4" />
              <span>Statistics</span>
            </button>

            {/* 7B. Student Analytics */}
            <button
              type="button"
              onClick={() => selectAdminNav('Student Analytics')}
              className={`w-full flex items-center space-x-3.5 px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                activeNav === 'Student Analytics'
                  ? 'bg-[#3b49df] text-white font-bold shadow-md shadow-indigo-100'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <TrendingUp className="w-4 h-4" />
              <span>Student Analytics</span>
            </button>

            {/* 8. Quick Portal Links (Student & Coordinator URLs) */}
            <div className="pt-1 space-y-1.5">
              <button
                type="button"
                onClick={() => setPortalLinksOpen((prev) => !prev)}
                className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl transition-all cursor-pointer text-left ${
                  portalLinksOpen
                    ? 'bg-indigo-50 text-indigo-700 font-bold border border-indigo-100'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                <span className="flex items-center space-x-3.5">
                  <Link2 className="w-4 h-4" />
                  <span>Portal Links</span>
                </span>
                <ChevronDown
                  className={`w-4 h-4 transition-transform duration-200 ${
                    portalLinksOpen ? 'rotate-180 text-indigo-600' : 'text-slate-400'
                  }`}
                />
              </button>

              {portalLinksOpen && (
                <div className="pl-2 pr-1 py-1 space-y-1.5 animate-in fade-in slide-in-from-top-1 duration-150">
                  {[
                    {
                      label: 'Student Portal',
                      url: 'https://notebase-sigma.vercel.app/',
                    },
                    {
                      label: 'Coordinator Portal',
                      url: 'https://notebase-sigma.vercel.app/coordinator',
                    },
                  ].map((portal) => (
                    <a
                      key={portal.url}
                      href={portal.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setIsMobileSidebarOpen(false)}
                      className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-slate-50 hover:bg-indigo-50 border border-slate-200/80 hover:border-indigo-200 transition-colors group"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="text-[11px] font-bold text-slate-800 group-hover:text-indigo-700">
                          {portal.label}
                        </div>
                        <div className="text-[10px] text-slate-500 truncate">
                          {portal.url}
                        </div>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-600 shrink-0" />
                    </a>
                  ))}
                </div>
              )}
            </div>

          </nav>
        </div>

        {/* Bottom Sidebar: Admin Profile & Sign Out (Matching Coordinator Page Logic) */}
        <div className="pt-6 border-t border-slate-100 flex items-center justify-between">
          <button 
            type="button"
            onClick={() => {
              const nextOpen = !showProfileMenu;
              setShowProfileMenu(nextOpen);
              setIsMobileSidebarOpen(false);
              if (nextOpen) {
                adminMainRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
              }
            }}
            className="flex items-center space-x-3 text-left hover:opacity-80 transition-opacity cursor-pointer flex-1"
          >
            <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
              <User className="w-5 h-5" />
            </div>
            <div className="overflow-hidden">
              <div className="text-sm font-bold text-slate-900 truncate max-w-[130px]">
                Administrator
              </div>
              <div className="text-xs text-indigo-600 font-medium truncate max-w-[130px]" title={storedAdminId}>
                ID: {storedAdminId}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={handleAdminLogout}
            title="Sign out of Admin Dashboard"
            className="w-9 h-9 rounded-xl hover:bg-red-50 text-slate-400 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>

      </aside>

      {/* -------------------------------------------------------------------
          MAIN DASHBOARD BODY
         ------------------------------------------------------------------- */}
      <main ref={adminMainRef} className="flex-1 p-4 pb-[max(env(safe-area-inset-bottom),1.5rem)] sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto w-full overflow-y-auto">
        
        {/* Top Header Bar */}
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center space-x-3.5">
            <div className="w-11 h-11 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-md shadow-indigo-100 shrink-0">
              <Crown className="w-6 h-6 stroke-[2.2]" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                {activeNav === 'Dashboard' && 'Admin Dashboard'}
                {activeNav === 'All Materials' && 'All Materials'}
                {activeNav === 'Coordinators' && 'Coordinators Management'}
                {activeNav === 'Coordinator Login Logs' && 'Coordinator Login Logs'}
                {activeNav === 'Issues' && 'Coordinator Issues'}
                {activeNav === 'Student Issues' && 'Students Issues'}
                {activeNav === 'Upload Material' && 'Upload Material'}
                {activeNav === 'Statistics' && 'Cloud Storage & Statistics'}
                {activeNav === 'Student Analytics' && 'Student Portal Analytics'}
                {activeNav === 'Manage by Year' && 'Manage by Academic Year'}
                {activeNav === 'Manage by Branch' && 'Manage by Branch & Group'}
                {activeNav === 'Add Subject' && 'Subjects Curriculum Management'}
                {activeNav !== 'Dashboard' &&
                  activeNav !== 'All Materials' &&
                  activeNav !== 'Coordinators' &&
                  activeNav !== 'Coordinator Login Logs' &&
                  activeNav !== 'Issues' &&
                  activeNav !== 'Student Issues' &&
                  activeNav !== 'Upload Material' &&
                  activeNav !== 'Statistics' &&
                  activeNav !== 'Student Analytics' &&
                  activeNav !== 'Manage by Year' &&
                  activeNav !== 'Manage by Branch' &&
                  activeNav !== 'Add Subject' &&
                  activeNav}
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 font-medium">
                {activeNav === 'Dashboard' && 'Manage Coordinators, Notes, PYQs and All Years'}
                {activeNav === 'All Materials' && 'View, search, filter and manage all uploaded academic materials'}
                {activeNav === 'Coordinators' && 'Manage student and faculty coordinators across branches and years'}
                {activeNav === 'Coordinator Login Logs' && 'Audit trail of Coordinator portal logins (latest 10 entries shown)'}
                {activeNav === 'Issues' && 'Review, solve, reply to, and permanently delete issues reported by coordinators'}
                {activeNav === 'Student Issues' && 'Review, resolve, and manage issues reported by students'}
                {activeNav === 'Upload Material' && 'Publish Notes, PYQs, and Video Lectures to any Year & Branch'}
                {activeNav === 'Statistics' && 'Google Drive storage integration, Supabase database sync & platform metrics'}
                {activeNav === 'Student Analytics' && 'Track student portal loads and most-searched filters across dates, weeks, months & custom ranges'}
                {activeNav === 'Manage by Year' && 'Year-wise breakdown of branches, coordinators, subjects, and labs'}
                {activeNav === 'Manage by Branch' && 'Branch & group-wise breakdown across academic years, coordinators, subjects, and labs'}
                {activeNav === 'Add Subject' && 'Add, rename, or remove subjects across years, branches, and semesters'}
                {activeNav === 'Talking Coordinator' && 'Direct encrypted chat and live message history with branch coordinators'}
                {activeNav !== 'Dashboard' &&
                  activeNav !== 'All Materials' &&
                  activeNav !== 'Coordinators' &&
                  activeNav !== 'Coordinator Login Logs' &&
                  activeNav !== 'Issues' &&
                  activeNav !== 'Student Issues' &&
                  activeNav !== 'Upload Material' &&
                  activeNav !== 'Statistics' &&
                  activeNav !== 'Student Analytics' &&
                  activeNav !== 'Manage by Year' &&
                  activeNav !== 'Manage by Branch' &&
                  activeNav !== 'Add Subject' &&
                  activeNav !== 'Talking Coordinator' &&
                  'Manage your portal preferences and configuration'}
              </p>
            </div>
          </div>

          {/* Right Header Icons */}
          <div className="flex items-center space-x-3 self-end sm:self-auto relative">
            {/* Profile Avatar & Dropdown (Matching Coordinator Page Logic) */}
            <div ref={profileMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setShowProfileMenu(!showProfileMenu)}
                title="Administrator Account"
                className="w-10 h-10 rounded-full bg-white border border-slate-200/80 hover:bg-slate-50 flex items-center justify-center text-slate-700 hover:text-slate-900 transition-colors shadow-sm cursor-pointer"
              >
                <User className="w-4 h-4 text-slate-600" />
              </button>

              {/* Profile Menu Dropdown */}
              {showProfileMenu && (
                <div className="absolute right-0 mt-3 w-64 bg-white rounded-3xl shadow-2xl border border-slate-100 p-4 z-50 animate-in fade-in zoom-in-95 duration-150 space-y-3">
                  <div className="border-b border-slate-100 pb-3">
                    <p className="text-xs text-slate-400 font-semibold uppercase tracking-wider">System Role</p>
                    <p className="text-sm font-bold text-slate-900 mt-0.5">Administrator</p>
                    <p className="text-xs text-indigo-600 font-semibold truncate">ID: {storedAdminId}</p>
                  </div>
                  <div className="space-y-1 text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => {
                        setShowProfileMenu(false);
                        setPasswordChangeError('');
                        setChangePasswordForm({
                          newAdminId: storedAdminId,
                          currentPassword: '',
                          newPassword: '',
                          confirmPassword: '',
                        });
                        setShowCurrentPassword(false);
                        setShowNewPassword(false);
                        setIsChangePasswordOpen(true);
                      }}
                      className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer text-left"
                    >
                      <Key className="w-3.5 h-3.5 text-slate-500" />
                      <span>Change ID &amp; Password</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleAdminLogout}
                      className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-red-600 hover:bg-red-50 transition-colors cursor-pointer text-left font-bold border-t border-slate-100 mt-1"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* =================================================================
            VIEW 1: DASHBOARD (Top 4 KPI cards + Coordinators & Overview, NO All Materials table)
           ================================================================= */}
        {activeNav === 'Dashboard' && (
          <div className="space-y-6 animate-in fade-in duration-200">
            {/* 1. TOP STAT KPI CARDS (5 Clickable Cards Row) */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              
              {/* Card 1: Total Notes */}
              <button
                type="button"
                onClick={() => {
                  setActiveNav('All Materials');
                  setTypeFilter('Notes');
                  setYearFilter('All');
                  setBranchFilter('All');
                  setSemesterFilter('All');
                  setSubjectFilter('All');
                  setSearchQuery('');
                  setShowAllUnfiltered(true);
                }}
                className="bg-white hover:border-indigo-200 hover:shadow-md transition-all rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex items-center justify-between text-left cursor-pointer group"
              >
                <div className="flex items-center space-x-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-purple-50 group-hover:bg-purple-100 text-purple-600 flex items-center justify-center shrink-0 transition-colors">
                    <Calendar className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium">Total Notes</p>
                    <div className="flex items-baseline space-x-2 mt-0.5">
                      <span className="text-2xl font-black text-slate-900">
                        {isLoadingSummary && !dashboardSummary ? '...' : liveCounts.notes}
                      </span>
                    </div>
                  </div>
                </div>
              </button>

              {/* Card 2: PYQs */}
              <button
                type="button"
                onClick={() => {
                  setActiveNav('All Materials');
                  setTypeFilter('PYQs');
                  setYearFilter('All');
                  setBranchFilter('All');
                  setSemesterFilter('All');
                  setSubjectFilter('All');
                  setSearchQuery('');
                  setShowAllUnfiltered(true);
                }}
                className="bg-white hover:border-blue-200 hover:shadow-md transition-all rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex items-center justify-between text-left cursor-pointer group"
              >
                <div className="flex items-center space-x-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-blue-50 group-hover:bg-blue-100 text-blue-600 flex items-center justify-center shrink-0 transition-colors">
                    <FileText className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium">PYQs</p>
                    <div className="flex items-baseline space-x-2 mt-0.5">
                      <span className="text-2xl font-black text-slate-900">
                        {isLoadingSummary && !dashboardSummary ? '...' : liveCounts.pyqs}
                      </span>
                    </div>
                  </div>
                </div>
              </button>

              {/* Card 3: Lab Manuals */}
              <button
                type="button"
                onClick={() => {
                  setActiveNav('All Materials');
                  setTypeFilter('Lab Manual');
                  setYearFilter('All');
                  setBranchFilter('All');
                  setSemesterFilter('All');
                  setSubjectFilter('All');
                  setSearchQuery('');
                  setShowAllUnfiltered(true);
                }}
                className="bg-white hover:border-teal-200 hover:shadow-md transition-all rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex items-center justify-between text-left cursor-pointer group"
              >
                <div className="flex items-center space-x-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-teal-50 group-hover:bg-teal-100 text-teal-600 flex items-center justify-center shrink-0 transition-colors">
                    <FlaskConical className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium">Lab Manuals</p>
                    <div className="flex items-baseline space-x-2 mt-0.5">
                      <span className="text-2xl font-black text-slate-900">
                        {isLoadingSummary && !dashboardSummary ? '...' : liveCounts.labManuals}
                      </span>
                    </div>
                  </div>
                </div>
              </button>

              {/* Card 4: Coordinators */}
              <button
                type="button"
                onClick={() => setActiveNav('Coordinators')}
                className="bg-white hover:border-purple-200 hover:shadow-md transition-all rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex items-center justify-between text-left cursor-pointer group"
              >
                <div className="flex items-center space-x-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-purple-50 group-hover:bg-purple-100 text-purple-600 flex items-center justify-center shrink-0 transition-colors">
                    <Users className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium">Coordinators</p>
                    <p className="text-2xl font-black text-slate-900 mt-0.5">
                      {isLoadingSummary && !dashboardSummary ? '...' : liveCoordinatorsCount}
                    </p>
                  </div>
                </div>
              </button>

              {/* Card 5: Total Files & Storage Progress */}
              <button
                type="button"
                onClick={() => {
                  setActiveNav('All Materials');
                  setTypeFilter('All');
                  setYearFilter('All');
                  setBranchFilter('All');
                  setSemesterFilter('All');
                  setSubjectFilter('All');
                  setSearchQuery('');
                  setShowAllUnfiltered(true);
                }}
                className="bg-white hover:border-emerald-200 hover:shadow-md transition-all rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex items-center justify-between text-left cursor-pointer group"
              >
                <div className="flex items-center space-x-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-50 group-hover:bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0 transition-colors">
                    <Layers className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium">Total Files</p>
                    <p className="text-2xl font-black text-slate-900 mt-0.5">
                      {isLoadingSummary && !dashboardSummary ? '...' : liveCounts.totalFiles}
                    </p>
                  </div>
                </div>

                <div className="text-right space-y-1">
                  <p className="text-[10px] text-slate-400 font-semibold uppercase">Cloud</p>
                  <p className="text-xs font-bold text-slate-800">Google Drive</p>
                  <span className="inline-block text-[10px] font-semibold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full">
                    Active
                  </span>
                </div>
              </button>

            </section>

            {/* Supabase Disconnected Alert Banner if tables or credentials have an issue */}
            {supabaseHealth.checked && !supabaseHealth.connected && (
              <div className="p-4 bg-red-50/90 border border-red-200 rounded-3xl flex items-start space-x-3 text-xs text-red-800 animate-in fade-in duration-150">
                <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold text-red-900">
                    Supabase Database is NOT Connected or Tables are Missing
                  </p>
                  <p className="text-red-700">
                    {supabaseHealth.error || 'Please check environment variables (NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY).'}
                  </p>
                  <p className="text-[11px] text-red-600 font-medium">
                    1. If you just set variables on Vercel, remember to click <strong>Deployments &gt; Redeploy</strong> on Vercel.<br />
                    2. In Supabase Dashboard, open <strong>SQL Editor</strong> and run <code>supabase-schema.sql</code> to create all required tables.
                  </p>
                </div>
              </div>
            )}

            {/* Dashboard Main Content (Full Width Academic Overview) */}
            <div className="w-full bg-white rounded-3xl border border-slate-100/90 p-6 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-6">
              
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-5">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shadow-sm">
                    <Zap className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-slate-900">
                      Academic Overview
                    </h2>
                    <p className="text-xs text-slate-400">Resource distribution across academic branches and years</p>
                  </div>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    disabled={isLoadingSummary || isLoadingMaterials}
                    onClick={() => {
                      syncDashboardSummary(true, true);
                      if (loadedResourcesRef.current.materials) {
                        syncAllMaterials(true);
                      }
                    }}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-all cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${(isLoadingSummary || isLoadingMaterials) ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveNav('All Materials')}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-2xl bg-[#3b49df] hover:bg-[#323fc0] text-white text-xs font-bold shadow-sm shadow-indigo-100 transition-all cursor-pointer"
                  >
                    <span>Open All Materials</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Quick Stats Cards Grid (Separate cards for 1st Year, 2nd Year, 3rd Year, 4th Year) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* 1st Year Card */}
                <div 
                  onClick={() => {
                    setSelectedManageYear('1st Year');
                    setActiveNav('Manage by Year');
                  }}
                  className="p-5 rounded-2xl bg-purple-50/60 border border-purple-100/80 hover:bg-purple-50 hover:shadow-sm transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-purple-700 font-bold uppercase tracking-wider">1st Year</p>
                    <span className="text-[10px] font-semibold text-purple-600 bg-purple-100/80 px-2 py-0.5 rounded-full">Groups</span>
                  </div>
                  <p className="text-2xl font-black text-slate-900 mt-2">
                    {liveCounts.years['1st Year'] ?? 0} Files
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Foundation courses & group syllabus</p>
                </div>

                {/* 2nd Year Card */}
                <div 
                  onClick={() => {
                    setSelectedManageYear('2nd Year');
                    setActiveNav('Manage by Year');
                  }}
                  className="p-5 rounded-2xl bg-blue-50/60 border border-blue-100/80 hover:bg-blue-50 hover:shadow-sm transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-blue-700 font-bold uppercase tracking-wider">2nd Year</p>
                    <span className="text-[10px] font-semibold text-blue-600 bg-blue-100/80 px-2 py-0.5 rounded-full">Sem 3 & 4</span>
                  </div>
                  <p className="text-2xl font-black text-slate-900 mt-2">
                    {liveCounts.years['2nd Year'] ?? 0} Files
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Core departmental foundation & labs</p>
                </div>

                {/* 3rd Year Card */}
                <div 
                  onClick={() => {
                    setSelectedManageYear('3rd Year');
                    setActiveNav('Manage by Year');
                  }}
                  className="p-5 rounded-2xl bg-indigo-50/60 border border-indigo-100/80 hover:bg-indigo-50 hover:shadow-sm transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-indigo-700 font-bold uppercase tracking-wider">3rd Year</p>
                    <span className="text-[10px] font-semibold text-indigo-600 bg-indigo-100/80 px-2 py-0.5 rounded-full">Sem 5 & 6</span>
                  </div>
                  <p className="text-2xl font-black text-slate-900 mt-2">
                    {liveCounts.years['3rd Year'] ?? 0} Files
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Most actively accessed uploads</p>
                </div>

                {/* 4th Year Card */}
                <div 
                  onClick={() => {
                    setSelectedManageYear('4th Year');
                    setActiveNav('Manage by Year');
                  }}
                  className="p-5 rounded-2xl bg-emerald-50/60 border border-emerald-100/80 hover:bg-emerald-50 hover:shadow-sm transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-emerald-700 font-bold uppercase tracking-wider">4th Year</p>
                    <span className="text-[10px] font-semibold text-emerald-600 bg-emerald-100/80 px-2 py-0.5 rounded-full">Sem 7 & 8</span>
                  </div>
                  <p className="text-2xl font-black text-slate-900 mt-2">
                    {liveCounts.years['4th Year'] ?? 0} Files
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Advanced electives & semester projects</p>
                </div>
              </div>

              {/* One-time notice if material_counts counter column is not yet added in Supabase */}
              {counterColumnMissing && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-900">
                  <div className="flex items-start space-x-2">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      Fast single-column counter (<code>material_counts</code>) has not been added to Supabase yet — once added, the Dashboard will load counts without scanning all tables.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const sql = `alter table public.admin_credentials add column if not exists material_counts jsonb;`;
                      void copyWithToast(sql, '📋 Counter Column SQL copied! Run it in Supabase SQL Editor.', 'success');
                    }}
                    className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold shrink-0 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Counter SQL</span>
                  </button>
                </div>
              )}

              {/* Cloud & Supabase Sync Status */}
              <div className="p-5 rounded-2xl bg-slate-50/80 border border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center space-x-3.5">
                  <div className="w-11 h-11 rounded-2xl bg-white border border-slate-200/80 text-indigo-600 flex items-center justify-center shadow-sm shrink-0">
                    <Layers className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-xs sm:text-sm font-bold text-slate-800">Supabase Cloud Database</p>
                    <p className="text-xs text-slate-500">Live PostgreSQL database records sync (PDF files stored exclusively in Google Drive)</p>
                  </div>
                </div>
                <span className="self-start sm:self-auto px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold border border-emerald-200">
                  Online & Active
                </span>
              </div>

            </div>
          </div>
        )}

        {/* =================================================================
            VIEW 2: ALL MATERIALS VIEW
           ================================================================= */}
        {activeNav === 'All Materials' && (
          <div className="w-full bg-white rounded-3xl border border-slate-100/90 p-6 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-6 animate-in fade-in duration-200">
            
            {/* Header: Title + Segmented Tabs (All | Notes | PYQs) */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-5">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-2xl bg-purple-50 text-indigo-600 flex items-center justify-center shadow-sm">
                  <Layers className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg sm:text-xl font-bold text-slate-900">
                    All Materials
                  </h2>
                  <p className="text-xs text-slate-400">Manage, review, download and delete uploaded materials</p>
                </div>
              </div>

              {/* Segmented Filter Pills + Refresh */}
              <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold">
                <button
                  type="button"
                  disabled={isLoadingRecent || !canFetchMaterials}
                  onClick={() => {
                    if (!canFetchMaterials) return;
                    loadedResourcesRef.current.materials = false;
                    setHasSyncedAllMaterials(false);
                    fetchRecentMaterialsPage({ reset: true });
                  }}
                  className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer disabled:opacity-50 mr-1"
                  title="Reload latest matching materials from database"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingRecent ? 'animate-spin' : ''}`} />
                  <span>{isLoadingRecent ? 'Loading...' : 'Refresh'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTypeFilter('All')}
                  className={`px-4 py-1.5 rounded-xl transition-all cursor-pointer ${
                    typeFilter === 'All'
                      ? 'bg-[#3b49df] text-white shadow-sm'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setTypeFilter('Notes')}
                  className={`inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl transition-all cursor-pointer ${
                    typeFilter === 'Notes'
                      ? 'bg-[#3b49df] text-white shadow-sm'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <FileText className={`w-3.5 h-3.5 ${typeFilter === 'Notes' ? 'text-white' : 'text-slate-400'}`} />
                  <span>Notes</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTypeFilter('PYQs')}
                  className={`inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl transition-all cursor-pointer ${
                    typeFilter === 'PYQs'
                      ? 'bg-[#3b49df] text-white shadow-sm'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <FileCheck className={`w-3.5 h-3.5 ${typeFilter === 'PYQs' ? 'text-white' : 'text-slate-400'}`} />
                  <span>PYQs</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTypeFilter('Lab Manual')}
                  className={`inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl transition-all cursor-pointer ${
                    typeFilter === 'Lab Manual'
                      ? 'bg-[#3b49df] text-white shadow-sm'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <FlaskConical className={`w-3.5 h-3.5 ${typeFilter === 'Lab Manual' ? 'text-white' : 'text-slate-400'}`} />
                  <span>Lab Manual</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTypeFilter('Lectures')}
                  className={`inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl transition-all cursor-pointer ${
                    typeFilter === 'Lectures'
                      ? 'bg-[#3b49df] text-white shadow-sm'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Video className={`w-3.5 h-3.5 ${typeFilter === 'Lectures' ? 'text-white' : 'text-slate-400'}`} />
                  <span>Lectures</span>
                </button>
              </div>
            </div>

            {/* Sequential Filter Chain: Year -> Branch -> Semester -> Subject */}
            <div className="bg-slate-50/70 border border-slate-200/80 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center space-x-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Step-by-Step Filter:
                  </span>
                  <span className="text-xs font-semibold text-slate-500">
                    Year <span className="text-indigo-400">→</span> Branch <span className="text-indigo-400">→</span> Semester <span className="text-indigo-400">→</span> Subject
                  </span>
                </div>
                {(yearFilter !== 'All' || branchFilter !== 'All' || semesterFilter !== 'All' || subjectFilter !== 'All' || showAllUnfiltered) && (
                  <button
                    type="button"
                    onClick={() => {
                      setYearFilter('All');
                      setBranchFilter('All');
                      setSemesterFilter('All');
                      setSubjectFilter('All');
                      setShowAllUnfiltered(false);
                    }}
                    className="inline-flex items-center space-x-1.5 text-[11px] font-bold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset Filter Chain</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {/* 1. Year Filter */}
                <div className="relative">
                  <label className="block text-[10px] font-bold uppercase tracking-wide text-slate-500 mb-1">
                    1. Select Year
                  </label>
                  <div className="relative">
                    <select
                      value={yearFilter}
                      onChange={(e) => {
                        setYearFilter(e.target.value);
                        setBranchFilter('All');
                        setSemesterFilter('All');
                        setSubjectFilter('All');
                      }}
                      className="w-full h-11 px-3.5 pr-9 bg-white border border-slate-200/90 rounded-xl text-xs font-semibold text-slate-700 shadow-sm appearance-none cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-400"
                    >
                      <option value="All">Select Year...</option>
                      <option value="1st Year">1st Year</option>
                      <option value="2nd Year">2nd Year</option>
                      <option value="3rd Year">3rd Year</option>
                      <option value="4th Year">4th Year</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* 2. Branch Filter */}
                <div className="relative">
                  <label className={`block text-[10px] font-bold uppercase tracking-wide mb-1 ${yearFilter === 'All' ? 'text-slate-300' : 'text-slate-500'}`}>
                    2. Select Branch
                  </label>
                  <div className="relative">
                    <select
                      disabled={yearFilter === 'All'}
                      value={branchFilter}
                      onChange={(e) => {
                        setBranchFilter(e.target.value);
                        setSemesterFilter('All');
                        setSubjectFilter('All');
                      }}
                      className={`w-full h-11 px-3.5 pr-9 border rounded-xl text-xs font-semibold shadow-sm appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-400 ${
                        yearFilter === 'All' 
                          ? 'bg-slate-100/70 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-60' 
                          : 'bg-white border-slate-200/90 text-slate-700 cursor-pointer'
                      }`}
                    >
                      <option value="All">
                        {yearFilter === 'All' ? 'Select Year First' : 'Select Branch...'}
                      </option>
                      {availableBranches.map((br) => (
                        <option key={br} value={br}>{br}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* 3. Semester Filter */}
                <div className="relative">
                  <label className={`block text-[10px] font-bold uppercase tracking-wide mb-1 ${branchFilter === 'All' ? 'text-slate-300' : 'text-slate-500'}`}>
                    3. Select Semester
                  </label>
                  <div className="relative">
                    <select
                      disabled={branchFilter === 'All'}
                      value={semesterFilter}
                      onChange={(e) => {
                        setSemesterFilter(e.target.value);
                        setSubjectFilter('All');
                      }}
                      className={`w-full h-11 px-3.5 pr-9 border rounded-xl text-xs font-semibold shadow-sm appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-400 ${
                        branchFilter === 'All' 
                          ? 'bg-slate-100/70 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-60' 
                          : 'bg-white border-slate-200/90 text-slate-700 cursor-pointer'
                      }`}
                    >
                      <option value="All">
                        {branchFilter === 'All' ? 'Select Branch First' : 'Select Semester...'}
                      </option>
                      {availableSemesters.map((sem) => (
                        <option key={sem} value={sem}>{sem}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* 4. Subject Filter */}
                <div className="relative">
                  <label className={`block text-[10px] font-bold uppercase tracking-wide mb-1 ${semesterFilter === 'All' ? 'text-slate-300' : 'text-slate-500'}`}>
                    4. Select Subject
                  </label>
                  <div className="relative">
                    <select
                      disabled={semesterFilter === 'All'}
                      value={subjectFilter}
                      onChange={(e) => setSubjectFilter(e.target.value)}
                      className={`w-full h-11 px-3.5 pr-9 border rounded-xl text-xs font-semibold shadow-sm appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-400 ${
                        semesterFilter === 'All' 
                          ? 'bg-slate-100/70 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-60' 
                          : 'bg-white border-slate-200/90 text-slate-700 cursor-pointer'
                      }`}
                    >
                      <option value="All">
                        {semesterFilter === 'All' ? 'Select Semester First' : 'Select Subject...'}
                      </option>
                      {availableSubjects.map((sub) => (
                        <option key={sub} value={sub}>{sub}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              </div>
            </div>

            {/* Search Input Bar */}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by file name, subject, or coordinator..."
                className="w-full h-11 pl-11 pr-10 bg-slate-50/70 border border-slate-200/80 rounded-2xl text-xs sm:text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400 transition-all shadow-sm"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  title="Clear search"
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-600 absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Materials Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600 border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                    <th className="py-3 px-3 w-8">
                      <input 
                        type="checkbox" 
                        checked={isAllSelected}
                        onChange={toggleSelectAll}
                        className="rounded border-slate-300 text-indigo-600 cursor-pointer w-4 h-4" 
                      />
                    </th>
                    <th className="py-3 px-3">File Name</th>
                    <th className="py-3 px-3">Year</th>
                    <th className="py-3 px-3">Branch</th>
                    <th className="py-3 px-3">Subject</th>
                    <th className="py-3 px-3">Type</th>
                    <th className="py-3 px-3">Uploaded By</th>
                    <th className="py-3 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  
                  {/* Dynamic Materials */}
                  {filteredMaterials.map((m) => {
                    const isSelected = selectedMaterialIds.includes(m.id);
                    const fileCat = m.type === 'Lectures' ? 'lecture' : detectPreviewFileCategory(m.fileName, m.file_url, m.file_path);
                    const badgeClasses =
                      fileCat === 'lecture'
                        ? 'bg-purple-50 text-purple-600 border-purple-100'
                        : fileCat === 'image'
                        ? 'bg-emerald-50 text-emerald-600 border-emerald-100'
                        : fileCat === 'html'
                        ? 'bg-indigo-50 text-indigo-600 border-indigo-100'
                        : fileCat === 'pptx'
                        ? 'bg-orange-50 text-orange-600 border-orange-100'
                        : fileCat === 'excel'
                        ? 'bg-teal-50 text-teal-600 border-teal-100'
                        : fileCat === 'word'
                        ? 'bg-blue-50 text-blue-600 border-blue-100'
                        : fileCat === 'text'
                        ? 'bg-sky-50 text-sky-600 border-sky-100'
                        : 'bg-red-50 text-red-600 border-red-100';
                    const badgeLabel =
                      fileCat === 'lecture'
                        ? 'VID'
                        : getDocumentBadgeLabel(m.fileName, m.file_url, m.file_path);
                    return (
                      <tr 
                        key={m.id} 
                        className={`hover:bg-slate-50/70 transition-colors ${isSelected ? 'bg-indigo-50/30' : ''}`}
                      >
                        <td className="py-3.5 px-3">
                          <input 
                            type="checkbox" 
                            checked={isSelected}
                            disabled={!isSelected && selectedMaterialIds.length >= MAX_BULK_SELECT_COUNT}
                            title={!isSelected && selectedMaterialIds.length >= MAX_BULK_SELECT_COUNT ? `Maximum ${MAX_BULK_SELECT_COUNT} files can be selected at once` : undefined}
                            onChange={() => toggleSelectOne(m.id)}
                            className="rounded border-slate-300 text-indigo-600 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed w-4 h-4" 
                          />
                        </td>
                        <td className="py-3.5 px-3 font-semibold text-slate-800">
                          <div className="flex items-center space-x-2.5">
                            <div className={`w-7 h-7 rounded-lg font-bold text-[9px] flex items-center justify-center shrink-0 border ${badgeClasses}`}>
                              {badgeLabel}
                            </div>
                            <span className="truncate max-w-[200px]" title={m.fileName}>
                              {m.fileName}
                            </span>
                          </div>
                        </td>
                        <td className="py-3.5 px-3 text-slate-700 whitespace-nowrap">
                          <span>{m.year}</span>
                          {m.semester && (
                            <span className="block text-[10px] text-slate-400 font-medium">{m.semester}</span>
                          )}
                        </td>
                        <td className="py-3.5 px-3 text-slate-700 font-medium">{m.branch}</td>
                        <td className="py-3.5 px-3 font-semibold text-slate-800">{m.subject}</td>
                        <td className="py-3.5 px-3">
                          <span className={`px-3 py-1 rounded-full text-[10px] font-bold border ${
                            m.type === 'Notes' 
                              ? 'bg-blue-50 text-blue-700 border-blue-100' 
                              : m.type === 'Lectures'
                              ? 'bg-purple-50 text-purple-700 border-purple-100'
                              : m.type === 'Lab Manual'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-100'
                              : 'bg-cyan-50 text-cyan-700 border-cyan-100'
                          }`}>
                            {m.type}
                          </span>
                        </td>
                        <td className="py-3.5 px-3 text-slate-600">{m.uploadedBy}</td>
                        <td className="py-3.5 px-3 text-right">
                          <div className="inline-flex items-center space-x-1.5 text-slate-400">
                            <button
                              type="button"
                              onClick={() => setPreviewMaterial(m)}
                              title="Preview Document"
                              className="p-1 rounded-lg hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownloadSingle(m)}
                              title="Download File"
                              className="p-1 rounded-lg hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                            >
                              <Download className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenEditMaterial(m)}
                              title="Edit Note Name & Details"
                              className="p-1 rounded-lg hover:text-amber-600 hover:bg-amber-50 transition-colors cursor-pointer"
                            >
                              <Edit3 className="w-4 h-4 text-amber-500" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteSingle(m.id, m.fileName)}
                              title="Delete File"
                              className="p-1 rounded-lg text-red-500 hover:text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {filteredMaterials.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-14 text-center">
                        {!canFetchMaterials ? (
                          <div className="max-w-md mx-auto space-y-3">
                            <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto shadow-sm">
                              <Search className="w-6 h-6" />
                            </div>
                            <h4 className="text-sm font-bold text-slate-800">
                              Select All 4 Filters ({[yearFilter, branchFilter, semesterFilter, subjectFilter].filter(v => v !== 'All').length}/4 Selected)
                            </h4>
                            <p className="text-xs text-slate-500 leading-relaxed">
                              Files will only be fetched from the database after selecting all four filters above: <strong>1. Year → 2. Branch → 3. Semester → 4. Subject</strong>.
                            </p>
                            <div className="pt-1 flex items-center justify-center">
                              <button
                                type="button"
                                onClick={() => setShowAllUnfiltered(true)}
                                className="text-xs font-bold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
                              >
                                Or view the latest 5 recently added files
                              </button>
                            </div>
                          </div>
                        ) : isLoadingRecent ? (
                          <div className="flex items-center justify-center space-x-2 text-xs font-semibold text-slate-500">
                            <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                            <span>Loading latest uploaded files...</span>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <p className="text-xs font-semibold text-slate-600">
                              No uploaded materials found for the selected filters.
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                setTypeFilter('All');
                                setYearFilter('All');
                                setBranchFilter('All');
                                setSemesterFilter('All');
                                setSubjectFilter('All');
                                setSearchQuery('');
                                setShowAllUnfiltered(false);
                              }}
                              className="text-xs text-indigo-600 font-bold hover:underline cursor-pointer"
                            >
                              Reset filters
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer: Initially 5 recently added files, click "Load 5 More Files" to load next 5 */}
            {filteredMaterials.length > 0 && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 text-xs">
                <span className="text-slate-500 font-medium">
                  Showing <strong className="text-slate-800">{filteredMaterials.length}</strong> recently added file(s)
                  {hasMoreRecent ? ' • Click button to load next 5' : ' • All matching files loaded'}
                </span>

                {hasMoreRecent && (
                  <button
                    type="button"
                    disabled={isLoadingMoreRecent}
                    onClick={() => fetchRecentMaterialsPage({ reset: false })}
                    className="inline-flex items-center justify-center space-x-1.5 px-5 py-2.5 rounded-2xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold transition-all cursor-pointer disabled:opacity-60"
                  >
                    {isLoadingMoreRecent ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Loading 5 more...</span>
                      </>
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" />
                        <span>Load 5 More Files</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            )}

            {/* Table Bottom Action Row */}
            {isFilterActive && filteredMaterials.length > 0 && (
              <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs font-semibold text-slate-600">
                <div className="flex items-center space-x-2">
                  <input 
                    type="checkbox" 
                    checked={isAllSelected}
                    onChange={toggleSelectAll}
                    className="rounded border-slate-300 text-indigo-600 cursor-pointer w-4 h-4" 
                  />
                  <span>Select All</span>
                </div>
                <span className="text-slate-400">({selectedMaterialIds.length}/{MAX_BULK_SELECT_COUNT} selected)</span>
                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    disabled={isBulkDownloading}
                    onClick={() => void handleBulkDownload()}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed text-indigo-700 border border-indigo-200 transition-all cursor-pointer font-bold"
                  >
                    {isBulkDownloading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isBulkDownloading
                        ? `Zipping${bulkDownloadProgress ? ` (${bulkDownloadProgress})` : '...'}`
                        : selectedMaterialIds.length > 1
                        ? `Download ZIP (${selectedMaterialIds.length})`
                        : 'Download'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleBulkDelete}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-red-50 hover:bg-red-100 active:scale-95 text-red-600 border border-red-200 transition-all cursor-pointer font-bold"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            )}

          </div>
        )}

        {/* =================================================================
            VIEW 3: COORDINATORS VIEW
           ================================================================= */}
        {activeNav === 'Coordinators' && (
          <div className="w-full bg-white rounded-3xl border border-slate-100/90 p-6 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-6 animate-in fade-in duration-200">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Users className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-slate-900">Coordinators Directory</h2>
                  <p className="text-xs text-slate-400">
                    Total {coordinators.length} registered coordinators • Multiple coordinators can share the same Year &amp; Branch with synchronized data
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isLoadingCoordinators}
                  onClick={() => syncCoordinators(true)}
                  className="inline-flex items-center space-x-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingCoordinators ? 'animate-spin' : ''}`} />
                  <span>{isLoadingCoordinators ? 'Loading...' : 'Refresh'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingCoord(null);
                    setShowCoordPassword(false);
                    setCoordForm({ 
                      name: '', 
                      mobile_number: '',
                      branch: 'CSE(AI&ML)', 
                      year: '2nd Year',
                      password: '',
                      status: 'Active'
                    });
                    setCoordModalError(null);
                    setIsAddCoordOpen(true);
                  }}
                  className="inline-flex items-center space-x-1.5 px-4 py-2.5 rounded-xl bg-[#3b49df] hover:bg-indigo-700 active:scale-95 text-white text-xs font-bold shadow-sm transition-all cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Coordinator</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {coordinators.map((coord) => (
                <div key={coord.id} className="p-4 rounded-2xl bg-slate-50/70 border border-slate-100/90 flex flex-col justify-between hover:bg-white hover:shadow-md transition-all space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center space-x-3 overflow-hidden">
                      <div className="w-10 h-10 rounded-full bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center justify-center border border-indigo-200 shadow-sm shrink-0">
                        {coord.initials}
                      </div>
                      <div className="overflow-hidden">
                        <p className="text-xs font-bold text-slate-800 truncate" title={coord.name}>{coord.name}</p>
                        <p className="text-[11px] text-slate-500 truncate" title={`${coord.branch} • ${coord.year}`}>
                          {coord.branch} • {coord.year}
                        </p>
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${
                      coord.status === 'Active' 
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-100' 
                        : 'bg-slate-100 text-slate-500 border-slate-200'
                    }`}>
                      {coord.status || 'Active'}
                    </span>
                  </div>

                  {/* Admin-Only Private Mobile Number Row */}
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white/90 border border-slate-200/70 text-[11px]">
                    <div className="flex items-center space-x-1.5 min-w-0">
                      <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span className="text-[10px] font-semibold text-slate-500 shrink-0">Mobile:</span>
                      <span className="font-mono font-bold text-slate-800 truncate" title={coord.mobile_number || 'Not added'}>
                        {coord.mobile_number ? coord.mobile_number : 'Not added'}
                      </span>
                    </div>
                    {coord.mobile_number && (
                      <a
                        href={`tel:${coord.mobile_number.replace(/[^\d+]/g, '')}`}
                        className="text-[10px] font-bold text-indigo-600 hover:underline shrink-0"
                        title={`Call ${coord.name}`}
                      >
                        Call
                      </a>
                    )}
                  </div>

                  {/* Coordinator Added Date Row */}
                  {(() => {
                    const addedDate = formatCoordinatorCreatedDate(coord.created_at, coord.id);
                    return (
                      <div className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl bg-white/90 border border-slate-200/70 text-[11px]">
                        <Calendar className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                        <span className="text-[10px] font-semibold text-slate-500 shrink-0">Added on:</span>
                        <span
                          className="font-semibold text-slate-700 truncate"
                          title={coord.created_at ? new Date(coord.created_at).toLocaleString('en-IN') : (addedDate || 'Not recorded')}
                        >
                          {addedDate || 'Not recorded'}
                        </span>
                      </div>
                    );
                  })()}

                  {/* Actions Row */}
                  <div className="pt-2 border-t border-slate-100/80 flex items-center justify-end text-xs">
                    <div className="flex items-center space-x-1">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCoord(coord);
                          setShowCoordPassword(false);
                          setCoordForm({ 
                            name: coord.name, 
                            mobile_number: coord.mobile_number || '',
                            branch: coord.branch, 
                            year: coord.year,
                            password: '',
                            status: coord.status || 'Active'
                          });
                          setCoordModalError(null);
                          setIsAddCoordOpen(true);
                        }}
                        title="Edit Coordinator & Password"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-indigo-600" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCoordinator(coord.id, coord.name)}
                        title="Delete Coordinator"
                        className="p-1.5 rounded-lg text-red-500 hover:text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* =================================================================
            VIEW 4: UPLOAD MATERIAL VIEW (With Year & Branch Selection for Admin)
           ================================================================= */}
        {activeNav === 'Upload Material' && (
          <div className="w-full bg-white rounded-3xl border border-slate-100/90 p-6 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-6 animate-in fade-in duration-200">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-5">
              <div className="flex items-center space-x-3.5">
                <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0 shadow-sm">
                  <UploadCloud className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-slate-900">Upload New Material</h2>
                  <p className="text-xs text-slate-500">
                    Upload PDF documents for any Year & Branch across all engineering departments
                  </p>
                </div>
              </div>
              {uploadYear && uploadBranch ? (
                <span className="self-start sm:self-auto px-3.5 py-1.5 rounded-full bg-indigo-50 text-indigo-700 text-xs font-bold border border-indigo-100 shadow-sm">
                  {uploadYear} • {uploadBranch.split(' ')[0]}
                </span>
              ) : (
                <span className="self-start sm:self-auto px-3.5 py-1.5 rounded-full bg-slate-100 text-slate-500 text-xs font-semibold">
                  New Document Upload
                </span>
              )}
            </div>

            {/* Upload Form */}
            <form onSubmit={handleAdminUploadSubmit} className="space-y-5 max-w-3xl">
              
              {/* Row 1: Year & Branch (Key fields requested by user) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Year <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <select
                      required
                      value={uploadYear}
                      onChange={(e) => handleUploadYearChange(e.target.value as YearOption | '')}
                      className="w-full h-11 px-3.5 pr-9 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 shadow-sm appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                    >
                      <option value="">Select Year</option>
                      <option value="1st Year">1st Year</option>
                      <option value="2nd Year">2nd Year</option>
                      <option value="3rd Year">3rd Year</option>
                      <option value="4th Year">4th Year</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Branch <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <select
                      required
                      disabled={!uploadYear}
                      value={uploadBranch}
                      onChange={(e) => handleUploadBranchChange(e.target.value as BranchOption | '')}
                      className={`w-full h-11 px-3.5 pr-9 border rounded-xl text-xs font-semibold shadow-sm appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                        !uploadYear 
                          ? 'bg-slate-100/70 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-60' 
                          : 'bg-white border-slate-200 text-slate-800 cursor-pointer'
                      }`}
                    >
                      <option value="">{uploadYear ? 'Select Branch' : 'Select Year First'}</option>
                      {uploadBranches.map((br) => (
                        <option key={br} value={br}>{br}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              </div>

              {/* Row 2: Semester & Material Type */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Semester <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <select
                      required
                      disabled={!uploadBranch}
                      value={uploadSemester}
                      onChange={(e) => handleUploadSemesterChange(e.target.value as SemesterOption | '')}
                      className={`w-full h-11 px-3.5 pr-9 border rounded-xl text-xs font-semibold shadow-sm appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                        !uploadBranch 
                          ? 'bg-slate-100/70 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-60' 
                          : 'bg-white border-slate-200 text-slate-800 cursor-pointer'
                      }`}
                    >
                      <option value="">{uploadBranch ? 'Select Semester' : 'Select Branch First'}</option>
                      {uploadSemesters.map((sem) => (
                        <option key={sem} value={sem}>{sem}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Type <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <select
                      required
                      value={uploadType}
                      onChange={(e) => {
                        const nextType = e.target.value as 'Notes' | 'PYQ' | 'Lab Manual' | 'Lectures' | '';
                        if (
                          !uploadType ||
                          !nextType ||
                          (nextType === 'Lab Manual') !== (uploadType === 'Lab Manual')
                        ) {
                          setUploadSubject('');
                        }
                        if (nextType === 'Lectures' && uploadType !== 'Lectures') {
                          setSelectedUploadFile(null);
                          if (!uploadOwnerName.trim()) setUploadOwnerName('Department Faculty');
                          if (uploadFileInputRef.current) uploadFileInputRef.current.value = '';
                        } else if (nextType !== 'Lectures' && uploadType === 'Lectures') {
                          setUploadLectureLink('');
                          if (!uploadOwnerName.trim()) setUploadOwnerName('Department Faculty');
                        }
                        setUploadType(nextType);
                      }}
                      className="w-full h-11 px-3.5 pr-9 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 shadow-sm appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                    >
                      <option value="">Select Type</option>
                      <option value="Notes">Notes</option>
                      <option value="PYQ">PYQs</option>
                      <option value="Lab Manual">Lab Manual</option>
                      <option value="Lectures">Lectures</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              </div>

              {/* Row 3: Subject / Lab */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  {uploadType === 'Lab Manual' ? 'Lab' : 'Subject'} <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <select
                    required
                    disabled={!uploadSemester || !uploadType}
                    value={uploadSubject}
                    onChange={(e) => setUploadSubject(e.target.value)}
                    className={`w-full h-11 px-3.5 pr-9 border rounded-xl text-xs font-semibold shadow-sm appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                      !uploadSemester || !uploadType
                        ? 'bg-slate-100/70 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-60'
                        : 'bg-white border-slate-200 text-slate-800 cursor-pointer'
                    }`}
                  >
                    <option value="">
                      {!uploadSemester
                        ? 'Select Semester First'
                        : !uploadType
                        ? 'Select Type First'
                        : uploadType === 'Lab Manual'
                        ? uploadSubjects.length === 0
                          ? 'No Labs added for this semester yet'
                          : 'Select Lab'
                        : uploadSubjects.length === 0
                        ? 'No Subjects added for this semester yet'
                        : 'Select Subject'}
                    </option>
                    {uploadSubjects.map((sub) => (
                      <option key={sub} value={sub}>{sub}</option>
                    ))}
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
                {uploadType === 'Lab Manual' && uploadSemester && uploadSubjects.length === 0 && (
                  <p className="text-[11px] text-amber-600 font-medium mt-1">
                    Tip: Add a Lab in &ldquo;Add Subject&rdquo; first by selecting Category = Lab.
                  </p>
                )}
              </div>

              {/* Row 4: If Lectures -> Video Link; If Notes/PYQs -> PDF File Attachment Box */}
              {uploadType === 'Lectures' ? (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-bold text-slate-700">
                      Video Class Link (YouTube / Google Drive URL) <span className="text-red-500">*</span>
                    </label>
                    <span className="text-[11px] text-slate-400">
                      Paste direct public video link
                    </span>
                  </div>
                  <div className="relative">
                    <Video className="w-4 h-4 text-purple-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="url"
                      required
                      value={uploadLectureLink}
                      onChange={(e) => setUploadLectureLink(e.target.value)}
                      placeholder="e.g. https://www.youtube.com/watch?v=... or Google Drive URL"
                      className="w-full h-11 pl-10 pr-3.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    File Attachment (PDF, Image, HTML, Word, PPTX, Excel, or TXT) <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="file"
                    accept={ALLOWED_FILE_INPUT_ACCEPT}
                    ref={uploadFileInputRef}
                    onChange={handleUploadFileChange}
                    className="hidden"
                  />
                  <div
                    onClick={() => uploadFileInputRef.current?.click()}
                    className="w-full max-w-full min-w-0 overflow-hidden border-2 border-dashed border-slate-200 hover:border-indigo-400 bg-slate-50/50 hover:bg-indigo-50/20 rounded-2xl p-5 sm:p-8 text-center cursor-pointer transition-all group"
                  >
                    <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 group-hover:scale-105 flex items-center justify-center mx-auto mb-3 transition-transform shadow-sm shrink-0">
                      <Upload className="w-5 h-5" />
                    </div>
                    {selectedUploadFile ? (
                      <div className="space-y-1 min-w-0 w-full">
                        <div className="text-xs font-bold text-emerald-700 flex items-center justify-center gap-1.5 min-w-0 max-w-full px-1">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span className="min-w-0 break-words [overflow-wrap:anywhere] text-center">
                            {selectedUploadFile.name}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 font-semibold">
                          {(selectedUploadFile.size / (1024 * 1024)).toFixed(2)} MB • Ready to Upload
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <p className="text-xs sm:text-sm font-bold text-slate-800 group-hover:text-indigo-600 transition-colors">
                          Click to Browse File from Computer
                        </p>
                        <p className="text-[11px] text-slate-400">
                          Accepts PDF, Image, HTML, Word (.docx, .doc), PPTX/PPT, Excel (.xlsx, .xls, .csv), or TXT up to 500 MB (uploads directly to Google Drive)
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Row 5: Display Title */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    Display Title <span className="text-red-500">*</span>
                  </label>
                  <span className="text-[11px] text-slate-400">
                    Users will see this exact name
                  </span>
                </div>
                <input
                  type="text"
                  required
                  value={uploadDisplayTitle}
                  onChange={(e) => setUploadDisplayTitle(e.target.value)}
                  placeholder={
                    uploadType === 'Lectures'
                      ? 'e.g. Lecture 01: Core Foundations & Unit 1'
                      : 'e.g. Unit 1 Complete Handwritten Notes'
                  }
                  className="w-full h-11 px-3.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {/* Row 6: Owner / Faculty Name (Shown for all types including Lectures; defaults to Department Faculty) */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    Name <span className="text-red-500">*</span>
                  </label>
                  <span className="text-[11px] text-slate-400">
                    Faculty / Student Name
                  </span>
                </div>
                <input
                  type="text"
                  required
                  value={uploadOwnerName}
                  onChange={(e) => setUploadOwnerName(e.target.value)}
                  placeholder="e.g. Department Faculty"
                  className="w-full h-11 px-3.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {/* Real-Time File Upload Progress Bar */}
              {isUploadingMaterial && adminUploadProgress !== null && uploadType !== 'Lectures' && (
                <UploadProgressBar
                  progress={adminUploadProgress}
                  fileName={selectedUploadFile?.name || uploadDisplayTitle}
                />
              )}

              {/* Required Fields Notice */}
              {!isAdminUploadFormReady && (
                <p className="text-[11px] font-medium text-amber-600">
                  Please fill all required (<span className="text-red-500 font-bold">*</span>) fields before uploading.
                </p>
              )}

              {/* Big Upload Button */}
              <div className="pt-2 flex flex-col sm:flex-row items-center gap-3">
                <button
                  type="submit"
                  disabled={isUploadingMaterial || !isAdminUploadFormReady}
                  className="w-full sm:flex-1 h-12 rounded-2xl bg-[#3b49df] hover:bg-indigo-700 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs sm:text-sm shadow-md transition-all flex items-center justify-center space-x-2 cursor-pointer"
                >
                  {uploadType === 'Lectures' ? (
                    <Video className="w-4 h-4" />
                  ) : (
                    <UploadCloud className="w-4 h-4" />
                  )}
                  <span>
                    {isUploadingMaterial 
                      ? (uploadType === 'Lectures'
                          ? 'Publishing Lecture...'
                          : adminUploadProgress !== null
                          ? `Uploading (${adminUploadProgress.percent}%)...`
                          : 'Saving...') 
                      : (uploadType === 'Lectures' ? 'Publish Video Lecture' : uploadType === 'PYQ' ? 'Upload PYQ Paper' : uploadType === 'Lab Manual' ? 'Upload Lab Manual' : 'Upload Material')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => selectAdminNav('All Materials')}
                  className="w-full sm:w-auto h-12 px-5 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-colors cursor-pointer"
                >
                  View All Materials
                </button>
              </div>

            </form>
          </div>
        )}

        {/* =================================================================
            VIEW 5: STATISTICS & CLOUD STORAGE (Google Drive + Supabase Sync)
           ================================================================= */}
        {activeNav === 'Statistics' && (
          <div className="space-y-6 animate-in fade-in duration-200">
            
            {/* Header & Status Bar */}
            <div className="bg-gradient-to-r from-indigo-50 via-purple-50 to-blue-50 border border-indigo-100/90 rounded-3xl p-6 sm:p-7 shadow-[0_2px_16px_rgba(79,70,229,0.04)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center space-x-4">
                <div className="w-12 h-12 rounded-2xl bg-white border border-indigo-100 flex items-center justify-center text-indigo-600 shadow-sm shrink-0">
                  <BarChart3 className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex items-center space-x-2.5">
                    <h2 className="text-lg font-black text-slate-900 tracking-tight">
                      Platform Storage & Analytics
                    </h2>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center space-x-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                      <span>Real-time Active</span>
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 font-medium mt-0.5">
                    Live Supabase database synchronization & Google Drive public link distribution
                  </p>
                </div>
              </div>

              <div className="flex items-center space-x-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    syncDashboardSummary(true, true);
                    syncAllMaterials(true);
                    syncDriveStorageQuotas(true);
                    syncCoordinators(true);
                    handleTestSupabaseConnection();
                  }}
                  className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold transition-all shadow-sm cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                  <span>Refresh Stats</span>
                </button>
              </div>
            </div>

            {/* TOP 4 STAT KPI CARDS */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* Total Documents */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex items-center justify-between">
                <div className="flex items-center space-x-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                    <FileText className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium">Total Documents</p>
                    <div className="flex items-baseline space-x-2 mt-0.5">
                      <span className="text-2xl font-black text-slate-900">
                        {isLoadingMaterials && materials.length === 0 ? '...' : materials.filter(m => m.type !== 'Lectures').length}
                      </span>
                      <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full">
                        Notes, PYQs &amp; Lab Manuals
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Total Lectures */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex items-center justify-between">
                <div className="flex items-center space-x-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
                    <Video className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium">Video Lectures</p>
                    <div className="flex items-baseline space-x-2 mt-0.5">
                      <span className="text-2xl font-black text-slate-900">
                        {isLoadingMaterials && materials.length === 0 ? '...' : materials.filter(m => m.type === 'Lectures').length}
                      </span>
                      <span className="text-[10px] font-bold text-purple-600 bg-purple-50 px-2 py-0.5 rounded-full">
                        Links
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Supabase Database Cloud */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex items-center justify-between">
                <div className="flex items-center space-x-3.5">
                  <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                    supabaseHealth.checked && !supabaseHealth.connected 
                      ? 'bg-red-50 text-red-600' 
                      : 'bg-emerald-50 text-emerald-600'
                  }`}>
                    <Database className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium">Supabase Cloud</p>
                    <div className="flex items-baseline space-x-2 mt-0.5">
                      <span className={`text-base font-black ${
                        supabaseHealth.checked && !supabaseHealth.connected 
                          ? 'text-red-600' 
                          : 'text-emerald-700'
                      }`}>
                        {supabaseHealth.checked 
                          ? (supabaseHealth.connected ? 'Online (Cloud)' : 'Disconnected') 
                          : (isSupabaseConfigured() ? 'Online' : 'Checking...')}
                      </span>
                    </div>
                  </div>
                </div>
                <div className={`w-2.5 h-2.5 rounded-full ${
                  supabaseHealth.checked && !supabaseHealth.connected 
                    ? 'bg-red-500' 
                    : 'bg-emerald-500 animate-pulse'
                }`}></div>
              </div>

              {/* Google Drive Storage Status */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex items-center justify-between">
                <div className="flex items-center space-x-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                    <Cloud className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium">Google Drive</p>
                    <div className="flex items-baseline space-x-2 mt-0.5">
                      <span className={`text-base font-black ${(driveServerConfigured || isGoogleDriveConfigured()) ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {(driveServerConfigured || isGoogleDriveConfigured()) ? 'Active & Synced' : 'Ready to Connect'}
                      </span>
                    </div>
                    {(() => {
                      const activeQuota = driveQuotas.find((d) => d.isActive) || driveQuotas[0];
                      if (!activeQuota || activeQuota.error) return null;
                      return (
                        <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                          {activeQuota.unlimited
                            ? `${formatStorageBytes(activeQuota.usedBytes)} used (Unlimited)`
                            : `${formatStorageBytes(activeQuota.freeBytes)} free of ${formatStorageBytes(activeQuota.limitBytes)}`}
                        </p>
                      );
                    })()}
                  </div>
                </div>
                <div className={`w-2.5 h-2.5 rounded-full ${(driveServerConfigured || isGoogleDriveConfigured()) ? 'bg-emerald-500 animate-pulse' : 'bg-amber-400'}`}></div>
              </div>
            </section>

            {/* Supabase Disconnected Alert Banner if tables or credentials have an issue */}
            {supabaseHealth.checked && !supabaseHealth.connected && (
              <div className="p-4 bg-red-50/90 border border-red-200 rounded-3xl flex items-start space-x-3 text-xs text-red-800 animate-in fade-in duration-150">
                <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold text-red-900">
                    Supabase Database is NOT Connected or Tables are Missing
                  </p>
                  <p className="text-red-700">
                    {supabaseHealth.error || 'Please check environment variables (NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY).'}
                  </p>
                  <p className="text-[11px] text-red-600 font-medium">
                    1. If you just set variables on Vercel, remember to click <strong>Deployments &gt; Redeploy</strong> on Vercel.<br />
                    2. In Supabase Dashboard, open <strong>SQL Editor</strong> and run <code>supabase-schema.sql</code> to create all required tables.
                  </p>
                </div>
              </div>
            )}

            {/* =================================================================
                GOOGLE DRIVE STORAGE SPACE OVERVIEW (TOTAL / USED / REMAINING)
               ================================================================= */}
            {(() => {
              const activeQuota = driveQuotas.find((d) => d.isActive) || driveQuotas[0] || null;
              const finiteDrives = driveQuotas.filter(
                (d) => !d.error && !d.unlimited && typeof d.limitBytes === 'number' && d.limitBytes > 0 && typeof d.usedBytes === 'number'
              );
              const combinedLimitBytes = finiteDrives.reduce((sum, d) => sum + (d.limitBytes || 0), 0);
              const combinedUsedBytes = finiteDrives.reduce((sum, d) => sum + (d.usedBytes || 0), 0);
              const combinedFreeBytes = Math.max(0, combinedLimitBytes - combinedUsedBytes);
              const combinedUsedPercent =
                combinedLimitBytes > 0
                  ? Math.min(100, Math.round((combinedUsedBytes / combinedLimitBytes) * 1000) / 10)
                  : null;

              const getUsageTone = (pct: number | null) => {
                if (pct === null) return { bar: 'bg-indigo-500', badge: 'bg-indigo-50 text-indigo-700 border-indigo-200', text: 'text-indigo-700' };
                if (pct >= 90) return { bar: 'bg-red-500', badge: 'bg-red-50 text-red-700 border-red-200', text: 'text-red-700' };
                if (pct >= 70) return { bar: 'bg-amber-500', badge: 'bg-amber-50 text-amber-700 border-amber-200', text: 'text-amber-700' };
                return { bar: 'bg-emerald-500', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', text: 'text-emerald-700' };
              };

              const activeTone = getUsageTone(activeQuota?.usedPercent ?? null);

              return (
                <div className="bg-white rounded-3xl border border-slate-100/90 p-6 sm:p-7 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                    <div className="flex items-center space-x-3">
                      <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                        <HardDrive className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-bold text-slate-900">
                            Google Drive Storage Space
                          </h3>
                          {activeQuota && !activeQuota.error && (
                            <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${activeTone.badge}`}>
                              {activeQuota.unlimited
                                ? 'Unlimited Plan'
                                : `${activeQuota.usedPercent ?? 0}% Used`}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {activeQuota
                            ? `Active Drive: ${activeQuota.name} (${activeQuota.source === 'env' ? 'Env Variable' : 'Admin Vault'})`
                            : 'Live total, used, and remaining storage space of your connected Google Drive'}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => syncDriveStorageQuotas(true)}
                      disabled={isLoadingDriveQuotas}
                      className="inline-flex items-center justify-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors disabled:opacity-60 self-start sm:self-auto"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isLoadingDriveQuotas ? 'animate-spin' : ''}`} />
                      <span>{isLoadingDriveQuotas ? 'Checking Space...' : 'Refresh Space'}</span>
                    </button>
                  </div>

                  {isLoadingDriveQuotas && driveQuotas.length === 0 ? (
                    <div className="flex items-center justify-center space-x-2.5 py-8 text-xs font-medium text-slate-500">
                      <RefreshCw className="w-4 h-4 animate-spin text-indigo-500" />
                      <span>Fetching live Google Drive storage quota...</span>
                    </div>
                  ) : driveQuotaError && driveQuotas.length === 0 ? (
                    <div className="p-4 rounded-2xl bg-red-50/90 border border-red-200 text-xs text-red-800 flex items-center justify-between gap-3">
                      <div className="flex items-center space-x-2.5">
                        <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                        <span>{driveQuotaError}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => syncDriveStorageQuotas(true)}
                        className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold shrink-0 cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  ) : driveQuotas.length === 0 ? (
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 text-xs text-slate-600 flex items-center space-x-2.5">
                      <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
                      <span>No Google Drive connected yet. Configure Google Drive below to view live total, used, and free space.</span>
                    </div>
                  ) : (
                    <div className="space-y-5">
                      {activeQuota && (
                        activeQuota.error ? (
                          <div className="p-4 rounded-2xl bg-amber-50/90 border border-amber-200 text-xs text-amber-800 flex items-start space-x-2.5">
                            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                            <div>
                              <p className="font-bold text-amber-900">Could not read storage quota for {activeQuota.name}</p>
                              <p className="text-[11px] mt-0.5">{activeQuota.error}</p>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                              {/* Total Space */}
                              <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4">
                                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                  Total Drive Space
                                </p>
                                <p className="text-2xl font-black text-slate-900 mt-1">
                                  {activeQuota.unlimited ? 'Unlimited' : formatStorageBytes(activeQuota.limitBytes)}
                                </p>
                                <p className="text-[11px] text-slate-500 mt-1">
                                  {activeQuota.unlimited
                                    ? 'Google Workspace / uncapped quota'
                                    : 'Total account storage capacity'}
                                </p>
                              </div>

                              {/* Used Space */}
                              <div className="rounded-2xl border border-indigo-200/70 bg-indigo-50/40 p-4">
                                <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                                  Space Used
                                </p>
                                <p className="text-2xl font-black text-indigo-950 mt-1">
                                  {formatStorageBytes(activeQuota.usedBytes)}
                                </p>
                                <p className="text-[11px] text-slate-600 mt-1">
                                  {activeQuota.usageInDriveBytes !== null
                                    ? `Drive: ${formatStorageBytes(activeQuota.usageInDriveBytes)}${
                                        activeQuota.usageInDriveTrashBytes && activeQuota.usageInDriveTrashBytes > 0
                                          ? ` • Trash: ${formatStorageBytes(activeQuota.usageInDriveTrashBytes)}`
                                          : ''
                                      }`
                                    : 'Currently occupied across Google Drive'}
                                </p>
                              </div>

                              {/* Remaining / Free Space */}
                              <div className={`rounded-2xl border p-4 ${
                                !activeQuota.unlimited && (activeQuota.usedPercent ?? 0) >= 90
                                  ? 'border-red-200 bg-red-50/50'
                                  : !activeQuota.unlimited && (activeQuota.usedPercent ?? 0) >= 70
                                  ? 'border-amber-200 bg-amber-50/50'
                                  : 'border-emerald-200/80 bg-emerald-50/40'
                              }`}>
                                <p className={`text-[11px] font-bold uppercase tracking-wider ${activeTone.text}`}>
                                  Remaining Space
                                </p>
                                <p className="text-2xl font-black text-slate-900 mt-1">
                                  {activeQuota.unlimited ? 'No Limit' : formatStorageBytes(activeQuota.freeBytes)}
                                </p>
                                <p className="text-[11px] text-slate-600 mt-1">
                                  {activeQuota.unlimited
                                    ? 'Available for new PDF & study uploads'
                                    : `${Math.max(0, Math.round((100 - (activeQuota.usedPercent ?? 0)) * 10) / 10)}% free for new uploads`}
                                </p>
                              </div>
                            </div>

                            {/* Storage Bar */}
                            {!activeQuota.unlimited && (
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                                  <span>
                                    {formatStorageBytes(activeQuota.usedBytes)} used of {formatStorageBytes(activeQuota.limitBytes)}
                                  </span>
                                  <span className={activeTone.text}>
                                    {activeQuota.usedPercent ?? 0}% used
                                  </span>
                                </div>
                                <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden border border-slate-200/70">
                                  <div
                                    className={`h-full rounded-full transition-all duration-500 ${activeTone.bar}`}
                                    style={{ width: `${Math.max(2, Math.min(100, activeQuota.usedPercent ?? 0))}%` }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        )
                      )}

                      {/* Combined & Per-Drive Breakdown when multiple Google Drives are connected */}
                      {driveQuotas.length > 1 && (
                        <div className="pt-4 border-t border-slate-100 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xs font-bold text-slate-800">
                              All Connected Drives ({driveQuotas.length})
                            </p>
                            {finiteDrives.length > 1 && (
                              <p className="text-xs font-semibold text-slate-600">
                                Combined ({finiteDrives.length} Drives):{' '}
                                <span className="font-bold text-slate-900">{formatStorageBytes(combinedUsedBytes)}</span> used /{' '}
                                <span className="font-bold text-slate-900">{formatStorageBytes(combinedLimitBytes)}</span> total •{' '}
                                <span className="font-bold text-emerald-700">{formatStorageBytes(combinedFreeBytes)} free</span>
                                {combinedUsedPercent !== null ? ` (${combinedUsedPercent}%)` : ''}
                              </p>
                            )}
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {driveQuotas.map((dq) => {
                              const tone = getUsageTone(dq.usedPercent);
                              return (
                                <div
                                  key={dq.id}
                                  className={`p-3.5 rounded-2xl border ${
                                    dq.isActive
                                      ? 'border-indigo-200 bg-indigo-50/25'
                                      : 'border-slate-200/80 bg-slate-50/50'
                                  } space-y-2`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center space-x-2 min-w-0">
                                      <span className="text-xs font-bold text-slate-900 truncate">{dq.name}</span>
                                      {dq.isActive && (
                                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 shrink-0">
                                          ACTIVE
                                        </span>
                                      )}
                                    </div>
                                    {!dq.error && (
                                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${tone.badge}`}>
                                        {dq.unlimited ? 'Unlimited' : `${dq.usedPercent ?? 0}%`}
                                      </span>
                                    )}
                                  </div>

                                  {dq.error ? (
                                    <p className="text-[11px] text-amber-700">{dq.error}</p>
                                  ) : (
                                    <>
                                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                                        <span>Total: <strong className="text-slate-900">{dq.unlimited ? 'Unlimited' : formatStorageBytes(dq.limitBytes)}</strong></span>
                                        <span>Used: <strong className="text-slate-900">{formatStorageBytes(dq.usedBytes)}</strong></span>
                                        <span>Free: <strong className="text-emerald-700">{dq.unlimited ? 'No Limit' : formatStorageBytes(dq.freeBytes)}</strong></span>
                                      </div>
                                      {!dq.unlimited && (
                                        <div className="w-full h-2 bg-slate-200/70 rounded-full overflow-hidden">
                                          <div
                                            className={`h-full rounded-full ${tone.bar}`}
                                            style={{ width: `${Math.max(2, Math.min(100, dq.usedPercent ?? 0))}%` }}
                                          />
                                        </div>
                                      )}
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* =================================================================
                MAIN FEATURE: GOOGLE DRIVE CLOUD STORAGE CONFIGURATION
               ================================================================= */}
            <div className="bg-white rounded-3xl border border-slate-100/90 p-6 sm:p-7 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-6">
              
              {/* Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center font-bold text-sm shrink-0">
                    <Cloud className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center space-x-2">
                      <h3 className="text-base font-bold text-slate-900">
                        Google Drive PDF Storage Integration
                      </h3>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                        (driveServerConfigured || isGoogleDriveConfigured())
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-700 border-amber-200'
                      }`}>
                        {(driveServerConfigured || isGoogleDriveConfigured())
                          ? (driveList.length > 0 ? `● ${driveList.length} Drive(s) Connected` : '● Drive Connected')
                          : '○ Env Setup Required'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      New uploads are saved exclusively to the selected Active Drive — Students and Coordinators can still read, preview, download, and delete files from all previous drives.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-center">
                  <button
                    type="button"
                    onClick={() => {
                      setAddDriveError(null);
                      setNewDriveForm({
                        name: `Drive ${nextEnvSlotNumber}`,
                        webhookUrl: '',
                        folderId: '',
                        setActive: true,
                      });
                      setIsAddDriveModalOpen(true);
                    }}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-[#3b49df] hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add New Drive</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowScriptCode(!showScriptCode)}
                    className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{showScriptCode ? 'Hide Setup Script' : 'View / Copy Setup Script'}</span>
                  </button>
                </div>
              </div>

              {/* 60-Second Setup Instructions & Code Snippet Box */}
              {showScriptCode && (
                <div className="p-5 rounded-2xl bg-slate-900 text-white space-y-4 animate-in fade-in duration-150">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                    <div className="flex items-center space-x-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
                      <p className="text-xs font-bold text-slate-200">
                        Google Apps Script (60-Second Setup)
                      </p>
                    </div>
                    <div className="flex items-center space-x-2">
                      <a
                        href="https://script.google.com/home/start"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-colors"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>Open Google Apps Script</span>
                      </a>
                      <button
                        type="button"
                        onClick={handleCopyScriptCode}
                        className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition-colors cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        <span>{copiedScript ? 'Copied!' : 'Copy Code'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Step by Step Guide */}
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs text-slate-300">
                    <div className="p-2.5 rounded-xl bg-slate-800/80 border border-slate-700">
                      <span className="font-bold text-indigo-400 block mb-0.5">Step 1</span>
                      Open Google Drive, click <strong>New → More → Google Apps Script</strong>.
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-800/80 border border-slate-700">
                      <span className="font-bold text-indigo-400 block mb-0.5">Step 2</span>
                      Paste this script code into the editor replacing everything.
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-800/80 border border-slate-700">
                      <span className="font-bold text-indigo-400 block mb-0.5">Step 3</span>
                      Click <strong>Deploy → New deployment → Web app</strong>.
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-800/80 border border-slate-700">
                      <span className="font-bold text-indigo-400 block mb-0.5">Step 4</span>
                      Set <strong>Who has access: Anyone</strong>, deploy and paste Web App URL below!
                    </div>
                  </div>

                  {/* Code View */}
                  <div className="relative">
                    <pre className="p-3.5 rounded-xl bg-slate-950 text-emerald-400 text-[11px] font-mono overflow-x-auto max-h-56 leading-relaxed border border-slate-800">
                      {GOOGLE_APPS_SCRIPT_TEMPLATE}
                    </pre>
                  </div>
                </div>
              )}

              {/* Multi-Drive Migration Notice if new columns are missing in Supabase */}
              {driveSchemaNeedsMigration && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-900">
                  <div className="flex items-start space-x-2">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      To switch active upload drives or store additional drives on server, run the Multi-Drive SQL update in Supabase SQL Editor.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyMultiDriveSql}
                    className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold shrink-0 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Multi-Drive SQL</span>
                  </button>
                </div>
              )}

              {/* Connected Google Drives List (Active Upload Target Selection - Zero Secrets Exposed) */}
              {driveList.length > 0 && (
                <div className="space-y-2.5 pt-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-700 uppercase tracking-wider text-[11px]">
                      Registered Google Drives ({driveList.length})
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Select which Drive receives new uploads
                    </span>
                  </div>

                  <div className="space-y-2">
                    {driveList.map((drv) => (
                      <div
                        key={drv.id}
                        className={`p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all ${
                          drv.isActive
                            ? 'bg-emerald-50/60 border-emerald-200 shadow-xs'
                            : 'bg-slate-50/70 border-slate-200/80'
                        }`}
                      >
                        <div className="flex items-center space-x-3 min-w-0">
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                              drv.isActive
                                ? 'bg-emerald-600 text-white'
                                : 'bg-white text-slate-500 border border-slate-200'
                            }`}
                          >
                            <HardDrive className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                                {drv.name}
                              </span>
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white text-slate-600 border border-slate-200">
                                {drv.source === 'env' ? 'Vercel Env' : 'Server Vault'}
                              </span>
                              {drv.hasCustomFolder && (
                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                                  Custom Folder
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {drv.isActive
                                ? 'Active Upload Target — All new Coordinator & Admin uploads save here'
                                : 'Read & Delete Enabled — Older files stay accessible across Student & Coordinator portals'}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {drv.isActive ? (
                            <span className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-bold">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Active Upload Drive</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={isSwitchingDriveId === drv.id}
                              onClick={() => handleSetActiveDrive(drv.id, drv.name)}
                              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {isSwitchingDriveId === drv.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              <span>Use for New Uploads</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isGdriveTesting}
                            onClick={() => handleTestGoogleDriveUpload(drv.id)}
                            className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {isGdriveTesting && testingDriveId === drv.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Upload className="w-3 h-3" />
                            )}
                            <span>Test</span>
                          </button>

                          {drv.source === 'database' && (
                            <button
                              type="button"
                              onClick={() => handleRemoveDbDrive(drv.id, drv.name)}
                              className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 text-[11px] font-bold transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Environment-only Status & Connection Test (No secret URLs or Folder IDs shown in UI/Inspect) */}
              <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-t border-slate-100">
                <div className="flex items-start sm:items-center space-x-2.5 text-xs text-slate-600">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5 sm:mt-0" />
                  <span>
                    Managed securely via Server Environment Variables (<code>GOOGLE_DRIVE_WEBHOOK_URL</code>, <code>GOOGLE_DRIVE_2_WEBHOOK_URL</code>, ...) &amp; Server Vault. Hidden from browser inspect.
                  </span>
                </div>

                <div className="flex items-center space-x-2 shrink-0">
                  <button
                    type="button"
                    disabled={isGdriveTesting}
                    onClick={() => handleTestGoogleDriveUpload()}
                    className="inline-flex items-center space-x-1.5 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isGdriveTesting && !testingDriveId ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin text-slate-500" />
                        <span>Testing Upload...</span>
                      </>
                    ) : (
                      <>
                        <Upload className="w-3.5 h-3.5 text-slate-500" />
                        <span>Test Active Drive</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Test Connection Output Alert */}
              {gdriveTestResult && (
                <div className={`p-4 rounded-2xl border text-xs font-medium space-y-1 animate-in fade-in duration-150 ${
                  gdriveTestResult.success
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-red-50 text-red-800 border-red-200'
                }`}>
                  <div className="flex items-center space-x-2 font-bold">
                    {gdriveTestResult.success ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                    )}
                    <span>{gdriveTestResult.message}</span>
                  </div>
                  {gdriveTestResult.fileUrl && normalizeSafeExternalUrl(gdriveTestResult.fileUrl) && (
                    <div className="pt-1">
                      <a
                        href={normalizeSafeExternalUrl(gdriveTestResult.fileUrl) || '#'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center space-x-1 text-indigo-700 font-bold hover:underline"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>View uploaded test PDF file in Google Drive</span>
                      </a>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* =================================================================
                SUPABASE CLOUD DATABASE & LIVE TABLES OVERVIEW
               ================================================================= */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              
              {/* Supabase Status Card */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-6 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <div className="flex items-center space-x-3">
                    <div className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                      supabaseHealth.connected ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'
                    }`}>
                      <Database className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Supabase Cloud Database
                      </h3>
                      <p className="text-[11px] text-slate-400">
                        PostgreSQL Database & Live Cloud Tables
                      </p>
                    </div>
                  </div>
                  <span className={`text-[10px] font-bold px-2.5 py-1 rounded-full border ${
                    supabaseHealth.connected 
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
                      : 'bg-amber-50 text-amber-700 border-amber-200'
                  }`}>
                    {supabaseHealth.connected ? 'Online (Connected)' : 'Attention Required'}
                  </span>
                </div>

                <div className="space-y-2.5 text-xs">
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                    <span className="text-slate-500 font-medium">Connection Mode</span>
                    <span className="text-emerald-700 font-bold text-[11px] flex items-center space-x-1">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      <span>Server Env Variables (Hidden)</span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                    <span className="text-slate-500 font-medium">Notes, PYQs &amp; Lab Manuals</span>
                    <span className="text-indigo-600 font-bold font-mono">
                      notes ({materials.filter(m => m.type === 'Notes').length}) • pyqs ({materials.filter(m => m.type === 'PYQs').length}) • lab_manuals ({materials.filter(m => m.type === 'Lab Manual').length})
                    </span>
                  </div>
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                    <span className="text-slate-500 font-medium">Coordinators Table</span>
                    <span className="text-indigo-600 font-bold font-mono">
                      coordinators ({coordinators.length} accounts)
                    </span>
                  </div>
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                    <span className="text-slate-500 font-medium">Lectures &amp; Subjects</span>
                    <span className="text-indigo-600 font-bold font-mono">
                      lectures ({materials.filter(m => m.type === 'Lectures').length}) • subjects active
                    </span>
                  </div>
                </div>

                {/* Env-Only Status Actions (No URL or Key inputs exposed in UI) */}
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={handleCopyCoordinatorsSql}
                    className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center space-x-1 cursor-pointer"
                    title="Copy SQL query to create coordinators table in Supabase"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copy Coordinators SQL</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTestSupabaseConnection()}
                    disabled={isSupabaseTesting}
                    className="px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition-all cursor-pointer flex items-center space-x-1.5"
                  >
                    {isSupabaseTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    <span>Test Connection</span>
                  </button>
                </div>
              </div>

              {/* Resource Distribution by Year */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-6 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
                      <Calendar className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Academic Resource Distribution
                      </h3>
                      <p className="text-[11px] text-slate-400">
                        Material breakdown across academic years
                      </p>
                    </div>
                  </div>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200">
                    All 4 Years
                  </span>
                </div>

                <div className="space-y-3 text-xs">
                  {[
                    { year: '1st Year', count: materials.filter(m => m.year.includes('1st')).length, color: 'bg-purple-500' },
                    { year: '2nd Year', count: materials.filter(m => m.year.includes('2nd')).length, color: 'bg-blue-500' },
                    { year: '3rd Year', count: materials.filter(m => m.year.includes('3rd')).length, color: 'bg-indigo-500' },
                    { year: '4th Year', count: materials.filter(m => m.year.includes('4th')).length, color: 'bg-emerald-500' }
                  ].map((row) => {
                    const total = materials.length;
                    const pct = total > 0 ? Math.min(100, Math.round((row.count / total) * 100)) : 0;
                    return (
                      <div key={row.year} className="space-y-1">
                        <div className="flex items-center justify-between font-semibold text-slate-700">
                          <span>{row.year}</span>
                          <span className="text-slate-500 font-mono text-[11px]">{row.count} files ({pct}%)</span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div className={`h-full rounded-full transition-all duration-300 ${row.color}`} style={{ width: `${pct}%` }}></div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

            </div>

            {/* BRANCH BREAKDOWN ROW */}
            <div className="bg-white rounded-3xl border border-slate-100/90 p-6 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                    <GitBranch className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Branch-wise Resource Allocation
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Engineering branch syllabus &amp; document distribution
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveNav('All Materials')}
                  className="text-xs font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                >
                  View All in Materials Table →
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-center">
                {[
                  { name: 'CSE(AI&ML)', full: 'Computer Science (AI&ML)', count: materials.filter(m => m.branch.includes('CSE') || m.branch.includes('Computer')).length },
                  { name: 'Petroleum', full: 'Petroleum Engineering', count: materials.filter(m => m.branch.includes('Petroleum')).length },
                  { name: 'Chemical', full: 'Chemical Engineering', count: materials.filter(m => m.branch.includes('Chemical')).length },
                  { name: 'Civil', full: 'Civil Engineering', count: materials.filter(m => m.branch.includes('Civil')).length },
                  { name: 'Mechanical', full: 'Mechanical Engineering', count: materials.filter(m => m.branch.includes('Mechanical')).length },
                  { name: 'Electrical', full: 'Electrical Engineering', count: materials.filter(m => m.branch.includes('Electrical')).length },
                  { name: 'ECE', full: 'Electronics & Comm.', count: materials.filter(m => m.branch.includes('Electronics') || m.branch.includes('ECE')).length }
                ].map((br) => (
                  <div key={br.name} className="p-3.5 rounded-2xl bg-slate-50 border border-slate-100 hover:border-indigo-200 transition-colors">
                    <p className="text-xs font-black text-slate-900">{br.name}</p>
                    <p className="text-[10px] text-slate-400 truncate mt-0.5">{br.full}</p>
                    <p className="text-sm font-bold text-indigo-600 mt-2">{br.count} files</p>
                  </div>
                ))}
              </div>
            </div>

          </div>
        )}

        {/* =================================================================
            VIEW 5B: ADD / MANAGE SUBJECTS (Year, Branch, Semester, Subject Name, Code)
           ================================================================= */}
        {activeNav === 'Add Subject' && (
          <div className="space-y-6 animate-in fade-in duration-200">
            
            {/* Add Subject Card */}
            <div className="w-full bg-white rounded-3xl border border-slate-100/90 p-6 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-5">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shadow-sm">
                    <BookOpen className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-lg sm:text-xl font-bold text-slate-900">Add &amp; Manage Subjects</h2>
                    <p className="text-xs text-slate-400">
                      Add subjects for any Year, Branch &amp; Semester. Changes sync automatically with Coordinator &amp; Student portals.
                    </p>
                  </div>
                </div>
              </div>

              <form onSubmit={handleAdminAddSubject} className="space-y-5">
                {/* Year, Branch, Semester Selectors */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {/* Year */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 block">
                      Select Year <span className="text-red-500">*</span>
                    </label>
                    <select
                      value={subjYear}
                      onChange={(e) => {
                        const yr = e.target.value as YearOption | '';
                        setSubjYear(yr);
                        setSubjBranch('');
                        setSubjSemester('');
                      }}
                      className="w-full h-11 px-3.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                    >
                      <option value="">Select Year</option>
                      {YEARS.map((y) => (
                        <option key={y} value={y}>{y}</option>
                      ))}
                    </select>
                  </div>

                  {/* Branch */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 block">
                      Select Branch / Group <span className="text-red-500">*</span>
                    </label>
                    <select
                      disabled={!subjYear}
                      value={subjBranch}
                      onChange={(e) => {
                        setSubjBranch(e.target.value as BranchOption | '');
                        setSubjSemester('');
                      }}
                      className={`w-full h-11 px-3.5 border rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                        !subjYear
                          ? 'bg-slate-100/70 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-60'
                          : 'bg-slate-50 border-slate-200 text-slate-800 cursor-pointer'
                      }`}
                    >
                      <option value="">{subjYear ? 'Select Branch / Group' : 'Select Year First'}</option>
                      {subjAvailableBranches.map((b) => (
                        <option key={b} value={b}>{b}</option>
                      ))}
                    </select>
                  </div>

                  {/* Semester */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 block">
                      Select Semester <span className="text-red-500">*</span>
                    </label>
                    <select
                      disabled={!subjBranch}
                      value={subjSemester}
                      onChange={(e) => setSubjSemester(e.target.value as SemesterOption | '')}
                      className={`w-full h-11 px-3.5 border rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                        !subjBranch
                          ? 'bg-slate-100/70 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-60'
                          : 'bg-slate-50 border-slate-200 text-slate-800 cursor-pointer'
                      }`}
                    >
                      <option value="">{subjBranch ? 'Select Semester' : 'Select Branch First'}</option>
                      {subjAvailableSemesters.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Category + Subject/Lab Name + Code */}
                <div className="pt-2 border-t border-slate-100 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-700">
                      Entry Category <span className="text-red-500">*</span>
                    </span>
                    <div className="inline-flex rounded-xl bg-slate-100 p-1 self-start sm:self-auto">
                      <button
                        type="button"
                        onClick={() => setNewAdminSubjectCategory('Subject')}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center space-x-1.5 ${
                          newAdminSubjectCategory === 'Subject'
                            ? 'bg-white text-indigo-700 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <BookOpen className="w-3.5 h-3.5" />
                        <span>Subject</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setNewAdminSubjectCategory('Lab')}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center space-x-1.5 ${
                          newAdminSubjectCategory === 'Lab'
                            ? 'bg-white text-emerald-700 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <FlaskConical className="w-3.5 h-3.5" />
                        <span>Lab</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="sm:col-span-2 space-y-1.5">
                      <label className="text-xs font-bold text-slate-700 block">
                        {newAdminSubjectCategory === 'Lab' ? 'Lab Name' : 'Subject Name'} <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={newAdminSubjectTitle}
                        onChange={(e) => setNewAdminSubjectTitle(e.target.value)}
                        placeholder={
                          newAdminSubjectCategory === 'Lab'
                            ? 'e.g. Data Structures & Algorithms Lab'
                            : 'e.g. Data Structures & Algorithms'
                        }
                        className="w-full h-11 px-4 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-700 block">
                        {newAdminSubjectCategory === 'Lab' ? 'Lab Code (Optional)' : 'Subject Code (Optional)'}
                      </label>
                      <input
                        type="text"
                        value={newAdminSubjectCode}
                        onChange={(e) => setNewAdminSubjectCode(e.target.value)}
                        placeholder={newAdminSubjectCategory === 'Lab' ? 'e.g. CS351' : 'e.g. CS301'}
                        className="w-full h-11 px-4 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={isAddingAdminSubject}
                    className={`px-6 py-2.5 rounded-2xl disabled:opacity-60 text-white text-xs font-bold shadow-md transition-all inline-flex items-center space-x-2 cursor-pointer ${
                      newAdminSubjectCategory === 'Lab'
                        ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-100'
                        : 'bg-[#3b49df] hover:bg-[#323fc0] shadow-indigo-100'
                    }`}
                  >
                    <Plus className="w-4 h-4" />
                    <span>
                      {isAddingAdminSubject
                        ? `Saving ${newAdminSubjectCategory}...`
                        : `Save ${newAdminSubjectCategory} to Database`}
                    </span>
                  </button>
                </div>
              </form>
            </div>

            {/* Active Subjects & Labs List for Selected Combination */}
            <div className="w-full bg-white rounded-3xl border border-slate-100/90 p-6 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-4">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {subjYear && subjBranch && subjSemester
                      ? `Subjects & Labs in ${subjYear} • ${subjBranch} • ${subjSemester} (${currentAdminSubjects.length})`
                      : 'Subjects & Labs List'}
                  </h3>
                  <p className="text-xs text-slate-400">
                    Subjects appear in Notes/PYQ/Lectures, and Labs appear in Student Lab Manual search.
                  </p>
                </div>
              </div>

              {!subjYear || !subjBranch || !subjSemester ? (
                <div className="py-10 text-center space-y-2 rounded-2xl bg-slate-50/70 border border-dashed border-slate-200">
                  <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
                  <p className="text-sm font-bold text-slate-700">Select Year, Branch &amp; Semester Above</p>
                  <p className="text-xs text-slate-500">
                    Choose a Year, Branch / Group, and Semester to view or add subjects and labs.
                  </p>
                </div>
              ) : currentAdminSubjects.length === 0 ? (
                <div className="py-10 text-center space-y-2 rounded-2xl bg-slate-50/70 border border-dashed border-slate-200">
                  <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
                  <p className="text-sm font-bold text-slate-700">No Subjects or Labs Added Yet</p>
                  <p className="text-xs text-slate-500">
                    Use the form above to add subjects or labs for {subjBranch} ({subjSemester}).
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {currentAdminSubjects.map((subj) => {
                    const isLabItem = subj.category === 'Lab';
                    return (
                    <div
                      key={subj.code + subj.title}
                      className="p-4 rounded-2xl bg-slate-50/70 hover:bg-white border border-slate-200/80 hover:border-indigo-300 transition-all flex items-center justify-between gap-3 shadow-sm"
                    >
                      <div className="flex items-center space-x-3 min-w-0 flex-1">
                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-[10px] shrink-0 border ${
                          isLabItem
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-indigo-50 text-indigo-700 border-indigo-100'
                        }`}>
                          {isLabItem ? <FlaskConical className="w-4 h-4" /> : subj.code.slice(0, 4)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center space-x-1.5">
                            <h4 className="text-sm font-bold text-slate-800 truncate" title={subj.title}>
                              {subj.title}
                            </h4>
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
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAdminSubject(subj);
                            setEditAdminSubjTitle(subj.title);
                            setEditAdminSubjCode(subj.code);
                            setEditAdminSubjCategory(subj.category === 'Lab' ? 'Lab' : 'Subject');
                          }}
                          title={`Edit ${subj.title}`}
                          className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAdminDeleteSubject(subj.title)}
                          title={`Delete ${subj.title}`}
                          className="w-8 h-8 rounded-xl hover:bg-red-50 text-slate-400 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer"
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
            VIEW 6A: MANAGE BY YEAR (Year-wise Subjects, Labs & Coordinators)
           ================================================================= */}
        {activeNav === 'Manage by Year' && (() => {
          const normYear = (y: string) => y.replace(' Year', '').trim().toLowerCase();
          const yearBranches: BranchOption[] =
            selectedManageYear === '1st Year' ? FIRST_YEAR_GROUPS : STANDARD_BRANCHES;
          const yearSemesters = YEAR_SEMESTER_MAP[selectedManageYear] || [];
          const yearCoords = coordinators.filter(
            (c) => normYear(c.year) === normYear(selectedManageYear)
          );

          return (
            <div className="space-y-6 animate-in fade-in duration-200">
              {/* 4 Year Selector Cards with Real Counts (0 file table scans) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {YEARS.map((yr) => {
                  const yrTotalFiles = liveCounts.years[yr] ?? 0;
                  const yrCoordsCount = coordinators.filter((c) => normYear(c.year) === normYear(yr)).length;
                  const yrBranchesList: BranchOption[] = yr === '1st Year' ? FIRST_YEAR_GROUPS : STANDARD_BRANCHES;
                  const yrSems = YEAR_SEMESTER_MAP[yr] || [];
                  const yrAllEntries = yrBranchesList.flatMap((br) =>
                    yrSems.flatMap((sem) => getSubjectsFor(yr, br, sem))
                  );
                  const yrRegularSubjsCount = yrAllEntries.filter((s) => s.category !== 'Lab').length;
                  const yrLabsEntriesCount = yrAllEntries.filter((s) => s.category === 'Lab').length;
                  const isSelected = selectedManageYear === yr;

                  return (
                    <button
                      key={yr}
                      type="button"
                      onClick={() => setSelectedManageYear(yr)}
                      className={`text-left rounded-3xl p-5 border transition-all cursor-pointer space-y-3 ${
                        isSelected
                          ? 'bg-[#3b49df] text-white border-[#3b49df] shadow-lg shadow-indigo-200/70'
                          : 'bg-white text-slate-800 border-slate-100 hover:border-indigo-200 hover:shadow-md'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                          isSelected ? 'bg-white/20 text-white' : 'bg-indigo-50 text-indigo-700'
                        }`}>
                          {yrSems.join(' & ')}
                        </span>
                        <Calendar className={`w-5 h-5 ${isSelected ? 'text-indigo-200' : 'text-indigo-500'}`} />
                      </div>
                      <div>
                        <h3 className="text-lg font-extrabold tracking-tight">{yr}</h3>
                        <p className={`text-xs font-medium mt-0.5 ${isSelected ? 'text-indigo-100' : 'text-slate-500'}`}>
                          {yrRegularSubjsCount} Subjects • {yrLabsEntriesCount} Labs • {yrTotalFiles} Files
                        </p>
                      </div>
                      <div className={`pt-2 border-t text-[11px] font-semibold ${
                        isSelected ? 'border-white/20 text-indigo-100' : 'border-slate-100 text-slate-400'
                      }`}>
                        {yrCoordsCount} Coordinator{yrCoordsCount === 1 ? '' : 's'} assigned
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Selected Year Header + Quick Actions */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-6 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center space-x-2">
                    <h3 className="text-lg font-extrabold text-slate-900">{selectedManageYear} Overview</h3>
                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                      {yearSemesters.join(' / ')}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Showing all branches/groups, assigned coordinators, subjects, and labs for {selectedManageYear}.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setUploadYear(selectedManageYear);
                      setUploadBranch('');
                      setUploadSemester('');
                      setUploadSubject('');
                      selectAdminNav('Upload Material');
                    }}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-[#3b49df] hover:bg-[#323fc0] text-white text-xs font-bold shadow-sm transition-colors cursor-pointer"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    <span>Upload for {selectedManageYear}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSubjYear(selectedManageYear);
                      setSubjBranch('');
                      setSubjSemester('');
                      selectAdminNav('Add Subject');
                    }}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Subject</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setYearFilter(selectedManageYear);
                      setBranchFilter('All');
                      setSemesterFilter('All');
                      setSubjectFilter('All');
                      setShowAllUnfiltered(false);
                      selectAdminNav('All Materials');
                      showToast(`"${selectedManageYear}" selected — choose Branch, Semester & Subject to view files.`, 'info');
                    }}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold transition-colors cursor-pointer"
                  >
                    <span>Open in All Materials</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Branch/Group Cards for Selected Year */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-6 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-slate-900">
                    {selectedManageYear === '1st Year' ? 'Groups & Coordinators' : 'Branches & Coordinators'} ({yearBranches.length})
                  </h4>
                  <span className="text-xs text-slate-400 font-medium">
                    {yearCoords.length} Active / Registered
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {yearBranches.map((br) => {
                    const brCoords = yearCoords.filter((c) => isBranchMatch(c.branch, br));
                    const semSubjects = yearSemesters.flatMap((sem) =>
                      getSubjectsFor(selectedManageYear, br, sem).map((s) => ({ ...s, sem }))
                    );
                    const regCount = semSubjects.filter((s) => s.category !== 'Lab').length;
                    const labCount = semSubjects.filter((s) => s.category === 'Lab').length;

                    return (
                      <div key={br} className="rounded-2xl border border-slate-100 bg-slate-50/50 p-4 space-y-3 hover:border-indigo-200 transition-colors">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <h5 className="text-sm font-bold text-slate-900 leading-snug">{br}</h5>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {regCount} Subjects • {labCount} Labs
                            </p>
                          </div>
                          {brCoords.length > 0 ? (
                            <div className="flex flex-wrap justify-end gap-1 max-w-[55%]">
                              {brCoords.map((coord) => (
                                <span
                                  key={coord.id}
                                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                                    coord.status === 'Inactive' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                                  }`}
                                >
                                  {coord.name} ({coord.status})
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
                              No Coordinator
                            </span>
                          )}
                        </div>

                        {semSubjects.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {semSubjects.slice(0, 5).map((s) => (
                              <span
                                key={`${s.sem}-${s.title}-${s.code}`}
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded-lg ${
                                  s.category === 'Lab'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {s.title}
                                {s.category === 'Lab' ? ' (Lab)' : ''}
                              </span>
                            ))}
                            {semSubjects.length > 5 && (
                              <span className="text-[10px] font-semibold text-slate-400">+{semSubjects.length - 5} more</span>
                            )}
                          </div>
                        )}

                        <div className="flex items-center justify-between pt-2 border-t border-slate-200/60">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedManageBranch(br);
                              selectAdminNav('Manage by Branch');
                            }}
                            className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                          >
                            Inspect Branch →
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setUploadYear(selectedManageYear);
                              setUploadBranch(br);
                              setUploadSemester('');
                              setUploadSubject('');
                              selectAdminNav('Upload Material');
                            }}
                            className="text-[11px] font-bold text-slate-700 hover:text-indigo-600 cursor-pointer"
                          >
                            + Upload
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })()}

        {/* =================================================================
            VIEW 6B: MANAGE BY BRANCH (Branch-wise Subjects, Labs & Coordinators)
           ================================================================= */}
        {activeNav === 'Manage by Branch' && (() => {
          const allManageBranches: BranchOption[] = [...STANDARD_BRANCHES, ...FIRST_YEAR_GROUPS];
          const isFirstYearGroup = (FIRST_YEAR_GROUPS as readonly string[]).includes(selectedManageBranch);
          const relevantYears: YearOption[] = isFirstYearGroup
            ? ['1st Year']
            : ['2nd Year', '3rd Year', '4th Year'];
          const branchCoords = coordinators.filter((c) => isBranchMatch(c.branch, selectedManageBranch));
          const branchAllSubjs = relevantYears.flatMap((yr) =>
            (YEAR_SEMESTER_MAP[yr] || []).flatMap((sem) => getSubjectsFor(yr, selectedManageBranch, sem))
          );
          const branchTotalReg = branchAllSubjs.filter((s) => s.category !== 'Lab').length;
          const branchTotalLabs = branchAllSubjs.filter((s) => s.category === 'Lab').length;

          return (
            <div className="space-y-6 animate-in fade-in duration-200">
              {/* Branch Selector Grid (0 file table scans) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {allManageBranches.map((br) => {
                  const brYears: YearOption[] = (FIRST_YEAR_GROUPS as readonly string[]).includes(br)
                    ? ['1st Year']
                    : ['2nd Year', '3rd Year', '4th Year'];
                  const brEntries = brYears.flatMap((yr) =>
                    (YEAR_SEMESTER_MAP[yr] || []).flatMap((sem) => getSubjectsFor(yr, br, sem))
                  );
                  const brRegCount = brEntries.filter((s) => s.category !== 'Lab').length;
                  const brLabCount = brEntries.filter((s) => s.category === 'Lab').length;
                  const brCoordsCount = coordinators.filter((c) => isBranchMatch(c.branch, br)).length;
                  const isSelected = selectedManageBranch === br;

                  return (
                    <button
                      key={br}
                      type="button"
                      onClick={() => setSelectedManageBranch(br)}
                      className={`text-left rounded-3xl p-4 sm:p-5 border transition-all cursor-pointer space-y-2.5 ${
                        isSelected
                          ? 'bg-[#3b49df] text-white border-[#3b49df] shadow-lg shadow-indigo-200/70'
                          : 'bg-white text-slate-800 border-slate-100 hover:border-indigo-200 hover:shadow-md'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-extrabold leading-snug">{br}</h3>
                        <GitBranch className={`w-4 h-4 shrink-0 ${isSelected ? 'text-indigo-200' : 'text-indigo-500'}`} />
                      </div>
                      <div className={`flex flex-wrap items-center gap-1.5 text-[11px] font-bold ${isSelected ? 'text-indigo-50' : 'text-slate-600'}`}>
                        <span>{brRegCount} Subjects</span>
                        <span>•</span>
                        <span>{brLabCount} Labs</span>
                      </div>
                      <div className={`text-[11px] font-medium ${isSelected ? 'text-indigo-100' : 'text-slate-400'}`}>
                        {brCoordsCount} Coordinator{brCoordsCount === 1 ? '' : 's'} assigned
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Selected Branch Quick Actions */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-6 shadow-[0_2px_14px_rgba(0,0,0,0.02)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg font-extrabold text-slate-900">{selectedManageBranch}</h3>
                  <p className="text-xs text-slate-500 mt-1">
                    {branchCoords.length} Coordinator{branchCoords.length === 1 ? '' : 's'} assigned • {branchTotalReg} Subjects • {branchTotalLabs} Labs across {relevantYears.join(', ')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setUploadYear(relevantYears[0]);
                      setUploadBranch(selectedManageBranch);
                      setUploadSemester('');
                      setUploadSubject('');
                      selectAdminNav('Upload Material');
                    }}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-[#3b49df] hover:bg-[#323fc0] text-white text-xs font-bold shadow-sm transition-colors cursor-pointer"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    <span>Upload Material</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSubjYear(relevantYears[0]);
                      setSubjBranch(selectedManageBranch);
                      setSubjSemester('');
                      selectAdminNav('Add Subject');
                    }}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Subject</span>
                  </button>
                </div>
              </div>

              {/* Year-by-Year Breakdown for Selected Branch */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {relevantYears.map((yr) => {
                  const sems = YEAR_SEMESTER_MAP[yr] || [];
                  const normYear = (y: string) => y.replace(' Year', '').trim().toLowerCase();
                  const yrCoords = branchCoords.filter((c) => normYear(c.year) === normYear(yr));
                  const semSubjs = sems.flatMap((sem) => getSubjectsFor(yr, selectedManageBranch, sem));
                  const regCount = semSubjs.filter((s) => s.category !== 'Lab').length;
                  const labCount = semSubjs.filter((s) => s.category === 'Lab').length;

                  return (
                    <div key={yr} className="bg-white rounded-3xl border border-slate-100/90 p-5 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-base font-extrabold text-slate-900">{yr}</h4>
                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                          {sems.join(' & ')}
                        </span>
                      </div>

                      <div className="text-xs text-slate-600">
                        Coordinator:{' '}
                        {yrCoords.length > 0 ? (
                          <strong className="text-emerald-700">
                            {yrCoords.map((c) => `${c.name} (${c.status})`).join(', ')}
                          </strong>
                        ) : (
                          <span className="text-amber-600 font-semibold">Not Assigned</span>
                        )}
                      </div>

                      <div className="text-xs text-slate-500">
                        <strong>{regCount}</strong> Subjects • <strong>{labCount}</strong> Labs
                      </div>

                      {semSubjs.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {semSubjs.slice(0, 6).map((s, sIdx) => (
                            <span
                              key={`${yr}-${s.title}-${s.code}-${sIdx}`}
                              className={`text-[10px] font-semibold px-2 py-0.5 rounded-lg ${
                                s.category === 'Lab'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {s.title}
                              {s.category === 'Lab' ? ' (Lab)' : ''}
                            </span>
                          ))}
                          {semSubjs.length > 6 && (
                            <span className="text-[10px] font-semibold text-slate-400">+{semSubjs.length - 6} more</span>
                          )}
                        </div>
                      )}

                      <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                        <button
                          type="button"
                          onClick={() => {
                            setYearFilter(yr);
                            setBranchFilter(selectedManageBranch);
                            setSemesterFilter('All');
                            setSubjectFilter('All');
                            setShowAllUnfiltered(false);
                            selectAdminNav('All Materials');
                          }}
                          className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                        >
                          Open Materials →
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSubjYear(yr);
                            setSubjBranch(selectedManageBranch);
                            setSubjSemester(sems[0]);
                            selectAdminNav('Add Subject');
                          }}
                          className="text-[11px] font-bold text-slate-700 hover:text-indigo-600 cursor-pointer"
                        >
                          Manage Subjects
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* =================================================================
            VIEW 8B: STUDENT PORTAL ANALYTICS VIEW
           ================================================================= */}
        {activeNav === 'Student Analytics' && (
          <AdminStudentAnalyticsPanel
            onUnauthorized={() => unauthorizedLogoutRef.current()}
            onCopySql={(sql) => {
              void copyWithToast(sql, 'Student analytics table SQL copied to clipboard!', 'success');
            }}
            onShowToast={showToast}
            onConfirmDelete={setDeleteConfirm}
          />
        )}

        {/* =================================================================
            VIEW 9: COORDINATOR ISSUES MANAGEMENT VIEW
           ================================================================= */}
        {activeNav === 'Issues' && (
          <AdminIssuesPanel
            title="Coordinator Issues"
            subtitle="Solve issues reported by coordinators or delete them permanently from Supabase database."
            missingTableName="coordinator_issues"
            missingTableSql={`create table if not exists public.coordinator_issues (
  id text primary key,
  coordinator_id text,
  coordinator_name text not null,
  year text not null,
  branch text not null,
  subject text not null,
  description text not null,
  status text not null default 'Open',
  admin_reply text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);
alter table public.coordinator_issues enable row level security;
drop policy if exists "Allow all for coordinator_issues" on public.coordinator_issues;
drop policy if exists "Deny anon for coordinator_issues" on public.coordinator_issues;
create policy "Deny anon for coordinator_issues" on public.coordinator_issues for all to anon, authenticated using (false) with check (false);`}
            replyPlaceholder="Optional resolution note / reply for coordinator..."
            emptyTitle="No coordinator issues found"
            emptySubtitle="Issues submitted by any branch or year coordinator will appear here."
            loadingText="Loading coordinator issues..."
            issues={adminIssues.map((i) => ({
              id: i.id,
              senderName: i.coordinator_name,
              year: i.year,
              branch: i.branch,
              subject: i.subject,
              description: i.description,
              status: i.status,
              admin_reply: i.admin_reply,
              created_at: i.created_at,
            }))}
            isLoading={isLoadingIssues}
            tableMissing={issuesTableMissing}
            error={issuesError}
            statusFilter={issueStatusFilter}
            onStatusFilterChange={setIssueStatusFilter}
            replyDrafts={issueReplyDrafts}
            onReplyDraftChange={(id, val) =>
              setIssueReplyDrafts((prev) => ({ ...prev, [id]: val }))
            }
            busyId={issueBusyId}
            onRefresh={() => syncAdminIssues(true)}
            onBulkDelete={handleBulkDeleteIssues}
            onToggleResolve={(id, nextStatus) => {
              const target = adminIssues.find((i) => i.id === id);
              if (target) handleToggleResolveIssue(target, nextStatus);
            }}
            onDeleteSingle={(id) => {
              const target = adminIssues.find((i) => i.id === id);
              if (target) handleDeleteSingleIssue(target);
            }}
            onCopySql={(sql) => {
              void copyWithToast(sql, 'Issues table SQL copied to clipboard!', 'success');
            }}
          />
        )}

        {/* =================================================================
            VIEW 10: STUDENTS ISSUES MANAGEMENT VIEW
           ================================================================= */}
        {activeNav === 'Student Issues' && (
          <AdminIssuesPanel
            title="Students Issues"
            subtitle="Review issues reported by students, mark them solved, or delete them permanently from Supabase database."
            missingTableName="student_issues"
            missingTableSql={`create table if not exists public.student_issues (
  id text primary key,
  student_name text not null,
  year text not null,
  branch text not null,
  subject text not null,
  description text not null,
  status text not null default 'Open',
  admin_reply text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);
alter table public.student_issues enable row level security;
drop policy if exists "Allow all for student_issues" on public.student_issues;
drop policy if exists "Deny anon for student_issues" on public.student_issues;
create policy "Deny anon for student_issues" on public.student_issues for all to anon, authenticated using (false) with check (false);`}
            replyPlaceholder="Optional internal resolution note..."
            emptyTitle="No student issues found"
            emptySubtitle="Issues submitted by students via the 3-dot Issue form will appear here for Admin review."
            loadingText="Loading student issues..."
            issues={studentIssues.map((i) => ({
              id: i.id,
              senderName: i.student_name,
              year: i.year,
              branch: i.branch,
              subject: i.subject,
              description: i.description,
              status: i.status,
              admin_reply: i.admin_reply,
              created_at: i.created_at,
            }))}
            isLoading={isLoadingStudentIssues}
            tableMissing={studentIssuesTableMissing}
            error={studentIssuesError}
            statusFilter={studentIssueStatusFilter}
            onStatusFilterChange={setStudentIssueStatusFilter}
            replyDrafts={studentIssueReplyDrafts}
            onReplyDraftChange={(id, val) =>
              setStudentIssueReplyDrafts((prev) => ({ ...prev, [id]: val }))
            }
            busyId={studentIssueBusyId}
            onRefresh={() => syncAdminStudentIssues(true)}
            onBulkDelete={handleBulkDeleteStudentIssues}
            onToggleResolve={(id, nextStatus) => {
              const target = studentIssues.find((i) => i.id === id);
              if (target) handleToggleResolveStudentIssue(target, nextStatus);
            }}
            onDeleteSingle={(id) => {
              const target = studentIssues.find((i) => i.id === id);
              if (target) handleDeleteSingleStudentIssue(target);
            }}
            onCopySql={(sql) => {
              void copyWithToast(sql, 'Student issues table SQL copied to clipboard!', 'success');
            }}
          />
        )}

        {/* =================================================================
            VIEW 11: COORDINATOR LOGIN LOGS VIEW (Latest 10 visible; older logs retained in DB)
           ================================================================= */}
        {activeNav === 'Coordinator Login Logs' && (() => {
          const LOGS_SQL = `create table if not exists public.coordinator_login_logs (
  id text primary key,
  coordinator_id text,
  coordinator_name text not null,
  year text not null,
  branch text not null,
  ip_address text default 'unknown',
  user_agent text default '',
  logged_in_at timestamp with time zone default timezone('utc'::text, now()) not null
);
create index if not exists idx_coordinator_login_logs_time on public.coordinator_login_logs(logged_in_at desc);
alter table public.coordinator_login_logs enable row level security;
drop policy if exists "Allow all for coordinator_login_logs" on public.coordinator_login_logs;
drop policy if exists "Deny anon for coordinator_login_logs" on public.coordinator_login_logs;
create policy "Deny anon for coordinator_login_logs" on public.coordinator_login_logs for all to anon, authenticated using (false) with check (false);`;

          return (
            <div className="space-y-6 animate-in fade-in duration-200">
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-5">
                {/* Header & Refresh */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-5">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                      <History className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-lg font-bold text-slate-900">
                        Coordinator Login Logs (Latest {coordinatorLogs.length})
                      </h2>
                      <p className="text-xs text-slate-400">
                        Showing only the latest 10 coordinator logins here. Total stored in database: {coordinatorLogsTotalInDb} • Auto-logout after 1 hr inactivity.
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => syncCoordinatorLogs(true)}
                    disabled={isLoadingCoordinatorLogs}
                    className="self-start sm:self-auto inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingCoordinatorLogs ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>

                {/* Date Range Delete Bar */}
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/70 flex flex-col lg:flex-row lg:items-end gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-600 block">
                        From Date
                      </label>
                      <input
                        type="date"
                        value={logDeleteFromDate}
                        onChange={(e) => setLogDeleteFromDate(e.target.value)}
                        className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-600 block">
                        To Date
                      </label>
                      <input
                        type="date"
                        value={logDeleteToDate}
                        onChange={(e) => setLogDeleteToDate(e.target.value)}
                        className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDeleteCoordinatorLogsRange}
                    className="h-10 inline-flex items-center justify-center space-x-1.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Logs in Range</span>
                  </button>
                </div>

                {/* Missing Table Notice */}
                {coordinatorLogsTableMissing && (
                  <div className="p-4 rounded-2xl bg-red-50 border border-red-200 space-y-2.5 text-xs text-red-800">
                    <div className="font-bold flex items-center space-x-2">
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                      <span>Supabase Table &quot;coordinator_login_logs&quot; Missing</span>
                    </div>
                    <p>
                      Run the SQL below inside your Supabase Dashboard &rarr; <strong>SQL Editor</strong> so coordinator logins are saved and managed in the database:
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        void copyWithToast(LOGS_SQL, 'Login logs table SQL copied to clipboard!', 'success');
                      }}
                      className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Login Logs Table SQL</span>
                    </button>
                  </div>
                )}

                {coordinatorLogsError && !coordinatorLogsTableMissing && (
                  <div className="p-3.5 rounded-xl bg-red-50 border border-red-100 text-xs text-red-700 flex items-center space-x-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{coordinatorLogsError}</span>
                  </div>
                )}

                {/* Logs List (Max 10) */}
                {isLoadingCoordinatorLogs && coordinatorLogs.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-400 font-medium">
                    Loading coordinator login logs...
                  </div>
                ) : coordinatorLogs.length > 0 ? (
                  <div className="space-y-3">
                    {coordinatorLogs.slice(0, 10).map((log, index) => (
                      <div
                        key={log.id}
                        className="p-4 rounded-2xl border border-slate-200/80 bg-slate-50/50 hover:bg-white transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">
                              #{index + 1}
                            </span>
                            <span className="text-sm font-bold text-slate-900">
                              {log.coordinator_name}
                            </span>
                            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                              {log.year} • {log.branch}
                            </span>
                          </div>
                          {log.ip_address && log.ip_address !== 'unknown' && (
                            <p className="text-[11px] text-slate-500">
                              IP: <span className="font-mono">{log.ip_address}</span>
                            </p>
                          )}
                        </div>

                        <div className="text-left sm:text-right shrink-0">
                          <div className="text-xs font-bold text-slate-800">
                            {new Date(log.logged_in_at).toLocaleString()}
                          </div>
                          <div className="text-[10px] text-emerald-700 font-semibold">
                            Logged In
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-12 text-center space-y-1.5">
                    <p className="text-sm font-bold text-slate-700">No coordinator login logs found</p>
                    <p className="text-xs text-slate-400">
                      Whenever any coordinator logs in, the latest 10 login entries will appear here.
                    </p>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* =================================================================
            VIEW 12: TALKING COORDINATOR (Admin <-> Coordinator Direct Messaging & Seen Tracking)
           ================================================================= */}
        {activeNav === 'Talking Coordinator' && (() => {
          const TALK_MESSAGES_SQL = `-- Run in Supabase Dashboard -> SQL Editor
create table if not exists public.coordinator_messages (
  id text primary key,
  year text not null,
  branch text not null,
  coordinator_id text,
  coordinator_name text not null default '',
  sender_role text not null default 'admin',
  sender_name text not null default 'Administrator',
  message text not null,
  is_seen boolean not null default false,
  seen_at timestamp with time zone,
  seen_by_coordinator_id text,
  seen_by_coordinator_name text,
  seen_receipts jsonb not null default '[]'::jsonb,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.coordinator_messages add column if not exists seen_receipts jsonb not null default '[]'::jsonb;

create index if not exists idx_coordinator_messages_target on public.coordinator_messages(year, branch, created_at desc);

alter table public.coordinator_messages enable row level security;
drop policy if exists "Allow all for coordinator_messages" on public.coordinator_messages;
drop policy if exists "Deny anon for coordinator_messages" on public.coordinator_messages;
create policy "Deny anon for coordinator_messages" on public.coordinator_messages for all to anon, authenticated using (false) with check (false);`;

          const effectiveTalkCoordinators =
            talkCoordinators.length > 0 ? talkCoordinators : coordinators;

          const getMsgSeenBreakdown = (msg: CoordinatorMessage) => {
            const receipts = Array.isArray(msg.seen_receipts) && msg.seen_receipts.length > 0
              ? msg.seen_receipts
              : msg.is_seen && msg.seen_by_coordinator_id
              ? [
                  {
                    coordinator_id: msg.seen_by_coordinator_id,
                    coordinator_name: msg.seen_by_coordinator_name || 'Coordinator',
                    seen_at: msg.seen_at || msg.created_at,
                  },
                ]
              : [];
            const seenIds = new Set(receipts.map((r) => r.coordinator_id));
            const activeScopeCoords = effectiveTalkCoordinators.filter(
              (c) =>
                c.year === msg.year &&
                isBranchMatch(c.branch, msg.branch) &&
                c.status !== 'Inactive'
            );
            const pendingCoords = activeScopeCoords.filter((c) => !seenIds.has(c.id));
            const totalExpected = receipts.length + pendingCoords.length;
            return { receipts, pendingCoords, totalExpected };
          };

          const availableTalkBranches =
            talkTargetYear === '1st Year' ? FIRST_YEAR_GROUPS : STANDARD_BRANCHES;
          const matchingTargetCoordinators = effectiveTalkCoordinators.filter(
            (c) => c.year === talkTargetYear && isBranchMatch(c.branch, talkTargetBranch)
          );

          const filteredMessages = coordinatorMessages.filter((msg) => {
            if (talkFilterYear !== 'All' && msg.year !== talkFilterYear) return false;
            if (talkFilterStatus === 'All') return true;
            if (msg.sender_role === 'admin') {
              const { receipts, pendingCoords } = getMsgSeenBreakdown(msg);
              const anySeen = receipts.length > 0 || msg.is_seen;
              const anyPending = receipts.length === 0 || pendingCoords.length > 0;
              if (talkFilterStatus === 'Seen') return anySeen;
              if (talkFilterStatus === 'Unseen') return anyPending;
            } else {
              if (talkFilterStatus === 'Seen' && !msg.is_seen) return false;
              if (talkFilterStatus === 'Unseen' && msg.is_seen) return false;
            }
            return true;
          });

          const totalSentByAdmin = coordinatorMessages.filter((m) => m.sender_role === 'admin').length;
          const totalSeenCount = coordinatorMessages.filter((m) => {
            if (m.sender_role !== 'admin') return m.is_seen;
            const { receipts, pendingCoords } = getMsgSeenBreakdown(m);
            return receipts.length > 0 && pendingCoords.length === 0;
          }).length;
          const totalUnseenAdmin = coordinatorMessages.filter((m) => {
            if (m.sender_role !== 'admin') return false;
            const { receipts, pendingCoords } = getMsgSeenBreakdown(m);
            return receipts.length === 0 || pendingCoords.length > 0;
          }).length;
          const visibleScopeMessages = coordinatorMessages.filter(
            (m) => talkFilterYear === 'All' || m.year === talkFilterYear
          );
          const visibleSeenCount = visibleScopeMessages.filter((m) => m.is_seen).length;

          return (
            <div className="space-y-6 animate-in fade-in duration-200">
              {!coordinatorMessagesTableMissing && seenReceiptsSetupMissing && (
                <div className="bg-amber-50 rounded-3xl border border-amber-200 p-5 sm:p-6 shadow-xs space-y-2.5 text-xs text-amber-900">
                  <div className="font-bold flex items-center space-x-2 text-sm text-amber-950">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Enable Individual Coordinator Seen Receipts in Supabase</span>
                  </div>
                  <p className="text-amber-800">
                    When multiple coordinators are assigned to the same Year &amp; Branch, run the updated SQL once in Supabase <strong>SQL Editor</strong> to add <code>seen_receipts</code> so every coordinator&apos;s Seen status &amp; timestamp is tracked separately.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      void copyWithToast(TALK_MESSAGES_SQL, '📋 Updated Talking Coordinator SQL copied!', 'success');
                    }}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Updated Talking Coordinator SQL</span>
                  </button>
                </div>
              )}

              {/* Missing Table Notice */}
              {coordinatorMessagesTableMissing && (
                <div className="bg-white rounded-3xl border border-red-200 p-5 sm:p-6 shadow-xs space-y-3 text-xs text-red-800">
                  <div className="font-bold flex items-center space-x-2 text-sm text-red-900">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                    <span>Supabase Table &quot;coordinator_messages&quot; Missing</span>
                  </div>
                  <p>
                    Run the SQL below in your Supabase Dashboard &rarr; <strong>SQL Editor</strong> so messages, Seen status, and Admin-only permanent delete work in the database:
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      void copyWithToast(TALK_MESSAGES_SQL, '📋 Talking Coordinator table SQL copied to clipboard!', 'success');
                    }}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Talking Coordinator Table SQL</span>
                  </button>
                </div>
              )}

              {/* Card 1: Send Message to Year + Branch Coordinator */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                      <MessageSquare className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-lg font-bold text-slate-900">
                        Talking Coordinator
                      </h2>
                      <p className="text-xs text-slate-400">
                        Select a Year &amp; Branch to message its Coordinator directly. See live Seen receipts and manage permanent deletion.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 self-start sm:self-auto">
                    <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                      {totalSentByAdmin} Sent
                    </span>
                    <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                      {totalSeenCount} Seen
                    </span>
                    <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                      {totalUnseenAdmin} Pending
                    </span>
                  </div>
                </div>

                <form onSubmit={handleSendCoordinatorMessage} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Year Select */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-700 block">
                        Select Year <span className="text-red-500">*</span>
                      </label>
                      <select
                        value={talkTargetYear}
                        onChange={(e) => {
                          const nextYear = e.target.value as YearOption;
                          setTalkTargetYear(nextYear);
                          const nextBranches =
                            nextYear === '1st Year' ? FIRST_YEAR_GROUPS : STANDARD_BRANCHES;
                          if (!(nextBranches as readonly string[]).includes(talkTargetBranch)) {
                            setTalkTargetBranch(nextBranches[0] as BranchOption);
                          }
                        }}
                        className="w-full h-11 px-3.5 rounded-2xl border border-slate-200 bg-white text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                      >
                        {YEARS.map((yr) => (
                          <option key={yr} value={yr}>
                            {yr}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Branch Select */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-700 block">
                        Select {talkTargetYear === '1st Year' ? 'Group' : 'Branch'}{' '}
                        <span className="text-red-500">*</span>
                      </label>
                      <select
                        value={talkTargetBranch}
                        onChange={(e) => setTalkTargetBranch(e.target.value as BranchOption)}
                        className="w-full h-11 px-3.5 rounded-2xl border border-slate-200 bg-white text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                      >
                        {availableTalkBranches.map((br) => (
                          <option key={br} value={br}>
                            {br}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Live Target Coordinator Info */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center space-x-2">
                      <Users className="w-4 h-4 text-indigo-600 shrink-0" />
                      <span className="font-semibold text-slate-700">
                        Target Coordinator ({talkTargetYear} • {talkTargetBranch}):
                      </span>
                    </div>
                    {matchingTargetCoordinators.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {matchingTargetCoordinators.map((c) => (
                          <span
                            key={c.id}
                            className={`px-2.5 py-0.5 rounded-full font-bold border text-[11px] ${
                              c.status === 'Inactive'
                                ? 'bg-slate-100 text-slate-500 border-slate-200'
                                : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            }`}
                          >
                            {c.name} {c.status === 'Inactive' ? '(Inactive)' : ''}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-amber-700 font-semibold">
                        No coordinator registered for this selection yet (message will still be queued in DB)
                      </span>
                    )}
                  </div>

                  {/* Message Input */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 block">
                      Message for Coordinator <span className="text-red-500">*</span>
                    </label>
                    <textarea
                      rows={3}
                      maxLength={2000}
                      value={talkMessageText}
                      onChange={(e) => setTalkMessageText(e.target.value)}
                      placeholder={`Write a direct message for ${talkTargetYear} • ${talkTargetBranch} coordinator...`}
                      className="w-full p-4 rounded-2xl border border-slate-200 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 resize-y"
                    />
                  </div>

                  {coordinatorMessagesError && !coordinatorMessagesTableMissing && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-100 text-xs text-red-700 flex items-center space-x-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{coordinatorMessagesError}</span>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={isSendingCoordinatorMessage || !talkMessageText.trim()}
                      className="inline-flex items-center space-x-2 px-6 py-3 rounded-2xl bg-[#3b49df] hover:bg-[#323fc0] disabled:opacity-60 disabled:cursor-not-allowed disabled:pointer-events-none text-white text-xs sm:text-sm font-bold shadow-sm transition-all cursor-pointer"
                    >
                      {isSendingCoordinatorMessage ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Sending Message...</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4" />
                          <span>Send Message to Coordinator</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </div>

              {/* Card 2: Message History, Seen Status & Admin-Only Permanent Deletion */}
              <div className="bg-white rounded-3xl border border-slate-100/90 p-5 sm:p-8 shadow-[0_2px_14px_rgba(0,0,0,0.02)] space-y-5">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      Messages &amp; Seen Status ({filteredMessages.length})
                    </h3>
                    <p className="text-xs text-slate-400">
                      Only Admin can permanently delete messages from the database.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={talkFilterYear}
                      onChange={(e) => setTalkFilterYear(e.target.value as 'All' | YearOption)}
                      className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                    >
                      <option value="All">All Years</option>
                      {YEARS.map((yr) => (
                        <option key={yr} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>

                    <select
                      value={talkFilterStatus}
                      onChange={(e) => setTalkFilterStatus(e.target.value as 'All' | 'Unseen' | 'Seen')}
                      className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                    >
                      <option value="All">All Status</option>
                      <option value="Unseen">Unseen Only</option>
                      <option value="Seen">Seen Only</option>
                    </select>

                    <button
                      type="button"
                      onClick={() => syncCoordinatorMessages(true)}
                      disabled={isLoadingCoordinatorMessages}
                      className="h-9 inline-flex items-center space-x-1.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isLoadingCoordinatorMessages ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>

                    {visibleSeenCount > 0 && (
                      <button
                        type="button"
                        onClick={() => handleDeleteBulkCoordinatorMessages('seen')}
                        className="h-9 inline-flex items-center space-x-1.5 px-3 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete Seen</span>
                      </button>
                    )}

                    {visibleScopeMessages.length > 0 && (
                      <button
                        type="button"
                        onClick={() => handleDeleteBulkCoordinatorMessages('all')}
                        className="h-9 inline-flex items-center space-x-1.5 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete All</span>
                      </button>
                    )}
                  </div>
                </div>

                {isLoadingCoordinatorMessages && coordinatorMessages.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-400 font-medium">
                    Loading coordinator messages from database...
                  </div>
                ) : filteredMessages.length > 0 ? (
                  <div className="space-y-3">
                    {filteredMessages.map((msg) => {
                      const isFromAdmin = msg.sender_role === 'admin';
                      const { receipts, pendingCoords, totalExpected } = isFromAdmin
                        ? getMsgSeenBreakdown(msg)
                        : { receipts: [], pendingCoords: [], totalExpected: 0 };
                      return (
                        <div
                          key={msg.id}
                          className={`p-4 sm:p-5 rounded-2xl border space-y-3 transition-colors ${
                            isFromAdmin
                              ? 'border-slate-200/80 bg-slate-50/50 hover:bg-white'
                              : 'border-indigo-200/80 bg-indigo-50/30 hover:bg-white'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span
                                className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                                  isFromAdmin
                                    ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                                    : 'bg-purple-100 text-purple-800 border-purple-200'
                                }`}
                              >
                                {isFromAdmin ? 'Admin → Coordinator' : `Reply: ${msg.sender_name}`}
                              </span>
                              <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white text-slate-700 border border-slate-200">
                                {msg.year} • {msg.branch}
                              </span>
                              {msg.coordinator_name && (
                                <span className="text-[11px] font-semibold text-slate-600">
                                  ({msg.coordinator_name})
                                </span>
                              )}
                              <span className="text-[11px] text-slate-400">
                                {new Date(msg.created_at).toLocaleString()}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {isFromAdmin ? (
                                receipts.length > 0 && pendingCoords.length === 0 ? (
                                  <span className="inline-flex items-center space-x-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    <CheckCheck className="w-3.5 h-3.5" />
                                    <span>
                                      {totalExpected > 1
                                        ? `All Seen (${receipts.length}/${totalExpected})`
                                        : `Seen by ${receipts[0].coordinator_name}${receipts[0].seen_at ? ` • ${new Date(receipts[0].seen_at).toLocaleString()}` : ''}`}
                                    </span>
                                  </span>
                                ) : receipts.length > 0 ? (
                                  <span className="inline-flex items-center space-x-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                                    <CheckCheck className="w-3.5 h-3.5" />
                                    <span>
                                      Partial Seen ({receipts.length}/{totalExpected})
                                    </span>
                                  </span>
                                ) : msg.is_seen ? (
                                  <span className="inline-flex items-center space-x-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    <CheckCheck className="w-3.5 h-3.5" />
                                    <span>
                                      Seen by {msg.seen_by_coordinator_name || msg.coordinator_name || 'Coordinator'}
                                      {msg.seen_at ? ` • ${new Date(msg.seen_at).toLocaleString()}` : ''}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center space-x-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                                    <AlertCircle className="w-3.5 h-3.5" />
                                    <span>
                                      {totalExpected > 1 ? `Unseen (0/${totalExpected})` : 'Unseen'}
                                    </span>
                                  </span>
                                )
                              ) : msg.is_seen ? (
                                <span className="inline-flex items-center space-x-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  <CheckCheck className="w-3.5 h-3.5" />
                                  <span>Read</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleMarkCoordinatorReplySeen(msg.id)}
                                  disabled={isBusyMessageId === msg.id}
                                  className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-60"
                                >
                                  <CheckCheck className="w-3.5 h-3.5" />
                                  <span>Mark Seen</span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => handleDeleteSingleCoordinatorMessage(msg)}
                                title="Delete message permanently from database"
                                className="w-8 h-8 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>

                          <p className="text-xs sm:text-sm text-slate-800 whitespace-pre-wrap break-words leading-relaxed">
                            {msg.message}
                          </p>

                          {isFromAdmin && (receipts.length > 0 || pendingCoords.length > 0) && (
                            <div className="pt-2 border-t border-slate-200/70 flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] font-bold text-slate-500 mr-1">
                                Coordinator Seen Status:
                              </span>
                              {receipts.map((r) => (
                                <span
                                  key={`seen-${msg.id}-${r.coordinator_id}`}
                                  className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold"
                                >
                                  <Check className="w-3 h-3 shrink-0" />
                                  <span>
                                    {r.coordinator_name}
                                    {r.seen_at ? ` • ${new Date(r.seen_at).toLocaleString()}` : ''}
                                  </span>
                                </span>
                              ))}
                              {pendingCoords.map((c) => (
                                <span
                                  key={`pending-${msg.id}-${c.id}`}
                                  className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[11px] font-semibold"
                                >
                                  <AlertCircle className="w-3 h-3 shrink-0" />
                                  <span>{c.name} • Unseen</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-12 text-center space-y-1.5">
                    <p className="text-sm font-bold text-slate-700">No messages found</p>
                    <p className="text-xs text-slate-400">
                      Select a Year and Branch above to send your first message to a Coordinator.
                    </p>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

      </main>

      {/* =================================================================
          MODAL: PREVIEW MATERIAL (Exact same Student PDF Viewer with 4-sided border, static header & pinch zoom)
         ================================================================= */}
      <PdfPreviewModal
        doc={
          previewMaterial
            ? {
                id: previewMaterial.id,
                title: previewMaterial.fileName,
                type: previewMaterial.type,
                subtitle: [
                  previewMaterial.year,
                  previewMaterial.branch,
                  previewMaterial.semester,
                  previewMaterial.subject,
                ]
                  .filter(Boolean)
                  .join(' • '),
                file_url: previewMaterial.file_url || previewMaterial.link,
                file_path: previewMaterial.file_path,
                missingAttachmentMessage: `Uploaded by ${previewMaterial.uploadedBy} • Type: ${previewMaterial.type}`,
              }
            : null
        }
        onClose={() => setPreviewMaterial(null)}
        onDownload={previewMaterial ? () => handleDownloadSingle(previewMaterial) : undefined}
      />

      {/* =================================================================
          MODAL: EDIT NOTE NAME
         ================================================================= */}
      {editingMaterial && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-150">
          <div className="my-auto bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4 max-h-[90vh] overflow-y-auto">
            
            {/* Header */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Edit3 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Edit Material Name
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Rename this uploaded material
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingMaterial(null)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Note Metadata Read-Only Card */}
            {(() => {
              const editCat =
                editingMaterial.type === 'Lectures'
                  ? 'lecture'
                  : detectPreviewFileCategory(
                      editingMaterial.fileName,
                      editingMaterial.file_url,
                      editingMaterial.file_path
                    );
              const editBadgeClass =
                editCat === 'lecture'
                  ? 'bg-purple-50 text-purple-600 border-purple-100'
                  : editCat === 'image'
                  ? 'bg-emerald-50 text-emerald-600 border-emerald-100'
                  : editCat === 'html'
                  ? 'bg-indigo-50 text-indigo-600 border-indigo-100'
                  : editCat === 'pptx'
                  ? 'bg-orange-50 text-orange-600 border-orange-100'
                  : editCat === 'excel'
                  ? 'bg-teal-50 text-teal-600 border-teal-100'
                  : editCat === 'word'
                  ? 'bg-blue-50 text-blue-600 border-blue-100'
                  : editCat === 'text'
                  ? 'bg-sky-50 text-sky-600 border-sky-100'
                  : 'bg-red-50 text-red-600 border-red-100';
              const editBadgeLabel =
                editCat === 'lecture'
                  ? 'VID'
                  : getDocumentBadgeLabel(
                      editingMaterial.fileName,
                      editingMaterial.file_url,
                      editingMaterial.file_path
                    );
              return (
                <div className="p-3 rounded-2xl bg-slate-50 border border-slate-100/90 flex items-center justify-between">
                  <div className="flex items-center space-x-2.5">
                    <div className={`w-8 h-8 rounded-lg font-bold text-[9px] flex items-center justify-center border ${editBadgeClass}`}>
                      {editBadgeLabel}
                    </div>
                    <div>
                      <p className="text-xs font-bold text-slate-800">{editingMaterial.subject}</p>
                      <p className="text-[10px] text-slate-400">
                        {editingMaterial.branch} • {editingMaterial.year} {editingMaterial.semester ? `• ${editingMaterial.semester}` : ''}
                      </p>
                    </div>
                  </div>
                  <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                    editingMaterial.type === 'Notes'
                      ? 'bg-blue-50 text-blue-700 border-blue-100'
                      : editingMaterial.type === 'Lab Manual'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-100'
                      : editingMaterial.type === 'Lectures'
                      ? 'bg-purple-50 text-purple-700 border-purple-100'
                      : 'bg-cyan-50 text-cyan-700 border-cyan-100'
                  }`}>
                    {editingMaterial.type}
                  </span>
                </div>
              );
            })()}

            {/* Form: Material Name Input */}
            <form onSubmit={handleSaveMaterialEdit} className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1.5">
                  Material Name / File Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={editMaterialName}
                  onChange={(e) => setEditMaterialName(e.target.value)}
                  placeholder="e.g. DSA_Unit1_Notes.pdf"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                  autoFocus
                />
                <p className="text-[10px] text-slate-400 mt-1">
                  Enter the new name for this note document.
                </p>
              </div>

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSavingMaterialEdit}
                  onClick={() => setEditingMaterial(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingMaterialEdit}
                  className="px-5 py-2 rounded-xl bg-[#3b49df] hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-60"
                >
                  {isSavingMaterialEdit ? 'Saving...' : 'Save Name'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================
          MODAL: ADD / EDIT COORDINATOR (With Password & Login Credentials)
         ================================================================= */}
      {isAddCoordOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-150">
          <div className="my-auto bg-white rounded-3xl max-w-md w-full p-6 sm:p-7 shadow-2xl border border-slate-100 space-y-4 max-h-[90vh] overflow-y-auto">
            
            {/* Header */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {editingCoord ? 'Edit Coordinator & Password' : 'Add New Coordinator'}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Set coordinator login credentials & department permissions
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsAddCoordOpen(false);
                  setShowCoordPassword(false);
                }}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCoordinator} className="space-y-3.5">
              
              {/* Full Name */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Coordinator Full Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={coordForm.name}
                  onChange={(e) => setCoordForm({ ...coordForm, name: e.target.value })}
                  placeholder="e.g. Rohit Sharma"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                />
              </div>

              {/* Mobile Number (Admin-only private record) */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-slate-700">
                    Mobile Number {(!editingCoord || Boolean(editingCoord?.mobile_number)) && <span className="text-red-500">*</span>}
                  </label>
                  <span className="text-[10px] text-emerald-700 font-semibold">
                    Admin-only (hidden on Coordinator page)
                  </span>
                </div>
                <div className="relative">
                  <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="tel"
                    inputMode="tel"
                    required={!editingCoord || Boolean(editingCoord?.mobile_number)}
                    value={coordForm.mobile_number}
                    onChange={(e) => setCoordForm({ ...coordForm, mobile_number: e.target.value })}
                    placeholder="e.g. 9876543210 or +91 9876543210"
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                  />
                </div>
              </div>

              {/* Year & Branch */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Year <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={coordForm.year}
                    onChange={(e) => {
                      const yr = e.target.value;
                      const defaultBranch = yr === '1st Year' ? 'ABCD Group' : 'CSE(AI&ML)';
                      setCoordForm({ ...coordForm, year: yr, branch: defaultBranch });
                    }}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm cursor-pointer"
                  >
                    <option value="1st Year">1st Year</option>
                    <option value="2nd Year">2nd Year</option>
                    <option value="3rd Year">3rd Year</option>
                    <option value="4th Year">4th Year</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Branch / Group <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={coordForm.branch}
                    onChange={(e) => setCoordForm({ ...coordForm, branch: e.target.value })}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm cursor-pointer truncate"
                  >
                    {modalAvailableBranches.map((br) => (
                      <option key={br} value={br}>{br}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Login Password Field (Key requirement requested by user) */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-slate-700">
                    Coordinator Login Password {!editingCoord && <span className="text-red-500">*</span>}
                  </label>
                  <span className="text-[10px] text-indigo-600 font-semibold">
                    {editingCoord ? 'Optional when editing' : 'Required for Portal Login'}
                  </span>
                </div>
                <div className="relative">
                  <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showCoordPassword ? 'text' : 'password'}
                    required={!editingCoord}
                    value={coordForm.password}
                    onChange={(e) => setCoordForm({ ...coordForm, password: e.target.value })}
                    placeholder={editingCoord ? 'Leave blank to keep existing password (min 8 chars)' : 'Enter strong password (min 8 chars)'}
                    className="w-full pl-9 pr-10 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCoordPassword(!showCoordPassword)}
                    className="p-1 rounded-md text-slate-400 hover:text-slate-600 absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    {showCoordPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  Coordinator will enter this exact password on the Coordinator portal. Assign a unique password if multiple coordinators share the same Year &amp; Branch.
                </p>
              </div>

              {/* Status */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Account Status</label>
                <select
                  value={coordForm.status}
                  onChange={(e) => setCoordForm({ ...coordForm, status: e.target.value as 'Active' | 'Inactive' })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm cursor-pointer"
                >
                  <option value="Active">Active (Can log in & manage resources)</option>
                  <option value="Inactive">Inactive (Login disabled by Admin)</option>
                </select>
              </div>

              {/* Error Display inside Modal */}
              {coordModalError && (
                <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs space-y-1 animate-in fade-in">
                  <div className="flex items-center space-x-2 font-bold text-rose-900">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>Cannot Save to Supabase</span>
                  </div>
                  <p className="text-[11px] text-rose-700 leading-relaxed font-medium">
                    {coordModalError}
                  </p>
                </div>
              )}

              {/* Actions */}
              <div className="flex items-center justify-end space-x-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSavingCoord}
                  onClick={() => {
                    setIsAddCoordOpen(false);
                    setShowCoordPassword(false);
                  }}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingCoord}
                  className="px-5 py-2.5 rounded-xl bg-[#3b49df] hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer flex items-center space-x-1.5"
                >
                  {isSavingCoord ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving to Supabase...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>{editingCoord ? 'Update Coordinator' : 'Save Coordinator'}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================
          MODAL: ADMIN CHANGE ID & PASSWORD
         ================================================================= */}
      {isChangePasswordOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 bg-slate-900/40 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl max-w-md w-full my-auto p-6 sm:p-7 shadow-2xl border border-slate-100 space-y-4">
            
            {/* Header */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Key className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Change Admin ID &amp; Password</h3>
                  <p className="text-[11px] text-slate-400">Update super admin login ID and/or password</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsChangePasswordOpen(false)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {passwordChangeError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-500" />
                <span>{passwordChangeError}</span>
              </div>
            )}

            <form onSubmit={handleAdminPasswordChange} className="space-y-3.5">
              {/* Admin ID / Username */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Admin ID / Name <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <User className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={64}
                    value={changePasswordForm.newAdminId}
                    onChange={(e) => setChangePasswordForm({ ...changePasswordForm, newAdminId: e.target.value })}
                    placeholder="Enter Admin ID / Username"
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                  />
                </div>
              </div>

              {/* Current Password */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Current Password <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showCurrentPassword ? 'text' : 'password'}
                    required
                    value={changePasswordForm.currentPassword}
                    onChange={(e) => setChangePasswordForm({ ...changePasswordForm, currentPassword: e.target.value })}
                    placeholder="Enter current admin password to verify"
                    className="w-full pl-9 pr-10 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                    className="p-1 rounded-md text-slate-400 hover:text-slate-600 absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    {showCurrentPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {/* New Password */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  New Password <span className="text-slate-400 font-medium">(Optional)</span>
                </label>
                <div className="relative">
                  <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    value={changePasswordForm.newPassword}
                    onChange={(e) => setChangePasswordForm({ ...changePasswordForm, newPassword: e.target.value })}
                    placeholder="Leave blank to keep current password (min 8 chars)"
                    className="w-full pl-9 pr-10 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    className="p-1 rounded-md text-slate-400 hover:text-slate-600 absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {/* Confirm New Password */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Confirm New Password {changePasswordForm.newPassword.trim().length > 0 && <span className="text-red-500">*</span>}
                </label>
                <div className="relative">
                  <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="password"
                    required={changePasswordForm.newPassword.trim().length > 0}
                    value={changePasswordForm.confirmPassword}
                    onChange={(e) => setChangePasswordForm({ ...changePasswordForm, confirmPassword: e.target.value })}
                    placeholder="Re-enter new password"
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                  />
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end space-x-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsChangePasswordOpen(false)}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUpdatingPassword}
                  className="px-5 py-2.5 rounded-xl bg-[#3b49df] hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer flex items-center space-x-1.5"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{isUpdatingPassword ? 'Updating in Supabase...' : 'Save Changes'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================
          MODAL: EDIT SUBJECT (Syncs to Supabase & Coordinator Portals)
         ================================================================= */}
      {editingAdminSubject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-150">
          <div className="my-auto bg-white rounded-3xl max-w-md w-full p-6 sm:p-7 shadow-2xl border border-slate-100 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2.5">
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                  editAdminSubjCategory === 'Lab'
                    ? 'bg-emerald-50 text-emerald-600'
                    : 'bg-indigo-50 text-indigo-600'
                }`}>
                  {editAdminSubjCategory === 'Lab' ? (
                    <FlaskConical className="w-5 h-5" />
                  ) : (
                    <BookOpen className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Edit {editAdminSubjCategory}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {subjYear} • {subjBranch} • {subjSemester}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingAdminSubject(null)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAdminSaveSubjectEdit} className="space-y-3.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Category
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setEditAdminSubjCategory('Subject')}
                    className={`h-9 rounded-xl border text-xs font-bold flex items-center justify-center space-x-1.5 cursor-pointer transition-all ${
                      editAdminSubjCategory === 'Subject'
                        ? 'bg-indigo-50 border-indigo-400 text-indigo-700'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Subject</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditAdminSubjCategory('Lab')}
                    className={`h-9 rounded-xl border text-xs font-bold flex items-center justify-center space-x-1.5 cursor-pointer transition-all ${
                      editAdminSubjCategory === 'Lab'
                        ? 'bg-emerald-50 border-emerald-400 text-emerald-700'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    <span>Lab</span>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  {editAdminSubjCategory === 'Lab' ? 'Lab Name' : 'Subject Name'} <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={editAdminSubjTitle}
                  onChange={(e) => setEditAdminSubjTitle(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  {editAdminSubjCategory === 'Lab' ? 'Lab Code' : 'Subject Code'}
                </label>
                <input
                  type="text"
                  value={editAdminSubjCode}
                  onChange={(e) => setEditAdminSubjCode(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                />
              </div>

              <div className="flex items-center justify-end space-x-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSavingAdminSubjectEdit}
                  onClick={() => setEditingAdminSubject(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingAdminSubjectEdit}
                  className="px-5 py-2 rounded-xl bg-[#3b49df] hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer flex items-center space-x-1.5 disabled:opacity-60"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{isSavingAdminSubjectEdit ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================
          MODAL: ADD NEW GOOGLE DRIVE (UNLIMITED EXPANSION WHEN STORAGE FULL)
         ================================================================= */}
      {isAddDriveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 bg-slate-900/50 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-150">
          <div className="my-auto bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-100 space-y-5 animate-in zoom-in-95 duration-150 max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                  <HardDrive className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Add New Google Drive</h3>
                  <p className="text-xs text-slate-500">
                    Adding a new drive keeps all files on previous drives readable; only new uploads will be routed to the selected Active Drive.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAddDriveModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Mode Switcher: Vercel Env Vars (Recommended) vs Server Vault */}
            <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-slate-100 text-xs font-bold">
              <button
                type="button"
                onClick={() => {
                  setAddDriveError(null);
                  setAddDriveMode('env');
                }}
                className={`py-2 rounded-xl transition-all cursor-pointer ${
                  addDriveMode === 'env'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Vercel Env Variables
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddDriveError(null);
                  setAddDriveMode('vault');
                }}
                className={`py-2 rounded-xl transition-all cursor-pointer ${
                  addDriveMode === 'vault'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Direct Server Save
              </button>
            </div>

            {addDriveMode === 'env' ? (
              <div className="space-y-4 text-xs">
                <div className="p-4 rounded-2xl bg-indigo-50/70 border border-indigo-100 space-y-2 text-indigo-950">
                  <div className="font-bold text-indigo-800">
                    Next Available Drive Slot: Drive {nextEnvSlotNumber}
                  </div>
                  <p className="text-indigo-800/80 leading-relaxed">
                    Deploy the Apps Script under your new Google account, add these variables in Vercel Project &rarr; <strong>Settings &rarr; Environment Variables</strong>, and <strong>Redeploy</strong>:
                  </p>
                </div>

                <div className="space-y-2.5">
                  {[
                    {
                      key: `GOOGLE_DRIVE_${nextEnvSlotNumber}_WEBHOOK_URL`,
                      desc: 'Required — New Google Apps Script Web App URL (ends with /exec)',
                    },
                    {
                      key: `GOOGLE_DRIVE_${nextEnvSlotNumber}_FOLDER_ID`,
                      desc: 'Optional — Target Folder ID in new Google Drive',
                    },
                    {
                      key: `GOOGLE_DRIVE_${nextEnvSlotNumber}_NAME`,
                      desc: `Optional — Display label (e.g. Drive ${nextEnvSlotNumber})`,
                    },
                  ].map((item) => (
                    <div
                      key={item.key}
                      className="p-3 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-900 text-[11px] break-all">
                          {item.key}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{item.desc}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void copyWithToast(item.key, `Copied ${item.key}`, 'info');
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 font-bold text-[11px] shrink-0 cursor-pointer flex items-center space-x-1"
                      >
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </button>
                    </div>
                  ))}
                </div>

                <p className="text-[11px] text-slate-500">
                  After redeploying, the new drive will appear automatically in the Registered Google Drives list — then simply click <strong>Use for New Uploads</strong>.
                </p>

                <div className="flex justify-end pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsAddDriveModalOpen(false)}
                    className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleAddNewDriveSubmit} className="space-y-4 text-xs">
                {driveSchemaNeedsMigration && (
                  <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-amber-900">
                    <span className="text-[11px] font-medium">
                      One-time Supabase Multi-Drive SQL columns missing. Run this SQL before saving here.
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyMultiDriveSql}
                      className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] shrink-0 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy SQL</span>
                    </button>
                  </div>
                )}

                {addDriveError && (
                  <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-red-700 font-semibold flex items-start space-x-2 text-[11px]">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <span>{addDriveError}</span>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 block">Drive Name *</label>
                  <input
                    type="text"
                    required
                    maxLength={60}
                    value={newDriveForm.name}
                    onChange={(e) => setNewDriveForm({ ...newDriveForm, name: e.target.value })}
                    placeholder={`e.g. Drive ${nextEnvSlotNumber}`}
                    className="w-full h-11 px-3.5 rounded-xl border border-slate-200 font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 block">Google Apps Script Web App URL *</label>
                  <input
                    type="url"
                    required
                    value={newDriveForm.webhookUrl}
                    onChange={(e) => setNewDriveForm({ ...newDriveForm, webhookUrl: e.target.value })}
                    placeholder="https://script.google.com/macros/s/.../exec"
                    className="w-full h-11 px-3.5 rounded-xl border border-slate-200 font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <p className="text-[11px] text-slate-400">
                    Supports both personal &amp; Workspace Apps Script URLs ending in <code>/exec</code>. Stored only on server (never exposed in browser Inspect).
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 block">Google Drive Folder ID or URL (Optional)</label>
                  <input
                    type="text"
                    value={newDriveForm.folderId}
                    onChange={(e) => setNewDriveForm({ ...newDriveForm, folderId: e.target.value })}
                    placeholder="Paste Folder ID or drive.google.com/drive/folders/... link (or leave blank)"
                    className="w-full h-11 px-3.5 rounded-xl border border-slate-200 font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <label className="flex items-center space-x-2.5 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={newDriveForm.setActive}
                    onChange={(e) => setNewDriveForm({ ...newDriveForm, setActive: e.target.checked })}
                    className="w-4 h-4 rounded text-indigo-600 border-slate-300"
                  />
                  <span className="font-bold text-slate-700">
                    Set as Active Upload Drive immediately (All new files will upload here)
                  </span>
                </label>

                <div className="flex items-center justify-end space-x-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsAddDriveModalOpen(false)}
                    className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingNewDrive}
                    className="inline-flex items-center space-x-1.5 px-5 py-2 rounded-xl bg-[#3b49df] hover:bg-indigo-700 text-white font-bold shadow-sm cursor-pointer disabled:opacity-60"
                  >
                    {isSavingNewDrive ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    <span>{isSavingNewDrive ? 'Saving...' : 'Save New Drive'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* =================================================================
          MODAL: DELETE CONFIRMATION POPUP
         ================================================================= */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 bg-slate-900/50 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-150">
          <div className="my-auto bg-white rounded-3xl max-w-sm w-full p-6 shadow-2xl border border-slate-100 space-y-4 max-h-[90dvh] overflow-y-auto animate-in zoom-in-95 duration-150">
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
                  if (adminDeleteInFlightRef.current) return;
                  adminDeleteInFlightRef.current = true;
                  setIsDeletingConfirm(true);
                  try {
                    await deleteConfirm.onConfirm();
                  } catch (err: unknown) {
                    showToast(err instanceof Error && err.message ? err.message : 'Action failed. Please check your connection and try again.', 'error');
                  } finally {
                    adminDeleteInFlightRef.current = false;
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

      {/* =================================================================
          FLOATING TOAST
         ================================================================= */}
      {toast && (
        <div className="fixed bottom-[max(env(safe-area-inset-bottom),1.25rem)] left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-[60] flex items-center space-x-2 px-4 py-3 rounded-2xl bg-slate-900 text-white text-xs font-bold shadow-xl border border-slate-800 animate-in slide-in-from-bottom-2 fade-in duration-200">
          <span
            className={`w-2 h-2 rounded-full animate-pulse shrink-0 ${
              toast.type === 'error'
                ? 'bg-red-400'
                : toast.type === 'info'
                ? 'bg-amber-400'
                : 'bg-emerald-400'
            }`}
          />
          <span className="min-w-0 break-words">{toast.message}</span>
        </div>
      )}

    </div>
  );
}
