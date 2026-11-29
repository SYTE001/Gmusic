import { PageCoverBackdrop, FullscreenAmbient } from "./ambient-visual";
import { useArtworkUrl } from "../../components/Artwork";
import { useSettingsStore } from "../../stores/settingsStore";
import { useVisualModeStore } from "./visualMode";
import "./visual-system.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { matchPath, useLocation } from "react-router-dom";
import { usePlaybackStore } from "../../stores/playbackStore";
import { useLibraryStore } from "../../stores/libraryStore";
import { getArtworkUrl, pendingArtwork, subscribeArtwork } from "../../services/artwork/artworkCache";
import { AMBIENT_NEUTRAL, sampleAmbientColor } from "./ambientPalette";
import "./soft-ambient.css";

function localCover(id: string | null | undefined) {
  const url = id ? getArtworkUrl(id) : undefined;
  return url?.startsWith("blob:") ? url : undefined;
}

export default function AmbientBackdrop() {
  const minimized = useRef<boolean | undefined>(undefined);
  const reconcileArtwork = useRef<(() => void) | undefined>(undefined);
  const { pathname } = useLocation();
  const playingId = usePlaybackStore((s) => s.currentTrackId);
  const playlistId = matchPath("/playlist/:id", pathname)?.params.id;
  const entityId = useLibraryStore((s) => {
    if (!playlistId) return;
    const playlist = s.playlists.find((p) => p.id === playlistId);
    if (!playlist?.trackIds.length) return;
    const members = new Set(s.tracks.map((track) => track.id));
    return playlist.trackIds.find((id) => members.has(id));
  });

  const entityCover = useArtworkUrl(entityId);
  const playingCover = useArtworkUrl(entityCover ? undefined : playingId);
  const cover = entityCover ?? playingCover;
  const dark = useSettingsStore(s => s.resolvedTheme === "dark");
  const tint = useSettingsStore(s => s.prefs.artworkTint);
  const mode = useVisualModeStore(s => s.mode);
  const [paused, setPaused] = useState(true);
  const playing = usePlaybackStore(s => s.isPlaying);
  useLayoutEffect(() => {
    document.body.dataset.visualMode = mode;
    return () => { delete document.body.dataset.visualMode; };
  }, [mode]);

  useLayoutEffect(() => {
    // The body also owns the existing menu, search and command-palette portals.
    document.body.dataset.gmAppearance = "soft-ambient";
    return () => {
      delete document.body.dataset.gmAppearance;
      document.body.style.removeProperty("--gm-ambient-color");
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const window = getCurrentWindow();
    const update = (value: boolean) => {
      if (disposed || minimized.current === value) return;
      minimized.current = value;
      setPaused(value);
      reconcileArtwork.current?.();
    };

    void (async () => {
      let receivedEvent = false;
      const stop = await window.listen<boolean>("gmusic:window-minimized", ({ payload }) => {
        receivedEvent = true;
        update(payload);
      });
      if (disposed) {
        stop();
        return;
      }
      unlisten = stop;
      const initial = await window.isMinimized();
      if (!receivedEvent) update(initial);
    })().catch((error: unknown) => {
      if (!disposed) console.warn("Could not observe the desktop window for Soft Ambient.", error);
    });

    return () => {
      disposed = true;
      minimized.current = undefined;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let controller: AbortController | undefined;
    async function reconcile() {
      controller?.abort();
      if (minimized.current !== false || document.hidden || disposed) return;
      const operation = new AbortController();
      controller = operation;
      const { signal } = operation;
      let color = AMBIENT_NEUTRAL;
      try {
        // Let foreground covers subscribe and start their own lookup first.
        await Promise.resolve();
        if (signal.aborted) return;
        let url = localCover(entityId) ?? localCover(playingId);
        if (!url) {
          await Promise.all([
            entityId && pendingArtwork(entityId),
            playingId && pendingArtwork(playingId),
          ]);
          if (signal.aborted) return;
          url = localCover(entityId) ?? localCover(playingId);
        }
        if (url) color = await sampleAmbientColor(url, signal);
      } catch {
        // An unavailable local image leaves a neutral background.
      }
      if (!signal.aborted) document.body.style.setProperty("--gm-ambient-color", color);
    }
    const unsubscribe = subscribeArtwork((id) => {
      if (id === playingId || id === entityId) void reconcile();
    });
    reconcileArtwork.current = reconcile;
    document.addEventListener("visibilitychange", reconcile);
    void reconcile();
    return () => {
      disposed = true;
      reconcileArtwork.current = undefined;
      controller?.abort();
      unsubscribe();
      document.removeEventListener("visibilitychange", reconcile);
    };
  }, [playingId, entityId]);

  return <div className="gm-ambient-backdrop" aria-hidden="true">
    {pathname === "/now-playing"
      ? <FullscreenAmbient coverSrc={tint ? cover : undefined} trackId={playingId ?? undefined}
          playing={playing} warp={mode !== "lite" && !paused} />
      : <PageCoverBackdrop coverSrc={cover ?? null} isDark={dark} />}
  </div>;
}
