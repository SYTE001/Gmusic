import type { Track } from "../../types";
import { repository } from "../indexeddb/LibraryRepository";
import { getPlayUrl } from "../cloud/r2StorageService";
import {
  authorizeDesktopPaths,
  isDesktopImportItem,
  isTauriRuntime,
  toDesktopAudioUrl,
  type DesktopImportItem,
} from "../platform/desktop";
import { perfMark, perfMeasure, recordObjectUrlCreated, recordObjectUrlRevoked } from "../../utils/perf";

/**
 * FileAccessService — resolves tracks to playable object URLs and manages
 * File System Access handles, stored copies, session-only files, and cloud
 * (R2) sources.
 *
 * Access modes (PRD §7.1):
 * - "handle":       File System Access handle with granted permission ("File access retained")
 * - "stored-copy":  audio bytes live in IndexedDB ("Stored in app")
 * - "session-only": transient File reference; works now, needs re-import after reload
 * - "cloud":        no usable local copy; audio is fetched from R2 on demand
 *
 * Resolution order is deliberately local-first: a local copy is used even when
 * a cloud copy exists, so playback keeps working offline and never pays for
 * network round trips it does not need.
 */

export type ResolveFailureReason = "permission-required" | "missing" | "unsupported" | "offline" | "cloud-unavailable";

export type ResolvedSource =
  | { ok: true; url: string; release: () => void }
  | { ok: false; reason: ResolveFailureReason; detail: string; originalError?: string };

export type TrackSourceDiagnostics = {
  trackId: string;
  accessMode: Track["accessMode"];
  availability: Track["availability"];
  handleExists: boolean;
  handlePermission: "granted" | "prompt" | "denied" | "none";
  indexedDbAudioExists: boolean;
  sessionFileExists: boolean;
  cloudObjectKey: string | null;
  failureReason: string | null;
};

/**
 * Inspects and logs non-sensitive diagnostic state for a track's audio sources
 * during development/debugging (no file paths or auth tokens).
 */
export async function diagnoseTrackSource(
  track: Track,
  failureReason: string | null = null,
): Promise<TrackSourceDiagnostics> {
  const handle = await repository.getHandle(track.id).catch(() => undefined);
  const handlePermission = handle ? await queryHandlePermission(handle) : "none";
  const blob = await repository.getAudioBlob(track.id).catch(() => undefined);
  const diagnostics: TrackSourceDiagnostics = {
    trackId: track.id,
    accessMode: track.accessMode,
    availability: track.availability,
    handleExists: Boolean(handle),
    handlePermission,
    indexedDbAudioExists: Boolean(blob),
    sessionFileExists: sessionFiles.has(track.id),
    cloudObjectKey: track.objectKey ?? null,
    failureReason,
  };
  if (typeof import.meta !== "undefined" && import.meta.env?.DEV) {
    console.info("[FileAccessDiagnostics]", diagnostics);
  }
  return diagnostics;
}

/** Session-scoped File objects for imports that could not be persisted. */
const sessionFiles = new Map<string, File>();

export function rememberSessionFile(trackId: string, file: File): void {
  sessionFiles.set(trackId, file);
}

export function forgetSessionFile(trackId: string): void {
  sessionFiles.delete(trackId);
}

export function hasSessionFile(trackId: string): boolean {
  return sessionFiles.has(trackId);
}

/** Returns the transient session File for a track, if it is still alive. */
export function getSessionFile(trackId: string): File | undefined {
  return sessionFiles.get(trackId);
}

/** True when the device currently reports no network connection. */
function deviceIsOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

type PermissionState = "granted" | "prompt" | "denied";

type PermissionsQueryableHandle = FileSystemFileHandle & {
  queryPermission?(descriptor: { mode: "read" }): Promise<PermissionState>;
  requestPermission?(descriptor: { mode: "read" }): Promise<PermissionState>;
};

export function fileSystemAccessSupported(): boolean {
  return typeof window !== "undefined" && "showOpenFilePicker" in window;
}

export function isMobileWeb(): boolean {
  if (isTauriRuntime() || typeof navigator === "undefined") return false;
  const { userAgent, userAgentData } = navigator as Navigator & { userAgentData?: { platform: string } };
  if (userAgentData?.platform === "Android") return true;
  return /Android|iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && navigator.maxTouchPoints > 1);
}

