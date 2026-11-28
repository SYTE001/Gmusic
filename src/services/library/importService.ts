import type { ImportOutcome, Track } from "../../types";
import { createId, deriveArtistTitleFromFileName, looksLikeAudioFile, normalizeForSearch } from "../../utils/misc";
import { parseAudioTags, probeAudioFile, probeAudioUrl } from "../metadata";
import { isCorruptedOrSuspiciousMetadata, type ParsedTags } from "../metadata/types";
import { isPlaceholderArtist, normalizeTrackMetadata } from "../metadata/normalization";
import { deriveDesktopFilenameMetadata } from "../metadata/desktopFilename";
import { repository } from "../indexeddb/LibraryRepository";
import { rememberSessionFile } from "../file-access/FileAccessService";
import { extractDesktopEmbeddedArtwork } from "../platform/artwork";
import {
  createDesktopSliceFile,
  isDesktopImportItem,
  toDesktopAudioUrl,
  type DesktopImportItem,
} from "../platform/desktop";

export type ImportItem = File | FileSystemFileHandle | DesktopImportItem;

export type ImportProgress = {
  done: number;
  total: number;
  currentName: string;
};

export type ImportOptions = {
  existingTracks: Track[];
  /** Copy audio bytes into IndexedDB (used when handles are unavailable). */
  storeCopies: boolean;
  onProgress?: (progress: ImportProgress) => void;
};

async function itemToFile(item: ImportItem): Promise<File> {
  if (isDesktopImportItem(item)) return createDesktopSliceFile(item);
  if ("getFile" in item) return item.getFile();
  return item;
}

