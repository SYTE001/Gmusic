import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  INTRO_EXIT_MS,
  INTRO_REDUCED_MOTION_HOLD_MS,
  INTRO_SPLASH_STORAGE_KEY,
  INTRO_STATIC_HOLD_MS,
  INTRO_STATIC_URL,
  INTRO_VIDEO_URL,
  INTRO_WATCHDOG_MS,
  IntroSplash,
} from "./IntroSplash";

function mockMatchMedia(reduceMotion: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? reduceMotion : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

/** jsdom has no media backend; the component must tolerate play() behaviour. */
function stubPlay(impl?: () => Promise<void>) {
  return vi.spyOn(window.HTMLMediaElement.prototype, "play").mockImplementation(
    impl ?? (() => Promise.resolve()),
  );
}

describe("IntroSplash (official video intro)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.sessionStorage.clear();
    delete document.documentElement.dataset.motion;
    mockMatchMedia(false);
    stubPlay();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    delete document.documentElement.dataset.motion;
  });

  it("renders the muted inline video on a fresh session and marks the session as seen", () => {
    const onComplete = vi.fn();
    render(<IntroSplash onComplete={onComplete} />);

    const splash = screen.getByTestId("intro-splash");
    expect(splash.getAttribute("data-phase")).toBe("video");
    expect(splash.getAttribute("aria-hidden")).toBe("true");

    const video = splash.querySelector("video");
    expect(video).not.toBeNull();
    expect(video?.getAttribute("src")).toBe(INTRO_VIDEO_URL);
    // React 19 applies `muted` as a property, not an attribute.
    expect((video as HTMLVideoElement).muted).toBe(true);
    expect(video?.hasAttribute("playsinline")).toBe(true);
    expect(video?.getAttribute("preload")).toBe("auto");
    // Decorative: no visible playback controls, no focusable elements inside.
    expect(video?.hasAttribute("controls")).toBe(false);
    expect(splash.querySelector("button")).toBeNull();

    expect(window.sessionStorage.getItem(INTRO_SPLASH_STORAGE_KEY)).toBe("1");
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("does not render at all when the intro was already shown this session", () => {
    window.sessionStorage.setItem(INTRO_SPLASH_STORAGE_KEY, "1");
    const onComplete = vi.fn();
    render(<IntroSplash onComplete={onComplete} />);

    expect(screen.queryByTestId("intro-splash")).toBeNull();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("forceShow overrides the session flag", () => {
    window.sessionStorage.setItem(INTRO_SPLASH_STORAGE_KEY, "1");
    render(<IntroSplash forceShow />);
    expect(screen.getByTestId("intro-splash")).toBeTruthy();
  });

  it("fades out and completes when the video ends", () => {
    const onComplete = vi.fn();
    render(<IntroSplash onComplete={onComplete} />);
    const splash = screen.getByTestId("intro-splash");
    const video = splash.querySelector("video") as HTMLVideoElement;

    act(() => {
      fireEvent.ended(video);
    });
    expect(splash.getAttribute("data-phase")).toBe("exiting");
    expect(splash.classList.contains("intro-splash--exiting")).toBe(true);
    expect(onComplete).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(INTRO_EXIT_MS);
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("intro-splash")).toBeNull();
  });

  it("falls back to the static branded image when the video fails to load", () => {
    const onComplete = vi.fn();
    render(<IntroSplash onComplete={onComplete} />);
    const splash = screen.getByTestId("intro-splash");
    const video = splash.querySelector("video") as HTMLVideoElement;

    act(() => {
      fireEvent.error(video);
    });
    expect(splash.getAttribute("data-phase")).toBe("static");
    const img = splash.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe(INTRO_STATIC_URL);

    act(() => {
      vi.advanceTimersByTime(INTRO_STATIC_HOLD_MS - 1);
    });
    expect(onComplete).not.toHaveBeenCalled();
    // Vitest 4 fake timers: timers scheduled during a tick fire on a
    // subsequent tick, so the hold and exit timers are advanced in steps.
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId("intro-splash").getAttribute("data-phase")).toBe("exiting");
    act(() => {
      vi.advanceTimersByTime(INTRO_EXIT_MS);
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("intro-splash")).toBeNull();
  });

  it("falls back to the static branded image when autoplay is rejected", async () => {
    stubPlay(() => Promise.reject(new DOMException("NotAllowedError", "NotAllowedError")));
    const onComplete = vi.fn();
    render(<IntroSplash onComplete={onComplete} />);

    const splash = screen.getByTestId("intro-splash");
    // The rejection handler runs on a microtask; flush it inside act.
    await act(async () => {
      await Promise.resolve();
    });
    expect(splash.getAttribute("data-phase")).toBe("static");
    expect(splash.querySelector("img")).not.toBeNull();
  });

  it("shows the static brand without the video under prefers-reduced-motion", () => {
    mockMatchMedia(true);
    const onComplete = vi.fn();
    render(<IntroSplash onComplete={onComplete} />);

    const splash = screen.getByTestId("intro-splash");
    expect(splash.getAttribute("data-phase")).toBe("static");
    expect(splash.querySelector("video")).toBeNull();
    expect(splash.querySelector("img")).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(INTRO_REDUCED_MOTION_HOLD_MS);
    });
    expect(splash.getAttribute("data-phase")).toBe("exiting");

    act(() => {
      vi.advanceTimersByTime(INTRO_EXIT_MS);
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("honours the manual reduced-motion override (data-motion=on)", () => {
    document.documentElement.dataset.motion = "on";
    render(<IntroSplash />);
    expect(screen.getByTestId("intro-splash").getAttribute("data-phase")).toBe("static");
  });

  it("Escape skips the intro", () => {
    const onComplete = vi.fn();
    render(<IntroSplash onComplete={onComplete} />);
    const splash = screen.getByTestId("intro-splash");

    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(splash.getAttribute("data-phase")).toBe("exiting");

    act(() => {
      vi.advanceTimersByTime(INTRO_EXIT_MS);
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("the watchdog exits even when the video never ends, so startup cannot stay blocked", () => {
    const onComplete = vi.fn();
    render(<IntroSplash onComplete={onComplete} />);

    act(() => {
      vi.advanceTimersByTime(INTRO_WATCHDOG_MS);
    });
    expect(screen.getByTestId("intro-splash").getAttribute("data-phase")).toBe("exiting");

    act(() => {
      vi.advanceTimersByTime(INTRO_EXIT_MS);
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
