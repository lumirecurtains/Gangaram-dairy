import { describe, it, expect, vi, afterEach } from "vitest";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  toggleThemeOnDocument,
  initThemeFromStorage,
  parseStoredTheme,
  readStoredTheme,
  writeStoredTheme,
  ThemeProvider,
  useTheme,
} from "../ThemeContext";

vi.mock("next/font/google", () => ({
  Inter: () => ({ variable: "--font-inter" }),
}));

vi.mock("@/app/globals.css", () => ({}));

vi.mock("@/app/providers", () => ({
  Providers: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
}));

vi.mock("@/lib/components/payment/RazorpayScript", () => ({
  RazorpayScript: () => null,
}));

function createMockClassList(initial: string[] = []) {
  const classes = new Set<string>(initial);
  return {
    classes,
    add(token: string) {
      classes.add(token);
    },
    remove(token: string) {
      classes.delete(token);
    },
    contains(token: string) {
      return classes.has(token);
    },
  };
}

function createMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getItem: vi.fn((key: string) => (store.has(key) ? store.get(key)! : null)),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value);
    }),
  };
}

describe("ThemeContext — failure safety, storage contract & head init script", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("preserves the exact gangaram-theme storage key", () => {
    expect(THEME_STORAGE_KEY).toBe("gangaram-theme");
  });

  it("strictly accepts only 'light' and 'dark' and defaults invalid values to 'light'", () => {
    expect(parseStoredTheme("dark")).toBe("dark");
    expect(parseStoredTheme("light")).toBe("light");
    expect(parseStoredTheme(null)).toBe("light");
    expect(parseStoredTheme(undefined)).toBe("light");
    expect(parseStoredTheme("")).toBe("light");
    expect(parseStoredTheme("auto")).toBe("light");
    expect(parseStoredTheme("dark extra")).toBe("light");
    expect(parseStoredTheme("evil-class")).toBe("light");
  });

  it("handles unavailable localStorage, throwing getItem, and throwing setItem without crashing", () => {
    expect(readStoredTheme(null)).toBe("light");

    const throwingGet = {
      getItem: () => {
        throw new Error("SecurityError: localStorage disabled");
      },
    };
    expect(readStoredTheme(throwingGet)).toBe("light");

    const throwingSet = {
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(writeStoredTheme("dark", throwingSet)).toBe(false);
    expect(writeStoredTheme("dark", null)).toBe(false);
  });

  it("initializes dark/light themes cleanly and never injects invalid class names", () => {
    const darkRoot = { classList: createMockClassList() };
    const darkStorage = createMemoryStorage({ "gangaram-theme": "dark" });
    expect(initThemeFromStorage(darkStorage, darkRoot)).toBe("dark");
    expect(darkStorage.getItem).toHaveBeenCalledWith("gangaram-theme");
    expect(Array.from(darkRoot.classList.classes)).toEqual(["dark"]);

    const lightRoot = { classList: createMockClassList(["dark"]) };
    const lightStorage = createMemoryStorage({ "gangaram-theme": "light" });
    expect(initThemeFromStorage(lightStorage, lightRoot)).toBe("light");
    expect(Array.from(lightRoot.classList.classes)).toEqual([]);

    const invalidRoot = { classList: createMockClassList(["dark"]) };
    const invalidStorage = createMemoryStorage({ "gangaram-theme": "dark extra" });
    expect(initThemeFromStorage(invalidStorage, invalidRoot)).toBe("light");
    expect(Array.from(invalidRoot.classList.classes)).toEqual([]);

    // applyThemeToDocument rejects coerced invalid strings
    applyThemeToDocument("arbitrary-class" as "light", invalidRoot);
    expect(Array.from(invalidRoot.classList.classes)).toEqual([]);
  });

  it("updates document class even when storage write fails during manual toggle", () => {
    const root = { classList: createMockClassList() };
    const throwingStorage = {
      setItem: vi.fn(() => {
        throw new Error("Storage blocked");
      }),
    };

    applyThemeToDocument("dark", root);
    const persisted = writeStoredTheme("dark", throwingStorage);

    expect(persisted).toBe(false);
    expect(root.classList.contains("dark")).toBe(true);

    applyThemeToDocument("light", root);
    expect(root.classList.contains("dark")).toBe(false);
  });

  it("TWP-016: toggleThemeOnDocument adds .theme-switching synchronously and removes it after 2 rAF frames (safe fallback without rAF)", () => {
    const root = { classList: createMockClassList() };
    const queuedFrames: FrameRequestCallback[] = [];
    const mockRaf = vi.fn((cb: FrameRequestCallback) => {
      queuedFrames.push(cb);
      return queuedFrames.length;
    });

    toggleThemeOnDocument("dark", root, mockRaf);
    expect(root.classList.contains("theme-switching")).toBe(true);
    expect(root.classList.contains("dark")).toBe(true);
    expect(mockRaf).toHaveBeenCalledTimes(1);

    // First frame schedules second frame; .theme-switching still present
    queuedFrames[0](16);
    expect(root.classList.contains("theme-switching")).toBe(true);
    expect(mockRaf).toHaveBeenCalledTimes(2);

    // Second frame removes .theme-switching
    queuedFrames[1](32);
    expect(root.classList.contains("theme-switching")).toBe(false);
    expect(root.classList.contains("dark")).toBe(true);

    // Without rAF (Node/SSR environment), swaps class cleanly without adding stuck .theme-switching
    toggleThemeOnDocument("light", root, null);
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.classList.contains("theme-switching")).toBe(false);
  });

  it("TWP-016: rapid double-toggle sequence guard prevents an older rAF from prematurely clearing .theme-switching", () => {
    const root = { classList: createMockClassList() };
    const queuedFrames: FrameRequestCallback[] = [];
    const mockRaf = vi.fn((cb: FrameRequestCallback) => {
      queuedFrames.push(cb);
      return queuedFrames.length;
    });

    // Toggle #1 (light -> dark) queues frame[0]
    toggleThemeOnDocument("dark", root, mockRaf);
    expect(root.classList.contains("theme-switching")).toBe(true);
    expect(root.classList.contains("dark")).toBe(true);

    // Frame 1 of Toggle #1 runs -> queues frame[1] (Toggle #1's inner cleanup)
    queuedFrames[0](16);
    expect(root.classList.contains("theme-switching")).toBe(true);

    // Rapid Toggle #2 (dark -> light) fires BEFORE Toggle #1's inner cleanup runs -> queues frame[2]
    toggleThemeOnDocument("light", root, mockRaf);
    expect(root.classList.contains("theme-switching")).toBe(true);
    expect(root.classList.contains("dark")).toBe(false);

    // Now Toggle #1's stale inner cleanup (frame[1]) runs -> MUST NOT remove .theme-switching!
    queuedFrames[1](32);
    expect(root.classList.contains("theme-switching")).toBe(true);

    // Frame 1 of Toggle #2 runs -> queues frame[3]
    queuedFrames[2](48);
    expect(root.classList.contains("theme-switching")).toBe(true);

    // Frame 2 of Toggle #2 runs -> latest seq matches, removes .theme-switching cleanly
    queuedFrames[3](64);
    expect(root.classList.contains("theme-switching")).toBe(false);
    expect(root.classList.contains("dark")).toBe(false);
  });

  it("renders ThemeProvider children immediately without visibility:hidden wrapper", () => {
    function Reader() {
      const { theme } = useTheme();
      return React.createElement("span", { "data-theme": theme }, "Ready");
    }

    const html = renderToStaticMarkup(
      React.createElement(ThemeProvider, null, React.createElement(Reader))
    );

    expect(html).toContain("Ready");
    expect(html).not.toContain("visibility:hidden");
    expect(html).not.toContain("visibility: hidden");
  });

  it("executes the exact static inline <head> script from layout.tsx safely across all storage states", async () => {
    const { default: RootLayout } = await import("@/app/layout");
    const element = RootLayout({
      children: React.createElement("div", null, "App Content"),
    });

    const html = renderToStaticMarkup(element);

    // Verify Skip Link and no blank paint
    expect(html).toContain('href="#main-content"');
    expect(html).toContain("Skip to main content");
    expect(html).toContain("App Content");

    // Extract the inline <script> inside <head>
    const scriptMatch = html.match(/<head>[\s\S]*?<script>([\s\S]*?)<\/script>[\s\S]*?<\/head>/);
    expect(scriptMatch).not.toBeNull();
    const inlineScript = scriptMatch![1];
    expect(inlineScript).toContain("gangaram-theme");

    const runScript = (
      localStorageValue: unknown,
      initialClasses: string[] = []
    ) => {
      const classList = createMockClassList(initialClasses);
      const sandbox = {
        window: { localStorage: localStorageValue },
        document: { documentElement: { classList } },
      };
      vm.runInNewContext(inlineScript, sandbox);
      return Array.from(classList.classes);
    };

    // 1. Saved dark
    expect(runScript(createMemoryStorage({ "gangaram-theme": "dark" }))).toEqual(["dark"]);
    // 2. Saved light
    expect(runScript(createMemoryStorage({ "gangaram-theme": "light" }), ["dark"])).toEqual([]);
    // 3. No saved theme
    expect(runScript(createMemoryStorage({}), ["dark"])).toEqual([]);
    // 4. Invalid saved values never add classes
    expect(runScript(createMemoryStorage({ "gangaram-theme": "" }))).toEqual([]);
    expect(runScript(createMemoryStorage({ "gangaram-theme": "auto" }))).toEqual([]);
    expect(runScript(createMemoryStorage({ "gangaram-theme": "dark extra" }))).toEqual([]);
    // 5. localStorage unavailable
    expect(runScript(undefined)).toEqual([]);
    expect(runScript(null)).toEqual([]);
    // 6. localStorage.getItem throws
    expect(
      runScript({
        getItem() {
          throw new Error("Blocked");
        },
      })
    ).toEqual([]);

    // 7. Extended pre-paint data-mood assignment via setAttribute & dataset fallbacks across all time bands
    const runMoodScript = (
      hour: number,
      mode: "setAttribute" | "dataset",
      storageOverride?: unknown
    ) => {
      const classList = createMockClassList();
      const attrs: Record<string, string> = {};
      const dataset: Record<string, string> = {};
      const docEl =
        mode === "setAttribute"
          ? {
              classList,
              setAttribute(k: string, v: string) {
                attrs[k] = v;
              },
            }
          : { classList, dataset };

      class MockDate {
        getHours() {
          return hour;
        }
      }

      const sandbox = {
        Date: MockDate,
        window: {
          localStorage:
            storageOverride !== undefined
              ? storageOverride
              : createMemoryStorage({ "gangaram-theme": "dark" }),
        },
        document: { documentElement: docEl },
      };
      vm.runInNewContext(inlineScript, sandbox);
      return {
        classes: Array.from(classList.classes),
        mood: mode === "setAttribute" ? attrs["data-mood"] : dataset.mood,
      };
    };

    expect(runMoodScript(10, "setAttribute")).toEqual({ classes: ["dark"], mood: "morning" });
    expect(runMoodScript(18, "setAttribute")).toEqual({ classes: ["dark"], mood: "evening" });
    expect(runMoodScript(22, "setAttribute")).toEqual({ classes: ["dark"], mood: "night" });
    expect(runMoodScript(2, "dataset")).toEqual({ classes: ["dark"], mood: "night" });

    // Even when localStorage throws, independent try/catch still sets data-mood cleanly
    expect(
      runMoodScript(17, "setAttribute", {
        getItem() {
          throw new Error("Storage blocked");
        },
      })
    ).toEqual({ classes: [], mood: "evening" });
  });
});
