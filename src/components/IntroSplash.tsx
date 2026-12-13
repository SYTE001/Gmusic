import { useLayoutEffect, useRef, useState } from "react";
import { useSettingsStore } from "../stores/settingsStore";
import { useLibraryStore } from "../stores/libraryStore";
import { createIntro } from "./intro/animation";
import { layout, time } from "./intro/design";
import "./IntroSplash.css";

export const INTRO_SPLASH_STORAGE_KEY = "gmusic:intro-splash-seen";
export const INTRO_EXIT_MS = 300;
export const INTRO_WATCHDOG_MS = 6000;

function initialPhase() {
  if (document.documentElement.dataset.introDisabled) return "done";
  try {
    if (sessionStorage.getItem(INTRO_SPLASH_STORAGE_KEY) === "1") return "done";
  } catch {
    // A document flag also covers remounts when storage is denied.
  }
  return document.documentElement.dataset.introSeen ? "done" : "playing";
}

export function IntroSplash() {
  const [phase, setPhase] = useState(initialPhase);
  const disabled = useSettingsStore((state) => state.loaded && state.prefs.showStartupAnimation === false);
  const stage = useRef<SVGGElement>(null);
  const art = useRef<SVGGElement>(null);

  useLayoutEffect(() => {
    if (phase === "done" || disabled) return;
    if (phase === "exiting") {
      const exit = window.setTimeout(() => setPhase("done"), INTRO_EXIT_MS);
      return () => window.clearTimeout(exit);
    }

    const root = document.documentElement;
    root.dataset.introSeen = "1";
    try {
      sessionStorage.setItem(INTRO_SPLASH_STORAGE_KEY, "1");
    } catch {
      // Private browsing can disable session storage.
    }

    const wipe = stage.current!;
    const logo = art.current!;
    const exit = () => setPhase("exiting");
    const skip = (event: KeyboardEvent) => {
      if (event.key === "Escape") exit();
    };
    window.addEventListener("keydown", skip);
    const watchdog = window.setTimeout(exit, INTRO_WATCHDOG_MS);
    let unsubscribe: (() => void) | undefined;
    const finish = () => {
      if (useLibraryStore.getState().status !== "loading") exit();
      else unsubscribe = useLibraryStore.subscribe(({ status }) => {
        if (status !== "loading") exit();
      });
    };

    let frame = 0;
    let hold = 0;
    try {
      const reduced = root.dataset.motion === "on" ||
        (root.dataset.motion !== "off" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
      // StrictMode may repeat setup on the same SVG nodes.
      wipe.replaceChildren();
      logo.replaceChildren();
      const paint = createIntro(wipe, logo);
      paint(reduced ? time.hold : 0);
      if (reduced) {
        hold = window.setTimeout(finish, 350);
      } else {
        const start = performance.now();
        let previous = 0;
        const tick = (now: number) => {
          const elapsed = now - start;
          const next = Math.min(time.hold, Math.round(elapsed * layout.fps / 1000));
          if (next > previous) paint(next);
          previous = next;
          if (next < time.hold) frame = requestAnimationFrame(tick);
          else hold = window.setTimeout(finish, layout.frames * 1000 / layout.fps - elapsed);
        };
        frame = requestAnimationFrame(tick);
      }
    } catch (error) {
      console.warn("Unable to start the GMusic intro", error);
      hold = window.setTimeout(exit, 0);
    }

    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.clearTimeout(hold);
      window.clearTimeout(watchdog);
      window.removeEventListener("keydown", skip);
      unsubscribe?.();
    };
  }, [phase, disabled]);

  if (phase === "done" || disabled) return null;
  return (
    <div
      className={phase === "exiting" ? "intro-splash intro-splash--exiting" : "intro-splash"}
      data-testid="intro-splash"
      aria-hidden="true"
    >
      <svg viewBox="-960 -540 1920 1080" preserveAspectRatio="xMidYMid slice"><g ref={stage} /></svg>
      <svg viewBox="-960 -540 1920 1080"><g ref={art} /></svg>
    </div>
  );
}
