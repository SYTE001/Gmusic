import { create } from "zustand";
import { isTauriRuntime, supportsDesktopAppearance } from "../services/platform/desktop";

export type DesktopAppearance = "classic" | "soft-ambient";
export const DESKTOP_APPEARANCE_KEY = "gm-desktop-appearance-v1";

function validatedAppearance(value: unknown): DesktopAppearance {
  return value === "soft-ambient" ? value : "classic";
}

type DesktopAppearanceState = {
  supported: boolean;
  preset: DesktopAppearance;
  storageError: boolean;
  init: () => Promise<void>;
  select: (value: DesktopAppearance) => void;
};

let initialization: Promise<void> | undefined;

/** Deliberately outside AppPreferences: never backed up, restored or cloud-synced. */
export const useDesktopAppearanceStore = create<DesktopAppearanceState>((set, get) => ({
  supported: false,
  preset: "classic",
  storageError: false,
  init: () => {
    initialization ??= (async () => {
      if (!(await supportsDesktopAppearance())) return;
      try {
        set({ supported: true, preset: validatedAppearance(localStorage.getItem(DESKTOP_APPEARANCE_KEY)) });
      } catch {
        set({ supported: true, storageError: true });
      }
    })();
    return initialization;
  },
  select: (value) => {
    if (!get().supported || !isTauriRuntime()) return;
    const preset = validatedAppearance(value);
    try {
      localStorage.setItem(DESKTOP_APPEARANCE_KEY, preset);
      set({ preset, storageError: false });
    } catch {
      set({ preset, storageError: true });
    }
  },
}));

export function useSoftAmbient(): boolean {
  const selected = useDesktopAppearanceStore((s) => s.supported && s.preset === "soft-ambient");
  return selected && isTauriRuntime();
}
