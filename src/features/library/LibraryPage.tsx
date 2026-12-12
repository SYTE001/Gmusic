import { useLayoutEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useLibraryStore } from "../../stores/libraryStore";
import { usePlaybackStore } from "../../stores/playbackStore";
import { clearTrackListPosition, TrackListSection } from "../../components/TrackListSection";
import { ArtworkCard } from "../../components/ArtworkCard";
import { EmptyState } from "../../components/EmptyState";
import { LibraryEmptyState, ImportMusicButtons } from "./ImportMusic";
import { LibraryIcon, MusicNoteIcon } from "../../components/Icons";
import { formatDurationLong } from "../../utils/misc";
import { useTrackActions } from "./useTrackActions";
import { Menu } from "../../components/Menu";
import { PageSkeleton } from "../../components/PageSkeleton";
import { recordComponentRender } from "../../utils/perf";

import { BrokenPage } from "../broken/BrokenPage";

type ViewMode = "songs" | "albums" | "artists" | "broken";
let lastLibraryScroll: { view: ViewMode; top: number } | undefined;

/** All Songs / Albums / Artists / Broken views of the imported library (PRD §7.3). */
export function LibraryPage() {
  recordComponentRender("LibraryPage");
  const [searchParams, setSearchParams] = useSearchParams();
  const tracks = useLibraryStore((state) => state.tracks);
  const status = useLibraryStore((state) => state.status);
  const hasTracks = tracks.length > 0;
  const query = searchParams.get("q") ?? undefined;
  const [view, setView] = useState<{ query?: string; mode: ViewMode }>(() => ({
    query,
    mode: query === undefined ? lastLibraryScroll?.view ?? "songs" : "songs",
  }));
  const activeView = view.query === query ? view.mode : "songs";
  const { dialogs } = useTrackActions();

  useLayoutEffect(() => {
    if (status !== "ready") return;
    if (!hasTracks) {
      lastLibraryScroll = undefined;
      clearTrackListPosition("/library");
      return;
    }
    if (query !== undefined) return;
    if (activeView === "songs") {
      lastLibraryScroll = { view: activeView, top: 0 };
      return;
    }
    const main = document.getElementById("main-content");
    if (!main) return;
    const previous = lastLibraryScroll;
    main.scrollTop = previous?.view === activeView ? previous.top : 0;
    lastLibraryScroll = { view: activeView, top: main.scrollTop };
    const remember = () => { lastLibraryScroll = { view: activeView, top: main.scrollTop }; };
    main.addEventListener("scroll", remember, { passive: true });
    return () => main.removeEventListener("scroll", remember);
  }, [status, hasTracks, query, activeView]);

  const albums = useMemo(() => (activeView === "albums" ? groupAlbums(tracks) : []), [tracks, activeView]);
  const artists = useMemo(() => (activeView === "artists" ? groupArtists(tracks) : []), [tracks, activeView]);
  const brokenCount = useMemo(
    () => tracks.filter((t) => t.broken?.isBroken || t.availability === "broken").length,
    [tracks],
  );

  if (status === "error") {
    return (
      <EmptyState
        icon={<LibraryIcon size={28} />}
        title="Library storage problem"
        description="Your library could not be read from this device's storage. Other tabs may be holding the database, or storage may be corrupted. Reloading sometimes helps; your audio files are never affected."
        action={
          <button type="button" className="rounded-lg bg-accent-strong px-4 py-2 text-sm font-medium text-accent-contrast" onClick={() => window.location.reload()}>
            Reload app
          </button>
        }
      />
    );
  }

  // While the store hydrates from IndexedDB the track list is empty but the
  // library is not — show a skeleton instead of the false empty state (8C).
  if (status === "loading") {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Library</h1>
        <PageSkeleton rows={6} tiles={4} />
      </div>
    );
  }

  if (tracks.length === 0) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Library</h1>
        <LibraryEmptyState />
      </div>
    );
  }

  const filteredAlbums = query
    ? albums.filter((album) => album.name.toLowerCase().includes(query.toLowerCase()) || album.artist.toLowerCase().includes(query.toLowerCase()))
    : albums;
  const filteredArtists = query
    ? artists.filter((artist) => artist.name.toLowerCase().includes(query.toLowerCase()))
    : artists;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Library</h1>
        <ImportMusicButtons />
      </div>

      <div role="tablist" aria-label="Library views" className="flex w-fit items-center gap-1">
        {(["songs", "albums", "artists", "broken"] as ViewMode[]).map((mode) => (
          <button
            key={mode}
            role="tab"
            aria-selected={activeView === mode}
            type="button"
            className={`flex h-8 items-center gap-1.5 rounded-md px-4 text-sm capitalize transition-colors duration-150 ${
              activeView === mode
                ? "bg-surface-raised font-semibold text-text-primary"
                : "text-text-secondary hover:text-text-primary"
            }`}
            onClick={() => setView({ query, mode })}
          >
            <span>{mode}</span>
            {mode === "broken" && brokenCount > 0 && (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-danger/20 px-1.5 text-2xs font-semibold tabular-nums text-danger">
                {brokenCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {activeView === "broken" && <BrokenPage />}

      {activeView === "songs" && (
        <TrackListSection
          key={query ?? "library"}
          tracks={tracks}
          context={{ type: "library", label: "All songs" }}
          externalQuery={query}
          defaultSort="addedAt"
          appearance="minimal"
          emptyState={<LibraryEmptyState />}
        />
      )}

      {activeView === "albums" && (
        <>
          {filteredAlbums.length === 0 ? (
            <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-text-muted border-line">
              No albums match “{query}”.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {filteredAlbums.map((album) => (
                <div key={album.key} className="relative">
                  <ArtworkCard
                    artworkKey={album.artworkTrackId}
                    title={album.name}
                    subtitle={`${album.trackCount} song${album.trackCount === 1 ? "" : "s"} · ${formatDurationLong(album.totalDurationMs)}`}
                    ariaLabel={`Play album ${album.name} by ${album.artist}`}
                    onOpen={() => playAlbum(album)}
                    onPlay={() => playAlbum(album)}
                  />
                  <div className="absolute right-1 top-1">
                    <Menu
                      items={buildMenuItemsForCollection(album.tracks.map((track) => track.id))}
                      buttonLabel={`More actions for album ${album.name}`}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {activeView === "artists" && (
        <>
          {filteredArtists.length === 0 ? (
            <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-text-muted border-line">
              No artists match “{query}”.
            </p>
          ) : (
            <div className="space-y-0.5">
              {filteredArtists.map((artist) => (
                <button
                  key={artist.name}
                  type="button"
                  className="flex w-full items-center gap-4 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-surface-hover"
                  onClick={() => {
                    usePlaybackStore.getState().playContext(
                      artist.tracks.map((track) => track.id),
                      0,
                      { type: "artist", label: artist.name },
                    );
                  }}
                >
                  <span className="grid size-11 place-items-center rounded-full bg-surface-raised text-accent" aria-hidden>
                    <MusicNoteIcon size={18} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-text-primary">{artist.name}</span>
                    <span className="block text-xs text-text-secondary">
                      {artist.trackCount} song{artist.trackCount === 1 ? "" : "s"}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {query !== undefined && (
        <button
          type="button"
          className="text-xs text-text-secondary underline underline-offset-2 hover:text-text-primary"
          onClick={() => setSearchParams({})}
        >
          Clear search filter “{query}”
        </button>
      )}
      {dialogs}
    </div>
  );

  function playAlbum(album: AlbumGroup) {
    const ordered = [...album.tracks].sort((a, b) => (a.trackNumber ?? 999) - (b.trackNumber ?? 999));
    usePlaybackStore.getState().playContext(
      ordered.map((track) => track.id),
      0,
      { type: "album", label: album.name },
    );
  }
}

type AlbumGroup = {
  key: string;
  name: string;
  artist: string;
  trackCount: number;
  totalDurationMs: number;
  tracks: import("../../types").Track[];
  artworkTrackId: string | null;
};

function groupAlbums(tracks: import("../../types").Track[]): AlbumGroup[] {
  const map = new Map<string, AlbumGroup>();
  for (const track of tracks) {
    const name = track.album || "Unknown album";
    const artist = track.artist || "Unknown artist";
    const key = `${name}::${artist}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        name,
        artist,
        trackCount: 0,
        totalDurationMs: 0,
        tracks: [],
        artworkTrackId: null,
      };
      map.set(key, group);
    }
    group.tracks.push(track);
    group.trackCount += 1;
    group.totalDurationMs += track.durationMs ?? 0;
    if (!group.artworkTrackId) group.artworkTrackId = track.id;
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function groupArtists(tracks: import("../../types").Track[]): { name: string; trackCount: number; tracks: import("../../types").Track[] }[] {
  const map = new Map<string, { name: string; trackCount: number; tracks: import("../../types").Track[] }>();
  for (const track of tracks) {
    const name = track.artist || "Unknown artist";
    const existing = map.get(name) ?? { name, trackCount: 0, tracks: [] };
    existing.tracks.push(track);
    existing.trackCount += 1;
    map.set(name, existing);
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function buildMenuItemsForCollection(trackIds: string[]) {
  return [
    {
      kind: "action" as const,
      label: `Play all (${trackIds.length} songs)`,
      onSelect: () => usePlaybackStore.getState().playContext(trackIds, 0, { type: "album", label: "Album" }),
    },
    {
      kind: "action" as const,
      label: "Add album to queue",
      onSelect: () => {
        for (const id of trackIds) usePlaybackStore.getState().enqueue(id);
      },
    },
  ];
}
