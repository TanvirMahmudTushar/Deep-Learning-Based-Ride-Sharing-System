"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";

export type RiderTheme = "dark" | "daylight";

const STORAGE_KEY = "cholo:rider-theme";
const CHANGE_EVENT = "cholo:rider-theme-change";

function readStoredTheme(): RiderTheme {
  if (typeof window === "undefined") return "dark";
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "daylight" ? "daylight" : "dark";
  } catch {
    return "dark";
  }
}

function subscribe(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) cb();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, cb);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, cb);
  };
}

function getServerSnapshot(): RiderTheme {
  return "dark";
}

export function setRiderTheme(theme: RiderTheme) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota errors in constrained browsers
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: theme }));
}

export function useRiderTheme() {
  const theme = useSyncExternalStore(subscribe, readStoredTheme, getServerSnapshot);
  const setTheme = useCallback((next: RiderTheme) => setRiderTheme(next), []);
  const toggleTheme = useCallback(() => setRiderTheme(theme === "daylight" ? "dark" : "daylight"), [theme]);
  return { theme, isDaylight: theme === "daylight", setTheme, toggleTheme };
}

/**
 * Apply or clear `body.rider-daylight` strictly inside the Rider portal so
 * Admin / Support / Passenger pages remain unaffected dark-first themes.
 */
export function useRiderThemeScope(active: boolean) {
  const { isDaylight } = useRiderTheme();
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (active && isDaylight) {
      document.body.classList.add("rider-daylight");
    } else {
      document.body.classList.remove("rider-daylight");
    }
    return () => {
      document.body.classList.remove("rider-daylight");
    };
  }, [active, isDaylight]);
}
