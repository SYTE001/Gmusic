import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useLibraryStore } from "../stores/libraryStore";
import { usePlaybackStore } from "../stores/playbackStore";
import { normalizeForSearch } from "../utils/misc";
import type { Playlist, Track } from "../types";
import { Artwork } from "./Artwork";
import { CloseIcon, LibraryIcon, PlaylistIcon, SearchIcon } from "./Icons";
import { useCloudStore } from "../stores/cloudStore";

const EMPTY_SEARCH_TRACKS: Track[] = [];
const EMPTY_SEARCH_PLAYLISTS: Playlist[] = [];

/**
 * Local-only search over the indexed library and playlists (PRD §7.10).
 * Never issues network requests. `/` or Ctrl/Cmd+K focuses the input.
 *
 * Rendered once per visible layout region (desktop sidebar / mobile top
 * bar); the global shortcut only focuses the instance that is actually
 * visible, so the two never fight.
 */
export function SearchField({ inTopBar = false }: { inTopBar?: boolean }) {
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const hasQuery = query.trim().length > 0;
  const tracks = useLibraryStore((state) => (hasQuery ? state.tracks : EMPTY_SEARCH_TRACKS));
  const playlists = useLibraryStore((state) => (hasQuery ? state.playlists : EMPTY_SEARCH_PLAYLISTS));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      if (typing) return;
      if (event.key === "/") {
        // Skip instances hidden by the responsive layout swap (display:none
        // subtrees report a null offsetParent).
        const input = inputRef.current;
        if (!input || input.offsetParent === null) return;
        event.preventDefault();
        input.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const results = useMemo(() => {
    const normalized = normalizeForSearch(query);
    if (normalized.length === 0) return { tracks: [] as Track[], playlists: playlists.slice(0, 3) };
    const matchedTracks = tracks
      .filter(
        (track) =>
          normalizeForSearch(track.title).includes(normalized) ||
          normalizeForSearch(track.artist).includes(normalized) ||
          normalizeForSearch(track.album).includes(normalized) ||
          normalizeForSearch(track.fileName).includes(normalized),
      )
      .slice(0, 8);
    const matchedPlaylists = playlists.filter((playlist) => normalizeForSearch(playlist.name).includes(normalized)).slice(0, 4);
    return { tracks: matchedTracks, playlists: matchedPlaylists };
  }, [query, tracks, playlists]);

  const showResults = focused && query.trim().length > 0;
  const hasAnyResults = results.tracks.length > 0 || results.playlists.length > 0;

  const playTrack = (track: Track) => {
    const contextTracks = results.tracks.length > 0 ? results.tracks.map((item) => item.id) : [track.id];
    usePlaybackStore.getState().playTrackFromContext(track.id, contextTracks, { type: "search", label: `Search “${query}”` });
  };

  // Results render in a body portal so the scrollable sidebar can never clip
  // them (Phase 8C). Anchored to the field rect; scrolling the page closes.
  const wrapperRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [resultsStyle, setResultsStyle] = useState<CSSProperties>({});

  const closeResults = useCallback(() => setFocused(false), []);

  useLayoutEffect(() => {
    if (!showResults || !wrapperRef.current) return;
    const rect = wrapperRef.current.getBoundingClientRect();
    setResultsStyle({ top: rect.bottom + 6, left: rect.left, width: rect.width });
  }, [showResults, query, results]);

  useEffect(() => {
    if (!showResults) return;
    const onScrollOrResize = (event: Event) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      closeResults();
    };
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [showResults, closeResults]);

  return (
    <div ref={wrapperRef} className={`relative ${inTopBar ? "flex-1" : "w-full"}`}>
      <div
        className="flex items-center gap-2.5 rounded-lg border bg-surface-raised px-3 py-2 transition-colors focus-within:border-accent border-line"
      >
        <SearchIcon size={16} className="shrink-0 text-text-muted" />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && results.tracks[0]) {
              playTrack(results.tracks[0]);
            }
          }}
          placeholder="Search your library…"
          aria-label="Search your library"
          title="Search — press / to focus"
          className="w-full bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted [&::-webkit-search-cancel-button]:hidden"
        />
        {!query && (
          <span className="hidden min-[900px]:inline-flex items-center gap-1" aria-hidden>
            <span className="kbd-hint">Ctrl</span>
            <span className="kbd-hint">K</span>
          </span>
        )}
        {query && (
          <button type="button" className="text-text-muted hover:text-text-primary" aria-label="Clear search" onClick={() => setQuery("")}>
            <CloseIcon size={15} />
          </button>
        )}
      </div>

      {showResults &&
        createPortal(
          <div
            ref={panelRef}
            className="surface-card fixed z-40 overflow-hidden p-1.5 shadow-overlay animate-fade-in"
            style={resultsStyle}
            role="listbox"
            aria-label="Search results"
          >
          {!hasAnyResults && <p className="px-3 py-2 text-sm text-text-muted">No matches in your library for “{query}”.</p>}
          {results.playlists.length > 0 && (
            <div className="px-3 pb-1 pt-1.5 text-2xs font-semibold uppercase tracking-wide text-text-muted">Playlists</div>
          )}
          {results.playlists.map((playlist) => (
            <button
              key={playlist.id}
              type="button"
              role="option"
              aria-selected={false}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-text-primary transition-colors hover:bg-surface-hover"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                navigate(`/playlist/${playlist.id}`);
                setQuery("");
              }}
            >
              <PlaylistIcon size={16} className="text-text-muted" />
              <span className="truncate">{playlist.name}</span>
              <span className="ml-auto text-xs text-text-muted">{playlist.trackIds.length} songs</span>
            </button>
          ))}
          {results.tracks.length > 0 && (
            <div className="px-3 pb-1 pt-1.5 text-2xs font-semibold uppercase tracking-wide text-text-muted">Songs</div>
          )}
          {results.tracks.map((track) => (
            <button
              key={track.id}
              type="button"
              role="option"
              aria-selected={false}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-surface-hover"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                playTrack(track);
                setQuery("");
              }}
            >
              <Artwork trackId={track.id} alt="" className="size-8 shrink-0" rounded="rounded" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-text-primary">{track.title}</span>
                <span className="block truncate text-xs text-text-secondary">{track.artist || "Unknown artist"}</span>
              </span>
            </button>
          ))}
          {results.tracks.length > 0 && (
            <button
              type="button"
              className="mt-1 flex w-full items-center gap-2 rounded-lg border-t px-3 py-2 text-left text-xs text-accent transition-colors hover:bg-surface-hover border-line"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                navigate(`/library?q=${encodeURIComponent(query)}`);
                setQuery("");
              }}
            >
              <LibraryIcon size={14} />
              See all songs in Library
            </button>
          )}
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * Mobile-only top strip: navigation drawer trigger, library search, and the
 * cloud/offline status badges. Hidden from the 900px breakpoint up, where
 * search and status live in the sidebar.
 */
