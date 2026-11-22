import { beforeEach, describe, expect, it } from "vitest";
import { APPEARANCE_CACHE_KEY, THEME_CACHE_KEY, useSettingsStore, DEFAULT_PREFERENCES } from "./settingsStore";
import { repository } from "../services/indexeddb/LibraryRepository";
import type { AppPreferences } from "../types";

describe("settings theme application", () => {
  beforeEach(async () => {
    localStorage.clear();
    await repository.clearAllData();
    useSettingsStore.setState({ prefs: DEFAULT_PREFERENCES, loaded: false });
  });

  it("applies an explicit theme to the document and caches it for the pre-paint script", () => {
    const { update } = useSettingsStore.getState();
    update({ theme: "light" });
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem(THEME_CACHE_KEY)).toBe("light");

    update({ theme: "dark" });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_CACHE_KEY)).toBe("dark");
  });

  it("resolves system mode from the prefers-color-scheme media query", () => {
    // The test setup's matchMedia reports matches:false (prefers dark).
    useSettingsStore.getState().update({ theme: "system" });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_CACHE_KEY)).toBe("system");
  });

  it("reloads stored preferences on init", async () => {
    const stored: AppPreferences = { ...DEFAULT_PREFERENCES, theme: "light", volume: 0.42 };
    await repository.putPreferences(stored);

    await useSettingsStore.getState().init();

    const { prefs, resolvedTheme } = useSettingsStore.getState();
    expect(prefs.theme).toBe("light");
    expect(prefs.volume).toBe(0.42);
    expect(resolvedTheme).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("falls back to defaults when no preferences are stored", async () => {
    await useSettingsStore.getState().init();
    expect(useSettingsStore.getState().prefs).toEqual(DEFAULT_PREFERENCES);
    expect(useSettingsStore.getState().prefs.miniPlayerMode).toBe("auto");
    expect(useSettingsStore.getState().loaded).toBe(true);
  });

  it("hydrates legacy stored preferences without miniPlayerMode using default auto", async () => {
    const legacy = { ...DEFAULT_PREFERENCES } as Partial<AppPreferences>;
    delete legacy.miniPlayerMode;
    await repository.putPreferences(legacy as AppPreferences);

    await useSettingsStore.getState().init();
    expect(useSettingsStore.getState().prefs.miniPlayerMode).toBe("auto");
  });

  it("updates and persists miniPlayerMode", async () => {
    useSettingsStore.getState().update({ miniPlayerMode: "compact" });
    expect(useSettingsStore.getState().prefs.miniPlayerMode).toBe("compact");
  });

  it("applies and clears the Ambient Glass appearance attributes with a pre-paint mirror", () => {
    const { update } = useSettingsStore.getState();
    update({ appearance: "ambient-glass" });
    expect(document.documentElement.dataset.appearance).toBe("ambient-glass");
    expect(localStorage.getItem(APPEARANCE_CACHE_KEY)).toBe("ambient-glass");

    update({ appearance: "default" });
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    expect(localStorage.getItem(APPEARANCE_CACHE_KEY)).toBe("default");
  });

  it("applies ambient intensity, blur and motion as attributes and variables", () => {
    const { update } = useSettingsStore.getState();
    update({ appearance: "ambient-glass", ambientIntensity: 40, ambientBlur: "high", ambientMotion: true });
    expect(document.documentElement.dataset.glassBlur).toBe("high");
    expect(document.documentElement.dataset.ambientMotion).toBe("on");
    expect(document.documentElement.style.getPropertyValue("--ambient-intensity")).toBe("0.4");

    update({ ambientMotion: false });
    expect(document.documentElement.dataset.ambientMotion).toBeUndefined();

    // Blur is keyed off the appearance scope only; default clears everything.
    update({ appearance: "default" });
    expect(document.documentElement.dataset.glassBlur).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--ambient-intensity")).toBe("");
  });

  it("restores Ambient Glass preferences after reload", async () => {
    const stored: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      appearance: "ambient-glass",
      ambientIntensity: 80,
      ambientBlur: "low",
    };
    await repository.putPreferences(stored);

    await useSettingsStore.getState().init();

    const { prefs } = useSettingsStore.getState();
    expect(prefs.appearance).toBe("ambient-glass");
    expect(prefs.ambientIntensity).toBe(80);
    expect(prefs.ambientBlur).toBe("low");
    expect(document.documentElement.dataset.appearance).toBe("ambient-glass");
    expect(document.documentElement.dataset.glassBlur).toBe("low");
  });

  it("hydrates legacy stored preferences without appearance fields using defaults", async () => {
    const legacy = { ...DEFAULT_PREFERENCES } as Partial<AppPreferences>;
    delete legacy.appearance;
    delete legacy.ambientIntensity;
    await repository.putPreferences(legacy as AppPreferences);

    await useSettingsStore.getState().init();
    const { prefs } = useSettingsStore.getState();
    expect(prefs.appearance).toBe("default");
    expect(prefs.ambientIntensity).toBe(65);
    expect(document.documentElement.dataset.appearance).toBeUndefined();
  });
});
