import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { EventCallback } from "@tauri-apps/api/event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearArtworkCache, notifyArtworkLoaded, setCachedArtworkForTrack } from "../../services/artwork/artworkCache";
import { usePlaybackStore } from "../../stores/playbackStore";
import AmbientBackdrop from "./AmbientBackdrop";
import { AMBIENT_NEUTRAL, sampleAmbientColor } from "./ambientPalette";

vi.mock("./ambientPalette", async (original) => ({
  ...await original<typeof import("./ambientPalette")>(),
  sampleAmbientColor: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));

let minimizedChanged: EventCallback<boolean> | undefined;
const unlisten = vi.fn();
const isMinimized = vi.fn<() => Promise<boolean>>();

const color = () => document.body.style.getPropertyValue("--gm-ambient-color");
const selectTrack = (id: string) => act(() => usePlaybackStore.setState({ currentTrackId: id }));
function mount() {
  return render(<MemoryRouter><AmbientBackdrop /></MemoryRouter>);
}

beforeEach(() => {
  minimizedChanged = undefined;
  unlisten.mockClear();
  isMinimized.mockReset().mockResolvedValue(false);
  vi.mocked(getCurrentWindow).mockReturnValue({
    isMinimized,
    listen: async (_event: string, listener: EventCallback<boolean>) => {
      minimizedChanged = listener;
      return unlisten;
    },
  } as unknown as ReturnType<typeof getCurrentWindow>);
  usePlaybackStore.setState({ currentTrackId: null });
  vi.mocked(sampleAmbientColor).mockReset().mockImplementation(async (url) => url.endsWith("a") ? "red" : "green");
});

it("suspends in-flight artwork on native minimize even while the document is visible", async () => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  for (const id of ["a", "b", "c"]) setCachedArtworkForTrack(id, `blob:${id}`);
  selectTrack("a");
  const view = mount();
  await waitFor(() => expect(color()).toBe("red"));

  let finish!: (value: string) => void;
  vi.mocked(sampleAmbientColor).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  selectTrack("b");
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  const report = (payload: boolean) => act(() => {
    expect(minimizedChanged).toBeTypeOf("function");
    minimizedChanged?.({ event: "gmusic:window-minimized", id: 1, payload });
  });
  report(true);
  selectTrack("c");
  await act(async () => finish("blue"));
  expect(color()).toBe("red");
  expect(sampleAmbientColor).toHaveBeenCalledTimes(2);

  report(false);
  await waitFor(() => expect(color()).toBe("green"));
  view.unmount();
  expect(unlisten).toHaveBeenCalledOnce();
});

it("waits for the native window to restore when mounted already minimized", async () => {
  isMinimized.mockResolvedValue(true);
  setCachedArtworkForTrack("a", "blob:a");
  selectTrack("a");
  mount();
  await act(async () => {});
  expect(color()).toBe("");
  act(() => minimizedChanged?.({ event: "gmusic:window-minimized", id: 1, payload: false }));
  await waitFor(() => expect(color()).toBe("red"));
});
afterEach(() => {
  clearArtworkCache();
  vi.restoreAllMocks();
});

it("retains the visible cover until the latest decode finishes and clears definitive absence", async () => {
  for (const id of ["a", "b", "c"]) setCachedArtworkForTrack(id, `blob:${id}`);
  const view = mount();
  selectTrack("a");
  await waitFor(() => expect(color()).toBe("red"));

  let finish!: (color: string) => void;
  vi.mocked(sampleAmbientColor).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  selectTrack("b");
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(color()).toBe("red");
  selectTrack("c");
  await waitFor(() => expect(color()).toBe("green"));
  await act(async () => finish("blue"));
  expect(color()).toBe("green");

  setCachedArtworkForTrack("remote", "https://example.invalid/cover");
  selectTrack("remote");
  await waitFor(() => expect(color()).toBe(AMBIENT_NEUTRAL));
  expect(sampleAmbientColor).toHaveBeenCalledTimes(3);
  view.unmount();
  expect(color()).toBe("");
  expect(document.body.dataset.gmAppearance).toBeUndefined();
});

it("cancels hidden work, samples the latest cover on restore and ignores progress and unrelated art", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  setCachedArtworkForTrack("a", "blob:a");
  setCachedArtworkForTrack("b", "blob:b");
  selectTrack("a");
  const view = mount();
  selectTrack("b");
  expect(sampleAmbientColor).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() => expect(color()).toBe("green"));
  act(() => {
    usePlaybackStore.setState({ currentTimeMs: 3456 });
    notifyArtworkLoaded("other", "blob:other");
  });
  expect(sampleAmbientColor).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(true);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(vi.mocked(sampleAmbientColor).mock.calls[0][1].aborted).toBe(true);
  view.unmount();
});
