import { afterEach, expect, it, vi } from "vitest";
import type { Track } from "../../types";
import { repository } from "../indexeddb/LibraryRepository";
import { __resetArtworkCacheForTests } from "./artworkCache";
import { reloadMismatchedArtwork } from "./artworkRevalidation";
import { __configureItunesForTests } from "./itunesClient";
import { discoverRecordingArtwork } from "./recordingArtwork";

type Recording = [title: string, artist: string, album: string, duration: number];
type Fixture = { saved: Recording; catalog: Recording[]; correct?: boolean; custom?: boolean; musicbrainz?: boolean };
const fixtures: Fixture[] = [
  { saved: ["Blow", "Kesha", "Cannibal", 220000], catalog: [
    ["Blow", "Kurtis Blow", "Kingdom Blow", 221000], ["Blow", "Ke$ha", "Cannibal", 219973],
  ], correct: true },
  { saved: ["GIRL LIKE ME", "Black Eyed Peas, Shakira", "Translation", 234000], catalog: [
    ["GIRL LIKE ME", "Black Eyed Peas & Shakira", "Translation", 234157],
  ], correct: true },
  { saved: ["Sunflower (Spider-Man: Into the Spider-Verse)", "Post Malone, Swae Lee", "Hollywood's Bleeding", 158000], catalog: [
    ["Sunflower", "Post Malone & Swae Lee", "Hollywood's Bleeding", 157560],
  ], correct: true },
  { saved: ["Beast (feat. Waka Flocka)", "Mia Martina, Waka Flocka Flame", "Mia Martina", 190000], catalog: [
    ["Beast (feat. Waka Flocka Flame)", "Mia Martina", "Mia Martina", 190200],
  ], correct: true },
  { saved: ["Ellie Goulding & Juice WRLD - Hate Me (Ellie Goulding & Juice WRLD) (320k).mp3", "Ellie Goulding, Juice WRLD", "Brightest Blue", 186000], catalog: [
    ["Hate Me", "Ellie Goulding & Juice WRLD", "Brightest Blue", 186222],
  ], correct: true },
  { saved: ["worry (ultra slowed)", "LONOWN", "worry", 232000], catalog: [
    ["worry", "LONOWN", "worry", 188000], ["worry - Ultra Slowed", "LONOWN", "worry", 208000],
  ], correct: true },
  { saved: ["Dog Days Are Over", "Florence and the Machine", "Lungs", 253000], catalog: [
    ["Dog Days Are Over", "Florence + The Machine", "Lungs", 252790],
  ], correct: true },
  { saved: ["Stay", "Rihanna", "Unapologetic", 240000], catalog: [
    ["Stay", "The Kid LAROI & Justin Bieber", "F*ck Love 3", 142000],
  ] },
  { saved: ["One More Time (Remix)", "Daft Punk", "Discovery", 316000], catalog: [
    ["One More Time", "Daft Punk", "Discovery", 320000],
  ] },
  { saved: ["Across the Universe", "The Beatles", "", 229000], catalog: [
    ["Across the Universe", "The Beatles", "Let It Be", 228000],
    ["Across the Universe", "The Beatles", "Past Masters", 229000],
  ] },
  { saved: ["Bachelorette", "Björk", "Homogenic", 313000], catalog: [
    ["Bachelorette", "Björk", "Homogenic", 312900],
  ], custom: true },
  { saved: ["Svefn-g-englar", "Sigur Rós", "Ágætis byrjun", 606000], catalog: [
    ["Svefn-g-englar", "Sigur Rós", "Ágætis byrjun", 606500],
  ], correct: true, musicbrainz: true },
];

const mbRecordingId = "7f5f5f25-4265-404f-a1e5-3e13d09c3010";
const mbReleaseId = "356d3c61-f091-41aa-b003-7b57181cdaac";
const image = (byte: number) => new Blob([new Uint8Array(128).fill(byte)], { type: "image/jpeg" });
const artworkUrl = (index: number) => `https://is1-ssl.mzstatic.com/image/thumb/fixture-${index}/100x100bb.jpg`;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uses the original, normalized credits, then primary query without relaxing the credit gate", async () => {
  __configureItunesForTests();
  const fetch = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.searchParams.get("term") === "First Artist The Long Title") {
      return Response.json({ results: [
        { trackName: "The Long Title", artistName: "First Artist", artworkUrl100: artworkUrl(0) },
        { trackName: "The Long Title", artistName: "First Artist & Second Artist", artworkUrl100: artworkUrl(1) },
      ] });
    }
    return Response.json({ results: [] });
  });
  vi.stubGlobal("fetch", fetch);
  const result = await discoverRecordingArtwork({
    title: "The Long Title (320kbps)", artist: "First Artist, Second Artist",
  });
  expect(fetch.mock.calls.map(([url]) => new URL(url).searchParams.get("term"))).toEqual([
    "First Artist, Second Artist The Long Title (320kbps)",
    "First Artist Second Artist The Long Title",
    "First Artist The Long Title",
  ]);
  expect(result).toMatchObject({ artworkUrl: artworkUrl(1).replace("100x100", "600x600"), matchesSavedRelease: true });
});

it("aborts while reading the MusicBrainz response body", async () => {
  const controller = new AbortController();
  let readingBody = false;
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.includes("itunes.apple.com")) return Response.json({ results: [] });
    const response = new Response();
    response.json = () => new Promise((_resolve, reject) => {
      readingBody = true;
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
    return response;
  });
  vi.stubGlobal("fetch", fetch);
  const pending = discoverRecordingArtwork({ title: "Example Song", artist: "Example Artist" }, { signal: controller.signal });
  const captured = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(readingBody).toBe(true));
  controller.abort();
  await captured;
  expect(fetch.mock.calls.some(([url]) => url.includes("coverartarchive.org"))).toBe(false);
});

