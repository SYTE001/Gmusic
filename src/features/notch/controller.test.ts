import { afterEach, expect, it, vi } from "vitest";
import { useDynamicIslandStore } from "../../stores/dynamicIslandStore";
import { invoke } from "@tauri-apps/api/core";
import { setNotch, toggleNotch, useNotchOpen } from "./controller";
import { playbackBridge } from "./playback";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    constructor(public onmessage: () => void) {}
  },
}));
vi.mock("./playback", () => ({ playbackBridge: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("never invokes native commands on web", async () => {
  await toggleNotch();
  expect(invoke).not.toHaveBeenCalled();
  expect(useNotchOpen.getState()).toBe(false);
});

it("serializes rapid reopen and releases each session exactly once", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  const dispose = vi.fn();
  const close = vi.fn();
  vi.stubGlobal("BroadcastChannel", class { close = close; });
  vi.mocked(playbackBridge).mockReturnValue({ handle: vi.fn(), dispose });
  let active = 0;
  let destroyed: () => void;
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "open_notch") {
      active++;
      destroyed = (args as { closed: { onmessage: () => void } }).closed.onmessage;
    } else {
      active--;
      queueMicrotask(destroyed);
      return true;
    }
  });
  const notifications = useDynamicIslandStore.getState;
  notifications().showMediaNotification("a");
  await Promise.all([toggleNotch(), toggleNotch(), toggleNotch()]);
  expect(notifications().current).toBeNull();
  expect(active).toBe(1);
  expect(useNotchOpen.getState()).toBe(true);
  await setNotch(false);
  notifications().showNotification({ title: "Missing", description: "Relink" });
  notifications().showMediaNotification("b");
  await setNotch(true);
  expect(notifications().current?.title).toBe("Missing");
  expect(notifications().queue).toEqual([]);
  notifications().reset();
  await setNotch(false);
  for (let i = 0; i < 9; i++) {
    await toggleNotch();
    await toggleNotch();
  }
  expect(active).toBe(0);
  expect(close).toHaveBeenCalledTimes(12);
  expect(dispose).toHaveBeenCalledTimes(12);
  expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toEqual(Array(12).fill(["open_notch", "close_notch"]).flat());
});
