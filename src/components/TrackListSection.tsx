import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import type { PlaybackContext, Track } from "../types";
import { TrackRow } from "./TrackRow";
import { TrackActionsContext, useTrackActions } from "../features/library/useTrackActions";
import { useLibraryStore } from "../stores/libraryStore";
import { usePlaybackStore } from "../stores/playbackStore";
import { toast } from "../stores/toastStore";
import { normalizeForSearch } from "../utils/misc";
import { recordComponentRender } from "../utils/perf";
import { Select, type SelectOption } from "./Select";
import { SearchIcon } from "./Icons";

export type SortKey = "title" | "artist" | "album" | "addedAt" | "duration" | "recentlyPlayed";

// TrackRow is 3.5rem tall and has a 0.125rem gap between rows.
const ROW_STEP = 3.625;
const OVERSCAN = 6;
const savedLists = new Map<string, { externalQuery?: string; query: string; sort: SortKey; top: number }>();

export function clearTrackListPosition(pathname: string) {
  savedLists.delete(pathname);
}

const searchableFields = new WeakMap<Track, string[]>();

function matchesTrack(track: Track, query: string): boolean {
  let fields = searchableFields.get(track);
  if (!fields) {
    fields = [track.title, track.artist, track.album, track.fileName].map(normalizeForSearch);
    searchableFields.set(track, fields);
  }
  return fields.some((field) => field.includes(query));
}

const SORT_LABELS: Record<SortKey, string> = {
  title: "Title",
  artist: "Artist",
  album: "Album",
  addedAt: "Date added",
  duration: "Duration",
  recentlyPlayed: "Recently played",
};

const SORT_OPTIONS: SelectOption<SortKey>[] = (
  Object.entries(SORT_LABELS) as [SortKey, string][]
).map(([value, label]) => ({
  value,
  label,
}));

const trackSortCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function sortTracks(tracks: Track[], key: SortKey): Track[] {
  const copy = [...tracks];
  switch (key) {
    case "title":
      return copy.sort((a, b) => trackSortCollator.compare(a.title, b.title));
    case "artist":
      return copy.sort(
        (a, b) =>
          trackSortCollator.compare(a.artist || "unknown artist", b.artist || "unknown artist") ||
          trackSortCollator.compare(a.title, b.title),
      );
    case "album":
      return copy.sort(
        (a, b) =>
          trackSortCollator.compare(a.album || "unknown album", b.album || "unknown album") ||
          (a.trackNumber ?? 0) - (b.trackNumber ?? 0),
      );
    case "addedAt":
      return copy.sort((a, b) => b.addedAt - a.addedAt);
    case "duration":
      return copy.sort((a, b) => (a.durationMs ?? Infinity) - (b.durationMs ?? Infinity));
    case "recentlyPlayed":
      return copy.sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0));
    default:
      return copy;
  }
}

/**
 * Shared sort control + search filter + rendered track rows. Used by Library,
 * Liked Songs, Recently Played, and Playlist detail so conventions match
 * (PRD §7.5).
 */
function isSortAndRowVisualsUnchanged(prev: Track[], next: Track[]): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a === b) continue;
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.artist !== b.artist ||
      a.album !== b.album ||
      a.fileName !== b.fileName ||
      a.trackNumber !== b.trackNumber ||
      a.durationMs !== b.durationMs ||
      a.addedAt !== b.addedAt ||
      a.isLiked !== b.isLiked ||
      a.availability !== b.availability ||
      a.accessMode !== b.accessMode ||
      a.cloudStatus !== b.cloudStatus ||
      a.objectKey !== b.objectKey
    ) {
      return false;
    }
  }
  return true;
}

