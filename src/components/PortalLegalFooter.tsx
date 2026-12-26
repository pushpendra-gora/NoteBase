'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileCheck2, Lock, ShieldCheck, X } from 'lucide-react';
import { useModalBackHandler } from '../lib/modalBackStack';

type LegalDocTab = 'privacy' | 'terms';

interface LegalSection {
  title: string;
  body: string;
}

const PRIVACY_SECTIONS: readonly LegalSection[] = [
  {
    title: '1. Information We Collect & Process',
    body: 'Students may browse study notes, previous year question papers, lab manuals, and reference lectures without creating an account or signing in. Your selected study preferences (Year, Branch, Semester, and Material Type) and display theme settings are remembered only on your personal device for convenience. If you voluntarily submit an issue report, only the details you enter in the form are shared with the academic administrator for resolution.',
  },
  {
    title: '2. Authorized Staff Access',
    body: 'Access to the Coordinator and Administrator portals is restricted to authorized college faculty and staff. Essential session credentials are used strictly to verify identity, maintain active access, and automatically sign out inactive sessions on shared or public computers.',
  },
  {
    title: '3. Offline Reading & Personal Annotations',
    body: 'Study files saved for offline reading—along with any highlights, handwritten markings, or display adjustments created in the viewer—are stored privately on your own device. Your personal annotations stay strictly local to your device and are never shared with others or uploaded to NoteBase unless you choose to export and share a copy yourself.',
  },
  {
    title: '4. Platform Security & Safeguards',
    body: 'To protect portal reliability and guard authorized accounts against unauthorized access attempts or automated abuse, NoteBase applies standard access controls and sends security notifications to the administrator for review. Uploaded documents are also screened prior to publication so only safe educational files are shared.',
  },
  {
    title: '5. Educational Hosting & Study Tools',
    body: 'Course documents and reference video lectures are delivered through trusted cloud document and video platforms. When using the optional AI study assistant shortcut in the document viewer, only the document title and reference details are copied to your device clipboard so you can paste them yourself; NoteBase never accesses your personal accounts or private conversations.',
  },
  {
    title: '6. Data Retention & Your Control',
    body: 'Locally saved filters, offline reading files, and personal PDF annotations remain under your control and can be cleared at any time from your browser or device settings, or by uninstalling the application. Submitted issue reports are kept only until reviewed and closed by an administrator.',
  },
];

const TERMS_SECTIONS: readonly LegalSection[] = [
  {
    title: '1. Academic Purpose & Scope',
    body: 'NoteBase is an academic resource platform provided across web and official desktop and mobile applications strictly for college study, examination preparation, and organized distribution of study notes, previous year question papers, lab manuals, and reference lectures.',
  },
  {
    title: '2. Acceptable & Responsible Use',
    body: 'By accessing or using NoteBase, you agree to use the platform responsibly and lawfully. You agree not to attempt unauthorized access to Coordinator or Administrator areas, interfere with service availability, upload harmful or misleading files, impersonate faculty or staff, or misuse the issue-reporting system.',
  },
  {
    title: '3. Coordinator & Administrator Responsibilities',
    body: 'Authorized Coordinators and Administrators are responsible for safeguarding their sign-in credentials, signing out when using shared devices, and ensuring that all published materials are accurate, syllabus-relevant, and appropriate for academic use. Portal privileges may be updated or revoked by the Administrator at any time.',
  },
  {
    title: '4. Material Availability & Accuracy',
    body: 'Study materials are maintained by branch coordinators and administrators on an "as-is" and "as-available" basis. While every reasonable effort is made to keep notes, papers, and schedules accurate and up to date, NoteBase does not guarantee uninterrupted availability or complete coverage of every syllabus revision.',
  },
  {
    title: '5. Intellectual Property & External Resources',
    body: 'All reference textbooks, question papers, video lectures, and external tools linked or viewed through NoteBase remain the intellectual property of their respective authors, institutions, and service providers, and are governed by their own applicable terms.',
  },
  {
    title: '6. Updates to Policy & Terms',
    body: 'NoteBase may update this Privacy Policy and these Terms & Conditions from time to time to reflect improvements in academic workflows or security standards. Continued use of the Student, Coordinator, or Administrator portals signifies your agreement to the current Privacy Policy and Terms & Conditions.',
  },
];

/**
 * Compact Privacy Policy & Terms & Conditions footer shown directly below
 * the Student filter box, Coordinator login box, and Admin login box.
 */
export default function PortalLegalFooter() {
  const [activeTab, setActiveTab] = useState<LegalDocTab | null>(null);
  const [mounted, setMounted] = useState(false);

  const closeModal = useCallback(() => {
    setActiveTab(null);
  }, []);

  useEffect(() => {
    setMounted(true);
  }, []);

  useModalBackHandler(activeTab !== null, closeModal, {
    modalKey: 'portal-legal',
    pushHistory: true,
  });

  useEffect(() => {
    if (activeTab === null) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveTab(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeTab]);

  const sections = activeTab === 'privacy' ? PRIVACY_SECTIONS : TERMS_SECTIONS;

  return (
    <>
      <footer className="w-full mt-4 px-2 flex items-center justify-center select-none">
        <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-xs font-medium text-slate-500">
          <button
            type="button"
            onClick={() => setActiveTab('privacy')}
            className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-slate-500 hover:bg-white hover:text-slate-700 transition-colors cursor-pointer"
          >
            <Lock className="w-3 h-3 text-slate-400 shrink-0" />
            <span>Privacy Policy</span>
          </button>
          <span aria-hidden="true" className="text-slate-400">
            •
          </span>
          <button
            type="button"
            onClick={() => setActiveTab('terms')}
            className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-slate-500 hover:bg-white hover:text-slate-700 transition-colors cursor-pointer"
          >
            <FileCheck2 className="w-3 h-3 text-slate-400 shrink-0" />
            <span>Terms &amp; Conditions</span>
          </button>
        </div>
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
                  {activeTab === 'terms' ? 'I Agree & Close' : 'Close'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
