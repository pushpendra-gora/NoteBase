'use client';

import React, { useEffect, useState } from 'react';
import { Info } from 'lucide-react';

export default function DownloadPlatformHint() {
  const [hint, setHint] = useState<'ios' | 'inapp' | null>(null);

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const ua = navigator.userAgent || '';
    const isIos =
      /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIos) {
      setHint('ios');
      return;
    }
    const isSocialInApp = /FBAN|FBAV|Instagram|WhatsApp|Snapchat|Line|MicroMessenger/i.test(ua);
    if (isSocialInApp) {
      setHint('inapp');
    }
  }, []);

  if (!hint) return null;

  return (
    <div className="mt-4 rounded-xl bg-amber-50/90 dark:bg-amber-950/50 border border-amber-200/80 dark:border-amber-800/60 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200 flex items-start space-x-2 text-left leading-relaxed">
      <Info className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
      <span>
        {hint === 'ios'
          ? 'APK files require an Android device. On iPhone/iPad, tap Web Portal above to access NoteBase directly.'
          : 'Inside an in-app browser? If the download pauses, tap the top-right menu and choose "Open in Chrome / Browser".'}
      </span>
    </div>
  );
}
