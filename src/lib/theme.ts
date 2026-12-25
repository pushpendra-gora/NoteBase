'use client';

import { useEffect, useState } from 'react';
import { isAndroidBridgeReady } from './offlineCache';

export type NoteBaseTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'notebase_theme';
const THEME_EVENT_NAME = 'notebase-theme-changed';

export function getStoredTheme(): NoteBaseTheme {
  if (typeof window === 'undefined') return 'light';
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyNoteBaseTheme(theme: NoteBaseTheme): NoteBaseTheme {
  if (typeof document === 'undefined') return theme;
  const isDark = theme === 'dark';
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;

  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', isDark ? '#000000' : '#ffffff');
  }

  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {}

  try {
    if (isAndroidBridgeReady()) {
      const bridge = (window as unknown as { NoteBaseAndroid?: { setAppDarkMode?: (d: boolean) => void } }).NoteBaseAndroid;
      bridge?.setAppDarkMode?.(isDark);
    }
  } catch {}

  try {
    window.dispatchEvent(new CustomEvent<NoteBaseTheme>(THEME_EVENT_NAME, { detail: theme }));
  } catch {}

  return theme;
}

export function toggleNoteBaseTheme(): NoteBaseTheme {
  const next: NoteBaseTheme =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
      ? 'light'
      : 'dark';
  return applyNoteBaseTheme(next);
}

export function useNoteBaseTheme(): {
  theme: NoteBaseTheme;
  isDark: boolean;
  toggleTheme: () => NoteBaseTheme;
} {
  const [theme, setTheme] = useState<NoteBaseTheme>('light');

  useEffect(() => {
    const initial = getStoredTheme();
    const domDark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
    if ((initial === 'dark') !== domDark) {
      applyNoteBaseTheme(initial);
    } else if (isAndroidBridgeReady()) {
      try {
        const bridge = (window as unknown as { NoteBaseAndroid?: { setAppDarkMode?: (d: boolean) => void } }).NoteBaseAndroid;
        bridge?.setAppDarkMode?.(initial === 'dark');
      } catch {}
    }
    setTheme(initial);

    const onThemeChange = (e: Event) => {
      const detail = (e as CustomEvent<NoteBaseTheme>).detail;
      setTheme(detail === 'dark' ? 'dark' : 'light');
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY) {
        const synced = e.newValue === 'dark' ? 'dark' : 'light';
        applyNoteBaseTheme(synced);
        setTheme(synced);
      }
    };

    const onBridgeReady = () => {
      const currentTheme = getStoredTheme();
      try {
        if (isAndroidBridgeReady()) {
          const bridge = (window as unknown as { NoteBaseAndroid?: { setAppDarkMode?: (d: boolean) => void } }).NoteBaseAndroid;
          bridge?.setAppDarkMode?.(currentTheme === 'dark');
        }
      } catch {}
    };

    window.addEventListener(THEME_EVENT_NAME, onThemeChange);
    window.addEventListener('storage', onStorage);
    window.addEventListener('notebase-bridge-ready', onBridgeReady);
    return () => {
      window.removeEventListener(THEME_EVENT_NAME, onThemeChange);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('notebase-bridge-ready', onBridgeReady);
    };
  }, []);

  return {
    theme,
    isDark: theme === 'dark',
    toggleTheme: toggleNoteBaseTheme,
  };
}
