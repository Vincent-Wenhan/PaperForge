"use client";

import { useEffect, useSyncExternalStore } from "react";

type Theme = "light" | "dark";

const THEME_KEY = "paperforge-theme";
const mediaQuery = "(prefers-color-scheme: dark)";

function readTheme(): Theme {
  const stored = localStorage.getItem(THEME_KEY);
  if (stored === "dark" || stored === "light") return stored;
  return window.matchMedia?.(mediaQuery).matches ? "dark" : "light";
}

function subscribe(notify: () => void) {
  const media = window.matchMedia?.(mediaQuery);
  window.addEventListener(THEME_KEY, notify);
  window.addEventListener("storage", notify);
  media?.addEventListener?.("change", notify);
  return () => {
    window.removeEventListener(THEME_KEY, notify);
    window.removeEventListener("storage", notify);
    media?.removeEventListener?.("change", notify);
  };
}

function setTheme(next: Theme) {
  localStorage.setItem(THEME_KEY, next);
  window.dispatchEvent(new Event(THEME_KEY));
}

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, readTheme, () => "light" as Theme);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);
  return { theme, setTheme, toggleTheme: () => setTheme(theme === "dark" ? "light" : "dark") };
}
