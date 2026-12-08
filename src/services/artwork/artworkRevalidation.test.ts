import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { repository } from "../indexeddb/LibraryRepository";
import type { Track } from "../../types";
import {
  __resetArtworkCacheForTests,
  loadArtworkUrl,
  pendingArtwork,
  reloadMissingArtwork,
  setCachedArtworkForTrack,
  subscribeArtwork,
  upgradeArtworkToPersisted,
} from "./artworkCache";
import { reloadMismatchedArtwork } from "./artworkRevalidation";
import { getArtworkCacheKey } from "./artworkService";
import { __configureItunesForTests } from "./itunesClient";

const savedTrack = (id: string, extra: Partial<Track> = {}): Track => ({
  id, title: "Blow", artist: "Kesha", album: "Cannibal", durationMs: 220_000,
  fileName: "Kurtis Blow - Kingdom Blow.mp3", fileSize: 100, mimeType: "audio/mpeg",
  fingerprint: null, trackNumber: null, albumTrackCount: null, addedAt: 1, lastPlayedAt: null,
  playCount: 0, isLiked: false, availability: "available", accessMode: "stored-copy",
  metadataFromFilename: false, ...extra,
});

const image = (byte: number) => new Blob([new Uint8Array(128).fill(byte)], { type: "image/jpeg" });
const wrongArtwork = image(1);
const rightArtwork = image(2);
const wrong = {
  trackId: 1, trackName: "Blow", artistName: "Kurtis Blow", collectionName: "Kingdom Blow",
  artworkUrl100: "https://is1-ssl.mzstatic.com/image/thumb/wrong/100x100bb.jpg", trackTimeMillis: 220_000,
};
const right = {
  trackId: 2, trackName: "Blow", artistName: "Ke$ha", collectionName: "Cannibal",
  artworkUrl100: "https://is1-ssl.mzstatic.com/image/thumb/right/100x100bb.jpg", trackTimeMillis: 220_000,
};
const searchResponse = (results = [wrong, right]) => Response.json({ results });

