'use client';

import { useEffect } from 'react';
import { captureDesktopBridgeFromHash } from '../lib/offlineCache';

/**
 * Registers the NoteBase Service Worker cleanly so pages and static JS chunks
 * remain available offline inside Android WebView, Desktop EXE apps, and browsers.
 */
export default function ServiceWorkerRegistrar() {
  useEffect(() => {
    captureDesktopBridgeFromHash();
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  return null;
}
