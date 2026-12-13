import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { usePlaybackStore } from "../../stores/playbackStore";
import { useLibraryStore } from "../../stores/libraryStore";
import { toast } from "../../stores/toastStore";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { LibraryMetadataSection } from "../settings/LibraryMetadataSection";
import { AddToPlaylistDialog } from "../playlists/AddToPlaylistDialog";
import type { MenuItemSpec } from "../../components/Menu";
import {
  CloudIcon,
  CloudCheckIcon,
  CopyIcon,
  EditIcon,
  FolderIcon,
  HeartIcon,
  LinkIcon,
  LyricsIcon,
  MusicNoteIcon,
  PlayIcon,
  PlusIcon,
  QueueIcon,
  SearchIcon,
  TrashIcon,
} from "../../components/Icons";
import type { Track } from "../../types";
import { useCloudStore } from "../../stores/cloudStore";
import { useDesktopAppearanceStore } from "../../stores/desktopAppearanceStore";
import { isTauriRuntime, pickDesktopSingleAudioFile, revealDesktopAudioFile } from "../../services/platform/desktop";
import { CloudStorageError } from "../../services/cloud/r2StorageService";

export interface TrackActionsContextValue {
  buildMenuItems: (track: Track, options?: { playlistId?: string }) => MenuItemSpec[];
}

export const TrackActionsContext = createContext<TrackActionsContextValue | null>(null);

export function useTrackActionsContext(): TrackActionsContextValue | null {
  return useContext(TrackActionsContext);
}

export function TrackActionsProvider({ children }: { children: ReactNode }) {
  const { buildMenuItems, dialogs } = useTrackActions();
  return (
    <TrackActionsContext.Provider value={{ buildMenuItems }}>
      {children}
      {dialogs}
    </TrackActionsContext.Provider>
  );
}

/**
 * Shared track action menu: play next, queue, like, playlist, relink, and
 * remove-from-library (with explicit confirmation — never deletes the file).
 */
