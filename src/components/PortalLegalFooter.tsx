'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileCheck2, Lock, ShieldCheck, X } from 'lucide-react';

type LegalDocTab = 'privacy' | 'terms';
type PortalRole = 'student' | 'coordinator' | 'admin';

interface PortalLegalFooterProps {
  portal: PortalRole;
}

interface LegalSection {
  title: string;
  body: string;
}

const PRIVACY_SECTIONS: readonly LegalSection[] = [
  {
    title: '1. Information Processed by Portal',
    body: 'Student Portal: No account or login is required to browse notes, PYQs, lab manuals, or video lectures. Your selected Year, Branch, Semester, Material Type, and Light/Dark theme preference are saved only locally on your device. If you voluntarily submit an issue via "Report an Issue", only your entered name, year, branch, title, and issue details are sent to the Admin review queue.',
  },
  {
    title: '2. Coordinator & Admin Authentication',
    body: 'Coordinator and Admin login credentials (Year/Branch or Admin ID and hashed password) are verified server-side. Strictly necessary HttpOnly, SameSite=Lax session cookies are used only to keep authorized sessions active and enforce automatic idle/session expiry.',
  },
  {
    title: '3. Offline File Cache & Local PDF Annotations',
    body: 'Files opened for offline viewing (PDF, DOCX, PPTX, XLSX, TXT, HTML, and images) along with any PDF highlights, brush drawings, or eraser edits are stored locally on your device (browser Cache/IndexedDB, Android app storage, or Windows desktop app profile). Local annotations stay private on your device and are never uploaded to NoteBase servers unless you manually export and share the file.',
  },
  {
    title: '4. Security Logs & Real-Time Alerts',
    body: 'To prevent brute-force login attempts and abuse, authentication and issue-submission endpoints enforce rate limiting using request IP metadata. Admin login attempts (success, failure, or lockout) and submitted issues may send real-time security notifications to the authorized Administrator via Telegram Bot alerts.',
  },
  {
    title: '5. Storage & Third-Party Tools',
    body: 'Academic documents and metadata are served through Supabase and Google Drive, and lecture playlists load through YouTube. Using the optional "Copy & Open Gemini" helper in the document viewer copies document details strictly to your local clipboard and opens Gemini on your device—NoteBase never accesses your Google account or routes your Gemini prompts through NoteBase servers.',
  },
  {
    title: '6. Retention & Control',
    body: 'Locally cached files, filters, and PDF annotations remain on your device until you clear cache/site storage or uninstall the app. Submitted issues remain in the Admin dashboard until resolved or deleted by an administrator.',
  },
];

const TERMS_SECTIONS: readonly LegalSection[] = [
  {
    title: '1. Educational & Academic Purpose',
    body: 'NoteBase (Web, Android APK, and Windows Desktop App) is provided strictly for college academic study and resource sharing, including Notes, Previous Year Question Papers (PYQs), Lab Manuals, and Reference Video Lectures.',
  },
  {
    title: '2. Acceptable Use',
    body: 'You agree not to attempt unauthorized access to Coordinator or Admin portals, bypass rate limits, upload harmful/malicious files or scripts, impersonate staff, or misuse the Issue Reporting feature for spam or inappropriate messages.',
  },
  {
    title: '3. Coordinator & Administrator Duties',
    body: 'Authorized Coordinators and Administrators are responsible for safeguarding their passwords, signing out on shared devices, and uploading only accurate, syllabus-relevant, and lawful study materials or links. Access credentials may be updated or revoked by the Admin at any time.',
  },
  {
    title: '4. Content Availability & Accuracy',
    body: 'Study materials are maintained by branch coordinators and administrators on an "as-is" and "as-available" basis. While care is taken to keep notes and PYQs accurate and organized, NoteBase does not guarantee uninterrupted uptime or error-free completeness of uploaded content or offline exports.',
  },
  {
    title: '5. Intellectual Property & External Platforms',
    body: 'All external textbooks, question papers, YouTube video lectures, Google Drive files, and third-party services (such as Gemini) remain the property of their respective owners and are governed by their own terms of service.',
  },
  {
    title: '6. Updates to Policy & Terms',
    body: 'NoteBase may update these policies and terms as app features or security controls evolve. Continued use of the Student, Coordinator, or Admin portals constitutes acceptance of the current Privacy Policy and Terms & Conditions.',
  },
];

const PORTAL_HIGHLIGHT: Record<PortalRole, string> = {
  student: 'No login required for students • Local offline cache & annotations stay on your device.',
  coordinator: 'Protected portal • Activity & uploads apply strictly to your assigned Year & Branch.',
  admin: 'Protected portal • Login attempts & system alerts are monitored for security.',
};

/**
 * Compact Privacy Policy & Terms & Conditions footer shown directly below
 * the Student filter box, Coordinator login box, and Admin login box.
 */
