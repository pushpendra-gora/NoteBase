'use client';

import { useEffect } from 'react';
import { initDesktopBridgeFromHashAsync } from '../lib/offlineCache';
import { flushPendingStudentAnalytics } from '../lib/analyticsClient';

/**
 * Registers the NoteBase Service Worker cleanly so pages and static JS chunks
 * remain available offline inside Android WebView, Desktop EXE apps, and browsers.
 */
export default function ServiceWorkerRegistrar() {
  useEffect(() => {
    void initDesktopBridgeFromHashAsync();
    void flushPendingStudentAnalytics();
    if (typeof window !== 'undefined') {
      const onOnline = () => {
        void flushPendingStudentAnalytics();
      };
      window.addEventListener('online', onOnline);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
      }
      return () => {
        window.removeEventListener('online', onOnline);
      };
    }
  }, []);

  return null;
}
