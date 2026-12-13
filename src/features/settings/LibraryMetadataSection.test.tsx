import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { CommandPalette } from "../../components/CommandPalette";
import { MiniPlayer } from "../../components/MiniPlayer";
import { QueuePanel } from "../../components/QueuePanel";
import { LibraryMetadataSection } from "./LibraryMetadataSection";
import { useLibraryStore } from "../../stores/libraryStore";
import { useCloudStore } from "../../stores/cloudStore";
import { usePlaybackStore } from "../../stores/playbackStore";
import { useLyricsStore } from "../../stores/lyricsStore";
import { LibraryPage } from "../library/LibraryPage";
import { TrackActionsProvider } from "../library/useTrackActions";
import { LikedPage } from "../liked/LikedPage";
import { NowPlayingPage } from "../player/NowPlayingPage";
import { PlaylistDetailPage } from "../playlists/PlaylistDetailPage";
import { RecentPage } from "../recent/RecentPage";
import { repository } from "../../services/indexeddb/LibraryRepository";
import { resetDBConnection } from "../../services/indexeddb/db";
import type { Track } from "../../types";

const authState = vi.hoisted(() => ({
  status: "anonymous" as "anonymous" | "authenticated",
  user: null as unknown,
}));

vi.mock("../../services/platform/persistence", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../services/platform/persistence")>(),
  getDesktopPersistenceStatus: async () => null,
}));

vi.mock("../../services/cloud/cloudAuthService", () => ({
  cloudConfigured: () => true,
  workerConfigured: () => true,
  workerUrl: () => "https://worker.example",
  getAccessToken: async () => (authState.status === "authenticated" ? "test-token" : null),
  snapshotAuth: (session: unknown) => ({
    status: session ? "authenticated" : "anonymous",
    user: session ? { email: "user@example.com" } : null,
    session,
  }),
  currentAuthState: async () => authState,
  signInWithEmail: async () => undefined,
  signUpWithEmail: async () => undefined,
  signOutCloud: async () => undefined,
  subscribeToAuthChanges: () => () => undefined,
}));

const mockSyncTrackMetadata = vi.fn();
const mockRetryPending = vi.fn();

vi.mock("../../services/cloud/cloudMetadataSyncService", () => ({
  syncTrackMetadata: async (track: Track) => {
    try {
      await mockSyncTrackMetadata(track);
    } catch (e) {
      await repository.putPendingMetadataSync({
        trackId: track.id,
        title: track.title,
        description: track.description ?? "",
        queuedAt: Date.now(),
        lastError: e instanceof Error ? e.message : "Sync error",
      });
      throw e;
    }
  },
  retryPendingMetadataSync: () => mockRetryPending(),
}));

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: `track-${Math.random().toString(36).slice(2, 7)}`,
    title: "Bohemian Rhapsody",
    artist: "Queen",
    album: "A Night at the Opera",
    trackNumber: 4,
    albumTrackCount: 12,
    durationMs: 354000,
    fileName: "queen_bohemian.mp3",
    fileSize: 8400000,
    mimeType: "audio/mpeg",
    addedAt: 1000,
    lastPlayedAt: null,
    playCount: 0,
    isLiked: false,
    availability: "available",
    accessMode: "stored-copy",
    fingerprint: "fp-rhapsody",
    metadataFromFilename: false,
    description: "Classic rock masterpiece",
    updatedAt: 1000,
    cloudStatus: "local",
    ...overrides,
  };
}

