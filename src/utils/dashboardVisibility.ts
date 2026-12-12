import { useCallback, useEffect, useState } from 'react';

const HIDE_DASHBOARD_STORAGE_KEY = 'omnibiz_browser_hide_dashboard_v1';
const HIDE_DASHBOARD_EVENT = 'omnibiz:dashboard-visibility-change';

export function getBrowserHideDashboard(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(HIDE_DASHBOARD_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setBrowserHideDashboard(hidden: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (hidden) {
        window.localStorage.setItem(HIDE_DASHBOARD_STORAGE_KEY, 'true');
      } else {
        window.localStorage.removeItem(HIDE_DASHBOARD_STORAGE_KEY);
      }
      window.dispatchEvent(
        new CustomEvent<boolean>(HIDE_DASHBOARD_EVENT, { detail: Boolean(hidden) })
      );
    }
  } catch {
    // ignore storage errors
  }
}

export function useBrowserHideDashboard(): [boolean, (hidden: boolean) => void] {
  const [isHidden, setIsHidden] = useState<boolean>(() => getBrowserHideDashboard());

  useEffect(() => {
    const handleCustom = (event: Event) => {
      const custom = event as CustomEvent<boolean>;
      if (typeof custom.detail === 'boolean') {
        setIsHidden(custom.detail);
      } else {
        setIsHidden(getBrowserHideDashboard());
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === HIDE_DASHBOARD_STORAGE_KEY || event.key === null) {
        setIsHidden(getBrowserHideDashboard());
      }
    };

    window.addEventListener(HIDE_DASHBOARD_EVENT, handleCustom);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(HIDE_DASHBOARD_EVENT, handleCustom);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const updateHidden = useCallback((nextHidden: boolean) => {
    setIsHidden(Boolean(nextHidden));
    setBrowserHideDashboard(Boolean(nextHidden));
  }, []);

  return [isHidden, updateHidden];
}