export function TrackListSection({
  tracks,
  context,
  showAlbum = true,
  showAdded = true,
  defaultSort = "title",
  searchable = true,
  externalQuery,
  emptyState,
  playlistId,
  headerRight,
  maxRowsWithoutVirtualization = 300,
  appearance = "default",
}: {
  tracks: Track[];
  context: PlaybackContext;
  showAlbum?: boolean;
  showAdded?: boolean;
  defaultSort?: SortKey;
  searchable?: boolean;
  externalQuery?: string;
  emptyState: ReactNode;
  playlistId?: string;
  headerRight?: ReactNode;
  maxRowsWithoutVirtualization?: number;
  /** "minimal" is the borderless Library control row; other pages keep the boxed controls. */
  appearance?: "default" | "minimal";
}) {
  recordComponentRender("TrackListSection");
  const minimal = appearance === "minimal";
  const { pathname } = useLocation();
  const previous = savedLists.get(pathname);
  const saved = previous?.externalQuery === externalQuery ? previous : undefined;
  const hasTracks = tracks.length > 0;
  const [sortKey, setSortKey] = useState<SortKey>(saved?.sort ?? defaultSort);
  const [localQuery, setLocalQuery] = useState(saved?.query ?? "");
  const query = externalQuery !== undefined ? externalQuery : localQuery;
  const listRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 24 });
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const { buildMenuItems, dialogs, addSelectionToPlaylist, removeSelection } = useTrackActions();
  const listInputs = useRef({ query, sortKey, maxRowsWithoutVirtualization });

  useLayoutEffect(() => {
    const previous = listInputs.current;
    if (previous.query !== query || previous.sortKey !== sortKey || previous.maxRowsWithoutVirtualization !== maxRowsWithoutVirtualization) {
      listInputs.current = { query, sortKey, maxRowsWithoutVirtualization };
      setSelected(new Set());
      anchor.current = null;
    }
  }, [query, sortKey, maxRowsWithoutVirtualization]);

  useLayoutEffect(() => {
    if (!hasTracks) {
      savedLists.delete(pathname);
      return;
    }
    const main = document.getElementById("main-content");
    const state = savedLists.get(pathname);
    if (!main) return;
    main.scrollTop = state?.externalQuery === externalQuery ? state?.top ?? 0 : 0;
    const onScroll = () => {
      const list = savedLists.get(pathname);
      if (list) list.top = main.scrollTop;
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => main.removeEventListener("scroll", onScroll);
  }, [pathname, externalQuery, hasTracks]);

  useLayoutEffect(() => {
    if (!hasTracks) return;
    const current = savedLists.get(pathname);
    savedLists.set(pathname, {
      externalQuery, query: localQuery, sort: sortKey,
      top: current?.externalQuery === externalQuery && current?.query === localQuery && current.sort === sortKey
        ? current.top : 0,
    });
  }, [pathname, externalQuery, localQuery, sortKey, hasTracks]);

  const prevFilterInputsRef = useRef<{ tracks: Track[]; query: string; sortKey: SortKey; result: Track[] } | null>(null);
  const filtered = useMemo(() => {
    const prev = prevFilterInputsRef.current;
    if (
      prev &&
      prev.query === query &&
      prev.sortKey === sortKey &&
      sortKey !== "recentlyPlayed" &&
      isSortAndRowVisualsUnchanged(prev.tracks, tracks)
    ) {
      prev.tracks = tracks;
      return prev.result;
    }
    const normalized = normalizeForSearch(query);
    const base = normalized.length > 0
      ? tracks.filter((track) => matchesTrack(track, normalized))
      : tracks;
    const result = sortTracks(base, sortKey);
    prevFilterInputsRef.current = { tracks, query, sortKey, result };
    return result;
  }, [tracks, query, sortKey]);

  const prevContextIdsRef = useRef<string[]>([]);
  const contextTrackIds = useMemo(() => {
    const prev = prevContextIdsRef.current;
    if (prev.length === filtered.length && filtered.every((item, i) => item.id === prev[i])) {
      return prev;
    }
    const next = filtered.map((item) => item.id);
    prevContextIdsRef.current = next;
    return next;
  }, [filtered]);

  const selectRow = useCallback((id: string, range: boolean | "anchor") => {
    if (range === "anchor") {
      anchor.current = id;
      return;
    }
    setSelectionMode(true);
    const start = range && anchor.current ? contextTrackIds.indexOf(anchor.current) : -1;
    const end = contextTrackIds.indexOf(id);
    if (end < 0) return;
    setSelected((previous) => {
      const next = new Set(previous);
      if (start >= 0) {
        for (const trackId of contextTrackIds.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(trackId);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (start < 0) anchor.current = id;
  }, [contextTrackIds]);

  const selectedIds = useMemo(() => selected.size ? contextTrackIds.filter((id) => selected.has(id)) : [], [contextTrackIds, selected]);

  const windowed = filtered.length > maxRowsWithoutVirtualization;
  const hasSelection = selectedIds.length > 0;
  useLayoutEffect(() => {
    const main = document.getElementById("main-content");
    const list = listRef.current;
    if (!windowed || !main || !list) return;
    const update = () => {
      const step = ROW_STEP * parseFloat(getComputedStyle(document.documentElement).fontSize);
      const top = main.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const start = Math.min(filtered.length - 1, Math.max(0, Math.floor(top / step) - OVERSCAN));
      const end = Math.min(filtered.length, Math.max(start + 1, Math.ceil((top + main.clientHeight) / step) + OVERSCAN));
      setRange((previous) => previous.start === start && previous.end === end ? previous : { start, end });
    };
    update();
    main.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : undefined;
    observer?.observe(main);
    if (list.parentElement) observer?.observe(list.parentElement);
    return () => {
      main.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [windowed, filtered.length, query, sortKey, selectionMode, hasSelection]);

  const start = windowed ? Math.min(range.start, filtered.length - 1) : 0;
  const end = windowed ? Math.min(filtered.length, Math.max(start + 1, range.end)) : filtered.length;
  const indexes = Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
  if (windowed && focusedId) {
    const index = contextTrackIds.indexOf(focusedId);
    if (index >= 0 && index < start) indexes.unshift(index);
    if (index >= end) indexes.push(index);
  }

  const selectAll = () => setSelected(new Set(contextTrackIds));
  const setLiked = (liked: boolean) => {
    void useLibraryStore.getState().setTracksLiked(selectedIds, liked).then(
      () => toast("success", liked ? "Added to Liked Songs." : "Removed from Liked Songs."),
      () => toast("error", "Could not save the selected tracks' liked state."),
    );
  };

  if (tracks.length === 0) {
    return <>{emptyState}</>;
  }

  return (
    <div onKeyDown={(event) => {
      if (!selectionMode || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "a" ||
          (event.target instanceof HTMLElement && event.target.matches("input:not([type=checkbox]), textarea, [contenteditable]"))) return;
      event.preventDefault();
      selectAll();
    }}>
      <div className={minimal ? "mb-3 flex flex-wrap items-center gap-x-5 gap-y-2" : "mb-3 flex flex-wrap items-center gap-2"}>
        {searchable && externalQuery === undefined && minimal && (
          <div className="flex h-8 min-w-48 flex-1 items-center gap-2.5">
            <SearchIcon size={16} className="shrink-0 text-text-muted" />
            <input
              type="search"
              value={localQuery}
              onChange={(event) => setLocalQuery(event.target.value)}
              placeholder="Filter these songs…"
              aria-label="Filter songs"
              className="w-full bg-transparent text-sm text-text-primary placeholder:text-text-muted"
            />
          </div>
        )}
        {searchable && externalQuery === undefined && !minimal && (
          <input
            type="search"
            value={localQuery}
            onChange={(event) => setLocalQuery(event.target.value)}
            placeholder="Filter these songs…"
            aria-label="Filter songs"
            className="w-56 max-w-full rounded-lg border bg-transparent px-3 py-1.5 text-sm outline-none focus:border-accent border-line"
            
          />
        )}
        <div className={minimal ? "ml-auto flex items-center gap-5" : "flex items-center gap-2 text-xs text-text-secondary"}>
          <span className={minimal ? "text-sm text-text-secondary" : undefined}>Sort by</span>
          <Select<SortKey>
            size="sm"
            variant={minimal ? "plain" : "default"}
            value={sortKey}
            onChange={setSortKey}
            options={SORT_OPTIONS}
            ariaLabel="Sort songs by"
            align={minimal ? "right" : "left"}
          />
          {minimal && (
            <span className="text-xs text-text-muted tabular-nums">
              {filtered.length} song{filtered.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
        {headerRight}
        <button type="button" className="btn btn-secondary btn-sm" aria-pressed={selectionMode}
          onClick={() => {
            setSelectionMode(!selectionMode);
            if (selectionMode) {
              setSelected(new Set());
              anchor.current = null;
            }
          }}>
          {selectionMode ? "Done" : "Select"}
        </button>
        {!minimal && (
          <span className="ml-auto text-xs text-text-muted tabular-nums">
            {filtered.length} song{filtered.length === 1 ? "" : "s"}
          </span>
        )}
      </div>
      {selectionMode && (
        <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Selected tracks">
          <span className="text-sm text-text-secondary" role="status">{selectedIds.length} selected</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={selectAll}>Select all matching</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={!selectedIds.length} onClick={() => addSelectionToPlaylist(selectedIds)}>Add to playlist</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={!selectedIds.length} onClick={() => setLiked(true)}>Like</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={!selectedIds.length} onClick={() => setLiked(false)}>Unlike</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={!selectedIds.length} onClick={() => {
            usePlaybackStore.getState().enqueueMany(selectedIds);
            toast("success", "Added to queue.");
          }}>Add to queue</button>
          <button type="button" className="btn btn-secondary btn-sm text-danger" disabled={!selectedIds.length} onClick={() => removeSelection(selectedIds)}>Remove from library</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
            setSelected(new Set());
            anchor.current = null;
          }}>Clear selection</button>
        </div>
      )}

      {filtered.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-text-muted border-line">
          No songs match “{query}”.
        </p>
      ) : (
        <TrackActionsContext.Provider value={{ buildMenuItems }}>
          <div
            ref={listRef}
            role="list"
            aria-label="Songs"
            className={windowed ? "relative [overflow-anchor:none]" : "space-y-0.5"}
            style={windowed ? { height: `${filtered.length * ROW_STEP - 0.125}rem` } : undefined}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
            }}
          >
            {indexes.map((index) => {
              const track = filtered[index];
              const row = (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={index + 1}
                  listSize={windowed ? filtered.length : undefined}
                  contextTrackIds={contextTrackIds}
                  context={context}
                  showAlbum={showAlbum}
                  showAdded={showAdded}
                  playlistId={playlistId}
                  selected={selected.has(track.id)}
                  selectionMode={selectionMode}
                  onSelectRow={selectRow}
                />
              );
              return windowed ? (
                <div
                  key={track.id}
                  role="presentation"
                  className="absolute inset-x-0"
                  style={{ top: `${index * ROW_STEP}rem` }}
                  onFocus={() => setFocusedId(track.id)}
                >
                  {row}
                </div>
              ) : row;
            })}
          </div>
        </TrackActionsContext.Provider>
      )}
      {dialogs}
    </div>
  );
}
