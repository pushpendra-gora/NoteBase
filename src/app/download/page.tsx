import type { Metadata } from 'next';
import Link from 'next/link';
import Image from 'next/image';
import { ArrowLeft, Calendar, Download, FileArchive, ShieldCheck, Tag } from 'lucide-react';
import { getLatestApkRelease } from '../../lib/githubRelease';
import ShareDownloadLinkButton from '../../components/ShareDownloadLinkButton';
import DownloadPlatformHint from '../../components/DownloadPlatformHint';
import NoteBaseLogoToggle from '../../components/NoteBaseLogoToggle';

export const revalidate = 120;

export const metadata: Metadata = {
  title: 'Download NoteBase APK | Latest Android Release',
  description:
    'Download the latest official NoteBase Android APK for instant offline notes, PYQs, and lectures.',
  openGraph: {
    title: 'Download NoteBase for Android',
    description: 'Get the latest verified NoteBase APK release for Android.',
    images: [{ url: '/icon.png?v=4', width: 512, height: 512, alt: 'NoteBase App Icon' }],
  },
};

export default async function DownloadApkPage() {
  const release = await getLatestApkRelease();

  return (
    <main className="h-[100dvh] max-h-[100dvh] w-full bg-[#f3effb] relative flex flex-col items-center overflow-x-hidden overflow-y-auto pt-[max(env(safe-area-inset-top),1.25rem)] pb-[max(env(safe-area-inset-bottom),1.5rem)] px-4 sm:px-6 selection:bg-indigo-100">
      {/* Subtle Ambient Background */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-24 -left-24 w-80 h-80 bg-[#e8dcfa]/70 rounded-full blur-3xl" />
        <div className="absolute -bottom-24 -right-24 w-96 h-96 bg-[#dcd0f7]/60 rounded-full blur-3xl" />
      </div>

      <div className="w-full max-w-md mx-auto my-auto flex flex-col items-center relative z-10 py-3 sm:py-6">
        {/* Clean Minimal Card */}
        <section className="w-full bg-white rounded-[28px] sm:rounded-[32px] shadow-[0_20px_55px_rgba(79,70,229,0.08),0_4px_18px_rgba(15,23,42,0.04)] border border-slate-100 p-6 sm:p-8">
          {/* Top Utility Bar */}
          <div className="flex items-center justify-between gap-2 mb-6">
            <Link
              href="/"
              className="inline-flex items-center space-x-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Web Portal</span>
            </Link>
            <ShareDownloadLinkButton />
          </div>

          {/* App Icon + Name */}
          <div className="flex flex-col items-center text-center">
            <NoteBaseLogoToggle className="w-20 h-20 sm:w-24 sm:h-24 rounded-[22px] bg-slate-50 border border-slate-100 shadow-[0_8px_24px_rgba(15,23,42,0.06)] p-2.5 flex items-center justify-center mb-4 hover:scale-105">
              <Image
                src="/logo.png?v=4"
                alt={`${release.appName} App Icon`}
                width={96}
                height={96}
                className="w-full h-full object-contain"
              />
            </NoteBaseLogoToggle>

            <div className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200/70 text-emerald-700 text-[11px] font-semibold mb-2.5">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>{release.sourceLabel}</span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
              {release.appName}
            </h1>
            <p className="mt-1.5 text-xs sm:text-sm text-slate-500 max-w-xs leading-relaxed">
              {release.tagline}
            </p>
          </div>

          {/* Release Metadata Grid: Version / Date / Size */}
          <div className="grid grid-cols-3 gap-2.5 mt-6">
            <div className="rounded-2xl bg-slate-50/90 border border-slate-100 px-3 py-3 text-center">
              <div className="flex items-center justify-center text-indigo-600 mb-1">
                <Tag className="w-3.5 h-3.5" />
              </div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Version
              </div>
              <div className="mt-0.5 text-xs sm:text-sm font-bold text-slate-900 truncate">
                {release.version}
              </div>
            </div>

            <div className="rounded-2xl bg-slate-50/90 border border-slate-100 px-3 py-3 text-center">
              <div className="flex items-center justify-center text-indigo-600 mb-1">
                <Calendar className="w-3.5 h-3.5" />
              </div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Released
              </div>
              <div className="mt-0.5 text-xs sm:text-sm font-bold text-slate-900 truncate">
                {release.releaseDate}
              </div>
            </div>

            <div className="rounded-2xl bg-slate-50/90 border border-slate-100 px-3 py-3 text-center">
              <div className="flex items-center justify-center text-indigo-600 mb-1">
                <FileArchive className="w-3.5 h-3.5" />
              </div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Size
              </div>
              <div className="mt-0.5 text-xs sm:text-sm font-bold text-slate-900 truncate">
                {release.fileSize}
              </div>
            </div>
          </div>

          {/* Primary Prominent Download CTA */}
          <div className="mt-6">
            <a
              href={release.downloadUrl}
              download={release.assetName}
              rel="noopener noreferrer"
              className="w-full h-14 px-6 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] text-white font-bold text-sm sm:text-base shadow-[0_12px_28px_rgba(15,23,42,0.18)] hover:shadow-[0_14px_32px_rgba(15,23,42,0.24)] transition-all flex items-center justify-center space-x-2.5"
            >
              <Download className="w-5 h-5 text-indigo-300 shrink-0" />
              <span>Download APK</span>
            </a>

            <p className="mt-3 text-center text-[11px] font-medium text-slate-400">
              Android 7.0+ • {release.assetName}
            </p>
            <DownloadPlatformHint />
          </div>
        </section>

        {/* Subtle Secondary Coordinator APK Link */}
        {release.coordinatorDownloadUrl && (
          <div className="mt-4 text-center">
            <a
              href={release.coordinatorDownloadUrl}
              download="NoteBase-Coordinator.apk"
              rel="noopener noreferrer"
              className="inline-flex items-center space-x-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900 transition-colors px-3 py-1.5 rounded-xl hover:bg-white/60"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                Coordinator App ({release.coordinatorVersion} • {release.coordinatorFileSize})
              </span>
            </a>
          </div>
        )}
      </div>
    </main>
  );
}
