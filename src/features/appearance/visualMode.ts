import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
export type VisualMode = "full" | "balanced" | "lite";
export const VISUAL_MODES: VisualMode[] = ["full", "balanced", "lite"];

export interface VisualModeState {
  mode: VisualMode;
  setMode: (mode: VisualMode) => void;
}

export const useVisualModeStore = create<VisualModeState>()(
  persist(
    (set) => ({
      mode: "full",
      setMode: (mode) => set({ mode }),
    }),
    {
      name: "visual_mode",
      storage: createJSONStorage(() => localStorage),
      merge: (stored, state) => {
        const mode = (stored as Partial<VisualModeState> | null)?.mode;
        return { ...state, mode: mode && VISUAL_MODES.includes(mode) ? mode : "full" };
      },
      partialize: (state) => ({ mode: state.mode }),
    },
  ),
);