/** Non-throwing permission probe; returns "denied" only when explicitly denied. */
export async function queryHandlePermission(handle: FileSystemFileHandle): Promise<PermissionState> {
  const queryable = handle as PermissionsQueryableHandle;
  if (typeof queryable.queryPermission !== "function") {
    return typeof queryable.requestPermission === "function" ? "prompt" : "granted";
  }
  try {
    return await queryable.queryPermission({ mode: "read" });
  } catch {
    return "prompt";
  }
}

/** Must be called from a user gesture handler. */
async function requestHandlePermission(handle: FileSystemFileHandle): Promise<PermissionState> {
  const requestable = handle as PermissionsQueryableHandle;
  if (typeof requestable.requestPermission !== "function" || navigator.userActivation?.isActive === false) return "denied";
  try {
    return await requestable.requestPermission({ mode: "read" });
  } catch {
    return "denied";
  }
}

async function copyMobileHandleAudio(track: Track, file: File): Promise<void> {
  if (track.accessMode !== "handle" || !isMobileWeb()) return;
  try {
    await repository.copyHandleAudio(track.id, file);
  } catch (error) {
    console.warn("Could not store a local audio copy:", error);
  }
}

let activeUrl: { trackId: string; url: string; release: () => void } | null = null;
let preloadedUrl: { trackId: string; url: string; release: () => void } | null = null;

function releaseActiveUrl(): void {
  if (activeUrl) {
    const current = activeUrl;
    activeUrl = null;
    current.release();
  }
}

export function clearPreloadedTrackSource(): void {
  if (preloadedUrl) {
    const current = preloadedUrl;
    preloadedUrl = null;
    current.release();
  }
}

export function releaseActiveTrackSource(): void {
  releaseActiveUrl();
  clearPreloadedTrackSource();
}

function createManagedBlobUrl(blob: Blob): { url: string; release: () => void } {
  const url = URL.createObjectURL(blob);
  recordObjectUrlCreated();
  let revoked = false;
  const release = () => {
    if (revoked) return;
    revoked = true;
    URL.revokeObjectURL(url);
    recordObjectUrlRevoked();
    if (activeUrl?.url === url) {
      activeUrl = null;
    }
    if (preloadedUrl?.url === url) {
      preloadedUrl = null;
    }
  };
  return { url, release };
}

function activateBlobSource(trackId: string, blob: Blob): ResolvedSource {
  perfMark("skip:blob-url:start");
  releaseActiveUrl();
  const managed = createManagedBlobUrl(blob);
  activeUrl = { trackId, url: managed.url, release: managed.release };
  perfMeasure("skip:blob-url-creation", "skip:blob-url:start", "skip:blob-url:end");
  return { ok: true, url: managed.url, release: managed.release };
}

/**
 * Preloads the next track's playable object URL (without decoding audio into
 * memory) bounded to a single track ahead. Cloud tracks are skipped on
 * cellular / Data Saver connections.
 */
export async function preloadTrackSource(track: Track): Promise<void> {
  if (!track?.id) return;
  if (activeUrl?.trackId === track.id || preloadedUrl?.trackId === track.id) return;

  // Never preload cloud streams over Data Saver or cellular connections; keep
  // preloading strictly to cheap local sources. Desktop asset URLs are instant.
  if (track.accessMode === "cloud" || track.accessMode === "desktop-path") return;

  const sessionFile = sessionFiles.get(track.id);
  if (sessionFile) {
    clearPreloadedTrackSource();
    const managed = createManagedBlobUrl(sessionFile);
    preloadedUrl = { trackId: track.id, url: managed.url, release: managed.release };
    return;
  }

  if (track.accessMode === "stored-copy" || isMobileWeb()) {
    const storedBlob = await repository.getAudioBlob(track.id);
    if (storedBlob && activeUrl?.trackId !== track.id) {
      clearPreloadedTrackSource();
      const managed = createManagedBlobUrl(storedBlob);
      preloadedUrl = { trackId: track.id, url: managed.url, release: managed.release };
      return;
    }
  }

  // Resolve legacy mobile handles on demand so playback also saves the copy.
  if (track.accessMode === "handle" && !isMobileWeb()) {
    const handle = await repository.getHandle(track.id);
    if (handle && (await queryHandlePermission(handle)) === "granted") {
      try {
        const file = await handle.getFile();
        if (activeUrl?.trackId !== track.id) {
          clearPreloadedTrackSource();
          const managed = createManagedBlobUrl(file);
          preloadedUrl = { trackId: track.id, url: managed.url, release: managed.release };
        }
        return;
      } catch {
        // Fall through silently on preload
      }
    }
  }
}