export function MobileTopBar({
  onOpenSidebar,
  onOpenCommandPalette,
}: {
  onOpenSidebar: () => void;
  onOpenCommandPalette?: () => void;
}) {
  return (
    <header
      data-glass
      className="sticky top-0 z-30 flex min-[900px]:hidden items-center gap-2 border-b bg-app-bg px-3 pb-2.5 border-line pt-[max(0.625rem,env(safe-area-inset-top))]"
    >
      <button type="button" className="icon-btn" aria-label="Open navigation" onClick={onOpenSidebar}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
      <SearchField inTopBar />
      {onOpenCommandPalette && (
        <button
          type="button"
          className="icon-btn shrink-0"
          aria-label="Open Command Palette"
          title="Quick Actions (Ctrl+K)"
          onClick={onOpenCommandPalette}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z" />
          </svg>
        </button>
      )}
      <CloudBadge />
      <OfflineBadge />
    </header>
  );
}

/** Cloud status chip. Appears only when signed in to the optional cloud mode. */
export function CloudBadge({ compact = false }: { compact?: boolean }) {
  const status = useCloudStore((state) => state.status);
  const syncStatus = useCloudStore((state) => state.syncStatus);
  if (status !== "authenticated") return null;
  const label =
    syncStatus === "syncing"
      ? "Syncing your library…"
      : syncStatus === "error"
        ? "Cloud sync failed — your local library is unchanged"
        : "Cloud library connected";
  if (compact) {
    return (
      <div className="flex items-center gap-2 px-3 py-1 text-xs text-text-secondary" title={label} aria-label={label}>
        <span
          className={syncStatus === "error" ? "size-1.5 rounded-full bg-danger" : "size-1.5 rounded-full"}
          style={syncStatus === "error" ? undefined : { background: "var(--accent)" }}
          aria-hidden
        />
        {syncStatus === "syncing" ? "Syncing…" : "Cloud connected"}
      </div>
    );
  }
  return (
    <span
      className="hidden shrink-0 items-center gap-1.5 rounded-full bg-surface-raised px-3 py-1.5 text-xs text-text-secondary sm:flex"
      title={label}
      aria-label={label}
    >
      <span
        className={syncStatus === "error" ? "size-1.5 rounded-full bg-danger" : "size-1.5 rounded-full"}
        style={syncStatus === "error" ? undefined : { background: "var(--accent)" }}
        aria-hidden
      />
      {syncStatus === "syncing" ? "Syncing…" : "Cloud"}
    </span>
  );
}

/** Offline indicator; shown only while the device is offline. */
export function OfflineBadge({ compact = false }: { compact?: boolean }) {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  if (online) return null;
  const label = "Offline — your library still works";
  if (compact) {
    return (
      <div className="flex items-center gap-2 px-3 py-1 text-xs text-text-secondary" title={label} aria-label={label}>
        <span className="size-1.5 rounded-full bg-accent" aria-hidden />
        Offline
      </div>
    );
  }
  return (
    <span className="hidden shrink-0 items-center gap-1.5 rounded-full bg-surface-raised px-3 py-1.5 text-xs text-text-secondary sm:flex">
      <span className="size-1.5 rounded-full bg-accent" aria-hidden />
      {label}
    </span>
  );
}
