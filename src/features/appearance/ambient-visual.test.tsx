import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FullscreenAmbient, PageCoverBackdrop } from "./ambient-visual";
import { useVisualModeStore } from "./visualMode";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  useVisualModeStore.getState().setMode("full");
});

it("restores the saved visual quality and rejects unknown values", async () => {
  useVisualModeStore.getState().setMode("lite");
  const saved = localStorage.getItem("visual_mode")!;
  useVisualModeStore.getState().setMode("full");
  localStorage.setItem("visual_mode", saved);
  await useVisualModeStore.persist.rehydrate();
  expect(useVisualModeStore.getState().mode).toBe("lite");
  localStorage.setItem("visual_mode", JSON.stringify({ state: { mode: "invalid" }, version: 0 }));
  await useVisualModeStore.persist.rehydrate();
  expect(useVisualModeStore.getState().mode).toBe("full");
});

it("keeps the visible artwork through two rapid changes and an obsolete cleanup deadline", () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const view = render(<PageCoverBackdrop coverSrc="blob:a" />);
  fireEvent.load(view.container.querySelector("img")!);
  view.rerender(<PageCoverBackdrop coverSrc="blob:b" />);
  view.rerender(<PageCoverBackdrop coverSrc="blob:c" />);
  act(() => vi.advanceTimersByTime(500));
  expect(Array.from(view.container.querySelectorAll("img"), i => i.src)).toEqual(["blob:a", "blob:c"]);
  fireEvent.load(view.container.querySelector('img[src="blob:c"]')!);
  act(() => vi.advanceTimersByTime(500));
  expect(view.container.querySelectorAll("img")).toHaveLength(1);
});

it("uses the fallback in Lite and when WebGL initialization fails", () => {
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  useVisualModeStore.getState().setMode("lite");
  const view = render(<FullscreenAmbient playing coverSrc="blob:a" />);
  expect(context).not.toHaveBeenCalled();
  expect(view.container.querySelector(".fullscreen-fallback")).toBeTruthy();
  act(() => useVisualModeStore.getState().setMode("full"));
  expect(context).toHaveBeenCalled();
  expect(view.container.querySelector(".fullscreen-fallback")).toBeTruthy();
  view.unmount();
});