describe("LibraryMetadataSection", () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(async () => {
    vi.clearAllMocks();
    authState.status = "anonymous";
    authState.user = null;
    mockSyncTrackMetadata.mockResolvedValue(undefined);
    mockRetryPending.mockResolvedValue({ cleared: 1, remaining: 0 });
    await repository.clearAllData();
    useLibraryStore.setState({ tracks: [] });
    useCloudStore.setState({ status: "anonymous", syncStatus: "idle" });
  });

  it("renders the dedicated section header and description", () => {
    render(<LibraryMetadataSection />);
    expect(screen.getByRole("region", { name: "Library Metadata" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Library Metadata" })).toBeTruthy();
  });

  it("opens the existing metadata form from a track menu and saves the same track", async () => {
    const track = makeTrack({ title: "Original Title" });
    await repository.putTracks([track]);
    useLibraryStore.setState({ tracks: [track], status: "ready" });
    render(<MemoryRouter><LibraryPage /></MemoryRouter>);

    const filter = screen.getByRole("searchbox", { name: "Filter songs" });
    fireEvent.change(filter, { target: { value: "original title" } });
    fireEvent.click(screen.getByRole("button", { name: "More actions for Original Title" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit metadata" }));
    const dialog = within(screen.getByRole("dialog", { name: "Edit metadata" }));
    fireEvent.change(dialog.getByLabelText(/track title/i), { target: { value: "Edited Title" } });
    fireEvent.change(dialog.getByLabelText("Album"), { target: { value: "Edited Album" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await repository.getTrack(track.id)).toMatchObject({ title: "Edited Title", album: "Edited Album", fileName: track.fileName });
    expect(screen.queryByRole("listitem")).toBeNull();
    fireEvent.change(filter, { target: { value: "edited album" } });
    expect(screen.getByRole("listitem", { name: /Play Edited Title/ })).toBeTruthy();
    fireEvent.change(filter, { target: { value: "" } });
  });

  it("selects a range with modifiers and confirms batch removal", async () => {
    const tracks = Array.from({ length: 24 }, (_, index) => makeTrack({
      id: `selection-${index}`, title: `Track ${index + 1}`,
    }));
    const currentTrackId = usePlaybackStore.getState().currentTrackId;
    const removal = vi.spyOn(useLibraryStore.getState(), "removeTracks");
    await repository.putTracks(tracks);
    useLibraryStore.setState({ tracks, status: "ready" });
    render(<MemoryRouter><LibraryPage /></MemoryRouter>);

    fireEvent.click(screen.getByRole("listitem", { name: /^Play Track 1 by/ }), { ctrlKey: true });
    fireEvent.click(screen.getByRole("listitem", { name: /^Select Track 24 by/ }), { shiftKey: true });
    const group = within(screen.getByRole("group", { name: "Selected tracks" }));
    expect(group.getByRole("status").textContent).toBe("24 selected");
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(24);
    expect(usePlaybackStore.getState().currentTrackId).toBe(currentTrackId);
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter songs" }), { target: { value: "Track 2" } });
    expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(6);
    fireEvent.click(group.getByRole("button", { name: "Select all matching" }));
    expect(group.getByRole("status").textContent).toBe("6 selected");
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter songs" }), { target: { value: "" } });
    fireEvent.click(group.getByRole("button", { name: "Select all matching" }));
    fireEvent.click(group.getByRole("button", { name: "Like" }));
    await waitFor(async () => {
      expect((await repository.listTracks()).every((track) => track.isLiked)).toBe(true);
    }, { timeout: 5000 });
    fireEvent.click(group.getByRole("button", { name: "Unlike" }));
    await waitFor(async () => expect((await repository.listTracks()).every((track) => !track.isLiked)).toBe(true));
    fireEvent.click(group.getByRole("button", { name: "Remove from library" }));
    const dialog = within(screen.getByRole("dialog", { name: "Remove from library?" }));
    expect(dialog.getByText(/original audio file.*never deleted/i)).toBeTruthy();
    try {
      await act(async () => {
        fireEvent.click(dialog.getByRole("button", { name: "Remove" }));
        expect(removal).toHaveBeenCalledWith(tracks.map((track) => track.id));
        await removal.mock.results[0].value;
      });
      expect(screen.getByText("Your library is empty")).toBeTruthy();
      expect(await repository.listTracks()).toEqual([]);
    } finally {
      removal.mockRestore();
    }
  });

  it("preserves manually assigned artwork through automatic writes and cleanup", async () => {
    const track = makeTrack();
    await repository.putTracks([track]);
    const manual = new Blob(["manual image bytes"]);
    await repository.putTrackWithFiles(track, { artwork: manual }, (current) => ({ ...current, customArtwork: true }), true);
    expect(await repository.putArtwork(track.id, new Blob(["automatic image bytes"]))).toBe(false);
    await repository.deleteArtwork(track.id);
    expect(await (await repository.getArtwork(track.id))?.text()).toBe("manual image bytes");
    expect((await repository.getTrack(track.id))?.customArtwork).toBe(true);
    useLibraryStore.setState({ tracks: [(await repository.getTrack(track.id))!] });
    await useLibraryStore.getState().resetTrackArtwork(track.id);
    expect(await repository.getArtwork(track.id)).toBeUndefined();
    expect((await repository.getTrack(track.id))?.customArtwork).toBe(false);
  });

  it("restores the Library scroll position after leaving and returning", () => {
    useLibraryStore.setState({ tracks: [makeTrack()], status: "ready" });
    render(
      <MemoryRouter initialEntries={["/library"]}>
        <Link to="/">Home</Link>
        <Link to="/library">Library</Link>
        <main id="main-content">
          <Routes>
            <Route path="/" element={<h1>Home</h1>} />
            <Route path="/library" element={<LibraryPage />} />
          </Routes>
        </main>
      </MemoryRouter>,
    );
    const main = screen.getByRole("main");
    main.scrollTop = 480;
    fireEvent.scroll(main);
    fireEvent.click(screen.getByRole("link", { name: "Home" }));
    main.scrollTop = 0;
    fireEvent.scroll(main);
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    expect(main.scrollTop).toBe(480);
    main.scrollTop = 0;
    fireEvent.scroll(main);
  });

  it("repairs a Windows track in place only after Save", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const track = makeTrack({ title: "Kali Uchis", artist: "Moonlight", isLiked: true, playCount: 7, lastPlayedAt: 42 });
    const playlist = { id: "p1", name: "Favorites", description: "", trackIds: [track.id], createdAt: 1, updatedAt: 1 };
    await repository.putTracks([track]);
    await repository.putPlaylist(playlist);
    useLibraryStore.setState({ tracks: [track], playlists: [playlist] });
    render(<LibraryMetadataSection />);

    fireEvent.click(screen.getByRole("button", { name: "Edit metadata for Kali Uchis" }));
    fireEvent.change(screen.getByLabelText(/Track title/i), { target: { value: "Moonlight" } });
    fireEvent.change(screen.getByLabelText("Artist"), { target: { value: "Kali Uchis" } });
    expect(useLibraryStore.getState().tracks[0]).toMatchObject({ title: "Kali Uchis", artist: "Moonlight" });
    const previousLyrics = { ...useLyricsStore.getState() };
    const resetLyrics = vi.spyOn(useLyricsStore.getState(), "resetForTrackChange");
    useLyricsStore.setState({ trackId: track.id, status: "not-found" });
    try {
      fireEvent.click(screen.getByRole("button", { name: /save/i }));
      await screen.findByText("Saved to this device.");
      expect(resetLyrics).toHaveBeenCalledWith(track.id);
      expect(useLyricsStore.getState()).toMatchObject({ trackId: track.id, status: "idle" });
    } finally {
      resetLyrics.mockRestore();
      useLyricsStore.setState(previousLyrics);
    }
    expect(useLibraryStore.getState().tracks[0]).toMatchObject({ title: "Moonlight", artist: "Kali Uchis" });
    expect(await repository.getTrack(track.id)).toMatchObject({
      ...track, title: "Moonlight", artist: "Kali Uchis", updatedAt: expect.any(Number),
    });
    expect(await repository.listPlaylists()).toEqual([playlist]);
  });

  it("handles empty library state gracefully", () => {
    render(<LibraryMetadataSection />);
    expect(screen.getByText("Your library is empty")).toBeTruthy();
    expect(screen.getByText(/Import audio files to view and edit track metadata/)).toBeTruthy();
  });

  it("displays all tracks in the library with their metadata and local save badge", () => {
    const track1 = makeTrack({ id: "t1", title: "Track One", artist: "Artist One" });
    const track2 = makeTrack({ id: "t2", title: "Track Two", artist: "Artist Two", description: "Personal favorite" });
    useLibraryStore.setState({ tracks: [track1, track2] });

    render(<LibraryMetadataSection />);

    expect(screen.getByText("Track One")).toBeTruthy();
    expect(screen.getByText("Track Two")).toBeTruthy();
    expect(screen.getByText(/Personal favorite/)).toBeTruthy();
    expect(screen.getAllByText("Local")).toHaveLength(2);
  });

  it("provides search to find tracks by title case-insensitively", () => {
    const track1 = makeTrack({ id: "t1", title: "Stairway to Heaven" });
    const track2 = makeTrack({ id: "t2", title: "Hotel California" });
    useLibraryStore.setState({ tracks: [track1, track2] });

    render(<LibraryMetadataSection />);

    const searchInput = screen.getByLabelText("Search tracks by title");
    fireEvent.change(searchInput, { target: { value: "stairway" } });

    expect(screen.getByText("Stairway to Heaven")).toBeTruthy();
    expect(screen.queryByText("Hotel California")).toBeNull();

    // Search with no results
    fireEvent.change(searchInput, { target: { value: "nonexistent" } });
    expect(screen.getByText("No tracks found")).toBeTruthy();
    expect(screen.getByText(/No track titles match “nonexistent”/)).toBeTruthy();
  });

  it("persists title, artist and independent optional notes across a library restart", async () => {
    const track = makeTrack({ id: "stable-123", title: "Original Song", description: "Old Note", fileName: "original.mp3" });
    await repository.putTracks([track]);
    useLibraryStore.setState({ tracks: [track] });

    await repository.putAudioBlob(track.id, new Blob(["original audio"], { type: track.mimeType }));
    const view = render(<LibraryMetadataSection />);

    // Click Edit button
    const editBtn = screen.getByLabelText("Edit metadata for Original Song");
    fireEvent.click(editBtn);

    // Verify stable ID is displayed and filename is presented as read-only / untouched
    expect(screen.getByText("stable-123")).toBeTruthy();
    expect(screen.getByText(/original\.mp3/)).toBeTruthy();
    expect(screen.getByText(/\(untouched\)/)).toBeTruthy();

    // Inputs are visible
    const titleInput = screen.getByLabelText(/Track Title/);
    const artistInput = screen.getByLabelText("Artist");
    const descInput = screen.getByLabelText(/Description \/ Notes/);

    expect((titleInput as HTMLInputElement).value).toBe("Original Song");
    expect((artistInput as HTMLInputElement).value).toBe("Queen");
    expect((descInput as HTMLTextAreaElement).value).toBe("Old Note");

    // Modify fields
    fireEvent.change(titleInput, { target: { value: "Édition spéciale" } });
    fireEvent.change(artistInput, { target: { value: "Beyoncé" } });
    fireEvent.change(descInput, { target: { value: "" } });

    // Submit
    const saveBtn = screen.getByRole("button", { name: "Save changes" });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByText(/Saved to this device/)).toBeTruthy();
    });

    // Verify stored track in IndexedDB and Zustand store
    const expected = { id: track.id, title: "Édition spéciale", artist: "Beyoncé", description: "", fileName: track.fileName };
    expect(useLibraryStore.getState().tracks[0]).toMatchObject(expected);

    view.unmount();
    useLibraryStore.setState({ tracks: [] });
    resetDBConnection();
    await useLibraryStore.getState().init();
    expect(useLibraryStore.getState().tracks[0]).toMatchObject({ ...expected, metadataEdited: true });
    expect(await (await repository.getAudioBlob(track.id))?.text()).toBe("original audio");
  });

  it("updates all mounted track views from one save while playback continues", async () => {
    const track = makeTrack({ id: "playing", lastPlayedAt: 1000, isLiked: true, description: undefined });
    await repository.putTracks([track]);
    useLibraryStore.setState({
      status: "ready",
      tracks: [track],
      trackStats: {},
      playlists: [{ id: "mix", name: "Mix", description: "", trackIds: [track.id], createdAt: 1, updatedAt: 1 }],
    });
    const before = usePlaybackStore.getState();
    const playback = {
      currentTrackId: track.id,
      currentTimeMs: 30_000,
      durationMs: track.durationMs,
      isPlaying: true,
      status: "ready" as const,
      queueTrackIds: [track.id],
      queueIndex: 0,
    };
    usePlaybackStore.setState(playback);
    const noop = () => undefined;
    const view = render(
      <MemoryRouter initialEntries={["/playlists/mix"]}>
        <div data-testid="library"><TrackActionsProvider><LibraryPage /></TrackActionsProvider></div>
        <div data-testid="mini"><MiniPlayer onToggleQueue={noop} queueOpen /></div>
        <div data-testid="now"><NowPlayingPage /></div>
        <div data-testid="playlist">
          <Routes><Route path="/playlists/:id" element={<PlaylistDetailPage />} /></Routes>
        </div>
        <div data-testid="queue"><QueuePanel open onClose={noop} /></div>
        <div data-testid="recent"><RecentPage /></div>
        <div data-testid="liked"><LikedPage /></div>
        <CommandPalette open musicOnly onClose={noop} queueOpen onToggleQueue={noop} onOpenCreatePlaylist={noop} />
        <LibraryMetadataSection />
      </MemoryRouter>,
    );

    try {
      const search = within(screen.getByRole("dialog", { name: "Search" }));
      const searchInput = search.getByRole("combobox");
      fireEvent.change(searchInput, { target: { value: track.artist } });
      expect(search.getByText(track.title)).toBeTruthy();

      fireEvent.click(screen.getByLabelText(`Edit metadata for ${track.title}`));
      fireEvent.change(screen.getByLabelText(/Track Title/), { target: { value: "Version spéciale" } });
      fireEvent.change(screen.getByLabelText("Artist"), { target: { value: "Beyoncé" } });
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await waitFor(() => {
        expect(useLibraryStore.getState().tracks[0]).toMatchObject({ title: "Version spéciale", artist: "Beyoncé" });
      }, { timeout: 5000 });

      for (const surface of ["library", "mini", "now", "playlist", "queue", "recent", "liked"]) {
        const region = within(screen.getByTestId(surface));
        expect(region.getAllByText("Version spéciale").length).toBeGreaterThan(0);
        expect(region.getAllByText("Beyoncé").length).toBeGreaterThan(0);
        expect(region.queryByText(track.title)).toBeNull();
      }

      expect(search.queryByText(track.title)).toBeNull();
      fireEvent.change(searchInput, { target: { value: "beyonce" } });
      expect(search.getByText("Version spéciale")).toBeTruthy();
      expect(search.getByText(/^Beyoncé/)).toBeTruthy();
      expect(usePlaybackStore.getState()).toMatchObject(playback);
    } finally {
      view.unmount();
      usePlaybackStore.setState(before);
    }
  });

  it("cancels editing without saving changes", () => {
    const track = makeTrack({ id: "t-cancel", title: "Unchanged Song" });
    useLibraryStore.setState({ tracks: [track] });

    render(<LibraryMetadataSection />);

    fireEvent.click(screen.getByLabelText("Edit metadata for Unchanged Song"));

    const titleInput = screen.getByLabelText(/Track Title/);
    fireEvent.change(titleInput, { target: { value: "Discarded Change" } });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // Editor is closed, original title persists
    expect(screen.getByText("Unchanged Song")).toBeTruthy();
    expect(screen.queryByLabelText(/Track Title/)).toBeNull();
  });

  it("shows synced status when cloud synchronization succeeds", async () => {
    authState.status = "authenticated";
    authState.user = { email: "user@example.com" };
    useCloudStore.setState({ status: "authenticated", user: { email: "user@example.com" } as never });
    mockSyncTrackMetadata.mockResolvedValueOnce(undefined);

    const track = makeTrack({ id: "t-cloud-sync", title: "Cloud Song" });
    await repository.putTracks([track]);
    useLibraryStore.setState({ tracks: [track] });

    render(<LibraryMetadataSection />);

    fireEvent.click(screen.getByLabelText("Edit metadata for Cloud Song"));
    const titleInput = screen.getByLabelText(/Track Title/);
    fireEvent.change(titleInput, { target: { value: "Synced Cloud Song" } });

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(screen.getByText("Saved locally and synced with cloud.")).toBeTruthy();
    });

    expect(mockSyncTrackMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t-cloud-sync", title: "Synced Cloud Song" }),
    );
  });

  it("handles cloud synchronization failure by retaining local changes and queueing for retry", async () => {
    authState.status = "authenticated";
    authState.user = { email: "user@example.com" };
    useCloudStore.setState({ status: "authenticated", user: { email: "user@example.com" } as never });
    mockSyncTrackMetadata.mockRejectedValueOnce(new Error("Supabase network error"));

    const track = makeTrack({ id: "t-fail", title: "Network Failing Track" });
    await repository.putTracks([track]);
    useLibraryStore.setState({ tracks: [track] });

    render(<LibraryMetadataSection />);

    fireEvent.click(screen.getByLabelText("Edit metadata for Network Failing Track"));
    const titleInput = screen.getByLabelText(/Track Title/);
    fireEvent.change(titleInput, { target: { value: "Locally Saved Track" } });

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(screen.getByText(/Saved locally\. Cloud sync failed and is queued for retry/)).toBeTruthy();
    });

    // Local changes are retained
    const local = await repository.getTrack("t-fail");
    expect(local?.title).toBe("Locally Saved Track");

    // Queued retry buttons are rendered (in banner and in editor card)
    expect(screen.getAllByRole("button", { name: /Retry sync/ }).length).toBeGreaterThanOrEqual(1);
  });

  it("displays pending banner and allows retrying all queued metadata changes", async () => {
    await repository.putPendingMetadataSync({
      trackId: "t-queued",
      title: "Queued Track",
      description: "Note",
      queuedAt: Date.now(),
      lastError: "Offline",
    });

    const track = makeTrack({ id: "t-queued", title: "Queued Track" });
    await repository.putTracks([track]);
    useLibraryStore.setState({ tracks: [track] });

    render(<LibraryMetadataSection />);

    await waitFor(() => {
      expect(screen.getByText(/1 track has metadata edits queued for cloud sync/)).toBeTruthy();
    });

    const retryAllBtn = screen.getByRole("button", { name: "Retry sync" });
    fireEvent.click(retryAllBtn);

    await waitFor(() => {
      expect(mockRetryPending).toHaveBeenCalled();
    });
  });
});
