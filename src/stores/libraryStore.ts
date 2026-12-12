import { useRef } from "react";
import { create } from "zustand";
import type { BrokenCategory, BrokenInfo, ImportOutcome, Playlist, Track } from "../types";
import { DBError } from "../services/indexeddb/db";
import { repository } from "../services/indexeddb/LibraryRepository";
import {
  regainHandleAccess,
  revalidateAccess,
  relinkTrackWithFile,
} from "../services/file-access/FileAccessService";
import {
  clearArtworkCache,
  evictArtworkUrlCache,
  getArtworkUrl,
  loadArtworkUrl,
  setCachedArtworkForTrack,
  upgradeArtworkToPersisted,
  prepareManualArtwork,
} from "../services/artwork/artworkCache";
import {
  getAlbumArtworkCacheKey,
  getCachedArtworkEntry,
  invalidateArtworkCacheForTrack,
  resolveArtworkForAlbumBatch,
} from "../services/artwork/artworkService";
import { invalidateDesktopArtworkCache } from "../services/platform/artwork";
import { isTauriRuntime } from "../services/platform/desktop";
import { importAudioItems, type ImportItem, type ImportProgress } from "../services/library/importService";
import {
  clearPlaybackSession,
  loadPlaybackSession,
  savePlaybackSession,
  type PlaybackSession,
} from "../services/library/playbackSession";
import { createId, debounce } from "../utils/misc";
import { hasTrackMetadataEdits, isCorruptedOrSuspiciousMetadata } from "../services/metadata/types";
import { inferFilenameMetadata } from "../services/metadata/filename";
import { bindPlaybackHelpers, refreshPreparedTrack, resetPlaybackRuntime, usePlaybackStore } from "./playbackStore";
import { useSettingsStore } from "./settingsStore";
import { toast } from "./toastStore";
import { bindLyricsTrackLookup, useLyricsStore } from "./lyricsStore";
import { currentAuthState } from "../services/cloud/cloudAuthService";
import { syncTrackMetadata } from "../services/cloud/cloudMetadataSyncService";
import { removeTrackFromCloud } from "../services/cloud/cloudDeletionService";
import { getPlayUrl, invalidatePlayUrl } from "../services/cloud/r2StorageService";
import { requestPersistentStorage } from "../services/offline/offlineService";
import { perfMark, perfMeasure } from "../utils/perf";

export type LibraryStatus = "loading" | "ready" | "error";

export type TrackPlaybackStats = {
  lastPlayedAt: number | null;
  playCount: number;
};

type LibraryState = {
  tracks: Track[];
  playlists: Playlist[];
  trackStats: Record<string, TrackPlaybackStats>;
  status: LibraryStatus;
  loadError: string | null;
  importProgress: ImportProgress | null;
  lastImportOutcome: ImportOutcome | null;
  /** In-flight startup availability revalidation; resolves after `ready`. */
  startupRevalidation: Promise<void> | null;

  init: () => Promise<void>;
  importItems: (items: ImportItem[]) => Promise<ImportOutcome>;
  removeTracks: (ids: string[]) => Promise<void>;
  toggleLike: (trackId: string) => Promise<void>;
  setLiked: (trackId: string, liked: boolean) => Promise<void>;
  setTracksLiked: (trackIds: string[], liked: boolean) => Promise<void>;
  replaceTrackArtwork: (trackId: string, artwork: File) => Promise<void>;
  resetTrackArtwork: (trackId: string) => Promise<void>;

  createPlaylist: (name: string) => Promise<Playlist>;
  renamePlaylist: (playlistId: string, name: string) => Promise<void>;
  deletePlaylist: (playlistId: string) => Promise<void>;
  addToPlaylist: (playlistId: string, trackIds: string[]) => Promise<void>;
  removeFromPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  reorderPlaylist: (playlistId: string, from: number, to: number) => Promise<void>;

  grantFileAccess: (trackId: string) => Promise<boolean>;
  relinkTrack: (trackId: string, file: ImportItem) => Promise<void>;
  markTrackPlayed: (trackId: string) => Promise<void>;
  clearLibrary: () => Promise<void>;
  /** Applies a cloud-side patch (object key, status, sync stamp) to one track. */
  applyCloudUpdate: (trackId: string, patch: Partial<Track>) => Promise<void>;
  /** Removes the local audio copy for a track whose cloud copy is confirmed. */
  removeLocalAudioCopy: (trackId: string) => Promise<void>;
  /** Marks a track as broken due to persistent playback/decoding failure. */
  markTrackBroken: (trackId: string, info: { category: BrokenCategory; description: string; summary?: string; originalMessage?: string; errorCode?: string }) => Promise<void>;
  /** Restores a broken track back to normal available status. */
  restoreBrokenTrack: (trackId: string) => Promise<void>;
  /** Downloads and stores a local copy of a cloud track (explicit action). */
  keepLocalCopyFromCloud: (trackId: string) => Promise<void>;
  updateTrackMetadata: (
    trackId: string,
    metadata: { title: string; artist?: string; album?: string; description: string },
  ) => Promise<{ syncStatus: "synced" | "queued" | "local"; error?: string }>;
};

