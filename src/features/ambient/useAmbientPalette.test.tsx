import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAmbientPalette } from "./useAmbientPalette";
import type { Track } from "../../types";
import type { AmbientPalette } from "../lyrics/palette";

vi.mock("../../components/Artwork", () => ({
  useArtworkUrl: () => "blob:test-artwork-url",
}));

vi.mock("../lyrics/palette", () => ({
  getTrackPaletteKey: (track: Track | null | undefined) => track?.id ?? "none",
  getAmbientCachedPalette: vi.fn(),
  setAmbientCachedPalette: vi.fn(),
  extractAmbientPaletteFromImageUrl: vi.fn(),
  createFallbackAmbientPalette: (coverKey: string) => ({
    coverKey,
    category: "fallback",
    base: "hsl(240, 5%, 9%)",
    baseHsl: { h: 240, s: 0.05, l: 0.09 },
    pools: [],
  }),
}));

import {
  createFallbackAmbientPalette,
  extractAmbientPaletteFromImageUrl,
  getAmbientCachedPalette,
} from "../lyrics/palette";

const mockedExtract = vi.mocked(extractAmbientPaletteFromImageUrl);
const mockedGetCached = vi.mocked(getAmbientCachedPalette);

function makePalette(coverKey: string, hue: number): AmbientPalette {
  return {
    coverKey,
    category: "saturated",
    base: `hsl(${hue}, 40%, 9%)`,
    baseHsl: { h: hue, s: 0.4, l: 0.09 },
    pools: [{ h: hue, s: 0.5, l: 0.2, x: 30, y: 30, rx: 46, ry: 34 }],
  };
}

function makeTrack(id: string): Track {
  return {
    id,
    title: id,
    artist: "",
    album: "",
    trackNumber: null,
    albumTrackCount: null,
    durationMs: null,
    fileName: `${id}.mp3`,
    fileSize: 1,
    mimeType: "audio/mpeg",
    addedAt: 0,
    lastPlayedAt: null,
    playCount: 0,
    isLiked: false,
    availability: "available",
    accessMode: "stored-copy",
    fingerprint: null,
    metadataFromFilename: false,
  };
}

describe("useAmbientPalette", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the neutral fallback and never extracts while disabled", () => {
    const { result } = renderHook(() => useAmbientPalette(makeTrack("t1"), false));
    expect(result.current.category).toBe("fallback");
    expect(result.current.pools).toEqual([]);
    expect(mockedExtract).not.toHaveBeenCalled();
    expect(mockedGetCached).not.toHaveBeenCalled();
  });

  it("applies a cached palette synchronously without re-extracting", () => {
    const cached = makePalette("t1", 220);
    mockedGetCached.mockReturnValue(cached);

    const { result } = renderHook(() => useAmbientPalette(makeTrack("t1"), true));
    expect(result.current).toEqual(cached);
    expect(mockedExtract).not.toHaveBeenCalled();
  });

  it("debounces extraction and applies the resolved palette", async () => {
    vi.useFakeTimers();
    try {
      mockedGetCached.mockReturnValue(undefined);
      const resolved = makePalette("t1", 30);
      mockedExtract.mockResolvedValue(resolved);

      const { result } = renderHook(() => useAmbientPalette(makeTrack("t1"), true));
      expect(result.current.category).toBe("fallback");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(mockedExtract).toHaveBeenCalledTimes(1);
      expect(mockedExtract).toHaveBeenCalledWith("blob:test-artwork-url", "t1", "t1");
      expect(result.current).toEqual(resolved);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores stale extraction results after the track changed", async () => {
    vi.useFakeTimers();
    try {
      mockedGetCached.mockReturnValue(undefined);
      const stalePalette = makePalette("t1", 30);
      const freshPalette = makePalette("t2", 120);
      let resolveStale: (value: AmbientPalette) => void = () => undefined;
      mockedExtract.mockImplementationOnce(
        () =>
          new Promise<AmbientPalette>((resolve) => {
            resolveStale = resolve;
          }),
      );
      mockedExtract.mockImplementationOnce(async () => freshPalette);

      const { result, rerender } = renderHook(
        ({ track }: { track: Track }) => useAmbientPalette(track, true),
        { initialProps: { track: makeTrack("t1") } },
      );

      // The first track's (unresolving) extraction fires, THEN the track
      // changes — its result must land after the cleanup and be ignored.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      rerender({ track: makeTrack("t2") });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      resolveStale(stalePalette);
      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current).toEqual(freshPalette);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts from the shared fallback factory shape", () => {
    const fb = createFallbackAmbientPalette("k");
    expect(fb.pools).toEqual([]);
    expect(fb.category).toBe("fallback");
  });
});