export default function PortalLegalFooter({ portal }: PortalLegalFooterProps) {
  const [activeTab, setActiveTab] = useState<LegalDocTab | null>(null);
  const [mounted, setMounted] = useState(false);

  const hasPushedHistoryRef = useRef(false);
  const ignoreNextPopCountRef = useRef(0);

  const closeModal = useCallback(() => {
    setActiveTab(null);
  }, []);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (activeTab !== null && !hasPushedHistoryRef.current) {
      window.history.pushState({ modal: 'portal-legal' }, '');
      hasPushedHistoryRef.current = true;
    } else if (activeTab === null && hasPushedHistoryRef.current) {
      hasPushedHistoryRef.current = false;
      if (window.history.state?.modal === 'portal-legal') {
        ignoreNextPopCountRef.current += 1;
        window.history.back();
      }
    }
  }, [activeTab]);

  useEffect(() => {
    const handlePopState = () => {
      if (ignoreNextPopCountRef.current > 0) {
        ignoreNextPopCountRef.current -= 1;
        return;
      }
      hasPushedHistoryRef.current = false;
      setActiveTab(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveTab(null);
      }
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || activeTab === null) return;
    const win = window as Window & { __closeNoteBaseModalIfOpen?: () => boolean };
    const prevHandler = win.__closeNoteBaseModalIfOpen;
    win.__closeNoteBaseModalIfOpen = () => {
      setActiveTab(null);
      return true;
    };
    return () => {
      if (prevHandler) {
        win.__closeNoteBaseModalIfOpen = prevHandler;
      } else {
        delete win.__closeNoteBaseModalIfOpen;
      }
    };
  }, [activeTab]);

  const sections = activeTab === 'privacy' ? PRIVACY_SECTIONS : TERMS_SECTIONS;

  return (
    <>
      <footer className="w-full mt-4 px-2 flex flex-col items-center text-center gap-1.5 select-none">
        <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs font-semibold text-slate-500">
          <button
            type="button"
            onClick={() => setActiveTab('privacy')}
            className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg hover:bg-white hover:text-slate-900 transition-colors cursor-pointer"
          >
            <Lock className="w-3 h-3 text-indigo-600 shrink-0" />
            <span>Privacy Policy</span>
          </button>
          <span aria-hidden="true" className="text-slate-400">
            •
          </span>
          <button
            type="button"
            onClick={() => setActiveTab('terms')}
            className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg hover:bg-white hover:text-slate-900 transition-colors cursor-pointer"
          >
            <FileCheck2 className="w-3 h-3 text-indigo-600 shrink-0" />
            <span>Terms &amp; Conditions</span>
          </button>
        </div>
        <p className="text-[11px] text-slate-400 font-medium max-w-md leading-snug">
          {PORTAL_HIGHLIGHT[portal]}
        </p>
      </footer>

      {mounted &&
        activeTab !== null &&
        createPortal(
          <div
            onClick={closeModal}
            className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)] px-3.5 sm:px-4 overflow-y-auto animate-in fade-in duration-150"
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={activeTab === 'privacy' ? 'Privacy Policy' : 'Terms and Conditions'}
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-3xl max-w-lg w-full my-auto p-5 sm:p-6 shadow-2xl border border-slate-100 flex flex-col max-h-[85dvh] animate-in zoom-in-95 duration-150"
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b border-slate-100 pb-3.5 shrink-0">
                <div className="flex items-center space-x-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-2xl bg-indigo-50 text-indigo-600 border border-indigo-100 flex items-center justify-center shrink-0">
                    {activeTab === 'privacy' ? (
                      <ShieldCheck className="w-4 h-4" />
                    ) : (
                      <FileCheck2 className="w-4 h-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-extrabold text-slate-900 truncate">
                      {activeTab === 'privacy' ? 'Privacy Policy' : 'Terms & Conditions'}
                    </h2>
                    <p className="text-[11px] text-slate-400 font-medium truncate">
                      NoteBase Academic Portal (Web, Android &amp; Windows)
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeModal}
                  aria-label="Close legal dialog"
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Switcher Tabs */}
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-2xl mt-3.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('privacy')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    activeTab === 'privacy'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Privacy Policy
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('terms')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    activeTab === 'terms'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Terms &amp; Conditions
                </button>
              </div>

              {/* Scrollable Policy Body */}
              <div className="mt-4 space-y-3 overflow-y-auto pr-1 text-left">
                {sections.map((section) => (
                  <div
                    key={section.title}
                    className="p-3.5 rounded-2xl bg-slate-50 border border-slate-100 space-y-1"
                  >
                    <h3 className="text-xs sm:text-sm font-bold text-slate-900">
                      {section.title}
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {section.body}
                    </p>
                  </div>
                ))}
              </div>

              {/* Footer Button */}
              <div className="pt-4 mt-2 border-t border-slate-100 shrink-0">
                <button
                  type="button"
                  onClick={closeModal}
                  className="w-full py-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold transition-colors cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
