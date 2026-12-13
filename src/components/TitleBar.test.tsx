import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TitleBar } from "./TitleBar";

const appWindow = vi.hoisted(() => ({
  isMaximized: vi.fn(async () => false),
  isFullscreen: vi.fn(async () => false),
  onResized: vi.fn<(listener: () => void) => Promise<() => void>>(),
  minimize: vi.fn(async () => undefined),
  toggleMaximize: vi.fn(async () => undefined),
  close: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => appWindow }));

it("keeps controls outside the drag region and reflects native window transitions", async () => {
  const unlisten = vi.fn();
  let resize: () => void = () => { throw new Error("Resize listener was not attached"); };
  appWindow.onResized.mockImplementation(async (listener) => {
    resize = listener;
    return unlisten;
  });
  const view = render(<TitleBar />);
  expect(screen.getByText("GMusic").closest("[data-tauri-drag-region]")).not.toBeNull();
  for (const button of screen.getAllByRole("button")) {
    expect(button.closest("[data-tauri-drag-region]")).toBeNull();
  }
  await waitFor(() => expect(appWindow.isMaximized).toHaveBeenCalled());

  fireEvent.click(screen.getByRole("button", { name: "Minimize window" }));
  fireEvent.click(screen.getByRole("button", { name: "Maximize window" }));
  fireEvent.click(screen.getByRole("button", { name: "Close window" }));
  expect(appWindow.minimize).toHaveBeenCalledOnce();
  expect(appWindow.toggleMaximize).toHaveBeenCalledOnce();
  expect(appWindow.close).toHaveBeenCalledOnce();

  appWindow.isMaximized.mockResolvedValue(true);
  resize();
  expect(await screen.findByRole("button", { name: "Restore window" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Restore window" }));
  expect(appWindow.toggleMaximize).toHaveBeenCalledTimes(2);

  appWindow.isFullscreen.mockResolvedValue(true);
  resize();
  await waitFor(() => expect(screen.queryByRole("group", { name: "Window controls" })).toBeNull());

  appWindow.isFullscreen.mockResolvedValue(false);
  appWindow.isMaximized.mockResolvedValue(false);
  resize();
  expect(await screen.findByRole("button", { name: "Maximize window" })).toBeTruthy();

  await act(async () => view.unmount());
  expect(unlisten).toHaveBeenCalledOnce();
});

it("keeps the same drag region and controls while hiding immersive branding", () => {
  const view = render(<TitleBar />);
  const brand = screen.getByText("GMusic");
  const drag = brand.closest("[data-tauri-drag-region]");
  const buttons = screen.getAllByRole("button");

  view.rerender(<TitleBar hideBrand />);
  expect(brand.style.visibility).toBe("hidden");
  expect(brand.getAttribute("aria-hidden")).toBe("true");
  expect(brand.closest("[data-tauri-drag-region]")).toBe(drag);
  expect(screen.getAllByRole("button")).toEqual(buttons);

  view.rerender(<TitleBar />);
  expect(brand.style.visibility).toBe("");
  expect(brand.getAttribute("aria-hidden")).toBeNull();
});
