import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useLibraryStore, useTrackById } from "../../stores/libraryStore";
import { usePlaybackStore } from "../../stores/playbackStore";
import { toast } from "../../stores/toastStore";
import type { Track } from "../../types";
import { buildCommandCatalog } from "./commands";

export type CommandControls = {
  queueOpen: boolean;
  onToggleQueue: () => void;
  onOpenCreatePlaylist: () => void;
};

export function useCommandCatalog(open: boolean, tracks: Track[], {
  queueOpen, onToggleQueue, onOpenCreatePlaylist,
}: CommandControls) {
  const navigate = useNavigate();
  const toggleLike = useLibraryStore((state) => state.toggleLike);

  const currentTrackId = usePlaybackStore((state) => open ? state.currentTrackId : null);
  const currentTrack = useTrackById(currentTrackId);
  const isPlaying = usePlaybackStore((state) => open && state.isPlaying);
  const isMuted = usePlaybackStore((state) => open && state.isMuted);
  const shuffleEnabled = usePlaybackStore((state) => open && state.shuffleEnabled);
  const repeatMode = usePlaybackStore((state) => open ? state.repeatMode : "off");

  const catalog = useMemo(
    () =>
      open
        ? buildCommandCatalog({
            navigate: (to) => navigate(to),
            toggleQueue: onToggleQueue,
            openCreatePlaylist: onOpenCreatePlaylist,
            currentTrack: currentTrack ?? null,
            tracks,
            isPlaying,
            isMuted,
            shuffleEnabled,
            repeatMode,
            queueOpen,
            togglePlay: () => usePlaybackStore.getState().togglePlay(),
            nextTrack: () => usePlaybackStore.getState().next(true),
            previousTrack: () => usePlaybackStore.getState().previous(),
            toggleShuffle: () => usePlaybackStore.getState().toggleShuffle(),
            cycleRepeat: () => usePlaybackStore.getState().cycleRepeat(),
            toggleMute: () => usePlaybackStore.getState().toggleMute(),
            toggleLike: (id) => toggleLike(id),
            playTrackFromContext: (trackId, contextIds, ctx) =>
              usePlaybackStore.getState().playTrackFromContext(trackId, contextIds, ctx),
            notifyInfo: (msg) => toast("info", msg),
          })
        : [],
    [
      open,
      navigate,
      onToggleQueue,
      onOpenCreatePlaylist,
      currentTrack,
      tracks,
      isPlaying,
      isMuted,
      shuffleEnabled,
      repeatMode,
      queueOpen,
      toggleLike,
    ],
  );

  return { catalog, isPlaying, isMuted, repeatMode };
}