describe("Reload mismatched artwork", () => {
  beforeEach(async () => {
    await repository.clearAllData();
    localStorage.clear();
    __resetArtworkCacheForTests();
    __configureItunesForTests({ rateLimitMs: 0, retryDelayMs: 0 });
    vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => ({
      color: new Uint8Array(await blob.arrayBuffer())[0] * 32,
      close: vi.fn(),
    })));
    let color = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      clearRect: vi.fn(),
      drawImage: (bitmap: { color: number }) => { color = bitmap.color; },
      getImageData: () => ({ data: new Uint8ClampedArray(24 * 24 * 4).fill(color) }),
    } as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses the latest saved edit, bypasses stale cache, saves the correction, and refreshes mounted artwork", async () => {
    const old = savedTrack("edited", { artist: "Kurtis Blow", album: "Kingdom Blow" });
    await repository.putTrackWithFiles(old, { artwork: wrongArtwork });
    await repository.updateTrack(old.id, { artist: "Kesha", album: "Cannibal", metadataEdited: true });
    const cacheKey = `artwork_cache_v1:${getArtworkCacheKey(old)}`;
    localStorage.setItem(cacheKey, JSON.stringify({ url: wrong.artworkUrl100, timestamp: Date.now() }));
    const fetch = vi.fn(async (input: string) => input.includes("itunes.apple.com")
      ? searchResponse()
      : new Response(rightArtwork));
    vi.stubGlobal("fetch", fetch);
    const listener = vi.fn();
    const unsubscribe = subscribeArtwork(old.id, listener);

    expect(await reloadMismatchedArtwork([old])).toMatchObject({ scanned: 1, corrected: 1 });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      expect.stringContaining("term=Kesha%20Blow"),
      right.artworkUrl100.replace("100x100", "600x600"),
    ]);
    expect(localStorage.getItem(cacheKey)).toBeNull();
    expect(listener).toHaveBeenCalledWith(expect.stringMatching(/^blob:/));
    unsubscribe();
    __resetArtworkCacheForTests();
    expect(await loadArtworkUrl(old.id)).toMatch(/^blob:/);
    expect(new Uint8Array(await (await repository.getArtwork(old.id))!.arrayBuffer())[0]).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("preserves a confirmed cover and a custom cover, and leaves a title-only match inconclusive", async () => {
    const correct = savedTrack("correct");
    const custom = savedTrack("custom", { customArtwork: true });
    const unknown = savedTrack("unknown", { title: "Another Blow" });
    const missing = savedTrack("missing");
    await repository.putTrackWithFiles(correct, { artwork: rightArtwork });
    await repository.putTrackWithFiles(custom, { artwork: wrongArtwork });
    await repository.putTrackWithFiles(unknown, { artwork: wrongArtwork });
    await repository.putTracks([missing]);
    const fetch = vi.fn(async (input: string) => {
      if (input.includes("Another")) return searchResponse([{ ...wrong, trackName: unknown.title }]);
      return input.includes("itunes.apple.com") ? searchResponse() : new Response(rightArtwork);
    });
    vi.stubGlobal("fetch", fetch);
    const write = vi.spyOn(repository, "putArtwork");

    expect(await reloadMismatchedArtwork([correct, custom, unknown, missing])).toMatchObject({
      total: 3, scanned: 3, preserved: 2, inconclusive: 1, corrected: 0,
    });
    expect(write).not.toHaveBeenCalled();
    expect(fetch.mock.calls.filter(([url]) => url.includes("itunes.apple.com"))).toHaveLength(2);
    expect(fetch.mock.calls.filter(([url]) => url.includes("/recording?"))).toHaveLength(1);
  });

  it.each([429, 503])("retries an HTTP %s with bounded attempts and keeps existing bytes", async (status) => {
    const track = savedTrack(`http-${status}`);
    await repository.putTrackWithFiles(track, { artwork: wrongArtwork });
    const fetch = vi.fn(async (_url: string) => new Response(null, { status }));
    vi.stubGlobal("fetch", fetch);

    expect(await reloadMismatchedArtwork([track])).toMatchObject({
      scanned: 1, providerFailures: 1, corrected: 0,
      diagnostics: [{ reason: expect.stringContaining(String(status)) }],
    });
    expect(fetch.mock.calls.filter(([url]) => url.includes("itunes.apple.com"))).toHaveLength(2);
    expect(fetch.mock.calls.filter(([url]) => url.includes("/recording?"))).toHaveLength(2);
    expect(new Uint8Array(await (await repository.getArtwork(track.id))!.arrayBuffer())[0]).toBe(1);
  });

  it("keeps existing artwork if the replacement could not be saved", async () => {
    const track = savedTrack("write-fails");
    await repository.putTrackWithFiles(track, { artwork: wrongArtwork });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => input.includes("itunes.apple.com")
      ? searchResponse()
      : new Response(rightArtwork)));
    vi.spyOn(repository, "putArtwork").mockRejectedValueOnce(new Error("disk full"));

    expect(await reloadMismatchedArtwork([track])).toMatchObject({
      scanned: 1, inconclusive: 1, corrected: 0,
      diagnostics: [{ reason: expect.stringMatching(/save/i) }],
    });
    expect(new Uint8Array(await (await repository.getArtwork(track.id))!.arrayBuffer())[0]).toBe(1);
  });

  it("keeps a correct alternate cover for the same recording", async () => {
    const track = savedTrack("alternate");
    const alternate = { ...right, collectionName: "Blow - EP", artworkUrl100: right.artworkUrl100.replace("/right/", "/ep/") };
    await repository.putTrackWithFiles(track, { artwork: image(3) });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.includes("itunes.apple.com")) return searchResponse([alternate, right]);
      return new Response(input.includes("/ep/") ? image(3) : rightArtwork);
    }));
    expect(await reloadMismatchedArtwork([track])).toMatchObject({ scanned: 1, preserved: 1, corrected: 0 });
    expect(new Uint8Array(await (await repository.getArtwork(track.id))!.arrayBuffer())[0]).toBe(3);
  });

  it("preserves the existing image when its saved release is unavailable", async () => {
    const track = savedTrack("other-release", { album: "Rare release" });
    await repository.putTrackWithFiles(track, { artwork: wrongArtwork });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => input.includes("itunes.apple.com")
      ? searchResponse()
      : new Response(rightArtwork)));
    expect(await reloadMismatchedArtwork([track])).toMatchObject({
      corrected: 0, inconclusive: 1,
      diagnostics: [{ reason: expect.stringMatching(/saved album/i) }],
    });
    expect(new Uint8Array(await (await repository.getArtwork(track.id))!.arrayBuffer())[0]).toBe(1);
  });

  it("preserves the existing cover when it cannot be compared reliably", async () => {
    const track = savedTrack("comparison-failed");
    await repository.putTrackWithFiles(track, { artwork: wrongArtwork });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => input.includes("itunes.apple.com")
      ? searchResponse()
      : new Response(rightArtwork)));
    // The replacement decodes first in the existing image validator.
    vi.mocked(createImageBitmap).mockReset()
      .mockResolvedValueOnce({ close: vi.fn() } as unknown as ImageBitmap)
      .mockRejectedValueOnce(new Error("unreadable current image"));
    expect(await reloadMismatchedArtwork([track])).toMatchObject({
      corrected: 0, inconclusive: 1,
      diagnostics: [{ reason: expect.stringMatching(/could not be compared/i) }],
    });
    expect(new Uint8Array(await (await repository.getArtwork(track.id))!.arrayBuffer())[0]).toBe(1);
  });

  it("keeps the corrected bytes when an older background download finishes later", async () => {
    const track = savedTrack("stale-request");
    const oldUrl = wrong.artworkUrl100;
    await repository.putTrackWithFiles(track, { artwork: wrongArtwork });
    let finishStaleDownload!: (response: Response) => void;
    const staleDownload = new Promise<Response>((resolve) => { finishStaleDownload = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input === oldUrl) return staleDownload;
      return input.includes("itunes.apple.com") ? searchResponse() : new Response(rightArtwork);
    }));
    setCachedArtworkForTrack(track.id, oldUrl);
    upgradeArtworkToPersisted(track.id, oldUrl);
    const pending = pendingArtwork(track.id);
    expect(pending).toBeDefined();

    expect(await reloadMismatchedArtwork([track])).toMatchObject({ corrected: 1 });
    finishStaleDownload(new Response(wrongArtwork));
    await pending;
    expect(new Uint8Array(await (await repository.getArtwork(track.id))!.arrayBuffer())[0]).toBe(2);
  });

  it("refuses to save a correction after another metadata edit", async () => {
    const track = savedTrack("changed-during-scan");
    await repository.putTrackWithFiles(track, { artwork: wrongArtwork });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.includes("itunes.apple.com")) return searchResponse();
      await repository.updateTrack(track.id, { artist: "Another Artist", updatedAt: 42 });
      return new Response(rightArtwork);
    }));

    expect(await reloadMismatchedArtwork([track])).toMatchObject({
      corrected: 0, inconclusive: 1, diagnostics: [{ reason: expect.stringMatching(/track changed/i) }],
    });
    expect(new Uint8Array(await (await repository.getArtwork(track.id))!.arrayBuffer())[0]).toBe(1);
  });

  it("retains artwork installed by a concurrent import with the same metadata", async () => {
    const track = savedTrack("reimported-cover");
    await repository.putTrackWithFiles(track, { artwork: wrongArtwork });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.includes("itunes.apple.com")) return searchResponse();
      await repository.putTrackWithFiles(track, { artwork: image(3) });
      return new Response(rightArtwork);
    }));

    expect(await reloadMismatchedArtwork([track])).toMatchObject({ corrected: 0, inconclusive: 1 });
    expect(new Uint8Array(await (await repository.getArtwork(track.id))!.arrayBuffer())[0]).toBe(3);
  });

  it("blocks missing-artwork maintenance and stops safely when cancelled", async () => {
    const track = savedTrack("cancel");
    await repository.putTrackWithFiles(track, { artwork: wrongArtwork });
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn((_input: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    })));
    const job = reloadMismatchedArtwork([track], { signal: controller.signal });
    await expect(reloadMissingArtwork([track])).rejects.toThrow(/already running/i);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    controller.abort();
    expect(await job).toMatchObject({ scanned: 0, corrected: 0, cancelled: true });
    expect(new Uint8Array(await (await repository.getArtwork(track.id))!.arrayBuffer())[0]).toBe(1);
  });
});