function playbackSessionSnapshot(): PlaybackSession | null {
  const playback = usePlaybackStore.getState();
  if (!playback.currentTrackId) return null;
  // The store clock may lag real playback in throttled tabs; correct it from
  // the audio element before anything is saved or shown.
  playback.syncFromEngine(true);
  const fresh = usePlaybackStore.getState();
  return {
    queueTrackIds: fresh.queueTrackIds,
    queueIndex: fresh.queueIndex,
    contextTrackIds: fresh.contextTrackIds,
    context: fresh.context,
    currentTrackId: fresh.currentTrackId,
    positionMs: Math.round(fresh.currentTimeMs),
    savedAt: Date.now(),
  };
}

let sessionWriteQueue: Promise<void> = Promise.resolve();

function queuePlaybackSessionWrite(snapshot: PlaybackSession | null): Promise<void> {
  const write = async () => {
    if (snapshot) await savePlaybackSession(snapshot);
    else await clearPlaybackSession();
  };
  const queued = sessionWriteQueue.catch(() => undefined).then(write);
  sessionWriteQueue = queued.catch((error) => {
    console.warn("Failed to save the playback session", error);
  });
  return queued;
}

function sessionPayload(): Promise<void> {
  return queuePlaybackSessionWrite(playbackSessionSnapshot());
}

const persistSession = debounce(() => {
  void sessionPayload().catch(() => undefined);
}, 1200);

/** Called on pause/track change; flushes immediately rather than debounced. */
function persistSessionNow(): Promise<void> {
  persistSession.cancel();
  return sessionPayload();
}

export function schedulePlaybackSessionPersist(): void {
  persistSession();
}

export function flushPlaybackSessionNow(): Promise<void> {
  return persistSessionNow();
}

export function startPlaybackSessionCheckpointing(intervalMs = 15000): () => void {
  const timer = window.setInterval(() => {
    if (usePlaybackStore.getState().isPlaying) {
      void persistSessionNow().catch(() => undefined);
    }
  }, intervalMs);
  return () => window.clearInterval(timer);
}

/** Stops playback and drops the queue and the saved session (their track references are stale). */
export async function resetPlaybackState(): Promise<void> {
  resetPlaybackRuntime();
  persistSession.cancel();
  await queuePlaybackSessionWrite(null);
}

let queueSubscribed = false;

let cloudSyncCallback: (() => Promise<void>) | null = null;
export function registerCloudSyncCallback(cb: () => Promise<void>): () => void {
  cloudSyncCallback = cb;
  return () => {
    if (cloudSyncCallback === cb) cloudSyncCallback = null;
  };
}

/**
 * Pushes library changes to the cloud after local writes have already
 * succeeded. Cloud failures never roll the local change back; they surface
 * as a toast and the next sync reconciles. Idempotent by construction.
 */
const scheduleCloudPush = debounce(async () => {
  if (!cloudSyncCallback) return;
  const auth = await currentAuthState();
  if (auth.status === "authenticated") {
    void cloudSyncCallback().catch(() => undefined);
  }
}, 1500);

let statsWriteQueue: Promise<void> = Promise.resolve();

function enqueueStatsWrite(trackId: string, lastPlayedAt: number, playCount: number): void {
  statsWriteQueue = statsWriteQueue
    .then(async () => {
      await repository.updateTrack(trackId, { lastPlayedAt, playCount });
    })
    .catch((error) => {
      console.warn("Failed to persist track playback statistics", error);
    });
}

