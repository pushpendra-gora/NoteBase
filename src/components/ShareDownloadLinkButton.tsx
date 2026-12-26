'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, Share2 } from 'lucide-react';
import { copyToClipboard } from '../lib/clipboard';

export default function ShareDownloadLinkButton() {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const setTransientStatus = (nextStatus: 'copied' | 'failed') => {
    setStatus(nextStatus);
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = setTimeout(() => {
      setStatus('idle');
      resetTimerRef.current = null;
    }, 2200);
  };

  const handleShare = async () => {
    if (typeof window === 'undefined') return;
    const shareUrl = `${window.location.origin}/download`;

    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: 'Download NoteBase Android App',
          text: 'Download the latest verified NoteBase APK for Android.',
          url: shareUrl,
        });
        return;
      } catch (err: unknown) {
        // User explicitly dismissed native share sheet: do not overwrite their clipboard
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }

    const ok = await copyToClipboard(shareUrl);
    setTransientStatus(ok ? 'copied' : 'failed');
  };

  return (
    <button
      type="button"
      onClick={handleShare}
      className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100/80 hover:bg-slate-200/70 transition-colors cursor-pointer"
      aria-label="Share download page link"
    >
      {status === 'copied' ? (
        <>
          <Check className="w-3.5 h-3.5 text-emerald-600" />
          <span className="text-emerald-700">Link Copied</span>
        </>
      ) : status === 'failed' ? (
        <span className="text-amber-700">Copy Unsupported</span>
      ) : (
        <>
          <Share2 className="w-3.5 h-3.5" />
          <span>Share</span>
        </>
      )}
    </button>
  );
}
