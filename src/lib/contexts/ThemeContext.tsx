"use client";
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

export type Theme = "light" | "dark";
export const THEME_STORAGE_KEY = "gangaram-theme";

interface ThemeContextType {
  theme: Theme;
  toggleTheme: () => void;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface DocumentRootLike {
  classList: {
    add(token: string): void;
    remove(token: string): void;
  };
}

/**
 * Strictly parses a stored theme string.
 * Only exact "light" or "dark" is accepted; anything else defaults safely to "light".
 */
export function parseStoredTheme(raw: unknown): Theme {
  return raw === "dark" ? "dark" : "light";
}

/**
 * Safely reads the saved theme from storage, degrading to "light" if storage
 * is unavailable, throws, is empty, or holds an invalid value.
 */
export function readStoredTheme(storage?: Pick<StorageLike, "getItem"> | null): Theme {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target || typeof target.getItem !== "function") {
      return "light";
    }
    return parseStoredTheme(target.getItem(THEME_STORAGE_KEY));
  } catch {
    return "light";
  }
}

/**
 * Safely persists the theme to storage. Never throws if storage is unavailable
 * or rejects writes (e.g., private browsing, SecurityError, QuotaExceededError).
 */
export function writeStoredTheme(
  theme: Theme,
  storage?: Pick<StorageLike, "setItem"> | null
): boolean {
  const normalized = parseStoredTheme(theme);
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target || typeof target.setItem !== "function") {
      return false;
    }
    target.setItem(THEME_STORAGE_KEY, normalized);
    return true;
  } catch {
    return false;
  }
}

/**
 * Applies strictly the `.dark` class (or removes it) on the document root (`<html>`).
 * Invalid values can never be injected as CSS class names.
 */
export function applyThemeToDocument(
  theme: Theme,
  docRoot?: DocumentRootLike | null
): void {
  const normalized = parseStoredTheme(theme);
  const root =
    docRoot !== undefined
      ? docRoot
      : typeof document !== "undefined"
        ? document.documentElement
        : null;
  if (!root?.classList) return;

  if (normalized === "dark") {
    root.classList.add("dark");
  } else {
    root.classList.remove("dark");
  }
}

/**
 * Synchronizes the document root class from storage and returns the resolved theme.
 */
export function initThemeFromStorage(
  storage?: Pick<StorageLike, "getItem"> | null,
  docRoot?: DocumentRootLike | null
): Theme {
  const resolved = readStoredTheme(storage);
  applyThemeToDocument(resolved, docRoot);
  return resolved;
}

let themeSwitchSeq = 0;

/**
 * Applies a theme switch synchronously while temporarily suppressing CSS transitions
 * via `.theme-switching` for two animation frames (TWP-016) to eliminate dark-mode
 * flicker when running in a browser with requestAnimationFrame.
 * A monotonic sequence guard ensures rapid double-toggles never let an older rAF
 * prematurely clear `.theme-switching` before the latest toggle settles.
 */
export function toggleThemeOnDocument(
  theme: Theme,
  docRoot?: DocumentRootLike | null,
  raf?: ((cb: FrameRequestCallback) => number) | null
): void {
  const root =
    docRoot !== undefined
      ? docRoot
      : typeof document !== "undefined"
        ? document.documentElement
        : null;
  const scheduleFrame =
    raf !== undefined
      ? raf
      : typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame.bind(window)
        : null;

  const seq = ++themeSwitchSeq;

  if (root?.classList && scheduleFrame) {
    root.classList.add("theme-switching");
    applyThemeToDocument(theme, root);
    scheduleFrame(() => {
      scheduleFrame(() => {
        if (seq === themeSwitchSeq) {
          root.classList.remove("theme-switching");
        }
      });
    });
    return;
  }

  applyThemeToDocument(theme, root);
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>("light");
  const themeRef = useRef<Theme>("light");

  useEffect(() => {
    const resolved = initThemeFromStorage();
    themeRef.current = resolved;
    // Sync React context state with the pre-paint document theme on mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setThemeState(resolved);
  }, []);

  const toggleTheme = useCallback(() => {
    const next: Theme = themeRef.current === "light" ? "dark" : "light";
    themeRef.current = next;
    setThemeState(next);
    toggleThemeOnDocument(next);
    writeStoredTheme(next);
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  // Fail-safe protection for static building and prerendering contexts
  if (!context) {
    return { theme: "light" as Theme, toggleTheme: () => {} };
  }
  return context;
}