it("stops on known release ambiguity before a narrower query can discard release evidence", async () => {
  __configureItunesForTests();
  const fetch = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.hostname === "itunes.apple.com") {
      const first = { trackId: 1, collectionId: 1, trackName: "Example Song", artistName: "Example Artist",
        collectionName: "Example Album", artworkUrl100: artworkUrl(0) };
      return Response.json({ results: url.searchParams.get("term")?.includes("320k")
        ? [first, { ...first, trackId: 2, collectionId: 2, artworkUrl100: artworkUrl(1) }] : [first] });
    }
    return Response.json({ recordings: [{ id: mbRecordingId, title: "Example Song",
      "artist-credit": [{ name: "Example Artist" }],
      releases: [{ id: mbReleaseId, title: "Example Album", status: "Official" }],
    }] });
  });
  vi.stubGlobal("fetch", fetch);
  expect(await discoverRecordingArtwork({
    title: "Example Song (320k)", artist: "Example Artist", album: "Example Album",
  })).toMatchObject({ matchesSavedRelease: false, ambiguousRelease: true });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("uses matching speed qualifiers on a catalog single and keeps unrelated versions out", async () => {
  __configureItunesForTests();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [
    { trackId: 1, trackName: "worry", artistName: "LONOWN", collectionName: "worry", artworkUrl100: artworkUrl(0) },
    { trackId: 2, trackName: "worry ultra slowed", artistName: "LONOWN",
      collectionName: "worry (ultra slowed) - Single", artworkUrl100: artworkUrl(1), trackTimeMillis: 208000 },
  ] })));
  expect(await discoverRecordingArtwork({
    title: "worry (ultra slowed)", artist: "LONOWN", album: "worry", durationMs: 232000,
  })).toMatchObject({ artworkUrl: artworkUrl(1).replace("100x100", "600x600"), matchesSavedRelease: true, alternateUrls: [] });
});

it("measures correct coverage and false replacements on the same labeled provider fixtures", async () => {
  await repository.clearAllData();
  __resetArtworkCacheForTests();
  __configureItunesForTests();
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => ({
    shade: new Uint8Array(await blob.arrayBuffer())[0] * 32,
    close: vi.fn(),
  })));
  let shade = 0;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: vi.fn(),
    drawImage: (bitmap: { shade: number }) => { shade = bitmap.shade; },
    getImageData: () => ({ data: new Uint8ClampedArray(24 * 24 * 4).fill(shade) }),
  } as unknown as CanvasRenderingContext2D);

  const tracks: Track[] = fixtures.map(({ saved: [title, artist, album, durationMs], custom }, index) => ({
    id: `recording-${index}`, title, artist, album, durationMs, customArtwork: custom,
    fileName: "fixture.flac", fileSize: 100, mimeType: "audio/flac", fingerprint: null,
    trackNumber: null, albumTrackCount: null, addedAt: index, lastPlayedAt: null,
    playCount: 0, isLiked: false, availability: "available", accessMode: "stored-copy", metadataFromFilename: false,
  }));
  for (const track of tracks) await repository.putTrackWithFiles(track, { artwork: image(1) });

  let activeFixture: Fixture;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.hostname === "itunes.apple.com") {
      const results = activeFixture.musicbrainz ? [] : activeFixture.catalog.map(([trackName, artistName, collectionName, trackTimeMillis], index) => ({
        wrapperType: "track", kind: "song", trackId: 100 + index, collectionId: 200 + index,
        trackName, artistName, collectionName, trackTimeMillis, artworkUrl100: artworkUrl(index),
      }));
      return Response.json({ resultCount: results.length, results });
    }
    if (url.pathname.endsWith("/recording")) {
      const [title, artist, release, length] = activeFixture.catalog[0];
      return Response.json({ recordings: activeFixture.musicbrainz ? [{
        id: mbRecordingId, title, length, "artist-credit": [{ name: artist, artist: { name: artist } }],
        releases: [{ id: mbReleaseId, title: release, status: "Official" }],
      }] : [] });
    }
    if (url.hostname === "coverartarchive.org" && url.pathname === `/release/${mbReleaseId}`) {
      return Response.json({ images: [{ front: true, approved: true, image: `https://coverartarchive.org/release/${mbReleaseId}/front` }] });
    }
    if (url.hostname.endsWith("mzstatic.com")) {
      const index = Number(/fixture-(\d+)/.exec(url.pathname)?.[1]);
      const expectedIndex = activeFixture.saved[0] === "Blow" || activeFixture.saved[0].includes("ultra slowed") ? 1 : 0;
      return new Response(image(index === expectedIndex ? 2 : 3));
    }
    if (url.hostname === "coverartarchive.org") return new Response(image(2));
    return new Response(null, { status: 404 });
  }));

  let correct = 0;
  let falsePositive = 0;
  for (const [index, track] of tracks.entries()) {
    activeFixture = fixtures[index];
    const result = await reloadMismatchedArtwork([track]);
    const stored = await repository.getArtwork(track.id);
    const byte = new Uint8Array(await stored!.arrayBuffer())[0];
    if (activeFixture.correct && result.corrected === 1 && byte === 2) correct++;
    if (result.corrected && (!activeFixture.correct || byte !== 2)) falsePositive++;
  }
  const positives = fixtures.filter(({ correct }) => correct).length;
  console.info(`Artwork fixture benchmark: ${correct}/${positives} correct, ${falsePositive}/${fixtures.length} false replacements`);
  expect(falsePositive).toBe(0);
  expect(correct).toBe(positives);
});
