import { Link, MemoryRouter } from "react-router-dom";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePlaybackStore } from "../../stores/playbackStore";
import { DesktopAppearanceRoot } from "./DesktopAppearanceRoot";

vi.mock("../../stores/desktopAppearanceStore", () => ({
  useDesktopAppearanceStore: Object.assign(
    (select: (state: { supported: boolean }) => boolean) => select({ supported: true }),
    { getState: () => ({ init: async () => undefined }) },
  ),
  useSoftAmbient: () => true,
}));

vi.mock("./AmbientBackdrop", () => ({
  default: () => <div aria-label="Ambient backdrop" />,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    isFullscreen: async () => false,
    onResized: async () => () => undefined,
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("renders the shell before loading the optional backdrop", async () => {
  vi.useFakeTimers();
  render(<MemoryRouter><DesktopAppearanceRoot><main>Library</main></DesktopAppearanceRoot></MemoryRouter>);

  expect(screen.getByRole("main").textContent).toBe("Library");
  expect(screen.queryByRole("group", { name: "Window controls" })).toBeNull();
  await act(() => vi.advanceTimersToNextFrame());
  expect(screen.queryByLabelText("Ambient backdrop")).toBeNull();

  await act(async () => {
    vi.advanceTimersToNextFrame();
    await vi.dynamicImportSettled();
  });
  expect(screen.queryByLabelText("Ambient backdrop")).not.toBeNull();
});

it("hides Windows branding across artwork and lyrics routes and restores it on return", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  const previous = usePlaybackStore.getState().currentTrackId;
  usePlaybackStore.setState({ currentTrackId: "track" });
  try {
    await act(async () => {
      render(
        <MemoryRouter initialEntries={["/library"]}>
          <DesktopAppearanceRoot>
            <Link to="/now-playing">Artwork</Link>
            <Link to="/now-playing?lyrics=1">Lyrics</Link>
            <Link to="/library">Library</Link>
          </DesktopAppearanceRoot>
        </MemoryRouter>,
      );
    });
    const brand = screen.getByText("GMusic");
    const windowControls = screen.getByRole("group", { name: "Window controls" });
    expect(brand.style.visibility).toBe("");
    for (const route of ["Artwork", "Lyrics"]) {
      fireEvent.click(screen.getByRole("link", { name: route }));
      expect(brand.style.visibility).toBe("hidden");
      expect(screen.getByRole("group", { name: "Window controls" })).toBe(windowControls);
    }
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    expect(brand.style.visibility).toBe("");
  } finally {
    usePlaybackStore.setState({ currentTrackId: previous });
  }
});
