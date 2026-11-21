import { beforeEach, describe, expect, it, vi } from "vitest";
import { useLibraryStore } from "./libraryStore";
import { repository } from "../services/indexeddb/LibraryRepository";
import type { Track } from "../types";

/**
 * Regression tests for the Phase 8C follow-up investigation: startup
 * availability revalidation used to gate `status: "ready"` behind a
 * per-track storage scan that scaled with the whole library, leaving the
 * app on the loading skeleton indefinitely. `ready` must be committed from
 * the persisted data immediately, with revalidation applied afterwards.
 */

const revalidateAccess = vi.hoisted(() => vi.fn<() => Promise<Map<string, Track["availability"]>>>());

vi.mock("../services/file-access/FileAccessService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/file-access/FileAccessService")>()),
  revalidateAccess,
}));

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "reval-track",
    title: "Revalidation Song",
    artist: "Tester",
    album: "",
    trackNumber: null,
    albumTrackCount: null,
    durationMs: 120000,
    fileName: "reval.mp3",
    fileSize: 10,
    mimeType: "audio/mpeg",
    addedAt: Date.now(),
    lastPlayedAt: null,
    playCount: 0,
    isLiked: false,
    availability: "available",
    accessMode: "stored-copy",
    fingerprint: null,
    metadataFromFilename: false,
    ...overrides,
  };
}

describe("libraryStore startup revalidation (Phase 8C follow-up)", () => {
  beforeEach(async () => {
    revalidateAccess.mockReset();
    await repository.clearAllData();
    useLibraryStore.setState({
      tracks: [],
      playlists: [],
      status: "loading",
      loadError: null,
      startupRevalidation: null,
    });
  });

  it("commits ready from persisted data even when revalidation never resolves", async () => {
    const track = makeTrack();
    await repository.putTracks([track]);
    await repository.putPlaylist({ id: "p1", name: "Mix", description: "", trackIds: [track.id], createdAt: 1, updatedAt: 1 });

    // Never-settling revalidation: the reported production condition. The
    // pre-fix init awaited it before committing `ready`, so the app sat on
    // the loading skeleton indefinitely.
    revalidateAccess.mockReturnValue(new Promise(() => undefined));

    await useLibraryStore.getState().init();

    const state = useLibraryStore.getState();
    expect(state.status).toBe("ready");
    expect(state.tracks.map((item) => item.id)).toEqual([track.id]);
    expect(state.playlists).toHaveLength(1);
    expect(state.startupRevalidation).not.toBeNull();
  });

  it("applies availability corrections in the background and persists them", async () => {
    const moved = makeTrack({ id: "moved-track", accessMode: "handle" });
    const stable = makeTrack({ id: "stable-track" });
    await repository.putTracks([moved, stable]);
    let resolveRevalidation: (updates: Map<string, Track["availability"]>) => void = () => undefined;
    revalidateAccess.mockImplementation(
      () => new Promise<Map<string, Track["availability"]>>((resolve) => { resolveRevalidation = resolve; }),
    );

    await useLibraryStore.getState().init();
    expect(useLibraryStore.getState().status).toBe("ready");
    expect(useLibraryStore.getState().tracks.find((item) => item.id === moved.id)?.availability).toBe("available");

    resolveRevalidation(new Map([["moved-track", "missing"]]));
    await useLibraryStore.getState().startupRevalidation;

    expect(useLibraryStore.getState().tracks.find((item) => item.id === moved.id)?.availability).toBe("missing");
    expect(useLibraryStore.getState().tracks.find((item) => item.id === stable.id)?.availability).toBe("available");
    const persisted = await repository.getTrack("moved-track");
    expect(persisted?.availability).toBe("missing");
  });

  it("does not overwrite availability changed after ready", async () => {
    const track = makeTrack({ id: "user-changed" });
    await repository.putTracks([track]);
    let resolveRevalidation: (updates: Map<string, Track["availability"]>) => void = () => undefined;
    revalidateAccess.mockImplementation(
      () => new Promise<Map<string, Track["availability"]>>((resolve) => { resolveRevalidation = resolve; }),
    );

    await useLibraryStore.getState().init();

    // A user action changes availability while revalidation is in flight.
    useLibraryStore.setState({
      tracks: useLibraryStore.getState().tracks.map((item) =>
        item.id === track.id ? { ...item, availability: "broken" } : item,
      ),
    });

    resolveRevalidation(new Map([[track.id, "missing"]]));
    await useLibraryStore.getState().startupRevalidation;

    expect(useLibraryStore.getState().tracks[0].availability).toBe("broken");
  });

  it("keeps the library ready when revalidation rejects", async () => {
    const track = makeTrack();
    await repository.putTracks([track]);
    revalidateAccess.mockRejectedValue(new Error("storage probe failed"));

    await useLibraryStore.getState().init();
    await useLibraryStore.getState().startupRevalidation;

    const state = useLibraryStore.getState();
    expect(state.status).toBe("ready");
    expect(state.loadError).toBeNull();
    expect(state.tracks).toHaveLength(1);
  });
});