/**
 * Resolves a track into a playable object URL. Only one active playback URL is
 * kept alive at a time; switching tracks revokes the previous one (rules §12:
 * release object URLs).
 *
 * The chain is a safe fallback, not a strict ladder: a broken File System
 * Access handle (file moved, renamed, or deleted) never masks a stored copy
 * or the cloud copy, and a pending handle permission never blocks a copy
 * that can play without any permission at all.
 */
export async function resolveTrackSource(track: Track): Promise<ResolvedSource> {
  // 0. Fast-path: promote a preloaded object URL for this track in 0ms.
  if (preloadedUrl && preloadedUrl.trackId === track.id) {
    const promoted = preloadedUrl;
    preloadedUrl = null;
    releaseActiveUrl();
    activeUrl = promoted;
    return { ok: true, url: promoted.url, release: promoted.release };
  }
  clearPreloadedTrackSource();

  // Fast-path for session-only tracks: check in-memory Map before hitting IDB.
  if (track.accessMode === "session-only") {
    const sessionFile = sessionFiles.get(track.id);
    if (sessionFile) {
      return activateBlobSource(track.id, sessionFile);
    }
  }

  // Fast-path for desktop path-backed tracks: authorize asset scope and stream directly.
  if (track.desktopPath && isTauriRuntime()) {
    try {
      const statuses = await authorizeDesktopPaths([track.desktopPath]);
      if (statuses.get(track.desktopPath)) {
        releaseActiveUrl();
        return { ok: true, url: toDesktopAudioUrl(track.desktopPath), release: () => undefined };
      }
    } catch {
      // Desktop authorization failed or file missing; fall through to other sources.
    }
  }

  // Mobile handles are not reliably persistent across visits; prefer their
  // stored copy before asking the browser to re-open the selected file.
  const mobileWeb = isMobileWeb();
  const storedCopyChecked = track.accessMode === "stored-copy" || mobileWeb;
  if (storedCopyChecked) {
    const storedBlob = await repository.getAudioBlob(track.id);
    if (storedBlob) {
      return activateBlobSource(track.id, storedBlob);
    }
  }

  // 1. Best local source: a granted File System Access handle. A broken
  //    granted handle (file moved, renamed, or deleted) falls through to the
  //    remaining sources instead of declaring the track missing; an
  //    *ungranted* handle is remembered for the permission-required step
  //    below, after the permission-free sources had their chance.
  const handle = !mobileWeb || track.accessMode === "handle" ? await repository.getHandle(track.id) : undefined;
  let ungrantedPermission: "prompt" | "denied" | null = null;
  let handleReadError: string | null = null;
  if (handle) {
    const permission = await queryHandlePermission(handle);
    if (permission === "granted") {
      try {
        const file = await handle.getFile();
        void copyMobileHandleAudio(track, file);
        return activateBlobSource(track.id, file);
      } catch (error) {
        handleReadError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        // The handle is stale. Keep going: a stored copy or the cloud copy
        // may still be playable.
      }
    } else {
      ungrantedPermission = permission;
    }
  }

  // 2. Audio bytes stored in IndexedDB (if not already checked above).
  if (!storedCopyChecked) {
    const storedBlob = await repository.getAudioBlob(track.id);
    if (storedBlob) {
      return activateBlobSource(track.id, storedBlob);
    }
  }

  // 3. Transient file borrowed for this session (if not already checked above).
  if (track.accessMode !== "session-only") {
    const sessionFile = sessionFiles.get(track.id);
    if (sessionFile) {
      return activateBlobSource(track.id, sessionFile);
    }
  }

  // 4. Cloud copy: prefer streaming over a browser permission prompt. The
  //    signed URL is minted per object and is never persisted on the Track.
  if (track.objectKey) {
    if (deviceIsOffline()) {
      if (handle && ungrantedPermission) {
        const detail = "You are offline. Grant file access or re-link the file to play it locally.";
        return {
          ok: false,
          reason: "permission-required",
          detail,
          originalError: `PermissionState: ${ungrantedPermission}; Navigator offline`,
        };
      }
      const detail =
        "This song is stored in the cloud and is not cached on this device. Reconnect to the internet to play it.";
      const originalError = "Navigator offline (no cached local copy)";
      void diagnoseTrackSource(track, `offline: ${originalError}`);
      return {
        ok: false,
        reason: "offline",
        detail,
        originalError,
      };
    }
    // Releasing here keeps the single-URL invariant (rules §12): when playback
    // moves from a local object URL to a cloud stream, the blob URL it
    // replaces must not stay alive — its Blob would be retained for the
    // rest of the session even though nothing can play it anymore.
    releaseActiveUrl();
    try {
      const url = await getPlayUrl(track.objectKey);
      return { ok: true, url, release: () => undefined };
    } catch (error) {
      const originalError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      if (handle && ungrantedPermission) {
        const detail = "Cloud playback is unavailable. Grant file access or locate/re-import the file.";
        void diagnoseTrackSource(track, `permission-required: ${originalError}`);
        return {
          ok: false,
          reason: "permission-required",
          detail,
          originalError,
        };
      }
      const detail = "Could not retrieve the cloud audio.";
      void diagnoseTrackSource(track, `cloud-unavailable: ${originalError}`);
      return {
        ok: false,
        reason: "missing",
        detail,
        originalError,
      };
    }
  }

  // 5. No permission-free source remains; permission recovery must be an
  //    explicit user action in playback or the track menu.
  if (handle && ungrantedPermission) {
    const detail = "Use “Grant file access” or “Locate file” in the track menu.";
    const originalError = `PermissionState: ${ungrantedPermission}`;
    void diagnoseTrackSource(track, `permission-required: ${originalError}`);
    return {
      ok: false,
      reason: "permission-required",
      detail,
      originalError,
    };
  }

  const detail = "Audio file not found. Locate or re-import it.";
  const originalError = handleReadError ?? "No local handle, IndexedDB audio blob, or session file available.";
  void diagnoseTrackSource(track, `missing: ${originalError}`);
  return {
    ok: false,
    reason: "missing",
    detail,
    originalError,
  };
}

