import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const runtime = window as Window & { __TAURI_INTERNALS__?: object };
const key = "gm-desktop-appearance-v1";

async function launch() {
  vi.resetModules();
  const { useDesktopAppearanceStore } = await import("./desktopAppearanceStore");
  await useDesktopAppearanceStore.getState().init();
  return useDesktopAppearanceStore;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete runtime.__TAURI_INTERNALS__;
  localStorage.removeItem(key);
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset();
});

it("ignores a web preference and fails closed on missing or invalid native replies", async () => {
  localStorage.setItem(key, "soft-ambient");
  const reads = vi.fn();
  vi.stubGlobal("localStorage", { getItem: reads });
  expect((await launch()).getState().supported).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  runtime.__TAURI_INTERNALS__ = {};
  vi.mocked(invoke).mockRejectedValueOnce(new Error("no IPC")).mockResolvedValueOnce("true");
  expect((await launch()).getState().supported).toBe(false);
  expect((await launch()).getState().preset).toBe("classic");
  expect(reads).not.toHaveBeenCalledWith(key);
});

it("validates persisted choices, restores them on native restart and resets instantly", async () => {
  runtime.__TAURI_INTERNALS__ = {};
  vi.mocked(invoke).mockResolvedValue(true);
  localStorage.setItem(key, "unknown");
  const store = await launch();
  expect(store.getState()).toMatchObject({ supported: true, preset: "classic" });
  store.getState().select("soft-ambient");
  expect(localStorage.getItem(key)).toBe("soft-ambient");
  const restored = await launch();
  expect(restored.getState().preset).toBe("soft-ambient");
  restored.getState().select("classic");
  expect(localStorage.getItem(key)).toBe("classic");
  vi.stubGlobal("localStorage", { setItem: () => { throw new Error("full"); } });
  restored.getState().select("soft-ambient");
  expect(restored.getState()).toMatchObject({ preset: "soft-ambient", storageError: true });
});
