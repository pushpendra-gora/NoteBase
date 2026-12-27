'use client';

import { useEffect, useRef } from 'react';

interface ModalBackEntry {
  id: number;
  modalKey: string;
  pushHistory: boolean;
  hasHistoryEntry: boolean;
  canClose: () => boolean;
  close: () => void;
}

type ModalBackWindow = Window & {
  __closeNoteBaseModalIfOpen?: () => boolean;
};

let nextEntryId = 1;
const activeStack: ModalBackEntry[] = [];
let listenerAttached = false;
let pendingHistoryBackCount = 0;
let orphanedHistoryCount = 0;
let baseExternalHandler: (() => boolean) | undefined;
let hasCapturedBaseHandler = false;

function handleSharedPopState() {
  if (pendingHistoryBackCount > 0) {
    pendingHistoryBackCount -= 1;
    return;
  }
  const top = activeStack[activeStack.length - 1];
  if (!top) {
    orphanedHistoryCount = 0;
    return;
  }

  if (!top.canClose()) {
    if (top.pushHistory) {
      try {
        window.history.pushState({ nbModalId: top.id, modal: top.modalKey }, '');
        top.hasHistoryEntry = true;
      } catch {}
    }
    return;
  }

  top.hasHistoryEntry = false;
  if (orphanedHistoryCount > 0) {
    const extraSteps = orphanedHistoryCount;
    orphanedHistoryCount = 0;
    pendingHistoryBackCount += extraSteps;
    try {
      window.history.go(-extraSteps);
    } catch {}
  }
  top.close();
}

function syncGlobalBackHook() {
  if (typeof window === 'undefined') return;
  const win = window as ModalBackWindow;

  if (!listenerAttached) {
    window.addEventListener('popstate', handleSharedPopState);
    listenerAttached = true;
  }

  if (activeStack.length > 0) {
    if (!hasCapturedBaseHandler) {
      const existing = win.__closeNoteBaseModalIfOpen;
      baseExternalHandler =
        typeof existing === 'function' && !(existing as { __isNbStackHook?: boolean }).__isNbStackHook
          ? existing
          : undefined;
      hasCapturedBaseHandler = true;
    }

    const stackHook = () => {
      const top = activeStack[activeStack.length - 1];
      if (top) {
        if (top.canClose()) {
          top.close();
        }
        return true;
      }
      return typeof baseExternalHandler === 'function' ? baseExternalHandler() : false;
    };
    (stackHook as { __isNbStackHook?: boolean }).__isNbStackHook = true;
    win.__closeNoteBaseModalIfOpen = stackHook;
  } else if (hasCapturedBaseHandler) {
    if (baseExternalHandler) {
      win.__closeNoteBaseModalIfOpen = baseExternalHandler;
    } else {
      delete win.__closeNoteBaseModalIfOpen;
    }
    baseExternalHandler = undefined;
    hasCapturedBaseHandler = false;
  }
}

/**
 * Coordinates `window.__closeNoteBaseModalIfOpen` (Android native Back) and
 * `window.history` `popstate` across sibling modals on the same page in strict LIFO order.
 */
export function useModalBackHandler(
  isOpen: boolean,
  onClose: () => void,
  options?: {
    modalKey?: string;
    pushHistory?: boolean;
    canClose?: () => boolean;
  }
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const canCloseRef = useRef(options?.canClose);
  canCloseRef.current = options?.canClose;
  const pushHistory = options?.pushHistory !== false;
  const modalKey = options?.modalKey || 'modal';

  useEffect(() => {
    if (typeof window === 'undefined' || !isOpen) return;

    const id = nextEntryId++;
    const entry: ModalBackEntry = {
      id,
      modalKey,
      pushHistory,
      hasHistoryEntry: false,
      canClose: () => (canCloseRef.current ? canCloseRef.current() : true),
      close: () => onCloseRef.current(),
    };

    activeStack.push(entry);
    if (pushHistory) {
      try {
        window.history.pushState({ nbModalId: id, modal: modalKey }, '');
        entry.hasHistoryEntry = true;
      } catch {}
    }
    syncGlobalBackHook();

    return () => {
      const idx = activeStack.findIndex((item) => item.id === id);
      if (idx !== -1) {
        activeStack.splice(idx, 1);
      }
      if (entry.hasHistoryEntry) {
        entry.hasHistoryEntry = false;
        if (window.history.state?.nbModalId === id) {
          const stepsBack = 1 + (activeStack.length === 0 ? orphanedHistoryCount : 0);
          if (activeStack.length === 0) orphanedHistoryCount = 0;
          pendingHistoryBackCount += stepsBack;
          try {
            window.history.go(-stepsBack);
          } catch {}
        } else {
          orphanedHistoryCount += 1;
        }
      }
      syncGlobalBackHook();
    };
  }, [isOpen, modalKey, pushHistory]);
}