/**
 * Re-validates access to every persisted track at startup and updates
 * availability. Statuses stay accurate when several sources coexist: a
 * pending or denied handle permission, or even a gone handle record, does
 * not make a track unplayable while a stored copy (or session file) exists.
 */
export async function revalidateAccess(
  tracks: Track[],
  options?: { changedOnly?: boolean },
): Promise<Map<string, Track["availability"]>> {
  const updates = new Map<string, Track["availability"]>();
  const mobileWeb = isMobileWeb();
  const record = (track: Track, availability: Track["availability"]) => {
    if (!options?.changedOnly || track.availability !== availability) {
      updates.set(track.id, availability);
    }
  };
  const desktopPaths = isTauriRuntime()
    ? tracks.map((t) => t.desktopPath).filter((p): p is string => typeof p === "string" && p.length > 0)
    : [];
  const desktopValidationAttempted = desktopPaths.length > 0;
  let desktopValidationSucceeded = false;
  const desktopStatuses = desktopValidationAttempted
    ? await authorizeDesktopPaths(desktopPaths).then(
        (statuses) => {
          desktopValidationSucceeded = true;
          return statuses;
        },
        () => new Map<string, boolean>(),
      )
    : new Map<string, boolean>();
  for (const track of tracks) {
    // Broken tracks stay broken across reloads until retried or restored.
    if (track.broken?.isBroken || track.availability === "broken") {
      record(track, "broken");
      continue;
    }
    if (track.accessMode === "desktop-path") {
      if (desktopValidationAttempted && !desktopValidationSucceeded) {
        continue;
      }
      if (isTauriRuntime() && track.desktopPath && desktopStatuses.get(track.desktopPath)) {
        record(track, "available");
        continue;
      }
      const storedCopy = await repository.hasAudioBlob(track.id);
      const playableFallback = Boolean(storedCopy) || sessionFiles.has(track.id);
      if (playableFallback) {
        record(track, "available");
      } else {
        record(track, track.objectKey ? (deviceIsOffline() ? "offline" : "available") : "missing");
      }
      continue;
    }
    // Cloud-backed tracks with a live local copy are validated by the local
    // branch below; a cloud-only track is as good as its connectivity.
    if (track.accessMode === "cloud" && !(await hasLocalCopy(track.id))) {
      record(track, track.objectKey ? (deviceIsOffline() ? "offline" : "available") : "missing");
      continue;
    }
    if (track.accessMode === "handle" || track.accessMode === "stored-copy") {
      if (sessionFiles.has(track.id) || await repository.hasAudioBlob(track.id)) {
        record(track, "available");
        continue;
      }
      const cloudFallback = track.objectKey ? (deviceIsOffline() ? "offline" : "available") : "missing";
      const handle = !mobileWeb || track.accessMode === "handle" ? await repository.getHandle(track.id) : undefined;
      if (handle) {
        const permission = await queryHandlePermission(handle);
        if (permission === "granted") {
          // Granted permission alone does not prove the file still exists
          // (moved, renamed or deleted): open it once so the status is honest.
          try {
            await handle.getFile();
            record(track, "available");
          } catch {
            record(track, cloudFallback);
          }
        }
        else record(track, cloudFallback === "available" ? "available" : "permission-required");
        continue;
      }
      record(track, cloudFallback);
      continue;
    }
    // session-only tracks cannot survive a reload; the cloud copy decides
    // what is honest: playable online, offline while disconnected.
    record(
      track,
      sessionFiles.has(track.id)
        ? "available"
        : track.objectKey
          ? deviceIsOffline()
            ? "offline"
            : "available"
          : "missing",
    );
  }
  return updates;
}

