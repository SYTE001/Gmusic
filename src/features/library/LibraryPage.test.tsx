import { beforeEach, describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { render, screen } from "@testing-library/react";
import { LibraryPage } from "./LibraryPage";
import { useLibraryStore } from "../../stores/libraryStore";
import { TrackActionsProvider } from "./useTrackActions";

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/library"]}>
      <TrackActionsProvider>
        <LibraryPage />
      </TrackActionsProvider>
    </MemoryRouter>,
  );
}

describe("LibraryPage initialization states (Phase 8C false-empty fix)", () => {
  beforeEach(() => {
    useLibraryStore.setState({ tracks: [], playlists: [], loadError: null });
  });

  it("shows a loading skeleton instead of the empty state while hydrating", () => {
    useLibraryStore.setState({ status: "loading" });
    renderPage();

    expect(screen.getByRole("status", { name: "Loading your library" })).toBeDefined();
    expect(screen.queryByText("Your library is empty")).toBeNull();
    expect(screen.queryByText("Import music")).toBeNull();
  });

  it("shows the honest empty state only after the store is ready and empty", () => {
    useLibraryStore.setState({ status: "ready" });
    renderPage();

    expect(screen.queryByRole("status", { name: "Loading your library" })).toBeNull();
    expect(screen.getByText("Your library is empty")).toBeDefined();
  });
});
