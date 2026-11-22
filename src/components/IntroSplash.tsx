import { useCallback, useEffect, useRef, useState } from "react";
import "./IntroSplash.css";

export const INTRO_SPLASH_STORAGE_KEY = "gmusic:intro-splash-seen";
export const INTRO_VIDEO_URL = "/brand/intro.mp4";
export const INTRO_STATIC_URL = "/brand/intro-poster.jpg";
/** Overlay fade-out duration (ms). */
export const INTRO_EXIT_MS = 220;
/** How long the static branded fallback stays before fading (ms). */
export const INTRO_STATIC_HOLD_MS = 1200;
/** Reduced motion: brief static brand hold, no video (ms). */
export const INTRO_REDUCED_MOTION_HOLD_MS = 350;
/** Watchdog: a video that never ends must not block startup (ms). */
export const INTRO_WATCHDOG_MS = 6000;

export type IntroSplashPhase = "video" | "static" | "exiting" | "done";

export interface IntroSplashProps {
  /** Called once the exit transition finishes and the splash unmounts. */
  onComplete?: () => void;
  /** Ignore sessionStorage and always play the intro splash when mounted. */
  forceShow?: boolean;
}

function hasSeenSplashInSession(): boolean {
  try {
    return window.sessionStorage.getItem(INTRO_SPLASH_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function markSplashSeenInSession(): void {
  try {
    window.sessionStorage.setItem(INTRO_SPLASH_STORAGE_KEY, "1");
  } catch {
    // Ignore storage quota or privacy-mode exceptions.
  }
}

function prefersReducedMotion(): boolean {
  try {
    if (typeof window === "undefined") return false;
    const attr = document.documentElement?.dataset?.motion;
    if (attr === "on") return true;
    if (attr === "off") return false;
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

/**
 * Official startup intro: the supplied brand video on a pure black stage.
 * Application initialization runs underneath independently — when the overlay
 * fades, an un-ready app simply shows its own honest skeleton UI. A failed,
 * rejected or stalled animation falls back to the static brand and never
 * blocks access to GMusic.
 */
export function IntroSplash({ onComplete, forceShow = false }: IntroSplashProps) {
  const [phase, setPhase] = useState<IntroSplashPhase>(() => {
    if (!forceShow && hasSeenSplashInSession()) {
      return "done";
    }
    return prefersReducedMotion() ? "static" : "video";
  });

  // Which media the exiting overlay keeps rendering while it fades.
  const mediaRef = useRef<"video" | "static">("video");
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const startExit = useCallback(() => {
    setPhase((current) => (current === "video" || current === "static" ? "exiting" : current));
  }, []);

  const showStatic = useCallback(() => {
    mediaRef.current = "static";
    setPhase((current) => (current === "video" ? "static" : current));
  }, []);

  useEffect(() => {
    if (phase === "video") {
      markSplashSeenInSession();

      const video = videoRef.current;
      // Autoplay rejection (browser policy, unsupported codec) falls back to
      // the static brand; decode failures surface via the error event.
      try {
        const playing = video?.play();
        if (playing) playing.catch(() => showStatic());
      } catch {
        showStatic();
      }

      const watchdog = window.setTimeout(startExit, INTRO_WATCHDOG_MS);
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") startExit();
      };
      window.addEventListener("keydown", onKeyDown);
      return () => {
        window.clearTimeout(watchdog);
        window.removeEventListener("keydown", onKeyDown);
      };
    }

    if (phase === "static") {
      markSplashSeenInSession();

      const hold = prefersReducedMotion() ? INTRO_REDUCED_MOTION_HOLD_MS : INTRO_STATIC_HOLD_MS;
      const timer = window.setTimeout(startExit, hold);
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") startExit();
      };
      window.addEventListener("keydown", onKeyDown);
      return () => {
        window.clearTimeout(timer);
        window.removeEventListener("keydown", onKeyDown);
      };
    }

    if (phase === "exiting") {
      const timer = window.setTimeout(() => setPhase("done"), INTRO_EXIT_MS);
      return () => {
        window.clearTimeout(timer);
      };
    }

    if (phase === "done") {
      onCompleteRef.current?.();
    }
  }, [phase, startExit, showStatic]);

  if (phase === "done") {
    return null;
  }

  const isExiting = phase === "exiting";

  return (
    <div
      className={`intro-splash${isExiting ? " intro-splash--exiting" : ""}`}
      data-testid="intro-splash"
      data-phase={phase}
      aria-hidden="true"
    >
      {phase === "video" || (phase === "exiting" && mediaRef.current === "video") ? (
        <video
          ref={videoRef}
          className="intro-splash__media intro-splash__media--video"
          src={INTRO_VIDEO_URL}
          muted
          playsInline
          preload="auto"
          disablePictureInPicture
          disableRemotePlayback
          tabIndex={-1}
          onEnded={startExit}
          onError={showStatic}
        />
      ) : (
        <img
          src={INTRO_STATIC_URL}
          alt=""
          className="intro-splash__media intro-splash__media--static"
          draggable={false}
        />
      )}
    </div>
  );
}