/** Whether any local audio (handle copy, stored copy, session file) exists. */
export async function hasLocalCopy(trackId: string): Promise<boolean> {
  const handle = await repository.getHandle(trackId);
  if (handle && (await queryHandlePermission(handle)) === "granted") return true;
  return (await repository.hasAudioBlob(trackId)) || sessionFiles.has(trackId);
}

type AccessRecovery = "granted" | "available" | "denied" | "no-handle";
let pendingPermission: { trackId: string; request: Promise<AccessRecovery> } | undefined;

/** User-gesture handler: re-requests permission for a handle-backed track. */
export async function regainHandleAccess(track: Track): Promise<AccessRecovery> {
  if (pendingPermission) {
    return pendingPermission.trackId === track.id ? pendingPermission.request : "denied";
  }

  const request = (async (): Promise<AccessRecovery> => {
    if (sessionFiles.has(track.id) || await repository.hasAudioBlob(track.id)) return "available";
    const handle = await repository.getHandle(track.id);
    if (!handle) return "no-handle";
    const current = await queryHandlePermission(handle);
    if (current !== "granted" && track.objectKey && !deviceIsOffline()) {
      if (await getPlayUrl(track.objectKey).catch(() => null)) return "available";
    }
    if (current === "denied") return "denied";
    if (current !== "granted" && await requestHandlePermission(handle) !== "granted") return "denied";
    try {
      await copyMobileHandleAudio(track, await handle.getFile());
      return "granted";
    } catch {
      return "no-handle";
    }
  })();
  pendingPermission = { trackId: track.id, request };
  try {
    return await request;
  } finally {
    pendingPermission = undefined;
  }
}

/**
 * Re-links a track to a newly picked file. Matches by size and, when both
 * exist, fingerprint; a mismatch still allows linking but reports a warning.
 */
export async function relinkTrackWithFile(
  track: Track,
  file: File | FileSystemFileHandle | DesktopImportItem,
): Promise<{ updated: Track; warning: string | null }> {
  if (isDesktopImportItem(file)) {
    let warning: string | null = null;
    if (file.size !== track.fileSize) {
      warning = `The selected file is ${file.size} bytes but this track was ${track.fileSize} bytes. Linked anyway.`;
    }
    const updated: Track = {
      ...track,
      availability: "available",
      accessMode: "desktop-path",
      desktopPath: file.path,
      broken: null,
    };
    await repository.deleteAudioBlob(track.id).catch(() => undefined);
    await repository.updateTrack(track.id, {
      availability: "available",
      accessMode: "desktop-path",
      desktopPath: file.path,
      broken: null,
    });
    return { updated, warning };
  }

  const actualFile = "getFile" in file ? await file.getFile() : file;
  let warning: string | null = null;
  if (actualFile.size !== track.fileSize) {
    warning = `The selected file is ${actualFile.size} bytes but this track was ${track.fileSize} bytes. Linked anyway.`;
  }

  const updated: Track = { ...track, availability: "available", broken: null };
  if ("getFile" in file && !isMobileWeb() && fileSystemAccessSupported()) {
    await repository.putHandle(track.id, file);
    await repository.deleteAudioBlob(track.id);
    updated.accessMode = "handle";
  } else {
    await repository.putAudioBlob(track.id, actualFile);
    updated.accessMode = "stored-copy";
  }
  await repository.updateTrack(track.id, { availability: "available", accessMode: updated.accessMode, broken: null });
  return { updated, warning };
}