function cacheImportedArtwork(trackId: string, url: string): void {
  void repository.getArtwork(trackId).catch(() => undefined).then((stored) => {
    if (useLibraryStore.getState().tracks.find((track) => track.id === trackId)?.customArtwork) return;
    if (stored || getArtworkUrl(trackId)?.startsWith("blob:")) {
      void loadArtworkUrl(trackId);
      return;
    }
    setCachedArtworkForTrack(trackId, url);
    upgradeArtworkToPersisted(trackId, url);
  });
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  tracks: [],
  playlists: [],
  trackStats: {},
  status: "loading",
  loadError: null,
  importProgress: null,
  lastImportOutcome: null,
  startupRevalidation: null,

  init: async () => {
    if (!queueSubscribed) {
      queueSubscribed = true;
      // Queue edits (add, remove, reorder, shuffle) are saved too, not only pause/seek/track change.
      usePlaybackStore.subscribe((state, prev) => {
        if (state.queueTrackIds !== prev.queueTrackIds) schedulePlaybackSessionPersist();
      });
    }
    bindLyricsTrackLookup(
      (id) => get().tracks.find((track) => track.id === id),
      () => get().tracks,
    );
    bindPlaybackHelpers({
      libraryTracks: () => get().tracks,
      getTrackForPlayback: async (id) => get().tracks.find((track) => track.id === id),
      currentTrack: () => {
        const playback = usePlaybackStore.getState();
        return get().tracks.find((track) => track.id === playback.currentTrackId);
      },
      notifyTrackStarted: async (trackId) => {
        schedulePlaybackSessionPersist();
        await get().markTrackPlayed(trackId);
      },
      syncTrackDuration: async (trackId, durationMs) => {
        const tracks = get().tracks;
        const current = tracks.find((track) => track.id === trackId);
        if (!current) return;
        const wasMissing = current.durationMs === null;
        if (!wasMissing && Math.abs((current.durationMs ?? 0) - durationMs) < 1000) return;
        const updatedTrack = { ...current, durationMs };
        await repository.updateTrack(trackId, { durationMs });
        set({ tracks: get().tracks.map((track) => (track.id === trackId ? updatedTrack : track)) });
        if (wasMissing) {
          const lyricsState = useLyricsStore.getState();
          if (lyricsState.trackId === trackId && lyricsState.status === "not-found") {
            void lyricsState.retry(updatedTrack);
          }
        }
      },
      markTrackAvailability: async (trackId, availability) => {
        const tracks = get().tracks;
        const current = tracks.find((track) => track.id === trackId);
        if (!current) return;
        if (current.availability === availability) return; // nothing to mark or heal
        await repository.updateTrack(trackId, { availability });
        set({ tracks: tracks.map((track) => (track.id === trackId ? { ...track, availability } : track)) });
      },
      persistPrefs: () => {
        const playback = usePlaybackStore.getState();
        const settings = useSettingsStore.getState();
        settings.update({ volume: playback.volume, shuffle: playback.shuffleEnabled, repeatMode: playback.repeatMode });
      },
      persistPosition: () => {
        schedulePlaybackSessionPersist();
      },
      markTrackBroken: async (trackId, info) => {
        await get().markTrackBroken(trackId, info);
      },
      restoreBrokenTrack: async (trackId) => {
        await get().restoreBrokenTrack(trackId);
      },
    });

    try {
      const [tracks, playlists] = await Promise.all([repository.listTracks(), repository.listPlaylists()]);

      // Healing migration: safely clean any corrupted cached metadata (mojibake from prior buggy parser)
      const corruptedUpdates: Array<{ id: string; patch: Partial<Track> }> = [];
      const sanitizedTracks = tracks.map((track) => {
        const edited = hasTrackMetadataEdits(track);
        const titleCorrupted = !edited && isCorruptedOrSuspiciousMetadata(track.title);
        const artistCorrupted = !edited && isCorruptedOrSuspiciousMetadata(track.artist);
        const albumCorrupted = isCorruptedOrSuspiciousMetadata(track.album);

        if (!titleCorrupted && !artistCorrupted && !albumCorrupted) {
          return track;
        }

        const fallback = inferFilenameMetadata(track.fileName, {
          title: titleCorrupted ? undefined : track.title,
          artist: artistCorrupted || track.artist === "Unknown Artist" ? undefined : track.artist,
        });
        const newTitle = titleCorrupted ? (fallback.title || "Unknown Track") : track.title;
        const newArtist = artistCorrupted ? (fallback.artist || "Unknown Artist") : track.artist;
        const newAlbum = albumCorrupted ? "" : track.album;
        const metadataFromFilename = titleCorrupted ? true : track.metadataFromFilename;

        corruptedUpdates.push({
          id: track.id,
          patch: {
            title: newTitle,
            artist: newArtist,
            album: newAlbum,
            metadataFromFilename,
          },
        });

        return {
          ...track,
          title: newTitle,
          artist: newArtist,
          album: newAlbum,
          metadataFromFilename,
        };
      });

      if (corruptedUpdates.length > 0) {
        await repository.updateTracksBatch(corruptedUpdates);
      }

      const initialStats: Record<string, TrackPlaybackStats> = {};
      for (const track of sanitizedTracks) {
        if (track.lastPlayedAt !== null || track.playCount > 0) {
          initialStats[track.id] = { lastPlayedAt: track.lastPlayedAt, playCount: track.playCount };
        }
      }

      // `ready` is committed as soon as the persisted library is in the store.
      // Availability revalidation re-reads per-track storage and scales with
      // the library size — gating `ready` on it kept large libraries on the
      // loading skeleton for minutes (Phase 8C follow-up investigation), so it
      // runs in the background below instead.
      set({ tracks: sanitizedTracks, trackStats: initialStats, playlists, status: "ready" });

      // Restore last session (paused; playback needs a user gesture).
      const session = await loadPlaybackSession();
      if (session?.currentTrackId && sanitizedTracks.some((track) => track.id === session.currentTrackId)) {
        const known = new Set(sanitizedTracks.map((track) => track.id));
        const queueTrackIds = session.queueTrackIds.filter((id) => known.has(id));
        // Deleted tracks shift positions: re-derive the index of the saved slot
        // (kept entries before it) instead of reusing the stale number.
        const keptBefore = session.queueTrackIds.slice(0, Math.max(0, session.queueIndex)).filter((id) => known.has(id)).length;
        const queueIndex = session.queueTrackIds[session.queueIndex] === session.currentTrackId
          ? keptBefore
          : queueTrackIds.indexOf(session.currentTrackId);
        usePlaybackStore.getState().restoreQueue({
          queueTrackIds,
          queueIndex,
          contextTrackIds: session.contextTrackIds.filter((id) => known.has(id)),
          context: session.context,
          currentTrackId: session.currentTrackId,
          positionMs: session.positionMs,
        });
      }

      // Background availability revalidation: corrects moved/removed files and
      // persists the honest statuses after `ready`. Failures are best-effort —
      // the broken-track flows re-check availability on demand.
      const revalidation = revalidateAccess(sanitizedTracks, { changedOnly: true })
        .then(async (availabilityUpdates) => {
          const applied = new Map(sanitizedTracks.map((track) => [track.id, track.availability]));
          const changed = [...availabilityUpdates.entries()].filter(([id, availability]) => {
            const current = get().tracks.find((track) => track.id === id);
            // Respect availability changes made after `ready` (user actions,
            // imports): only patch tracks still holding the init-time value.
            return current && current.availability === applied.get(id) && current.availability !== availability;
          });
          if (changed.length === 0) return;
          await repository.updateTracksBatch(changed.map(([id, availability]) => ({ id, patch: { availability } })));
          set({
            tracks: get().tracks.map((track) => {
              const update = changed.find(([id]) => id === track.id);
              return update ? { ...track, availability: update[1] } : track;
            }),
          });
        })
        .catch((error) => {
          console.warn("Startup availability revalidation failed:", error);
        });
      set({ startupRevalidation: revalidation });
    } catch (error) {
      const message =
        error instanceof DBError
          ? error.message
          : "Your library could not be loaded from this device's storage.";
      set({ status: "error", loadError: message });
    }
  },

  importItems: async (items) => {
    const { tracks } = get();
    const { prefs } = useSettingsStore.getState();
    set({ importProgress: { done: 0, total: items.length, currentName: "" } });
    try {
      const outcome = await importAudioItems(items, {
        existingTracks: tracks,
        storeCopies: prefs.storeAudioCopies,
        onProgress: (progress) => set({ importProgress: progress }),
      });
      if (outcome.added > 0 || (outcome.updated && outcome.updated > 0)) {
        requestPersistentStorage();
        const fresh = await repository.listTracks();
        set({ tracks: fresh });
        if (outcome.newTracks && outcome.newTracks.length > 0) {
          void resolveArtworkForAlbumBatch(outcome.newTracks, {
            onTrackArtworkResolved: cacheImportedArtwork,
          });
        }
        if (outcome.updatedTracks && outcome.updatedTracks.length > 0) {
          for (const updatedTrack of outcome.updatedTracks) {
            evictArtworkUrlCache(updatedTrack.id);
            void loadArtworkUrl(updatedTrack);
          }
          void resolveArtworkForAlbumBatch(outcome.updatedTracks.filter((track) => !track.customArtwork), {
            onTrackArtworkResolved: cacheImportedArtwork,
          });
        }
        if (prefs.autoFetchLyrics && outcome.newTracks) {
          for (const track of outcome.newTracks) {
            void useLyricsStore.getState().resolveForTrack(track);
          }
        }
      }
      set({ lastImportOutcome: outcome });
      return outcome;
    } finally {
      set({ importProgress: null });
    }
  },

  removeTracks: async (ids) => {
    const idSet = new Set(ids);
    const tracks = get().tracks.filter((track) => idSet.has(track.id));

    await repository.deleteTracks(ids);

    // Cloud cleanup happens after the local removal is committed. A failure
    // here is reported but never blocks the user's local action, and local
    // data is already safe.
    const cloudBacked = tracks.filter((track) => track.objectKey);
    if (cloudBacked.length > 0) {
      void currentAuthState().then(async (auth) => {
        if (auth.status !== "authenticated") return;
        let failed = 0;
        for (let start = 0; start < cloudBacked.length; start += 4) {
          const results = await Promise.allSettled(cloudBacked.slice(start, start + 4).map(removeTrackFromCloud));
          failed += results.filter((result) => result.status === "rejected").length;
        }
        if (failed > 0) toast("error", `${failed} cloud copies could not be removed after deleting tracks locally.`);
        for (const track of cloudBacked) invalidatePlayUrl(track.objectKey as string);
      }).catch(() => toast("error", "Could not check cloud access after removing tracks locally."));
    }

    const remainingTracks = get().tracks.filter((track) => !idSet.has(track.id));
    for (const removed of tracks) {
      const albumKey = getAlbumArtworkCacheKey(removed);
      const hasAlbumSibling =
        albumKey.startsWith("album::") &&
        remainingTracks.some((rem) => getAlbumArtworkCacheKey(rem) === albumKey);
      invalidateArtworkCacheForTrack(removed, {
        includeAlbum: !hasAlbumSibling,
        markUrlFailed: false,
      });
    }
    for (const id of ids) {
      evictArtworkUrlCache(id);
    }
    const nextStats = { ...get().trackStats };
    for (const id of ids) {
      delete nextStats[id];
    }
    set({
      tracks: get().tracks.filter((track) => !idSet.has(track.id)),
      trackStats: nextStats,
      playlists: get().playlists.map((playlist) => ({
        ...playlist,
        trackIds: playlist.trackIds.filter((id) => !idSet.has(id)),
      })),
    });
    // Playlists that referenced removed tracks lose those references — persist that.
    await Promise.all(get().playlists.map((playlist) => repository.putPlaylist(playlist)));
    const playback = usePlaybackStore.getState();
    if (playback.currentTrackId && idSet.has(playback.currentTrackId)) {
      await resetPlaybackState();
    } else if (playback.queueTrackIds.some((id) => idSet.has(id)) || playback.contextTrackIds.some((id) => idSet.has(id))) {
      // Removed tracks must not stay queued: advancing onto one would stop playback with "Track not found".
      const queueTrackIds = playback.queueTrackIds.filter((id) => !idSet.has(id));
      usePlaybackStore.setState({
        queueTrackIds,
        queueIndex: playback.currentTrackId ? queueTrackIds.indexOf(playback.currentTrackId) : -1,
        contextTrackIds: playback.contextTrackIds.filter((id) => !idSet.has(id)),
      });
    }
    scheduleCloudPush();
  },

  toggleLike: async (trackId) => {
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track) return;
    await get().setLiked(trackId, !track.isLiked);
  },

  replaceTrackArtwork: async (trackId, artwork) => {
    const cover = await prepareManualArtwork(artwork);
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track) throw new Error("This track is no longer in the library.");
    await repository.putTrackWithFiles(track, { artwork: cover }, (current) => ({ ...current, customArtwork: true }), true);
    set((state) => ({
      tracks: state.tracks.map((item) => item.id === trackId ? { ...item, customArtwork: true } : item),
    }));
    if (get().tracks.some((item) => item.id === trackId)) {
      setCachedArtworkForTrack(trackId, URL.createObjectURL(cover));
    }
  },

  resetTrackArtwork: async (trackId) => {
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track?.customArtwork) return;
    const updated = await repository.putTrackWithFiles(track, { artwork: null }, (current) => ({
      ...current, customArtwork: false,
    }), true);
    set((state) => ({
      tracks: state.tracks.map((item) => item.id === trackId ? { ...item, customArtwork: false } : item),
    }));
    invalidateArtworkCacheForTrack(track, { includeAlbum: false, markUrlFailed: false });
    evictArtworkUrlCache(trackId);
    if (get().tracks.some((item) => item.id === trackId)) void loadArtworkUrl(updated);
  },

  setLiked: async (trackId, liked) => {
    set({ tracks: get().tracks.map((track) => (track.id === trackId ? { ...track, isLiked: liked } : track)) });
    try {
      await repository.updateTrack(trackId, { isLiked: liked });
      scheduleCloudPush();
    } catch (error) {
      set({ tracks: get().tracks.map((track) => (track.id === trackId ? { ...track, isLiked: !liked } : track)) });
      toast("error", error instanceof DBError ? error.message : "Could not save the liked state.");
    }
  },

  setTracksLiked: async (trackIds, liked) => {
    const selected = new Set(trackIds);
    const changed = new Set(get().tracks.filter((track) => selected.has(track.id) && track.isLiked !== liked).map((track) => track.id));
    if (!changed.size) return;
    await repository.updateTracksBatch(Array.from(changed, (id) => ({ id, patch: { isLiked: liked } })));
    set((state) => ({
      tracks: state.tracks.map((track) => changed.has(track.id) ? { ...track, isLiked: liked } : track),
    }));
    scheduleCloudPush();
  },

  createPlaylist: async (name) => {
    const now = Date.now();
    const playlist: Playlist = { id: createId(), name: name.trim(), description: "", trackIds: [], createdAt: now, updatedAt: now };
    await repository.putPlaylist(playlist);
    set({ playlists: [...get().playlists, playlist] });
    scheduleCloudPush();
    return playlist;
  },

  renamePlaylist: async (playlistId, name) => {
    const playlist = get().playlists.find((item) => item.id === playlistId);
    if (!playlist) return;
    const updated = { ...playlist, name: name.trim(), updatedAt: Date.now() };
    await repository.putPlaylist(updated);
    set({ playlists: get().playlists.map((item) => (item.id === playlistId ? updated : item)) });
    scheduleCloudPush();
  },

  deletePlaylist: async (playlistId) => {
    // Deleting a playlist never deletes tracks (rules §6).
    await repository.deletePlaylist(playlistId);
    set({ playlists: get().playlists.filter((item) => item.id !== playlistId) });
    scheduleCloudPush();
  },

  addToPlaylist: async (playlistId, trackIds) => {
    const playlist = get().playlists.find((item) => item.id === playlistId);
    if (!playlist) return;
    const additions = trackIds.filter((id) => !playlist.trackIds.includes(id));
    if (additions.length === 0) return;
    const updated = { ...playlist, trackIds: [...playlist.trackIds, ...additions], updatedAt: Date.now() };
    await repository.putPlaylist(updated);
    set({ playlists: get().playlists.map((item) => (item.id === playlistId ? updated : item)) });
    scheduleCloudPush();
  },

  removeFromPlaylist: async (playlistId, trackId) => {
    const playlist = get().playlists.find((item) => item.id === playlistId);
    if (!playlist) return;
    const updated = {
      ...playlist,
      trackIds: playlist.trackIds.filter((id) => id !== trackId),
      updatedAt: Date.now(),
    };
    await repository.putPlaylist(updated);
    set({ playlists: get().playlists.map((item) => (item.id === playlistId ? updated : item)) });
    scheduleCloudPush();
  },

  reorderPlaylist: async (playlistId, from, to) => {
    const playlist = get().playlists.find((item) => item.id === playlistId);
    if (!playlist) return;
    const trackIds = [...playlist.trackIds];
    if (from < 0 || from >= trackIds.length || to < 0 || to >= trackIds.length) return;
    const [moved] = trackIds.splice(from, 1);
    trackIds.splice(to, 0, moved);
    const updated = { ...playlist, trackIds, updatedAt: Date.now() };
    await repository.putPlaylist(updated);
    set({ playlists: get().playlists.map((item) => (item.id === playlistId ? updated : item)) });
    scheduleCloudPush();
  },

  grantFileAccess: async (trackId) => {
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track) return false;
    const result = await regainHandleAccess(track).catch(() => "denied");
    if (result === "granted" || result === "available") {
      await repository.updateTrack(trackId, { availability: "available" });
      set({ tracks: get().tracks.map((item) => (item.id === trackId ? { ...item, availability: "available" } : item)) });
      return true;
    }
    return false;
  },

  relinkTrack: async (trackId, file) => {
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track) return;
    try {
      const { updated, warning } = await relinkTrackWithFile(track, file);
      set({ tracks: get().tracks.map((item) => (item.id === trackId ? updated : item)) });
      if (warning) toast("info", warning);
      else toast("success", `Linked "${updated.title}" to the selected file.`);
    } catch (error) {
      toast("error", error instanceof Error ? error.message : "The selected file could not be linked.");
    }
  },

  markTrackPlayed: async (trackId) => {
    perfMark("skip:mark-played:start");
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track) return;
    const now = Date.now();
    const currentStats = get().trackStats[trackId];
    const currentPlayCount = currentStats ? currentStats.playCount : track.playCount;
    const newPlayCount = currentPlayCount + 1;
    const newStats: TrackPlaybackStats = { lastPlayedAt: now, playCount: newPlayCount };

    // Update trackStats in Zustand: keeps state.tracks reference unchanged, avoiding full-library render cascades
    set({
      trackStats: { ...get().trackStats, [trackId]: newStats },
    });
    perfMeasure("skip:mark-played-state", "skip:mark-played:start", "skip:mark-played:state-end");

    // Queue IndexedDB write sequentially to preserve play count accuracy and prevent stale writes
    enqueueStatsWrite(trackId, now, newPlayCount);
    perfMeasure("skip:db-writes", "skip:mark-played:start", "skip:mark-played:end");
  },

  clearLibrary: async () => {
    await repository.clearLibrary();
    clearArtworkCache();
    void invalidateDesktopArtworkCache({ clearAll: true });
    set({ tracks: [], playlists: [], trackStats: {}, lastImportOutcome: null });
    await resetPlaybackState();
  },

  applyCloudUpdate: async (trackId, patch) => {
    await repository.updateTrack(trackId, patch);
    set({ tracks: get().tracks.map((track) => (track.id === trackId ? { ...track, ...patch, id: trackId } : track)) });
  },

  removeLocalAudioCopy: async (trackId) => {
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track) return;
    // The cloud copy and its metadata must both be confirmed before a local
    // copy may be discarded — never the other way around.
    if (!track.objectKey || track.cloudStatus !== "ready") {
      toast("error", "The cloud copy is not confirmed yet. Upload the track before removing the local copy.");
      return;
    }
    await repository.deleteAudioBlob(trackId);
    const playback = usePlaybackStore.getState();
    const isCurrent = playback.currentTrackId === trackId;
    if (isCurrent) playback.pause();
    const patch: Partial<Track> = {
      accessMode: "cloud",
      availability: isCurrent && track.objectKey ? "available" : track.availability,
    };
    await repository.updateTrack(trackId, patch);
    set({ tracks: get().tracks.map((item) => (item.id === trackId ? { ...item, ...patch } : item)) });
    toast("success", `Local copy removed. “${track.title}” now plays from the cloud.`);
  },

  keepLocalCopyFromCloud: async (trackId) => {
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track || !track.objectKey) return;
    try {
      const url = await getPlayUrl(track.objectKey, { forceFresh: true });
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Download failed (${response.status}).`);
      const blob = await response.blob();
      await repository.putAudioBlob(trackId, blob);
      const patch: Partial<Track> = { accessMode: "stored-copy", availability: "available" };
      await repository.updateTrack(trackId, patch);
      set({ tracks: get().tracks.map((item) => (item.id === trackId ? { ...item, ...patch } : item)) });
      toast("success", `Stored a local copy of “${track.title}”. It will play offline.`);
    } catch (error) {
      toast("error", error instanceof Error ? error.message : "The local copy could not be downloaded.");
    }
  },

  markTrackBroken: async (trackId, info) => {
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track) return;
    const currentRetries = track.broken?.retryCount ?? 0;
    const brokenData: BrokenInfo = {
      isBroken: true,
      category: info.category,
      description: info.description,
      summary: info.summary,
      originalMessage: info.originalMessage,
      errorCode: info.errorCode,
      failedAt: Date.now(),
      retryCount: currentRetries + 1,
    };
    const patch: Partial<Track> = {
      availability: "broken",
      broken: brokenData,
    };
    await repository.updateTrack(trackId, patch);
    set({
      tracks: get().tracks.map((item) => (item.id === trackId ? { ...item, ...patch } : item)),
    });
  },

  updateTrackMetadata: async (trackId, metadata) => {
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track) {
      throw new Error("Track not found.");
    }
    const cleanTitle = metadata.title.trim();
    if (!cleanTitle) {
      throw new Error("Track title cannot be empty.");
    }
    const cleanArtist = metadata.artist?.trim();
    const identityChanged = track.title !== cleanTitle || (cleanArtist !== undefined && track.artist !== cleanArtist);
    const cleanAlbum = metadata.album?.trim();
    const cleanDescription = metadata.description.trim();
    const now = Date.now();
    const patch: Partial<Track> = {
      title: cleanTitle,
      ...(cleanAlbum === undefined ? {} : { album: cleanAlbum }),
      ...(cleanArtist === undefined ? {} : { artist: cleanArtist }),
      description: cleanDescription,
      metadataEdited: identityChanged || (cleanAlbum !== undefined && track.album !== cleanAlbum) || hasTrackMetadataEdits(track),
      updatedAt: now,
    };

    // 1. Save locally in IndexedDB first
    await repository.updateTrack(trackId, patch);
    set((state) => ({
      tracks: state.tracks.map((item) => (item.id === trackId ? { ...item, ...patch } : item)),
    }));
    const updatedTrack = get().tracks.find((item) => item.id === trackId);
    if (!updatedTrack) throw new Error("Track not found.");

    // Invalidate discovery for the old identity while keeping the stored cover until a replacement is ready.
    if (identityChanged) {
      const lyrics = useLyricsStore.getState();
      if (isTauriRuntime() && lyrics.trackId === trackId && lyrics.status !== "ready") {
        lyrics.resetForTrackChange(trackId);
      }
      const hadOnlineCache = getCachedArtworkEntry(track) !== undefined;
      if (!updatedTrack.customArtwork && (hadOnlineCache || !getArtworkUrl(trackId)?.startsWith("blob:"))) {
        const albumKey = getAlbumArtworkCacheKey(track);
        const hasAlbumSibling =
          albumKey.startsWith("album::") &&
          get().tracks.some(
            (other) => other.id !== trackId && getAlbumArtworkCacheKey(other) === albumKey,
          );
        invalidateArtworkCacheForTrack(track, {
          includeAlbum: !hasAlbumSibling,
          markUrlFailed: false,
        });
        evictArtworkUrlCache(trackId);
        void loadArtworkUrl(updatedTrack);
      }
    }

    // 2. Check cloud sync
    const auth = await currentAuthState().catch(() => ({ status: "anonymous" as const }));
    if (auth.status !== "authenticated") {
      return { syncStatus: "local" };
    }

    // 3. Attempt cloud sync
    try {
      await syncTrackMetadata(updatedTrack);
      const syncedPatch: Partial<Track> = { lastSyncedAt: Date.now() };
      await repository.updateTrack(trackId, syncedPatch);
      set({
        tracks: get().tracks.map((item) => (item.id === trackId ? { ...item, ...syncedPatch } : item)),
      });
      return { syncStatus: "synced" };
    } catch (error) {
      // Sync failed; syncTrackMetadata has queued it for retry
      const message = error instanceof Error ? error.message : "Sync failed";
      return { syncStatus: "queued", error: message };
    }
  },

  restoreBrokenTrack: async (trackId) => {
    const track = get().tracks.find((item) => item.id === trackId);
    if (!track) return;
    const patch: Partial<Track> = {
      availability: "available",
      broken: null,
    };
    await repository.updateTrack(trackId, patch);
    set({
      tracks: get().tracks.map((item) => (item.id === trackId ? { ...item, ...patch } : item)),
    });
  },
}));

useLibraryStore.subscribe((state, previous) => {
  if (state.tracks !== previous.tracks) refreshPreparedTrack(state.tracks);
});

/**
 * Selects a single track by ID while keeping the reference stable when only
 * background play-history counters (`lastPlayedAt`, `playCount`) change.
 */
export function useTrackById(trackId: string | null): Track | null {
  const prevRef = useRef<Track | null>(null);
  return useLibraryStore((state) => {
    if (!trackId) {
      prevRef.current = null;
      return null;
    }
    const found = state.tracks.find((item) => item.id === trackId) ?? null;
    if (!found) {
      prevRef.current = null;
      return null;
    }
    const prev = prevRef.current;
    if (
      prev &&
      prev.id === found.id &&
      prev.title === found.title &&
      prev.artist === found.artist &&
      prev.album === found.album &&
      prev.durationMs === found.durationMs &&
      prev.isLiked === found.isLiked &&
      prev.availability === found.availability &&
      prev.accessMode === found.accessMode &&
      prev.objectKey === found.objectKey &&
      prev.artworkObjectKey === found.artworkObjectKey &&
      prev.cloudStatus === found.cloudStatus &&
      prev.description === found.description
    ) {
      return prev;
    }
    prevRef.current = found;
    return found;
  });
}
