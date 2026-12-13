import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES, useSettingsStore } from "../stores/settingsStore";
import { useLibraryStore } from "../stores/libraryStore";
import { INTRO_EXIT_MS, INTRO_SPLASH_STORAGE_KEY, INTRO_WATCHDOG_MS, IntroSplash } from "./IntroSplash";

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const splash = () => screen.getByTestId("intro-splash");

describe("vector startup intro", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    useLibraryStore.setState({ status: "ready" });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    delete document.documentElement.dataset.introSeen;
    delete document.documentElement.dataset.introDisabled;
    useSettingsStore.setState({ loaded: false, prefs: DEFAULT_PREFERENCES });
    delete document.documentElement.dataset.motion;
    useLibraryStore.setState({ status: "loading" });
  });

  it("skips rendering when the startup mirror is disabled", () => {
    document.documentElement.dataset.introDisabled = "1";
    render(<IntroSplash />);
    expect(screen.queryByTestId("intro-splash")).toBeNull();
  });

  it("honors a disabled hydrated preference without a storage mirror", () => {
    render(<IntroSplash />);
    expect(splash()).toBeTruthy();
    act(() => useSettingsStore.setState({
      loaded: true, prefs: { ...DEFAULT_PREFERENCES, showStartupAnimation: false },
    }));
    expect(screen.queryByTestId("intro-splash")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("plays one composition in StrictMode, holds the lockup and fades it intact", () => {
    render(<StrictMode><IntroSplash /></StrictMode>);
    expect(splash().querySelector("video,img")).toBeNull();
    expect(splash().querySelectorAll("mask")).toHaveLength(1);
    expect(sessionStorage.getItem(INTRO_SPLASH_STORAGE_KEY)).toBe("1");
    advance(1000);
    expect(splash().querySelector("polyline")?.getAttribute("points")?.split(" ")).toHaveLength(37);
    advance(3100);
    const final = splash().innerHTML;
    expect(final).toContain("translate(-396 0) scale(1.5) translate(-96 -83)");
    expect(splash().className).toBe("intro-splash");
    advance(900);
    expect(splash().className).toContain("exiting");
    expect(splash().innerHTML).toBe(final);
    advance(INTRO_EXIT_MS);
    expect(screen.queryByTestId("intro-splash")).toBeNull();
  });

  it("waits for library readiness after the static reduced-motion hold", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    useLibraryStore.setState({ status: "loading" });
    render(<IntroSplash />);
    expect(splash().querySelector("ellipse")?.getAttribute("cy")).toBe("39.5");
    advance(450);
    expect(splash().className).toBe("intro-splash");
    act(() => useLibraryStore.setState({ status: "ready" }));
    expect(splash().className).toContain("exiting");
  });

  it("skips a previously seen browser session", () => {
    sessionStorage.setItem(INTRO_SPLASH_STORAGE_KEY, "1");
    render(<IntroSplash />);
    expect(screen.queryByTestId("intro-splash")).toBeNull();
  });

  it("honors manual reduced motion, Escape and remounts without storage", () => {
    document.documentElement.dataset.motion = "on";
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("denied"); });
    const view = render(<IntroSplash />);
    expect(splash().innerHTML).toContain("scale(1.5)");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(splash().className).toContain("exiting");
    view.unmount();
    render(<IntroSplash />);
    expect(screen.queryByTestId("intro-splash")).toBeNull();
  });

  it("leaves the app accessible when animation setup fails", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("requestAnimationFrame", () => { throw Error("unavailable"); });
    render(<IntroSplash />);
    advance(0);
    expect(warning).toHaveBeenCalled();
    advance(INTRO_EXIT_MS);
    expect(screen.queryByTestId("intro-splash")).toBeNull();
  });

  it("times out even if no animation frame arrives", () => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    render(<IntroSplash />);
    advance(INTRO_WATCHDOG_MS);
    advance(INTRO_EXIT_MS);
    expect(screen.queryByTestId("intro-splash")).toBeNull();
  });
});
