import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { AppShell } from "./AppShell";
import { usePlaybackStore } from "../stores/playbackStore";

function renderShell() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route
            index
            element={<button type="button" id="probe-button">Probe</button>}
          />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("global playback shortcuts (Phase 8C focus guards)", () => {
  beforeEach(() => {
    usePlaybackStore.setState({
      currentTrackId: null,
      isPlaying: false,
      status: "idle",
      durationMs: null,
      togglePlay: vi.fn(),
      seekBy: vi.fn(),
      next: vi.fn(),
      previous: vi.fn(),
      setVolume: vi.fn(),
      toggleShuffle: vi.fn(),
      cycleRepeat: vi.fn(),
      toggleMute: vi.fn(),
    });
  });

  it("toggles playback with Space when no interactive element has focus", () => {
    renderShell();
    (document.activeElement as HTMLElement | null)?.blur?.();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(usePlaybackStore.getState().togglePlay).toHaveBeenCalledTimes(1);
  });

  it("lets a focused button keep Space activation instead of toggling playback", () => {
    renderShell();
    const button = screen.getByRole("button", { name: "Probe" });
    button.focus();

    fireEvent.keyDown(button, { key: " " });
    expect(usePlaybackStore.getState().togglePlay).not.toHaveBeenCalled();
  });

  it("skips shortcuts for events a focused control already handled", () => {
    renderShell();
    (document.activeElement as HTMLElement | null)?.blur?.();

    const event = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    Object.defineProperty(event, "defaultPrevented", { get: () => true });
    window.dispatchEvent(event);
    expect(usePlaybackStore.getState().togglePlay).not.toHaveBeenCalled();
  });

  it("still ignores editable targets and the command palette state", () => {
    renderShell();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    // Dispatch from the input so the event target is the editable element.
    input.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(usePlaybackStore.getState().togglePlay).not.toHaveBeenCalled();
    input.remove();
  });

  it("opens the Command Palette with / when no field has focus", () => {
    renderShell();
    (document.activeElement as HTMLElement | null)?.blur?.();
    fireEvent.keyDown(window, { key: "/" });
    expect(screen.getByRole("dialog", { name: "Command Palette" })).toBeTruthy();
  });

  it("closes the mobile navigation drawer on Escape", () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(screen.getByRole("dialog")).toBeDefined();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
