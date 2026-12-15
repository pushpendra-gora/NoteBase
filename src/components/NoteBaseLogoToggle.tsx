'use client';

import React from 'react';
import { useNoteBaseTheme } from '../lib/theme';

interface NoteBaseLogoToggleProps {
  children: React.ReactNode;
  className?: string;
  onAfterToggle?: () => void;
}

export default function NoteBaseLogoToggle({
  children,
  className = '',
  onAfterToggle,
}: NoteBaseLogoToggleProps) {
  const { isDark, toggleTheme } = useNoteBaseTheme();

  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleTheme();
        onAfterToggle?.();
      }}
      aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
      title={isDark ? 'Click NoteBase logo for Light Mode' : 'Click NoteBase logo for Dark Mode'}
      className={`cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-2xl transition-transform active:scale-95 ${className}`}
    >
      {children}
    </button>
  );
}