async function itemIsHandle(item: ImportItem): Promise<boolean> {
  if (isDesktopImportItem(item)) return false;
  return "getFile" in item;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Stable fingerprint from size + SHA-256 of the first and last 32 KB.
 * Deliberately not a full-file hash (rules §12) — small bounded reads only.
 */
export async function computeFingerprint(file: File, durationMs: number | null): Promise<string> {
  const sizeKey = `${file.size}:${durationMs ?? 0}`;
  if (typeof crypto === "undefined" || !("subtle" in crypto)) {
    return `weak:${sizeKey}`;
  }
  try {
    const head = await file.slice(0, 32 * 1024).arrayBuffer();
    const tail = await file.slice(Math.max(0, file.size - 32 * 1024)).arrayBuffer();
    const headHash = toHex(await crypto.subtle.digest("SHA-256", head)).slice(0, 16);
    const tailHash = toHex(await crypto.subtle.digest("SHA-256", tail)).slice(0, 16);
    return `${headHash}${tailHash}:${sizeKey}`;
  } catch {
    return `weak:${sizeKey}`;
  }
}

export function extractTailHash(fingerprint: string | null | undefined): string | null {
  if (!fingerprint || fingerprint.startsWith("weak:")) return null;
  const colonIndex = fingerprint.indexOf(":");
  if (colonIndex >= 32) {
    return fingerprint.slice(16, 32);
  }
  return null;
}

export function extractHeadHash(fingerprint: string | null | undefined): string | null {
  if (!fingerprint || fingerprint.startsWith("weak:")) return null;
  const colonIndex = fingerprint.indexOf(":");
  if (colonIndex >= 32) {
    return fingerprint.slice(0, 16);
  }
  return null;
}

const VERSION_KEYWORD_REGEX =
  /\b(live|acoustic|remix|mix|radio\s+edit|instrumental|acapella|orchestral|unplugged|demo|cover|extended|deluxe|version|take|remaster|edit)\b/gi;

export function extractVersionKeywords(text: string): Set<string> {
  const words = new Set<string>();
  if (!text) return words;
  const matches = text.matchAll(VERSION_KEYWORD_REGEX);
  for (const match of matches) {
    words.add(match[0].toLowerCase().replace(/\s+/g, " "));
  }
  return words;
}

export function haveConflictingVersions(
  titleA: string,
  fileNameA: string,
  titleB: string,
  fileNameB: string,
): boolean {
  const versionsA = new Set([...extractVersionKeywords(titleA), ...extractVersionKeywords(fileNameA)]);
  const versionsB = new Set([...extractVersionKeywords(titleB), ...extractVersionKeywords(fileNameB)]);

  if (versionsA.size !== versionsB.size) return true;
  for (const v of versionsA) {
    if (!versionsB.has(v)) return true;
  }
  return false;
}

export function isGenericTitleOrArtist(title: string, artist: string): boolean {
  const normTitle = normalizeForSearch(title);
  const normArtist = normalizeForSearch(artist);
  if (!normTitle || !normArtist) return true;
  if (/^(track\s*\d+|audio\s*\d+|untitled|song\s*\d+)$/i.test(normTitle)) return true;
  if (/^(unknown(\s*artist)?|various(\s*artists)?)$/i.test(normArtist)) return true;
  return false;
}

export type CandidateMatch = {
  match: Track;
  matchLevel: 1 | 2 | 3;
};

export type ImportMatchIndex = {
  exactFingerprint: Map<string, Track[]>;
  tailHash: Map<string, Track[]>;
  sizeAndName: Map<string, Track[]>;
  metadata: Map<string, Track[]>;
  upsert(track: Track): void;
};

function appendIndexed(
  map: Map<string, Track[]>,
  key: string | null,
  track: Track,
  order: Map<string, number>,
): void {
  if (!key) return;
  const existing = map.get(key);
  if (!existing) {
    map.set(key, [track]);
    return;
  }
  const position = order.get(track.id)!;
  if (position > order.get(existing[existing.length - 1].id)!) {
    existing.push(track);
    return;
  }
  const insertAt = existing.findIndex((entry) => order.get(entry.id)! > position);
  if (insertAt < 0) existing.push(track);
  else existing.splice(insertAt, 0, track);
}

function removeIndexed(map: Map<string, Track[]>, key: string | null, trackId: string): void {
  if (!key) return;
  const existing = map.get(key);
  if (!existing) return;
  const remaining = existing.filter((track) => track.id !== trackId);
  if (remaining.length > 0) map.set(key, remaining);
  else map.delete(key);
}

function metadataIndexKey(title: string, artist: string): string | null {
  const normalizedTitle = normalizeForSearch(title);
  const normalizedArtist = normalizeForSearch(artist);
  return normalizedTitle && normalizedArtist ? `${normalizedTitle}\u0000${normalizedArtist}` : null;
}

export function createImportMatchIndex(tracks: Track[]): ImportMatchIndex {
  const exactFingerprint = new Map<string, Track[]>();
  const tailHash = new Map<string, Track[]>();
  const sizeAndName = new Map<string, Track[]>();
  const metadata = new Map<string, Track[]>();
  const currentById = new Map<string, Track>();

  const originalOrder = new Map(tracks.map((track, index) => [track.id, index]));
  const add = (track: Track) => {
    if (!originalOrder.has(track.id)) originalOrder.set(track.id, originalOrder.size);
    currentById.set(track.id, track);
    appendIndexed(exactFingerprint, track.fingerprint, track, originalOrder);
    appendIndexed(tailHash, extractTailHash(track.fingerprint), track, originalOrder);
    appendIndexed(sizeAndName, `${track.fileSize}\u0000${track.fileName}`, track, originalOrder);
    appendIndexed(metadata, metadataIndexKey(track.title, track.artist), track, originalOrder);
  };

  const remove = (track: Track) => {
    removeIndexed(exactFingerprint, track.fingerprint, track.id);
    removeIndexed(tailHash, extractTailHash(track.fingerprint), track.id);
    removeIndexed(sizeAndName, `${track.fileSize}\u0000${track.fileName}`, track.id);
    removeIndexed(metadata, metadataIndexKey(track.title, track.artist), track.id);
  };

  for (const track of tracks) add(track);

  return {
    exactFingerprint,
    tailHash,
    sizeAndName,
    metadata,
    upsert(track) {
      const previous = currentById.get(track.id);
      if (previous) remove(previous);
      add(track);
    },
  };
}

export function findMatchingExistingTrack(params: {
  file: File;
  fingerprint: string | null;
  tailHash: string | null;
  durationMs: number | null;
  normalizedTitle: string;
  normalizedArtist: string;
  rawTitle: string;
  rawArtist: string;
  tracks: Track[];
  index?: ImportMatchIndex;
}): CandidateMatch | null {
  const { file, fingerprint, tailHash, durationMs, normalizedTitle, normalizedArtist, rawTitle, tracks, index } = params;

  // Level 1: Exact fingerprint match
  if (fingerprint) {
    const exact = index
      ? index.exactFingerprint.get(fingerprint)?.[0]
      : tracks.find((t) => t.fingerprint && t.fingerprint === fingerprint);
    if (exact) {
      return { match: exact, matchLevel: 1 };
    }
  }

  // Level 2: Strong audio identity match
  // 2a. Tail hash match + duration within 1500ms
  if (tailHash && durationMs !== null) {
    const tailCandidates = index ? (index.tailHash.get(tailHash) ?? []) : tracks;
    const tailMatch = tailCandidates.find((t) => {
      const existingTail = extractTailHash(t.fingerprint);
      if (!existingTail || existingTail !== tailHash) return false;
      if (t.durationMs === null) return false;
      return Math.abs(t.durationMs - durationMs) <= 1500;
    });
    if (tailMatch) {
      return { match: tailMatch, matchLevel: 2 };
    }
  }

  // 2b. Same file size, file name, and duration within 1500ms
  const sizeNameCandidates = index
    ? (index.sizeAndName.get(`${file.size}\u0000${file.name}`) ?? [])
    : tracks;
  const sizeNameMatch = sizeNameCandidates.find((t) => {
    if (t.fileSize !== file.size || t.fileName !== file.name) return false;
    if (durationMs !== null && t.durationMs !== null) {
      return Math.abs(t.durationMs - durationMs) <= 1500;
    }
    return true;
  });
  if (sizeNameMatch) {
    return { match: sizeNameMatch, matchLevel: 2 };
  }

  // Level 3: Metadata-assisted candidate matching
  // Only valid if title and artist are non-generic
  if (
    normalizedTitle &&
    normalizedArtist &&
    !isGenericTitleOrArtist(normalizedTitle, normalizedArtist) &&
    durationMs !== null
  ) {
    const metadataCandidates = index
      ? (index.metadata.get(`${normalizedTitle}\u0000${normalizedArtist}`) ?? [])
      : tracks;
    const metadataCandidate = metadataCandidates.find((t) => {
      if (!t.title || !t.artist) return false;
      const tNormTitle = normalizeForSearch(t.title);
      const tNormArtist = normalizeForSearch(t.artist);
      if (tNormTitle !== normalizedTitle || tNormArtist !== normalizedArtist) return false;

      // Duration must match within 1.5s (1500ms)
      if (t.durationMs === null || Math.abs(t.durationMs - durationMs) > 1500) {
        return false;
      }

      // Version keywords must not conflict
      if (haveConflictingVersions(t.title, t.fileName, rawTitle, file.name)) {
        return false;
      }

      // Strong candidate match where ID3 tags changed both head and tail, but size is close (~64KB)
      if (Math.abs(t.fileSize - file.size) <= 65536) {
        return true;
      }

      return false;
    });

    if (metadataCandidate) {
      return { match: metadataCandidate, matchLevel: 3 };
    }
  }

  return null;
}

export type MetadataComparison = {
  hasImprovement: boolean;
  improvedTitle?: string;
  improvedArtist?: string;
  improvedAlbum?: string;
  improvedTrackNumber?: number | null;
  improvedAlbumTrackCount?: number | null;
  improvedArtwork?: Blob;
  improvedDurationMs?: number | null;
  hasNewTags: boolean;
};

export function evaluateMetadataImprovement(
  existing: Track,
  tags: ParsedTags,
  _fallback: { title: string; artist: string; trackNumber?: number | null },
  probeDurationMs: number | null,
  refreshExistingIdentity = true,
): MetadataComparison {
  const hasNewTags = Boolean(
    (tags.title && tags.title.trim().length > 0) ||
    (tags.artist && tags.artist.trim().length > 0) ||
    (tags.album && tags.album.trim().length > 0) ||
    (tags.trackNumber !== undefined && tags.trackNumber !== null)
  );

  let improvedTitle: string | undefined;
  let improvedArtist: string | undefined;
  let improvedAlbum: string | undefined;
  let improvedTrackNumber: number | null | undefined;
  let improvedAlbumTrackCount: number | null | undefined;
  let improvedArtwork: Blob | undefined;
  let improvedDurationMs: number | null | undefined;

  // Check if existing track has corrupted metadata that must be healed
  const existingTitleCorrupted = isCorruptedOrSuspiciousMetadata(existing.title);
  const existingArtistCorrupted = isCorruptedOrSuspiciousMetadata(existing.artist);
  const existingAlbumCorrupted = isCorruptedOrSuspiciousMetadata(existing.album);

  // Title:
  // If imported tags provide a valid title that differs from existing, or existing had filename title or corruption
  const validTagTitle = (refreshExistingIdentity || existingTitleCorrupted) &&
    tags.title && !isCorruptedOrSuspiciousMetadata(tags.title) ? tags.title.trim() : undefined;
  if (validTagTitle) {
    if (existing.metadataFromFilename || existingTitleCorrupted || existing.title !== validTagTitle) {
      improvedTitle = validTagTitle;
    }
  } else if (existingTitleCorrupted && _fallback.title && !isCorruptedOrSuspiciousMetadata(_fallback.title)) {
    improvedTitle = _fallback.title.trim();
  }

  // Artist:
  const validTagArtist = (refreshExistingIdentity || existingArtistCorrupted) &&
    tags.artist && !isCorruptedOrSuspiciousMetadata(tags.artist) ? tags.artist.trim() : undefined;
  if (validTagArtist) {
    if (
      existing.metadataFromFilename ||
      existingArtistCorrupted ||
      existing.artist === "Unknown Artist" ||
      !existing.artist ||
      existing.artist !== validTagArtist
    ) {
      improvedArtist = validTagArtist;
    }
  } else if (existingArtistCorrupted && _fallback.artist && !isCorruptedOrSuspiciousMetadata(_fallback.artist)) {
    improvedArtist = _fallback.artist.trim();
  }

  // Album:
  // Never overwrite an existing non-empty album with empty
  const validTagAlbum = tags.album && !isCorruptedOrSuspiciousMetadata(tags.album) ? tags.album.trim() : undefined;
  if (validTagAlbum) {
    if (existingAlbumCorrupted || !existing.album || existing.album !== validTagAlbum) {
      improvedAlbum = validTagAlbum;
    }
  } else if (existingAlbumCorrupted) {
    improvedAlbum = "";
  }

  // Track Number:
  // Never overwrite existing valid track number with null/undefined
  if (tags.trackNumber !== undefined && tags.trackNumber !== null) {
    if (existing.trackNumber === null || existing.trackNumber !== tags.trackNumber) {
      improvedTrackNumber = tags.trackNumber;
    }
  }

  // Album Track Count:
  if (tags.albumTrackCount !== undefined && tags.albumTrackCount !== null) {
    if (existing.albumTrackCount === null || existing.albumTrackCount !== tags.albumTrackCount) {
      improvedAlbumTrackCount = tags.albumTrackCount;
    }
  }

  // Artwork:
  if (tags.artwork && tags.artwork instanceof Blob && tags.artwork.size > 0) {
    improvedArtwork = tags.artwork;
  }

  // Duration:
  if (existing.durationMs === null && probeDurationMs !== null && probeDurationMs > 0) {
    improvedDurationMs = probeDurationMs;
  }

  const hasImprovement = Boolean(
    improvedTitle !== undefined ||
    improvedArtist !== undefined ||
    improvedAlbum !== undefined ||
    improvedTrackNumber !== undefined ||
    improvedAlbumTrackCount !== undefined ||
    improvedArtwork !== undefined ||
    improvedDurationMs !== undefined ||
    (refreshExistingIdentity && existing.metadataFromFilename && hasNewTags)
  );

  return {
    hasImprovement,
    improvedTitle,
    improvedArtist,
    improvedAlbum,
    improvedTrackNumber,
    improvedAlbumTrackCount,
    improvedArtwork,
    improvedDurationMs,
    hasNewTags,
  };
}

const AUDIO_PICKER_TYPES = [
  {
    description: "Audio files",
    accept: {
      "audio/*": [".mp3", ".m4a", ".m4b", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".weba", ".webm", ".mp4"],
    },
  },
];

export function audioAcceptAttribute(): string {
  return "audio/*,.mp3,.m4a,.m4b,.aac,.wav,.ogg,.oga,.opus,.flac,.weba,.webm,.mp4";
}

/** File System Access picker for multiple audio files. Throws when unsupported/denied. */
export async function pickAudioFilesWithPicker(): Promise<FileSystemFileHandle[]> {
  const picker = window.showOpenFilePicker;
  if (!picker) throw new Error("unsupported");
  return picker.call(window, {
    multiple: true,
    types: AUDIO_PICKER_TYPES,
  });
}

/** Folder import via showDirectoryPicker. Throws when unsupported/denied. */
export async function pickAudioFolderWithPicker(): Promise<FileSystemFileHandle[]> {
  const picker = window.showDirectoryPicker;
  if (!picker) throw new Error("unsupported");
  const dir = await picker.call(window, { mode: "read" });
  const handles: FileSystemFileHandle[] = [];
  for await (const [, handle] of dir.entries()) {
    if (handle.kind === "file" && looksLikeAudioFile(handle.name, "")) {
      handles.push(handle as FileSystemFileHandle);
    }
  }
  return handles;
}

/**
 * Imports files one at a time: probe decodability, read tags, compute the
 * fingerprint, reconcile duplicates intelligently in-place, and persist everything the app needs.
 */
export async function importAudioItems(items: ImportItem[], options: ImportOptions): Promise<ImportOutcome> {
  const outcome: ImportOutcome = {
    added: 0,
    updated: 0,
    duplicatesSkipped: 0,
    needsReview: [],
    unsupported: [],
    failed: [],
    sessionOnlyAdded: 0,
    newTracks: [],
    updatedTracks: [],
  };

  const libraryTracks: Track[] = [...options.existingTracks];
  const matchIndex = createImportMatchIndex(libraryTracks);
  const knownDesktopArtists = items.some(isDesktopImportItem)
    ? new Set(libraryTracks.filter((track) => !track.metadataFromFilename &&
      !isPlaceholderArtist(track.artist) && !isCorruptedOrSuspiciousMetadata(track.artist))
      .map((track) => normalizeForSearch(track.artist)))
    : undefined;

  let done = 0;
  for (const item of items) {
    let file: File;
    const displayName = "name" in item ? item.name : "file";
    options.onProgress?.({ done, total: items.length, currentName: displayName });
    try {
      file = await itemToFile(item);
    } catch {
      outcome.failed.push({ fileName: displayName, reason: "The file could not be opened." });
      done += 1;
      continue;
    }

    if (!looksLikeAudioFile(file.name, file.type)) {
      outcome.unsupported.push(file.name);
      done += 1;
      continue;
    }

    try {
      const isDesktop = isDesktopImportItem(item);
      const probe = isDesktop ? await probeAudioUrl(toDesktopAudioUrl(item.path)) : await probeAudioFile(file);
      if (!probe.supported) {
        outcome.unsupported.push(file.name);
        done += 1;
        continue;
      }

      const fingerprint = await computeFingerprint(file, probe.durationMs);
      const tailHash = extractTailHash(fingerprint);
      const tags = await parseAudioTags(file);
      const validTagTitle = tags.title && !isCorruptedOrSuspiciousMetadata(tags.title) &&
        (!isDesktop || !/^unknown(?:\s+(?:track|title))?$/i.test(tags.title.trim())) ? tags.title.trim() : undefined;
      const validTagArtist = tags.artist && !isCorruptedOrSuspiciousMetadata(tags.artist) &&
        (!isDesktop || !isPlaceholderArtist(tags.artist)) ? tags.artist.trim() : undefined;
      const validTagAlbum = tags.album && !isCorruptedOrSuspiciousMetadata(tags.album) ? tags.album.trim() : undefined;
      const fallback = isDesktop
        ? deriveDesktopFilenameMetadata(file.name, { title: validTagTitle, artist: validTagArtist }, knownDesktopArtists)
        : deriveArtistTitleFromFileName(file.name);

      const validFallbackTitle = fallback.title && !isCorruptedOrSuspiciousMetadata(fallback.title) ? fallback.title.trim() : undefined;
      const validFallbackArtist = fallback.artist && !isCorruptedOrSuspiciousMetadata(fallback.artist) ? fallback.artist.trim() : undefined;

      // Reliable title & artist fallback hierarchy:
      // 1. Valid embedded metadata
      // 2. Valid filename-derived title/artist
      // 3. "Unknown Track" / "Unknown Artist" only as final fallback
      const initialTitle = validTagTitle ?? validFallbackTitle ?? "Unknown Track";
      const initialArtist = validTagArtist ?? validFallbackArtist ?? "Unknown Artist";
      const initialAlbum = validTagAlbum ?? "";
      const effectiveDurationMs = probe.durationMs ?? tags.durationMs ?? null;

      const normalized = isDesktop ? null : normalizeTrackMetadata(
        {
          title: initialTitle,
          artist: initialArtist,
          album: initialAlbum,
          durationMs: effectiveDurationMs,
          fileName: file.name,
        },
        { libraryTracks },
      );

      const rawTitle = (normalized?.title && !isCorruptedOrSuspiciousMetadata(normalized.title))
        ? normalized.title
        : initialTitle;
      const rawArtist = (normalized?.artist && !isCorruptedOrSuspiciousMetadata(normalized.artist))
        ? normalized.artist
        : initialArtist;

      const normalizedTitle = normalizeForSearch(rawTitle);
      const normalizedArtist = normalizeForSearch(rawArtist);

      const matchedCandidate = findMatchingExistingTrack({
        file,
        fingerprint,
        tailHash,
        durationMs: effectiveDurationMs,
        normalizedTitle,
        normalizedArtist,
        rawTitle,
        rawArtist,
        tracks: libraryTracks,
        index: matchIndex,
      });

      const isHandle = await itemIsHandle(item);

      if (matchedCandidate) {
        const matchedTrack = matchedCandidate.match;
        if (isDesktop && !tags.artwork) {
          const nativeArt = await extractDesktopEmbeddedArtwork(item.path, matchedTrack.id, "500");
          if (nativeArt) tags.artwork = nativeArt;
        }
        const comparison = evaluateMetadataImprovement(
          matchedTrack,
          isDesktop ? { ...tags, title: validTagTitle, artist: validTagArtist } : tags,
          fallback,
          effectiveDurationMs,
          // Existing desktop rows may contain user edits without provenance.
          !isDesktop,
        );
        const wasBroken = matchedTrack.availability === "broken" || Boolean(matchedTrack.broken?.isBroken);
        // A matching file for a track that currently has no usable audio (broken,
        // missing after a restore/reload, permission lost, cloud-only offline)
        // must re-link it, not be dropped as a "duplicate".
        const needsRelink =
          wasBroken ||
          matchedTrack.availability === "missing" ||
          matchedTrack.availability === "permission-required" ||
          matchedTrack.availability === "offline" ||
          (isDesktop && matchedTrack.desktopPath !== item.path);

        if (comparison.hasImprovement || needsRelink) {
          const updatedTrack: Track = {
            ...matchedTrack,
            id: matchedTrack.id,
            addedAt: matchedTrack.addedAt,
            isLiked: matchedTrack.isLiked,
            playCount: matchedTrack.playCount,
            lastPlayedAt: matchedTrack.lastPlayedAt,
            objectKey: matchedTrack.objectKey,
            artworkObjectKey: matchedTrack.artworkObjectKey,
            storageProvider: matchedTrack.storageProvider,
            cloudStatus: matchedTrack.cloudStatus,
            lastSyncedAt: matchedTrack.lastSyncedAt,
            availability: needsRelink ? "available" : matchedTrack.availability,
            broken: wasBroken ? null : matchedTrack.broken,
            title: comparison.improvedTitle ?? matchedTrack.title,
            artist: comparison.improvedArtist ?? matchedTrack.artist,
            album: comparison.improvedAlbum ?? matchedTrack.album,
            trackNumber: comparison.improvedTrackNumber !== undefined ? comparison.improvedTrackNumber : matchedTrack.trackNumber,
            albumTrackCount: comparison.improvedAlbumTrackCount !== undefined ? comparison.improvedAlbumTrackCount : matchedTrack.albumTrackCount,
            durationMs: matchedTrack.durationMs ?? effectiveDurationMs,
            metadataFromFilename: !isDesktop && comparison.hasNewTags ? false : matchedTrack.metadataFromFilename,
            fileName: file.name,
            fileSize: file.size,
            mimeType: file.type || matchedTrack.mimeType,
            fingerprint: fingerprint || matchedTrack.fingerprint,
            accessMode: isDesktop ? "desktop-path" : isHandle ? "handle" : options.storeCopies ? "stored-copy" : "session-only",
            desktopPath: isDesktop ? item.path : matchedTrack.desktopPath,
          };

          // Audio source, artwork and metadata are replaced together or not at all:
          // a failed write leaves the original track and audio exactly as they were.
          try {
            await repository.putTrackWithFiles(updatedTrack, {
              artwork: comparison.improvedArtwork,
              handle: isHandle ? (item as FileSystemFileHandle) : undefined,
              audio: !isDesktop && !isHandle && options.storeCopies ? file : undefined,
            });
          } catch (error) {
            outcome.failed.push({
              fileName: file.name,
              reason: error instanceof Error ? error.message : "Failed to replace audio file",
            });
            done += 1;
            continue;
          }
          if (!isDesktop && !isHandle && !options.storeCopies) rememberSessionFile(matchedTrack.id, file);
          outcome.updated = (outcome.updated ?? 0) + 1;
          outcome.updatedTracks!.push(updatedTrack);

          const idx = libraryTracks.findIndex((t) => t.id === matchedTrack.id);
          if (idx !== -1) libraryTracks[idx] = updatedTrack;
          else libraryTracks.push(updatedTrack);
          matchIndex.upsert(updatedTrack);
        } else {
          outcome.duplicatesSkipped += 1;
        }
      } else {
        // No match: add as a brand new track
        // Check for potential ambiguity / alternate recording to flag in needsReview
        const currentDurationMs = effectiveDurationMs;
        if (normalizedTitle && normalizedArtist && currentDurationMs !== null) {
          const ambiguous = libraryTracks.find((t) => {
            if (!t.title || !t.artist || !t.durationMs) return false;
            return (
              normalizeForSearch(t.title) === normalizedTitle &&
              normalizeForSearch(t.artist) === normalizedArtist &&
              Math.abs(t.durationMs - currentDurationMs) <= 1500
            );
          });
          if (ambiguous) {
            outcome.needsReview?.push({
              fileName: file.name,
              reason: `Possible alternate recording of "${ambiguous.title}" by ${ambiguous.artist} was imported as a separate track.`,
            });
          }
        }

        const accessMode: Track["accessMode"] = isDesktop ? "desktop-path" : isHandle ? "handle" : options.storeCopies ? "stored-copy" : "session-only";
        const newTrackId = createId();

        if (isDesktop && !tags.artwork) {
          const nativeArt = await extractDesktopEmbeddedArtwork(item.path, newTrackId, "500");
          if (nativeArt) tags.artwork = nativeArt;
        }

        const track: Track = {
          id: newTrackId,
          title: rawTitle,
          artist: rawArtist,
          album: (normalized?.album && !isCorruptedOrSuspiciousMetadata(normalized.album)) ? normalized.album : initialAlbum,
          trackNumber: tags.trackNumber ?? fallback.trackNumber ?? null,
          albumTrackCount: tags.albumTrackCount ?? null,
          durationMs: effectiveDurationMs,
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type || "",
          addedAt: Date.now(),
          updatedAt: Date.now(),
          cloudStatus: "local",
          lastPlayedAt: null,
          playCount: 0,
          isLiked: false,
          availability: "available",
          accessMode,
          desktopPath: isDesktop ? item.path : undefined,
          fingerprint,
          metadataFromFilename: !validTagTitle || (isDesktop && !validTagArtist),
        };

        // One transaction: no orphan artwork/audio/handle if the track write fails.
        await repository.putTrackWithFiles(track, {
          artwork: tags.artwork,
          handle: isHandle ? (item as FileSystemFileHandle) : undefined,
          audio: !isDesktop && !isHandle && options.storeCopies ? file : undefined,
        });
        if (!isDesktop && !isHandle && !options.storeCopies) rememberSessionFile(track.id, file);
        outcome.newTracks!.push(track);
        if (accessMode === "session-only") outcome.sessionOnlyAdded += 1;
        outcome.added += 1;
        libraryTracks.push(track);
        if (isDesktop && validTagArtist) knownDesktopArtists?.add(normalizeForSearch(validTagArtist));
        matchIndex.upsert(track);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Unknown error";
      outcome.failed.push({ fileName: file.name, reason });
    }
    done += 1;
  }
  options.onProgress?.({ done: items.length, total: items.length, currentName: "" });
  return outcome;
}
