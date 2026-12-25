'use client';

import { useCallback, useState } from 'react';

/** localStorage key (a device preference, like the language). */
export const HIDE_UNCATEGORIZED_STORAGE_KEY = 'budgetTracker_dashboardHideUncategorized';

function readStored(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(HIDE_UNCATEGORIZED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Whether the Dashboard's category charts leave uncategorized spending out; remembered on this device. */
export function useHideUncategorized(): [boolean, (hide: boolean) => void] {
  const [hide, setHide] = useState(readStored);
  const update = useCallback((next: boolean) => {
    setHide(next);
    try {
      window.localStorage.setItem(HIDE_UNCATEGORIZED_STORAGE_KEY, String(next));
    } catch {
      // Storage is blocked: the choice lasts until the page is left.
    }
  }, []);
  return [hide, update];
}
