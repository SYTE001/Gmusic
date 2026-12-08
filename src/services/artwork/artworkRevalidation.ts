import type { Track } from "../../types";
import { getPlayUrl } from "../cloud/r2StorageService";
import { repository } from "../indexeddb/LibraryRepository";
import { isPlaceholderArtist } from "../metadata/normalization";
import {
  beginArtworkRevalidation,
  getArtworkUrl,
  runArtworkMaintenance,
  saveRevalidatedArtwork,
  validateArtworkBlob,
} from "./artworkCache";
import { hasMeaningfulAlbum, invalidateArtworkCacheForTrack } from "./artworkService";
import { discoverRecordingArtwork } from "./recordingArtwork";

type Outcome = "preserved" | "corrected" | "inconclusive" | "providerFailures";
type TrackResult = { outcome: Outcome; reason?: string };

export type ArtworkRevalidationProgress = {
  total: number;
  scanned: number;
} & Record<Outcome, number>;

export type ArtworkRevalidationResult = ArtworkRevalidationProgress & {
  cancelled: boolean;
  diagnostics: { trackId: string; title: string; artist: string; reason: string }[];
};

const MAX_ALTERNATE_COVERS = 3;
const MAX_PROVIDED_IMAGE_BYTES = 5 * 1024 * 1024;

async function downloadCover(url: string, signal?: AbortSignal): Promise<Blob> {
  let reason = "The artwork server could not be reached.";
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 8_000);
    const abort = () => timeout.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const response = await fetch(url, { signal: timeout.signal, credentials: "omit" });
      if (response.ok) {
        if (Number(response.headers.get("Content-Length")) > MAX_PROVIDED_IMAGE_BYTES) {
          reason = "The cover image is too large.";
          break;
        }
        return await response.blob();
      }
      reason = `The artwork server returned HTTP ${response.status}.`;
      if (response.status !== 429 && response.status < 500) break;
    } catch {
      if (timeout.signal.aborted) reason = "The artwork download timed out.";
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
    if (attempt === 0 && !signal?.aborted) {
      await new Promise<void>((resolve) => setTimeout(resolve, 800));
    }
  }
  signal?.throwIfAborted();
  throw new Error(reason);
}

async function coversMatch(current: Blob, candidate: Blob): Promise<boolean | null> {
  if (current.size === candidate.size && current.size <= MAX_PROVIDED_IMAGE_BYTES) {
    const original = new Uint8Array(await current.arrayBuffer());
    const proposed = new Uint8Array(await candidate.arrayBuffer());
    if (original.every((byte, index) => byte === proposed[index])) return true;
  }
  if (typeof createImageBitmap !== "function") return null;

  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 24;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const pixels = async (art: Blob) => {
    const bitmap = await createImageBitmap(art);
    try {
      ctx.clearRect(0, 0, 24, 24);
      ctx.drawImage(bitmap, 0, 0, 24, 24);
      return ctx.getImageData(0, 0, 24, 24).data;
    } finally {
      bitmap.close();
    }
  };
  try {
    const original = await pixels(current);
    const proposed = await pixels(candidate);
    // Compare the same cover across thumbnail sizes and JPEG re-encoding.
    const difference = original.reduce((sum, value, index) => sum + Math.abs(value - proposed[index]), 0);
    return difference / original.length <= 7;
  } catch {
    return null;
  }
}

type RevalidationOptions = { signal?: AbortSignal; onProgress?: (progress: ArtworkRevalidationProgress) => void };

