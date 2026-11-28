"use client";

import { useEffect, useState } from "react";

export type Theme = "dark" | "light";
const KEY = "mx-theme";

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>("dark");
  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
    const h = (e: Event) => setTheme((e as CustomEvent<Theme>).detail);
    window.addEventListener("mx-theme", h);
    return () => window.removeEventListener("mx-theme", h);
  }, []);
  const toggle = () => {
    const next: Theme = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(KEY, next); } catch { /* storage unavailable */ }
    setTheme(next);
    window.dispatchEvent(new CustomEvent("mx-theme", { detail: next }));
  };
  return [theme, toggle];
}

/** Re-render charts that read CSS variables when the theme changes. */
export function useThemeVersion(): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    const h = () => setV((x) => x + 1);
    window.addEventListener("mx-theme", h);
    return () => window.removeEventListener("mx-theme", h);
  }, []);
  return v;
}
