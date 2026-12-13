import { useContext } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CompactWindowContext, CompactWindowProvider } from "./CompactWindow";
import { usePlaybackStore } from "../../stores/playbackStore";

const native = vi.hoisted(() => ({
  isFullscreen: vi.fn(async () => false),
  isMaximized: vi.fn(async () => true),
  isMaximizable: vi.fn(async () => true),
  isAlwaysOnTop: vi.fn(async () => false),
  unmaximize: vi.fn(async () => undefined),
  maximize: vi.fn(async () => undefined),
  innerSize: vi.fn(async () => ({ width: 1280, height: 800 })),
  outerPosition: vi.fn(async () => ({ x: 100, y: 80 })),
  setAlwaysOnTop: vi.fn(async () => undefined),
  setMaximizable: vi.fn(async () => undefined),
  setMinSize: vi.fn(async () => undefined),
  setSize: vi.fn(async () => undefined),
  setPosition: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => native,
  LogicalSize: class { constructor(public width: number, public height: number) {} },
}));

function Open() {
  const open = useContext(CompactWindowContext);
  return open && <button type="button" onClick={open}>Open floating player</button>;
}

it("uses the same playback store and restores the previous window state", async () => {
  const prior = usePlaybackStore.getState();
  const next = vi.fn();
  usePlaybackStore.setState({ currentTrackId: "track", next });
  try {
    render(<CompactWindowProvider enabled>{(compact) => <>
      <Open />
      <main id="main-content" tabIndex={-1} hidden={compact}>Library</main>
    </>}</CompactWindowProvider>);
    const library = screen.getByText("Library");

    fireEvent.click(screen.getByRole("button", { name: "Open floating player" }));
    await waitFor(() => expect(native.setAlwaysOnTop).toHaveBeenCalledWith(true));
    expect(native.unmaximize).toHaveBeenCalledOnce();
    expect(native.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 420, height: 136 }));
    expect(library.hidden).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next track" }));
    expect(next).toHaveBeenCalledWith(true);

    const back = screen.getByRole("button", { name: "Return to main window" });
    await waitFor(() => expect(back).toHaveProperty("disabled", false));
    fireEvent.click(back);
    await waitFor(() => expect(screen.queryByRole("main", { name: "Floating player" })).toBeNull());
    expect(library.hidden).toBe(false);
    expect(document.activeElement).toBe(library);
    expect(native.setAlwaysOnTop).toHaveBeenLastCalledWith(false);
    expect(native.setSize).toHaveBeenLastCalledWith({ width: 1280, height: 800 });
    expect(native.setPosition).toHaveBeenCalledWith({ x: 100, y: 80 });
    expect(native.maximize).toHaveBeenCalledOnce();
  } finally {
    usePlaybackStore.setState(prior);
  }
});

it("offers no floating action without Windows support", () => {
  render(<CompactWindowProvider enabled={false}>{() => <Open />}</CompactWindowProvider>);
  expect(screen.queryByRole("button", { name: "Open floating player" })).toBeNull();
});