async function revalidateLibrary(
  tracks: readonly Track[], { signal, onProgress }: RevalidationOptions,
): Promise<ArtworkRevalidationResult> {
  const stored = await repository.listArtworkTrackIds();
  const eligible = tracks.filter((track) => stored.has(track.id) || track.artworkObjectKey || getArtworkUrl(track.id));
  const progress: ArtworkRevalidationProgress = {
    total: eligible.length, scanned: 0, preserved: 0, corrected: 0, inconclusive: 0, providerFailures: 0,
  };
  const diagnostics: ArtworkRevalidationResult["diagnostics"] = [];
  let consecutiveSearchFailures = 0;
  let providerPaused = false;
  let itunesPaused = false;
  // Keep only the latest search result so consecutive duplicates reuse the same lookup.
  let latestLookup: { key: string; match: Awaited<ReturnType<typeof discoverRecordingArtwork>> } | undefined;

  const revalidate = async (track: Track, previous: Track): Promise<TrackResult> => {
    if (track.customArtwork) return { outcome: "preserved" };
    if (!track.title.trim() || isPlaceholderArtist(track.artist)) {
      return { outcome: "inconclusive", reason: "A saved title and artist are needed to identify this recording." };
    }
    if (navigator.onLine === false) {
      return { outcome: "providerFailures", reason: "Connect to the internet to check this cover." };
    }
    if (providerPaused) {
      return { outcome: "providerFailures", reason: "The catalog is temporarily unavailable. Try again later." };
    }

    const album = hasMeaningfulAlbum(track.album) ? track.album : undefined;
    const lookupKey = JSON.stringify([track.title, track.artist, album, track.durationMs]);
    let match = latestLookup?.key === lookupKey ? latestLookup.match : undefined;
    if (match === undefined) {
      let providerFailure: string | undefined;
      const reportFailure = ({ classification, httpStatus }: { classification: string; httpStatus: number | null }) => {
        if (providerFailure) return;
        if (classification === "rate-limited" || classification === "http-error") {
          providerFailure = `The music catalog returned HTTP ${httpStatus}.`;
        } else if (classification === "timeout") {
          providerFailure = "The music catalog timed out.";
        } else if (classification === "network-error") {
          providerFailure = "The music catalog could not be reached.";
        }
      };
      match = await discoverRecordingArtwork({ ...track, album }, {
        signal, skipItunes: itunesPaused,
        onItunesOutcome: (outcome) => {
          if (outcome.classification === "rate-limited") itunesPaused = true;
          reportFailure(outcome);
        },
        onRecordingOutcome: reportFailure,
        onCaaOutcome: (outcome) => {
          if (outcome.classification) reportFailure({
            classification: outcome.classification, httpStatus: outcome.httpStatus ?? null,
          });
        },
      });
      signal?.throwIfAborted();
      if (!match && providerFailure) {
        providerPaused ||= ++consecutiveSearchFailures >= 3;
        return { outcome: "providerFailures", reason: providerFailure };
      }
      consecutiveSearchFailures = 0;
      latestLookup = { key: lookupKey, match };
    }
    if (!match) {
      return { outcome: "inconclusive", reason: "The catalog could not confirm the recording and its release artwork." };
    }

    const currentUrl = getArtworkUrl(track.id);
    const alternates = match.alternateUrls ?? [];
    const candidates = [match.artworkUrl, ...alternates];
    if (currentUrl && candidates.includes(currentUrl)) return { outcome: "preserved" };

    const snapshot = await repository.getArtworkSnapshot(track.id);
    let current = snapshot.blob;
    let replacement: Blob | undefined;
    try {
      if (!current) {
        const existing = currentUrl ?? (track.artworkObjectKey
          ? await getPlayUrl(track.artworkObjectKey).catch(() => undefined)
          : undefined);
        if (!existing) return { outcome: "inconclusive", reason: "The existing cover could not be verified." };
        current = await downloadCover(existing, signal);
      }
      for (const url of candidates.slice(0, MAX_ALTERNATE_COVERS + 1)) {
        const blob = await downloadCover(url, signal);
        if (!await validateArtworkBlob(blob)) {
          return { outcome: "inconclusive", reason: "The catalog did not return a valid cover image." };
        }
        signal?.throwIfAborted();
        const sameCover = await coversMatch(current, blob);
        if (sameCover === null) {
          return { outcome: "inconclusive", reason: "The existing cover could not be compared to this release." };
        }
        if (sameCover) return { outcome: "preserved" };
        replacement ??= blob;
      }
    } catch (error) {
      signal?.throwIfAborted();
      return { outcome: "providerFailures", reason: error instanceof Error ? error.message : "The cover could not be downloaded." };
    }
    if (!replacement || alternates.length > MAX_ALTERNATE_COVERS) {
      return { outcome: "inconclusive", reason: "Several release covers matched this recording." };
    }
    if (!match.matchesSavedRelease) {
      return { outcome: "inconclusive", reason: album
        ? "The recording matched, but the catalog could not confirm a single cover for the saved album."
        : "Several release covers matched this recording." };
    }

    signal?.throwIfAborted();
    try {
      if (!await saveRevalidatedArtwork(track, replacement, snapshot.version, signal)) {
        return { outcome: "inconclusive", reason: "The track changed while its cover was being checked." };
      }
    } catch {
      return { outcome: "inconclusive", reason: "The replacement cover could not be saved." };
    }
    const cacheOptions = { markUrlFailed: false, preserveDesktopTrack: true };
    invalidateArtworkCacheForTrack(track, cacheOptions);
    if (previous.title !== track.title || previous.artist !== track.artist || previous.album !== track.album) {
      invalidateArtworkCacheForTrack(previous, cacheOptions);
    }
    return { outcome: "corrected" };
  };

  onProgress?.({ ...progress });
  let lastReport = performance.now();
  // Serial work shares the provider's rate limiter and bounds image decoding and memory.
  for (const previous of eligible) {
    if (signal?.aborted) break;
    let track: Track | undefined;
    let result: TrackResult;
    try {
      track = await repository.getTrack(previous.id);
      signal?.throwIfAborted();
      result = track ? await revalidate(track, previous) : {
        outcome: "inconclusive", reason: "The track is no longer in the library.",
      };
    } catch {
      if (signal?.aborted) break;
      result = { outcome: "inconclusive", reason: "The saved artwork could not be read." };
    }
    progress.scanned++;
    progress[result.outcome]++;
    if (result.reason) {
      const { id, title, artist } = track ?? previous;
      diagnostics.push({ trackId: id, title, artist, reason: result.reason });
    }
    const now = performance.now();
    if (now - lastReport >= 100 && progress.scanned < progress.total) {
      onProgress?.({ ...progress });
      lastReport = now;
    }
  }
  onProgress?.({ ...progress });
  return { ...progress, cancelled: Boolean(signal?.aborted), diagnostics };
}

export async function reloadMismatchedArtwork(
  tracks: readonly Track[], options: RevalidationOptions = {},
): Promise<ArtworkRevalidationResult> {
  const finishJob = beginArtworkRevalidation();
  try {
    return await runArtworkMaintenance(() => revalidateLibrary(tracks, options));
  } finally {
    finishJob();
  }
}
