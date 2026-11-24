import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { render, screen } from "@testing-library/react";
import { HomePage } from "./HomePage";
import { useLibraryStore } from "../../stores/libraryStore";
import type { Track } from "../../types";

function makeTrack(index: number): Track {
  return {
    id: `track-${index}`,
    title: `Song ${index}`,
    artist: "Artist",
    album: "",
    trackNumber: null,
    albumTrackCount: null,
    durationMs: 180000,
    fileName: `track-${index}.mp3`,
    fileSize: 10,
    mimeType: "audio/mpeg",
    addedAt: index,
    lastPlayedAt: null,
    playCount: 0,
    isLiked: false,
    availability: "available",
    accessMode: "stored-copy",
    fingerprint: null,
    metadataFromFilename: false,
  };
}

function seedLibrary(count: number) {
  useLibraryStore.setState({
    tracks: Array.from({ length: count }, (_, index) => makeTrack(index)),
    trackStats: {},
    playlists: [],
    status: "ready",
    loadError: null,
  });
}

describe("HomePage import actions", () => {
  beforeEach(() => {
    // Artwork lookups must stay offline and deterministic.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network disabled for tests")));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([1, 4])("shows Import music and Folder with %s tracks", (count) => {
    seedLibrary(count);
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: /import music/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /folder/i })).toBeTruthy();
  });

  it.each([5, 12])("hides both import actions with %s tracks", (count) => {
    seedLibrary(count);
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: /import music/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /folder/i })).toBeNull();
  });
});