export function useTrackActions() {
  const navigate = useNavigate();
  const windowsDesktop = useDesktopAppearanceStore((state) => state.supported) && isTauriRuntime();
  const [pendingRemoval, setPendingRemoval] = useState<{ ids: string[]; title?: string } | null>(null);
  const [addToPlaylistFor, setAddToPlaylistFor] = useState<string[] | null>(null);
  const [editMetadataFor, setEditMetadataFor] = useState<Track | null>(null);
  const artworkFor = useRef<string | null>(null);
  const artworkInputRef = useRef<HTMLInputElement>(null);
  const [relinkFor, setRelinkFor] = useState<Track | null>(null);
  const relinkInputRef = useRef<HTMLInputElement>(null);

  const removeTracks = useLibraryStore((state) => state.removeTracks);
  const removeLocalAudioCopy = useLibraryStore((state) => state.removeLocalAudioCopy);
  const keepLocalCopyFromCloud = useLibraryStore((state) => state.keepLocalCopyFromCloud);

  const uploadTrackToCloud = async (track: Track) => {
    const cloud = useCloudStore.getState();
    if (cloud.status !== "authenticated") {
      toast("error", "Sign in to Cloud in Settings first.");
      return;
    }
    await cloud.uploadSelected([track.id]);
  };
  const relinkTrack = useLibraryStore((state) => state.relinkTrack);
  const grantFileAccess = useLibraryStore((state) => state.grantFileAccess);
  const playback = usePlaybackStore.getState;

  const buildMenuItems = (track: Track, options?: { playlistId?: string }): MenuItemSpec[] => {
    track = useLibraryStore.getState().tracks.find((item) => item.id === track.id) ?? track;
    const items: MenuItemSpec[] = [];
    if (track.availability !== "available") {
      if (track.availability === "permission-required") {
        items.push({
          kind: "action",
          label: "Grant file access",
          icon: <LinkIcon size={16} />,
          onSelect: () => {
            void grantFileAccess(track.id).then((granted) => {
              if (granted) toast("success", "Track is available.");
              else toast("error", "Access was not granted. Use “Locate file” to re-link it.");
            });
          },
        });
      }
      items.push({
        kind: "action",
        label: "Locate file…",
        icon: <LinkIcon size={16} />,
        onSelect: () => {
          if (isTauriRuntime()) {
            void pickDesktopSingleAudioFile().then((picked) => {
              if (picked) void relinkTrack(track.id, picked);
            });
            return;
          }
          setRelinkFor(track);
          setTimeout(() => relinkInputRef.current?.click(), 0);
        },
      });
      items.push({ kind: "separator" });
    }
    items.push(
      {
        kind: "action",
        label: "Play next",
        icon: <PlayIcon size={16} />,
        onSelect: () => {
          playback().playNext(track.id);
          toast("success", "Playing next.");
        },
      },
      {
        kind: "action",
        label: "Add to queue",
        icon: <QueueIcon size={16} />,
        onSelect: () => {
          playback().enqueue(track.id);
          toast("success", "Added to queue.");
        },
      },
      { kind: "separator" },
      {
        kind: "action",
        label: track.isLiked ? "Remove from Liked Songs" : "Add to Liked Songs",
        icon: <HeartIcon size={16} filled={track.isLiked} />,
        onSelect: () => {
          void useLibraryStore.getState().toggleLike(track.id);
          toast("success", track.isLiked ? "Removed from Liked Songs." : "Added to Liked Songs.");
        },
      },
      {
        kind: "action",
        label: "Add to playlist…",
        icon: <PlusIcon size={16} />,
        onSelect: () => setAddToPlaylistFor([track.id]),
      },
    );
    if (options?.playlistId) {
      const playlistId = options.playlistId;
      items.push({
        kind: "action",
        label: "Remove from this playlist",
        icon: <TrashIcon size={16} />,
        onSelect: () => {
          void useLibraryStore.getState().removeFromPlaylist(playlistId, track.id);
          toast("success", "Removed from playlist.");
        },
      });
    }

    // Direct navigation and utility shortcuts
    items.push(
      { kind: "separator" },
      {
        kind: "action",
        label: "Edit metadata",
        icon: <EditIcon size={16} />,
        onSelect: () => setEditMetadataFor(track),
      },
      {
        kind: "action",
        label: "Replace artwork…",
        onSelect: () => {
          artworkFor.current = track.id;
          artworkInputRef.current?.click();
        },
      },
      {
        kind: "action",
        label: "View lyrics",
        icon: <LyricsIcon size={16} />,
        onSelect: () => {
          const currentId = usePlaybackStore.getState().currentTrackId;
          if (currentId !== track.id) {
            usePlaybackStore.getState().startTrack(track.id, { autoplay: true });
          }
          navigate("/now-playing?lyrics=1");
        },
      },
    );

    if (windowsDesktop && track.availability === "available" && track.accessMode === "desktop-path" && track.desktopPath) {
      const path = track.desktopPath;
      items.push({
        kind: "action",
        label: "Open file location",
        icon: <FolderIcon size={16} />,
        onSelect: () => {
          void revealDesktopAudioFile(path).catch(() => toast("error", "The audio file could not be shown in File Explorer."));
        },
      });
    }

    if (track.customArtwork) {
      items.push({
        kind: "action",
        label: "Reset to automatic artwork",
        onSelect: () => {
          void useLibraryStore.getState().resetTrackArtwork(track.id).then(
            () => toast("success", "Automatic artwork restored."),
            () => toast("error", "Could not reset artwork."),
          );
        },
      });
    }

    if (track.artist) {
      items.push({
        kind: "action",
        label: `Go to artist (${track.artist})`,
        icon: <SearchIcon size={16} />,
        onSelect: () => {
          navigate(`/library?q=${encodeURIComponent(track.artist)}`);
        },
      });
    }

    if (track.album) {
      items.push({
        kind: "action",
        label: `Go to album (${track.album})`,
        icon: <MusicNoteIcon size={16} />,
        onSelect: () => {
          navigate(`/library?q=${encodeURIComponent(track.album)}`);
        },
      });
    }

    items.push({
      kind: "action",
      label: "Copy song info",
      icon: <CopyIcon size={16} />,
      onSelect: () => {
        const text = track.artist ? `${track.artist} - ${track.title}` : track.title;
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(text).then(
            () => toast("success", `Copied "${text}"`),
            () => toast("error", "Could not copy to clipboard."),
          );
        } else {
          toast("info", text);
        }
      },
    });
    const cloud = useCloudStore.getState();
    if (cloud.status === "authenticated" || track.objectKey) {
      if (track.cloudStatus === "ready" && track.objectKey) {
        items.push({ kind: "separator" }, {
          kind: "action",
          label: track.accessMode === "cloud" ? "Keep a local copy" : "Remove local copy",
          icon: <CloudCheckIcon size={16} />,
          onSelect: () => {
            void (track.accessMode === "cloud"
              ? keepLocalCopyFromCloud(track.id)
              : removeLocalAudioCopy(track.id));
          },
        });
      } else {
        items.push({ kind: "separator" }, {
          kind: "action",
          label: track.cloudStatus === "uploading" ? "Uploading…" : "Upload to cloud",
          icon: <CloudIcon size={16} />,
          onSelect: () => {
            void uploadTrackToCloud(track).catch((error: unknown) => {
              if (error instanceof CloudStorageError) toast("error", error.message);
            });
          },
        });
      }
    }
    items.push(
      { kind: "separator" },
      {
        kind: "action",
        label: "Remove from library",
        icon: <TrashIcon size={16} />,
        danger: true,
        onSelect: () => setPendingRemoval({ ids: [track.id], title: track.title }),
      },
    );
    return items;
  };

  const dialogs = (
    <>
      {editMetadataFor && (
        <Modal open title="Edit metadata" onClose={() => setEditMetadataFor(null)}>
          <LibraryMetadataSection key={editMetadataFor.id} quickEdit={{ track: editMetadataFor, onClose: () => setEditMetadataFor(null) }} />
        </Modal>
      )}
      <input
        ref={artworkInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          const id = artworkFor.current;
          event.target.value = "";
          artworkFor.current = null;
          if (!file || !id) return;
          void useLibraryStore.getState().replaceTrackArtwork(id, file).then(
            () => toast("success", "Artwork updated."),
            (error: unknown) => toast("error", error instanceof Error ? error.message : "Could not update artwork."),
          );
        }}
      />
      {pendingRemoval !== null && (
        <ConfirmDialog
          open
          title="Remove from library?"
          description={
            <>
              {pendingRemoval.title ? `“${pendingRemoval.title}”` : `${pendingRemoval.ids.length} selected tracks`} will be removed from your library, playlists, and liked songs on this device.{" "}
              <strong>The original audio file on your computer is never deleted.</strong>
            </>
          }
          confirmLabel="Remove"
          onConfirm={() => {
            void removeTracks(pendingRemoval.ids).catch(() => toast("error", "Could not remove tracks.")).finally(() => setPendingRemoval(null));
          }}
          onCancel={() => setPendingRemoval(null)}
        />
      )}
      {addToPlaylistFor !== null && (
        <AddToPlaylistDialog
          open
          trackIds={addToPlaylistFor}
          onClose={() => setAddToPlaylistFor(null)}
        />
      )}
      {relinkFor !== null && (
        <input
          ref={relinkInputRef}
          type="file"
          accept="audio/*,.mp3,.m4a,.aac,.wav,.ogg,.flac,.opus"
          className="hidden"
          aria-hidden
          tabIndex={-1}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file && relinkFor) {
              void relinkTrack(relinkFor.id, file);
              setRelinkFor(null);
            }
          }}
        />
      )}
    </>
  );

  return {
    buildMenuItems,
    dialogs,
    addSelectionToPlaylist: setAddToPlaylistFor,
    removeSelection: (ids: string[]) => setPendingRemoval({ ids }),
  };
}
