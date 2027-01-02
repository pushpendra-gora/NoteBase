'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileText,
  GraduationCap,
  Info,
  Loader2,
  MessageSquareWarning,
  MoreVertical,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { FIRST_YEAR_GROUPS, STANDARD_BRANCHES, YEARS } from '../data/notesData';
import NoteBaseLogoToggle from './NoteBaseLogoToggle';
import { useModalBackHandler } from '../lib/modalBackStack';
import { isDeviceOffline } from '../lib/offlineCache';

interface PortalAboutMenuProps {
  onOpenMenu?: () => void;
  enableStudentIssue?: boolean;
  portalSwitch?: {
    label: string;
    href: string;
    variant: 'coordinator' | 'student';
  };
}

/**
 * Shared top-right 3-dot menu + About NoteBase modal (and optional Student Issue / portal switch)
 * used across Student and Coordinator portals.
 */
export default function PortalAboutMenu({
  onOpenMenu,
  enableStudentIssue = false,
  portalSwitch,
}: PortalAboutMenuProps) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [offlineSwitchNotice, setOfflineSwitchNotice] = useState('');
  const [mounted, setMounted] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Ephemeral Student Issue form state (never persisted in browser storage, never fetches issues)
  const [issueName, setIssueName] = useState('');
  const [issueYear, setIssueYear] = useState('');
  const [issueBranch, setIssueBranch] = useState('');
  const [issueSubject, setIssueSubject] = useState('');
  const [issueDescription, setIssueDescription] = useState('');
  const [issueSubmitting, setIssueSubmitting] = useState(false);
  const issueSubmittingRef = useRef(false);
  const [issueError, setIssueError] = useState('');
  const [issueSent, setIssueSent] = useState(false);

  const availableBranches = useMemo<readonly string[]>(() => {
    if (issueYear === '1st Year') return FIRST_YEAR_GROUPS;
    if (issueYear) return STANDARD_BRANCHES;
    return [];
  }, [issueYear]);

  const resetIssueForm = useCallback(() => {
    setIssueName('');
    setIssueYear('');
    setIssueBranch('');
    setIssueSubject('');
    setIssueDescription('');
    setIssueError('');
    setIssueSent(false);
  }, []);

  const closeIssueModal = useCallback(() => {
    setIssueOpen(false);
    resetIssueForm();
  }, [resetIssueForm]);

  const anyPortalModalOpen = aboutOpen || issueOpen;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: Event) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };

    document.addEventListener('pointerdown', handleClickOutside);
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside);
    };
  }, []);

  useModalBackHandler(
    menuOpen && !anyPortalModalOpen,
    () => setMenuOpen(false),
    { modalKey: 'portal-menu', pushHistory: false }
  );

  useModalBackHandler(
    anyPortalModalOpen,
    () => {
      setMenuOpen(false);
      setAboutOpen(false);
      setIssueOpen(false);
      resetIssueForm();
    },
    {
      modalKey: 'portal-about',
      pushHistory: true,
      canClose: () => !issueSubmittingRef.current,
    }
  );

  const handleSubmitStudentIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (issueSubmittingRef.current || issueSubmitting) return;
    setIssueError('');

    const cleanName = issueName.trim();
    const cleanSubject = issueSubject.trim();
    const cleanDesc = issueDescription.trim();

    if (cleanName.length < 2) {
      setIssueError('Please enter your Name.');
      return;
    }
    if (!issueYear) {
      setIssueError('Please select your Year.');
      return;
    }
    if (!issueBranch) {
      setIssueError('Please select your Branch / Group.');
      return;
    }
    if (cleanSubject.length < 2) {
      setIssueError('Please enter a short Issue Title.');
      return;
    }
    if (cleanDesc.length < 4) {
      setIssueError('Please describe your issue clearly.');
      return;
    }

    issueSubmittingRef.current = true;
    setIssueSubmitting(true);
    try {
      const res = await fetch('/api/student-issues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          student_name: cleanName,
          year: issueYear,
          branch: issueBranch,
          subject: cleanSubject,
          description: cleanDesc,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setIssueError(data?.error || 'Could not send issue right now. Please try again.');
        return;
      }

      // Clear all entered student details immediately so nothing stays on the student's side
      setIssueName('');
      setIssueYear('');
      setIssueBranch('');
      setIssueSubject('');
      setIssueDescription('');
      setIssueSent(true);
    } catch {
      setIssueError('Network error. Please check your internet connection and try again.');
    } finally {
      issueSubmittingRef.current = false;
      setIssueSubmitting(false);
    }
  };

  return (
    <>
      <div ref={menuRef} className="absolute top-4 right-4 sm:top-6 sm:right-6 z-40">
        <button
          type="button"
          onClick={() => {
            setOfflineSwitchNotice('');
            setMenuOpen((prev) => {
              const next = !prev;
              if (next) onOpenMenu?.();
              return next;
            });
          }}
          aria-label="More options"
          title="More options"
          className="w-9 h-9 rounded-full bg-slate-50 hover:bg-slate-100 border border-slate-200/80 text-slate-600 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer shadow-xs"
        >
          <MoreVertical className="w-4 h-4" />
        </button>

        {menuOpen && (
          <div className="absolute right-0 mt-2 w-48 bg-white rounded-2xl border border-slate-100 shadow-[0_12px_30px_rgba(0,0,0,0.12)] p-1.5 z-50 space-y-0.5 animate-in fade-in zoom-in-95 duration-150">
            {portalSwitch && (
              <button
                type="button"
                onClick={() => {
                  if (portalSwitch.variant === 'coordinator' && isDeviceOffline()) {
                    setOfflineSwitchNotice('You are offline. Connect to the internet to open Coordinator Panel.');
                    return;
                  }
                  setOfflineSwitchNotice('');
                  setMenuOpen(false);
                  router.push(portalSwitch.href);
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 transition-colors flex items-center space-x-2.5 cursor-pointer"
              >
                {portalSwitch.variant === 'coordinator' ? (
                  <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0" />
                ) : (
                  <GraduationCap className="w-4 h-4 text-emerald-600 shrink-0" />
                )}
                <span>{portalSwitch.label}</span>
              </button>
            )}
            {offlineSwitchNotice && (
              <div className="mx-1.5 my-1 px-2.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-[11px] font-medium text-amber-800 leading-snug">
                {offlineSwitchNotice}
              </div>
            )}
            {enableStudentIssue && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  resetIssueForm();
                  setIssueOpen(true);
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 hover:bg-amber-50 hover:text-amber-800 transition-colors flex items-center space-x-2.5 cursor-pointer"
              >
                <MessageSquareWarning className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Issue</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setAboutOpen(true);
              }}
              className="w-full text-left px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 transition-colors flex items-center space-x-2.5 cursor-pointer"
            >
              <Info className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>About</span>
            </button>
          </div>
        )}
      </div>

      {/* Student Issue Modal */}
      {mounted &&
        issueOpen &&
        createPortal(
          <div
            onClick={() => {
              if (!issueSubmitting) closeIssueModal();
            }}
            className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 overflow-y-auto animate-in fade-in duration-150"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-3xl max-w-md w-full my-auto p-5 sm:p-6 shadow-2xl border border-slate-100 space-y-4 animate-in zoom-in-95 duration-150"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
                <div className="flex items-center space-x-2.5">
                  <div className="w-9 h-9 rounded-2xl bg-amber-50 text-amber-600 border border-amber-100 flex items-center justify-center shrink-0">
                    <MessageSquareWarning className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-base font-extrabold text-slate-900">Report an Issue</h2>
                    <p className="text-[11px] text-slate-400 font-medium">Send directly to NoteBase Admin</p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={issueSubmitting}
                  onClick={closeIssueModal}
                  aria-label="Close Issue Form"
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {issueSent ? (
                <div className="py-4 text-center space-y-4">
                  <div className="w-14 h-14 rounded-full bg-emerald-50 text-emerald-600 border border-emerald-100 flex items-center justify-center mx-auto">
                    <CheckCircle2 className="w-7 h-7" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base font-extrabold text-slate-900">Issue Sent to Admin</h3>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Thank you! Your issue has been forwarded to the NoteBase Admin team for review.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={closeIssueModal}
                    className="w-full py-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold transition-colors cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSubmitStudentIssue} className="space-y-3.5">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 block">
                      Your Name <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={100}
                      placeholder="Enter your name"
                      value={issueName}
                      onChange={(e) => {
                        setIssueName(e.target.value);
                        setIssueError('');
                      }}
                      className="w-full h-11 px-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 focus:bg-white text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-slate-700 block">
                        Year <span className="text-red-500">*</span>
                      </label>
                      <select
                        required
                        value={issueYear}
                        onChange={(e) => {
                          const nextYr = e.target.value;
                          setIssueYear(nextYr);
                          const validList: readonly string[] =
                            nextYr === '1st Year' ? FIRST_YEAR_GROUPS : nextYr ? STANDARD_BRANCHES : [];
                          if (!validList.includes(issueBranch)) {
                            setIssueBranch('');
                          }
                          setIssueError('');
                        }}
                        className="w-full h-11 px-3 rounded-2xl border border-slate-200 bg-slate-50/70 focus:bg-white text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                      >
                        <option value="">Select Year</option>
                        {YEARS.map((yr) => (
                          <option key={yr} value={yr}>
                            {yr}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-slate-700 block">
                        Branch <span className="text-red-500">*</span>
                      </label>
                      <select
                        required
                        disabled={!issueYear}
                        value={issueBranch}
                        onChange={(e) => {
                          setIssueBranch(e.target.value);
                          setIssueError('');
                        }}
                        className="w-full h-11 px-3 rounded-2xl border border-slate-200 bg-slate-50/70 focus:bg-white text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:opacity-50"
                      >
                        <option value="">{issueYear ? 'Select Branch' : 'Select Year first'}</option>
                        {availableBranches.map((br) => (
                          <option key={br} value={br}>
                            {br}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 block">
                      Issue Title <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={160}
                      placeholder="e.g. Missing Unit 2 PDF / Broken link"
                      value={issueSubject}
                      onChange={(e) => {
                        setIssueSubject(e.target.value);
                        setIssueError('');
                      }}
                      className="w-full h-11 px-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 focus:bg-white text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 block">
                      Issue Details <span className="text-red-500">*</span>
                    </label>
                    <textarea
                      required
                      rows={3}
                      maxLength={2000}
                      placeholder="Write complete details so Admin can fix it quickly..."
                      value={issueDescription}
                      onChange={(e) => {
                        setIssueDescription(e.target.value);
                        setIssueError('');
                      }}
                      className="w-full p-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 focus:bg-white text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 resize-none"
                    />
                  </div>

                  {issueError && (
                    <div className="p-3 bg-red-50 border border-red-200 text-red-600 rounded-xl text-xs font-semibold flex items-center space-x-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{issueError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end space-x-2 pt-1">
                    <button
                      type="button"
                      disabled={issueSubmitting}
                      onClick={closeIssueModal}
                      className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={issueSubmitting}
                      className="px-5 py-2.5 rounded-xl bg-[#3b49df] hover:bg-[#323fc0] text-white text-xs sm:text-sm font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed disabled:pointer-events-none inline-flex items-center space-x-1.5"
                    >
                      {issueSubmitting ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Sending...</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-3.5 h-3.5" />
                          <span>Send to Admin</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>,
          document.body
        )}

      {/* About Modal */}
      {mounted &&
        aboutOpen &&
        createPortal(
          <div
            onClick={() => setAboutOpen(false)}
            className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-4 overflow-y-auto animate-in fade-in duration-150"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-3xl max-w-md w-full my-auto p-5 sm:p-6 shadow-2xl border border-slate-100 space-y-4 max-h-[90dvh] overflow-y-auto animate-in zoom-in-95 duration-150"
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
                <div className="flex items-center space-x-3">
                  <NoteBaseLogoToggle className="p-1 rounded-2xl bg-slate-50 border border-slate-100 hover:scale-105">
                    <Image src="/logo.png?v=4" alt="NoteBase Logo" width={34} height={34} className="w-8 h-8 object-contain" />
                  </NoteBaseLogoToggle>
                  <div>
                    <div className="flex items-center space-x-2">
                      <h2 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight">
                        About NoteBase
                      </h2>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-100">
                        Study Hub
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                      Smart Academic Notes, PYQs &amp; Lectures Portal
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAboutOpen(false)}
                  aria-label="Close About"
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Overview Banner */}
              <div className="rounded-2xl bg-slate-50/90 border border-slate-200/70 p-4 space-y-1.5">
                <p className="text-xs sm:text-sm font-bold text-slate-800">
                  Everything You Need for College Exams — In One Place
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  NoteBase brings together organized subject notes, previous year question papers (PYQs), lab manuals, and curated video lectures — cleanly structured by Year, Branch, and Semester for fast access anytime.
                </p>
              </div>

              {/* Key Highlights */}
              <div className="grid grid-cols-2 gap-2.5 text-left">
                <div className="rounded-2xl border border-slate-100 bg-white p-3 shadow-[0_1px_4px_rgba(0,0,0,0.02)] space-y-1">
                  <div className="w-7 h-7 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                    <BookOpen className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-xs font-bold text-slate-800">Notes &amp; Lab Manuals</p>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Semester-wise study material &amp; practical files
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-100 bg-white p-3 shadow-[0_1px_4px_rgba(0,0,0,0.02)] space-y-1">
                  <div className="w-7 h-7 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
                    <FileText className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-xs font-bold text-slate-800">PYQs &amp; Lectures</p>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Past exam papers &amp; curated video playlists
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-100 bg-white p-3 shadow-[0_1px_4px_rgba(0,0,0,0.02)] space-y-1">
                  <div className="w-7 h-7 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                    <Sparkles className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-xs font-bold text-slate-800">Smart Reader</p>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Reading themes, study tools &amp; offline caching
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-100 bg-white p-3 shadow-[0_1px_4px_rgba(0,0,0,0.02)] space-y-1">
                  <div className="w-7 h-7 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                    <ShieldCheck className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-xs font-bold text-slate-800">Student-First</p>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Zero ads, direct access — Web, Windows &amp; Android
                  </p>
                </div>
              </div>

              {/* Creator Card */}
              <div className="p-4 rounded-2xl bg-gradient-to-br from-indigo-50/90 via-indigo-50/50 to-purple-50/80 border border-indigo-100/90 text-center space-y-1">
                <p className="text-[10px] uppercase tracking-widest font-bold text-indigo-500">
                  Designed &amp; Built With Care
                </p>
                <p className="text-sm sm:text-base font-extrabold text-indigo-950">
                  Pushpendra Gora
                </p>
                <p className="text-[11px] text-indigo-700/80 font-medium">
                  Crafted to make exam preparation simpler, faster, and stress-free.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setAboutOpen(false)}
                className="w-full py-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] text-white text-xs sm:text-sm font-bold transition-all cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
