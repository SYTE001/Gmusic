import { create } from "zustand";
import type { AppPreferences } from "../types";
import { DB_SCHEMA_VERSION } from "../types";
import { repository } from "../services/indexeddb/LibraryRepository";
import { fileSystemAccessSupported } from "../services/file-access/FileAccessService";
import { isTauriRuntime } from "../services/platform/desktop";
import { debounce } from "../utils/misc";

export const DEFAULT_PREFERENCES: AppPreferences = {
  theme: "dark",
  volume: 0.9,
  shuffle: false,
  repeatMode: "off",
  reducedMotion: "system",
  miniPlayerMode: "auto",
  artworkTint: true,
  appearance: "default",
  ambientIntensity: 65,
  ambientBlur: "medium",
  ambientMotion: false,
  ambientAdaptiveColors: true,
  lyricsStyle: "line",
  lyricFontSize: "md",
  lyricAlignment: "center",
  lyricLineSpacing: 1.5,
  // Without the File System Access API the only way to keep files playable
  // across reloads is storing a copy; default it on there, off elsewhere.
  storeAudioCopies: !fileSystemAccessSupported() && !isTauriRuntime(),
  // Online lyrics discovery via lrcmux (metadata only, never audio).
  autoFetchLyrics: true,
  schemaVersion: DB_SCHEMA_VERSION,
};

type SettingsState = {
  prefs: AppPreferences;
  loaded: boolean;
  /** The theme actually applied (system preference resolved). */
  resolvedTheme: "dark" | "light";
  init: () => Promise<void>;
  update: (patch: Partial<AppPreferences>) => void;
};

const persist = debounce((prefs: AppPreferences) => {
  void repository.putPreferences(prefs).catch(() => {
    // Storage failures here are non-fatal; settings simply won't persist.
    console.warn("Could not save preferences.");
  });
}, 400);

/**
 * Synchronous cache of the theme choice so the startup script in index.html
 * can apply it before first paint (redesign PRD §4: no theme flash). The
 * authoritative copy stays in IndexedDB; this mirror only carries one
 * short string, never large data (rules §6).
 */
export const THEME_CACHE_KEY = "lm-theme";
const MOTION_CACHE_KEY = "lm-motion";
export const APPEARANCE_CACHE_KEY = "lm-appearance";

/** Theme-color meta values for the browser UI chrome, applied per resolved theme. */
const THEME_COLORS: Record<"dark" | "light", string> = { dark: "#09090b", light: "#f5f5f7" };

export function flushSettingsPersistence(): void {
  persist.cancel();
}

function applyThemeToDocument(theme: AppPreferences["theme"], motion: AppPreferences["reducedMotion"]): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const prefersLight = window.matchMedia("(prefers-color-scheme: light)").matches;
  const resolved = theme === "system" ? (prefersLight ? "light" : "dark") : theme;
  root.dataset.theme = resolved;
  if (motion === "system") delete root.dataset.motion;
  else root.dataset.motion = motion === "on" ? "on" : "off";
  // Match the browser chrome / taskbar tint to the active surface.
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[resolved]);
  // Keep the pre-paint cache in step so reloads never flash the wrong theme.
  try {
    localStorage.setItem(THEME_CACHE_KEY, theme);
    localStorage.setItem(MOTION_CACHE_KEY, motion);
  } catch {
    // Private-mode or disabled storage: the IndexedDB copy still works.
  }
  // Components that derive colors from artwork read the resolved theme.
  useSettingsStore.setState({ resolvedTheme: resolved });
}

/**
 * Applies the Ambient Glass appearance to the document (Ambient Glass spec §2):
 * a data attribute scopes the appearance CSS, and the intensity/blur/motion
 * values land as attributes and CSS variables the presentation layer reads.
 * The default style clears every Ambient Glass attribute so the existing
 * interface is untouched.
 */
function applyAppearanceToDocument(prefs: AppPreferences): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const ambient = prefs.appearance === "ambient-glass";
  if (ambient) {
    root.dataset.appearance = "ambient-glass";
    root.dataset.glassBlur = prefs.ambientBlur;
    if (prefs.ambientMotion) root.dataset.ambientMotion = "on";
    else delete root.dataset.ambientMotion;
    root.style.setProperty("--ambient-intensity", String(Math.max(0, Math.min(100, prefs.ambientIntensity)) / 100));
  } else {
    delete root.dataset.appearance;
    delete root.dataset.glassBlur;
    delete root.dataset.ambientMotion;
    root.style.removeProperty("--ambient-intensity");
  }
  // Pre-paint mirror so reloads never flash the default appearance.
  try {
    localStorage.setItem(APPEARANCE_CACHE_KEY, prefs.appearance);
  } catch {
    // Private-mode or disabled storage: the IndexedDB copy still works.
  }
}

const APPEARANCE_PREF_KEYS = ["appearance", "ambientIntensity", "ambientBlur", "ambientMotion", "ambientAdaptiveColors"] as const;

function isAppearancePatch(patch: Partial<AppPreferences>): boolean {
  return APPEARANCE_PREF_KEYS.some((key) => patch[key] !== undefined);
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  prefs: DEFAULT_PREFERENCES,
  loaded: false,
  resolvedTheme: "dark",

  init: async () => {
    try {
      const stored = await repository.getPreferences();
      const prefs = stored ? { ...DEFAULT_PREFERENCES, ...stored, schemaVersion: DB_SCHEMA_VERSION } : DEFAULT_PREFERENCES;
      set({ prefs, loaded: true });
      applyThemeToDocument(prefs.theme, prefs.reducedMotion);
      applyAppearanceToDocument(prefs);
      // Track system theme changes while in "system" mode.
      window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
        const current = get().prefs;
        if (current.theme === "system") applyThemeToDocument("system", current.reducedMotion);
      });
    } catch {
      set({ prefs: DEFAULT_PREFERENCES, loaded: true });
      applyThemeToDocument(DEFAULT_PREFERENCES.theme, DEFAULT_PREFERENCES.reducedMotion);
      applyAppearanceToDocument(DEFAULT_PREFERENCES);
    }
  },

  update: (patch) => {
    const prefs = { ...get().prefs, ...patch };
    set({ prefs });
    if (patch.theme !== undefined || patch.reducedMotion !== undefined) {
      applyThemeToDocument(prefs.theme, prefs.reducedMotion);
    }
    if (isAppearancePatch(patch)) {
      applyAppearanceToDocument(prefs);
    }
    persist(prefs);
  },
}));
