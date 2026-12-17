import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useLibraryStore, useTrackById } from "../stores/libraryStore";
import { usePlaybackStore } from "../stores/playbackStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useLyricsStore } from "../stores/lyricsStore";
import { repository } from "../services/indexeddb/LibraryRepository";
import { findActiveLineIndex } from "../services/lyrics/lyricsService";
import { recordComponentRender } from "../utils/perf";
import { formatClock } from "../utils/misc";
import type { MiniPlayerMode, Track, TrackLyrics } from "../types";
import { Artwork } from "./Artwork";
import { SeekBar } from "./SeekBar";
import { CompactWindowContext } from "../features/appearance/CompactWindow";
import { TransportToggle } from "./TransportToggle";
import { Menu, type MenuItemSpec } from "./Menu";
import { isWindowsDesktop } from "../services/platform/desktop";
import { toggleNotch, useNotchOpen } from "../features/notch/controller";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExpandIcon,
  HeartIcon,
  LyricsIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  QueueIcon,
  RepeatIcon,
  RepeatOneIcon,
  ShuffleIcon,
  VolumeIcon,
  VolumeLowIcon,
  VolumeMuteIcon,
  WindowRestoreIcon,
} from "./Icons";

export const DESKTOP_MINI_PLAYER_BREAKPOINT_PX = 900;

export type ResolvedMiniPlayerMode = "compact" | "standard" | "expanded";

export function resolveMiniPlayerMode(mode: MiniPlayerMode, isDesktop: boolean): ResolvedMiniPlayerMode {
  if (!isDesktop) {
    return "compact";
  }
  if (mode === "auto") {
    return "standard";
  }
  return mode;
}

function getIsDesktopViewport(): boolean {
  if (typeof window === "undefined") return true;
  if (typeof window.innerWidth === "number" && window.innerWidth > 0) {
    return window.innerWidth >= DESKTOP_MINI_PLAYER_BREAKPOINT_PX;
  }
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(`(min-width: ${DESKTOP_MINI_PLAYER_BREAKPOINT_PX}px)`).matches;
  }
  return true;
}

/** Widths from 768px up to the desktop breakpoint render the compact mobile
    dock with the tablet-sized overflow menu (Mute/lyrics entry, Phase 8C). */
const TABLET_OVERFLOW_MENU_BREAKPOINT_PX = 768;

function getHasTabletOverflowMenu(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.innerWidth === "number" && window.innerWidth > 0) {
    return (
      window.innerWidth >= TABLET_OVERFLOW_MENU_BREAKPOINT_PX &&
      window.innerWidth < DESKTOP_MINI_PLAYER_BREAKPOINT_PX
    );
  }
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(`(min-width: ${TABLET_OVERFLOW_MENU_BREAKPOINT_PX}px)`).matches;
  }
  return false;
}

export function useIsDesktopMiniPlayer(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(getIsDesktopViewport);

  useEffect(() => {
    const update = () => setIsDesktop(getIsDesktopViewport());
    update();
    window.addEventListener("resize", update);
    const mql =
      typeof window.matchMedia === "function"
        ? window.matchMedia(`(min-width: ${DESKTOP_MINI_PLAYER_BREAKPOINT_PX}px)`)
        : null;
    mql?.addEventListener?.("change", update);
    return () => {
      window.removeEventListener("resize", update);
      mql?.removeEventListener?.("change", update);
    };
  }, []);

  return isDesktop;
}

/**
 * Isolated thin progress line for Compact mode. Subscribes directly to the
 * playback store's currentTimeMs / durationMs without causing MiniPlayer or
 * AppShell re-renders on every tick.
 */
function CompactProgressLine() {
  const fillRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let lastTimeMs = -1;
    let lastDurationMs: number | null = -1;
    const apply = (currentTimeMs: number, durationMs: number | null) => {
      if (currentTimeMs === lastTimeMs && durationMs === lastDurationMs) return;
      lastTimeMs = currentTimeMs;
      lastDurationMs = durationMs;
      const dur = durationMs ?? 0;
      const frac = dur > 0 ? Math.min(1, Math.max(0, currentTimeMs / dur)) : 0;
      const safeFrac = Number.isFinite(frac) ? frac : 0;
      if (fillRef.current) {
        fillRef.current.style.transform = `scaleX(${safeFrac})`;
      }
    };
    const initial = usePlaybackStore.getState();
    apply(initial.currentTimeMs, initial.durationMs);
    return usePlaybackStore.subscribe((state) => {
      apply(state.currentTimeMs, state.durationMs);
    });
  }, []);

  return (
    <div
      className="pointer-events-none absolute inset-x-4 bottom-0 h-[3px] overflow-hidden rounded-full bg-surface-hover"
      aria-hidden="true"
    >
      <div
        ref={fillRef}
        className="h-full w-full origin-left bg-accent transition-transform duration-100 ease-linear"
        style={{ transform: "scaleX(0)", willChange: "transform" }}
      />
    </div>
  );
}

/**
 * Isolated 1–2 line lyrics preview for Expanded mode. Reads only already-cached
 * lyrics from the repository and never initiates a network lookup when opened.
 */
function ExpandedLyricsPreview({ trackId, onOpenLyrics }: { trackId: string | null; onOpenLyrics: () => void }) {
  const lyricsVersion = useLyricsStore((state) => state.lyricsVersion);
  const [lyrics, setLyrics] = useState<TrackLyrics | null>(null);
  const [loadedForTrackId, setLoadedForTrackId] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number>(-1);

  useEffect(() => {
    let cancelled = false;
    if (!trackId) {
      setLyrics(null);
      setLoadedForTrackId(null);
      setActiveIndex(-1);
      return;
    }
    void repository
      .getLyrics(trackId)
      .then((doc) => {
        if (cancelled) return;
        setLyrics(doc ?? null);
        setLoadedForTrackId(trackId);
      })
      .catch(() => {
        if (cancelled) return;
        setLyrics(null);
        setLoadedForTrackId(trackId);
      });
    return () => {
      cancelled = true;
    };
  }, [trackId, lyricsVersion]);

  useEffect(() => {
    if (!lyrics || lyrics.format !== "lrc" || lyrics.lines.length === 0) {
      setActiveIndex(-1);
      return;
    }
    const updateLine = (timeMs: number) => {
      const idx = findActiveLineIndex(lyrics.lines, timeMs, lyrics.offsetMs);
      setActiveIndex((prev) => (prev === idx ? prev : idx));
    };
    updateLine(usePlaybackStore.getState().currentTimeMs);
    return usePlaybackStore.subscribe((state) => {
      updateLine(state.currentTimeMs);
    });
  }, [lyrics]);

  const currentDoc = loadedForTrackId === trackId ? lyrics : null;
  const isInstrumental = currentDoc?.origin?.capability === "instrumental";
  const hasLines = Boolean(currentDoc && currentDoc.lines.length > 0 && !isInstrumental);

  const effectiveActiveIndex =
    activeIndex >= 0
      ? activeIndex
      : currentDoc && currentDoc.format === "lrc" && currentDoc.lines.length > 0
        ? findActiveLineIndex(currentDoc.lines, usePlaybackStore.getState().currentTimeMs, currentDoc.offsetMs)
        : -1;

  let previewLines: string[] = [];
  if (hasLines && currentDoc) {
    if (currentDoc.format === "lrc") {
      const startIdx = effectiveActiveIndex >= 0 ? effectiveActiveIndex : 0;
      previewLines = currentDoc.lines
        .slice(startIdx, startIdx + 2)
        .map((l) => l.text.trim())
        .filter(Boolean);
    } else {
      previewLines = currentDoc.lines
        .slice(0, 2)
        .map((l) => l.text.trim())
        .filter(Boolean);
    }
  }

  return (
    <button
      type="button"
      onClick={onOpenLyrics}
      disabled={!trackId}
      aria-label="Open full lyrics"
      className="group flex min-w-0 flex-1 flex-col justify-center rounded-xl border px-3.5 py-2.5 text-left transition-colors hover:bg-surface-hover disabled:cursor-default disabled:hover:bg-transparent border-line"
      
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-text-muted">
          <LyricsIcon size={13} />
          Lyrics
        </span>
        <span className="text-2xs text-text-muted opacity-0 transition-opacity group-hover:opacity-100">
          Open lyrics
        </span>
      </div>
      {isInstrumental ? (
        <p className="truncate text-xs text-text-muted">Instrumental track</p>
      ) : previewLines.length > 0 ? (
        <div className="space-y-0.5">
          <p className="truncate text-sm font-medium text-text-primary">{previewLines[0]}</p>
          {previewLines[1] && <p className="truncate text-xs text-text-secondary">{previewLines[1]}</p>}
        </div>
      ) : (
        <p className="truncate text-xs text-text-muted">Lyrics not available</p>
      )}
    </button>
  );
}

const EMPTY_TRACKS: Track[] = [];

/**
 * Preview of up to 3 upcoming tracks from the active queue for Expanded mode.
 */
function ExpandedQueuePreview({ onOpenQueue }: { onOpenQueue: () => void }) {
  const queueTrackIds = usePlaybackStore((state) => state.queueTrackIds);
  const queueIndex = usePlaybackStore((state) => state.queueIndex);
  const tracks = useLibraryStore((state) => (queueTrackIds.length > 0 ? state.tracks : EMPTY_TRACKS));

  const upcomingTracks = useMemo(() => {
    if (queueTrackIds.length === 0 || queueIndex < 0) return EMPTY_TRACKS;
    const nextIds = queueTrackIds.slice(queueIndex + 1, queueIndex + 4);
    if (nextIds.length === 0) return EMPTY_TRACKS;
    const byId = new Map(tracks.map((t) => [t.id, t]));
    return nextIds.map((id) => byId.get(id)).filter((t): t is Track => Boolean(t));
  }, [queueTrackIds, queueIndex, tracks]);

  return (
    <div
      onClick={onOpenQueue}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpenQueue();
        }
      }}
      aria-label="Open queue panel"
      className="group flex min-w-0 flex-1 cursor-pointer flex-col justify-center rounded-xl border px-3.5 py-2.5 text-left transition-colors hover:bg-surface-hover border-line"
      
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-text-muted">
          <QueueIcon size={13} />
          Up Next
        </span>
        <span className="text-2xs text-text-muted opacity-0 transition-opacity group-hover:opacity-100">
          Open queue
        </span>
      </div>
      {upcomingTracks.length === 0 ? (
        <p className="truncate text-xs text-text-muted">No upcoming tracks in queue</p>
      ) : (
        <div className="grid grid-cols-1 gap-1 sm:grid-cols-3 sm:gap-2">
          {upcomingTracks.map((item) => (
            <div key={item.id} className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-0.5">
              <Artwork trackId={item.id} alt="" className="size-6 shrink-0" rounded="rounded" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-text-primary">{item.title}</div>
                <div className="truncate text-2xs text-text-secondary">{item.artist || "Unknown artist"}</div>
              </div>
              {item.durationMs !== null && (
                <span className="shrink-0 text-3xs tabular-nums text-text-muted">{formatClock(item.durationMs)}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const MODE_LABELS: Record<MiniPlayerMode, string> = {
  auto: "Auto",
  compact: "Compact",
  standard: "Standard",
  expanded: "Expanded",
};

/**
 * Mobile Compact Now Playing Dock (< 900px).
 * Displays album artwork, track title + artist, circular Play/Pause, Next,
 * and an isolated thin progress bar at the bottom of the dock. Secondary
 * controls live in Now Playing so the mobile dock stays uncluttered and fits
 * cleanly above the bottom navigation bar.
 */
function MobileMiniPlayerDock({ miniPlayerMode }: { miniPlayerMode: MiniPlayerMode }) {
  const openCompact = useContext(CompactWindowContext);
  const navigate = useNavigate();
  const currentTrackId = usePlaybackStore((state) => state.currentTrackId);
  const isPlaying = usePlaybackStore((state) => state.isPlaying);
  const isBuffering = usePlaybackStore((state) => state.isBuffering);
  const status = usePlaybackStore((state) => state.status);
  const error = usePlaybackStore((state) => state.error);
  const track = useTrackById(currentTrackId);
  const [showOverflowMenu, setShowOverflowMenu] = useState(getHasTabletOverflowMenu);

  // The overflow menu appears only in the 768-899px tablet band; keep it in
  // step with resizes while the mobile dock is mounted (Phase 8C).
  useEffect(() => {
    const onResize = () => setShowOverflowMenu(getHasTabletOverflowMenu());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  if (!track && status === "idle") return null;

  const controlsDisabled = !track;
  const isBusy = isBuffering || status === "loading";
  const isError = status === "error";

  const subtitleText = isError
    ? error?.title || "Playback error — tap play to retry"
    : status === "loading" && !track
      ? "Loading track…"
      : track?.artist || (track ? "Unknown artist" : "Pick a song to begin");

  return (
    <div
      className="relative z-20 shrink-0 pb-2 pt-1"
      style={{
        paddingLeft: "max(0.875rem, env(safe-area-inset-left, 0px))",
        paddingRight: "max(0.875rem, env(safe-area-inset-right, 0px))",
      }}
      data-mini-player-mode="compact"
      data-mini-player-pref={miniPlayerMode}
      data-viewport="mobile"
    >
      <div
        className="relative mx-auto flex h-[78px] w-full max-w-[1600px] items-center justify-between gap-2.5 overflow-hidden rounded-floating border bg-surface px-3 pb-[3px] border-line"
        
      >
        {/* Left: Artwork + Track info -> opens Now Playing without disturbing playback */}
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left transition-opacity duration-150 active:opacity-80 disabled:opacity-50"
          onClick={() => {
            if (track) navigate("/now-playing");
          }}
          aria-label="Open Now Playing"
          disabled={!track}
        >
          <div className="relative shrink-0">
            <Artwork
              trackId={track?.id}
              alt=""
              className="size-12 transition-opacity duration-200"
              rounded="rounded-xl"
            />
            {isBusy && (
              <span
                className="absolute inset-0 grid place-items-center rounded-xl bg-black/45 transition-opacity duration-150"
                aria-hidden="true"
              >
                <span className="size-2 rounded-full bg-white/90 animate-pulse" />
              </span>
            )}
          </div>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold leading-tight text-text-primary">
              {track?.title ?? (status === "loading" ? "Loading…" : "Nothing playing")}
            </span>
            <span
              className={`mt-0.5 block truncate text-xs leading-tight ${
                isError ? "text-danger" : "text-text-secondary"
              }`}
            >
              {subtitleText}
            </span>
          </span>
        </button>

        {/* Right: Independent Play/Pause and Next buttons (touch targets >= 44px) */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="grid size-11 shrink-0 place-items-center rounded-full bg-accent text-accent-contrast transition-transform duration-100 active:scale-95 disabled:opacity-40 disabled:active:scale-100"
            title={isPlaying ? "Pause" : "Play"}
            aria-label={isPlaying ? "Pause" : "Play"}
            onClick={() => usePlaybackStore.getState().togglePlay()}
            disabled={controlsDisabled}
          >
            {isPlaying ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
          </button>
          <button
            type="button"
            className="grid size-11 shrink-0 place-items-center rounded-full text-text-primary transition-colors duration-100 hover:bg-surface-hover active:scale-95 disabled:opacity-40 disabled:active:scale-100"
            title="Next track"
            aria-label="Next track"
            onClick={() => usePlaybackStore.getState().next(true)}
            disabled={controlsDisabled}
          >
            <NextIcon size={20} />
          </button>
          {/* 768-899px renders the compact mobile dock where the desktop
              volume control never mounts; this menu restores Mute/Unmute and
              the lyrics entry there. Phones below 768px keep the two-button
              cluster unchanged (Phase 8C). */}
          {(showOverflowMenu || openCompact) && (
            <div className="flex items-center">
              {showOverflowMenu && <VolumeControl wrapperClassName="relative flex items-center" />}
              <Menu
                buttonLabel="Player options"
                items={() => [
                  ...(openCompact ? [{ kind: "action" as const, label: "Open floating player", onSelect: openCompact }] : []),
                  {
                    kind: "action",
                    label: usePlaybackStore.getState().isMuted ? "Unmute" : "Mute",
                    icon: usePlaybackStore.getState().isMuted ? <VolumeMuteIcon size={15} /> : <VolumeIcon size={15} />,
                    onSelect: () => usePlaybackStore.getState().toggleMute(),
                  },
                  {
                    kind: "action",
                    label: "Open Lyrics",
                    icon: <LyricsIcon size={15} />,
                    onSelect: () => {
                      if (track) navigate("/now-playing?lyrics=1");
                    },
                  },
                ]}
              />
            </div>
          )}
        </div>

        {track && <CompactProgressLine />}
      </div>
    </div>
  );
}

/**
 * Persistent bottom player bar, docked across all routes (PRD §7.9) with
 * adaptive presentation modes on desktop and a compact Now Playing dock on
 * mobile. Mounted once in the shell so route changes and mode changes never
 * restart playback; high-frequency time state is isolated to progress/SeekBar
 * subtrees.
 */
export function MiniPlayer({ onToggleQueue, queueOpen }: { onToggleQueue: () => void; queueOpen: boolean }) {
  recordComponentRender("MiniPlayer");
  const isDesktop = useIsDesktopMiniPlayer();
  const miniPlayerMode = useSettingsStore((state) => state.prefs.miniPlayerMode ?? "auto");

  if (!isDesktop) {
    return <MobileMiniPlayerDock miniPlayerMode={miniPlayerMode} />;
  }

  return <DesktopMiniPlayer miniPlayerMode={miniPlayerMode} onToggleQueue={onToggleQueue} queueOpen={queueOpen} />;
}

function DesktopMiniPlayer({
  miniPlayerMode,
  onToggleQueue,
  queueOpen,
}: {
  miniPlayerMode: MiniPlayerMode;
  onToggleQueue: () => void;
  queueOpen: boolean;
}) {
  const navigate = useNavigate();
  const currentTrackId = usePlaybackStore((state) => state.currentTrackId);
  const isPlaying = usePlaybackStore((state) => state.isPlaying);
  const isBuffering = usePlaybackStore((state) => state.isBuffering);
  const status = usePlaybackStore((state) => state.status);
  const shuffleEnabled = usePlaybackStore((state) => state.shuffleEnabled);
  const repeatMode = usePlaybackStore((state) => state.repeatMode);
  const isMuted = usePlaybackStore((state) => state.isMuted);
  const track = useTrackById(currentTrackId);
  const toggleLike = useLibraryStore((state) => state.toggleLike);

  const updateSettings = useSettingsStore((state) => state.update);
  const openCompact = useContext(CompactWindowContext);
  const isDesktop = true;
  const resolvedMode = resolveMiniPlayerMode(miniPlayerMode, isDesktop);
  const notchOpen = useNotchOpen();

  if (!track && status === "idle") return null;

  const controlsDisabled = !track;

  const setPlayerMode = (nextMode: MiniPlayerMode) => {
    updateSettings({ miniPlayerMode: nextMode });
  };

  const buildModeMenuItems = (includeOverflowControls: boolean): MenuItemSpec[] => {
    const items: MenuItemSpec[] = [];
    if (openCompact) items.push({ kind: "action", label: "Open floating player", onSelect: openCompact });

    if (includeOverflowControls) {
      items.push(
        { kind: "heading", label: "Playback Controls" },
        {
          kind: "action",
          label: track?.isLiked ? "Remove from Liked Songs" : "Add to Liked Songs",
          icon: <HeartIcon size={15} filled={Boolean(track?.isLiked)} />,
          onSelect: () => {
            if (track) void toggleLike(track.id);
          },
        },
        {
          kind: "action",
          label: shuffleEnabled ? "Disable shuffle" : "Enable shuffle",
          icon: <ShuffleIcon size={15} />,
          onSelect: () => usePlaybackStore.getState().toggleShuffle(),
        },
        {
          kind: "action",
          label: `Repeat: ${repeatMode === "one" ? "One" : repeatMode === "all" ? "All" : "Off"}`,
          icon: repeatMode === "one" ? <RepeatOneIcon size={15} /> : <RepeatIcon size={15} />,
          onSelect: () => usePlaybackStore.getState().cycleRepeat(),
        },
        {
          kind: "action",
          label: "Open Lyrics",
          icon: <LyricsIcon size={15} />,
          onSelect: () => {
            if (track) navigate("/now-playing?lyrics=1");
          },
        },
        {
          kind: "action",
          label: queueOpen ? "Close Queue" : "Open Queue",
          icon: <QueueIcon size={15} />,
          onSelect: onToggleQueue,
        },
        {
          kind: "action",
          label: isMuted ? "Unmute" : "Mute",
          icon: isMuted ? <VolumeMuteIcon size={15} /> : <VolumeIcon size={15} />,
          onSelect: () => usePlaybackStore.getState().toggleMute(),
        },
        {
          kind: "action",
          label: "Open Now Playing",
          icon: <ExpandIcon size={15} />,
          onSelect: () => {
            if (track) navigate("/now-playing");
          },
        },
        { kind: "separator" },
      );
    }

    if (isWindowsDesktop()) {
      items.push({
        kind: "action",
        label: notchOpen ? "Close Mini Player" : "Open Mini Player",
        icon: <WindowRestoreIcon size={15} />,
        onSelect: () => void toggleNotch(),
      }, { kind: "separator" });
    }
    items.push(
      { kind: "heading", label: "Mini Player Mode" },
      ...(["auto", "compact", "standard", "expanded"] as const).map(
        (m): MenuItemSpec => ({
          kind: "action",
          label: m === "auto" ? `Auto (${isDesktop ? "Standard" : "Compact"})` : MODE_LABELS[m],
          icon: miniPlayerMode === m ? <CheckIcon size={15} /> : null,
          onSelect: () => setPlayerMode(m),
        }),
      ),
    );

    return items;
  };

  const activeModeLabel =
    miniPlayerMode === "auto"
      ? `Auto (${MODE_LABELS[resolvedMode]})`
      : MODE_LABELS[miniPlayerMode];

  if (resolvedMode === "compact") {
    return (
      <div
        className="relative z-20 px-2 pb-2 md:px-3 md:pb-2.5"
        data-mini-player-mode="compact"
        data-mini-player-pref={miniPlayerMode}
      >
        <div className="relative mx-auto flex h-13 max-w-[1600px] items-center justify-between gap-2 rounded-floating bg-surface px-3 shadow-raised transition-[height,padding] duration-200 ease-out md:px-4">
          {/* Left: compact artwork + title/artist */}
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
            onClick={() => navigate("/now-playing")}
            aria-label="Open Now Playing"
            disabled={!track}
          >
            <div className="relative shrink-0">
              <Artwork trackId={track?.id} alt="" className="size-9 md:size-10" rounded="rounded-md" />
              {isBuffering && (
                <span className="absolute inset-0 grid place-items-center rounded-md bg-black/40 text-3xs text-text-primary" aria-hidden>
                  …
                </span>
              )}
            </div>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-semibold text-text-primary sm:text-sm">
                {track?.title ?? "Nothing playing"}
              </span>
              <span className="block truncate text-2xs text-text-secondary">
                {track?.artist || (track ? "Unknown artist" : "Pick a song to begin")}
              </span>
            </span>
          </button>

          {/* Right: Play/Pause, Next, Open Now Playing, and overflow menu */}
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              className="grid size-9 place-items-center rounded-full bg-accent text-accent-contrast transition-transform hover:scale-105 active:scale-95 disabled:opacity-40 disabled:hover:scale-100"
              title="Play/Pause (Space)"
              aria-label={isPlaying ? "Pause" : "Play"}
              onClick={() => usePlaybackStore.getState().togglePlay()}
              disabled={controlsDisabled}
            >
              {isPlaying ? <PauseIcon size={17} /> : <PlayIcon size={17} />}
            </button>
            <button
              type="button"
              className="icon-btn size-8"
              title="Next (Shift+→)"
              aria-label="Next track"
              onClick={() => usePlaybackStore.getState().next(true)}
              disabled={controlsDisabled}
            >
              <NextIcon size={17} />
            </button>
            <button
              type="button"
              className="icon-btn hidden size-8 sm:inline-flex"
              title="Expand to full player"
              aria-label="Expand to full player"
              onClick={() => navigate("/now-playing")}
              disabled={!track}
            >
              <ExpandIcon size={16} />
            </button>
            <Menu
              buttonLabel={`Player options and mode (${activeModeLabel})`}
              items={() => buildModeMenuItems(true)}
            />
          </div>

          {track && <CompactProgressLine />}
        </div>
      </div>
    );
  }

  const isExpanded = resolvedMode === "expanded";

  return (
    <div
      className="relative z-20 px-2 pb-2 md:px-3 md:pb-3"
      data-mini-player-mode={resolvedMode}
      data-mini-player-pref={miniPlayerMode}
    >
      <div
        className={`mx-auto flex max-w-[1600px] flex-col rounded-floating bg-surface shadow-raised transition-[padding,border-radius] duration-200 ease-out ${
          isExpanded ? "gap-3 px-4 py-3.5 md:px-6 md:py-4" : "px-3 md:px-5"
        }`}
      >
        {/* Expanded Dock Top Area: Lyrics Preview & Up Next Queue Preview */}
        {isExpanded && (
          <div className="flex flex-col gap-2.5 border-b pb-3 md:flex-row md:items-stretch md:gap-4 border-line">
            <ExpandedLyricsPreview
              trackId={track?.id ?? null}
              onOpenLyrics={() => navigate("/now-playing?lyrics=1")}
            />
            <ExpandedQueuePreview onOpenQueue={onToggleQueue} />
          </div>
        )}

        {/* Main Transport Row */}
        <div className={`flex items-center gap-1 md:gap-4 ${isExpanded ? "min-h-14" : "h-16 md:h-[72px]"}`}>
          {/* Left zone: artwork + title/artist + like */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5 md:w-[30%] md:flex-none md:gap-2">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-3 text-left"
              onClick={() => navigate("/now-playing")}
              aria-label="Open Now Playing"
              disabled={!track}
            >
              <div className="relative shrink-0">
                <Artwork
                  trackId={track?.id}
                  alt=""
                  className={isExpanded ? "size-14 md:size-15" : "size-11 md:size-12"}
                  rounded={isExpanded ? "rounded-lg" : "rounded-md"}
                />
                {isBuffering && (
                  <span className="absolute inset-0 grid place-items-center rounded-md bg-black/40 text-3xs text-text-primary" aria-hidden>
                    …
                  </span>
                )}
              </div>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-text-primary">{track?.title ?? "Nothing playing"}</span>
                <span className="block truncate text-xs text-text-secondary">
                  {track?.artist || (track ? "Unknown artist" : "Pick a song to begin")}
                </span>
                {isExpanded && track?.album && (
                  <span className="block truncate text-2xs text-text-muted">{track.album}</span>
                )}
              </span>
            </button>
            {track && (
              <button
                type="button"
                className="icon-btn shrink-0"
                title="Like (L)"
                aria-label={track.isLiked ? "Remove from liked songs" : "Add to liked songs"}
                aria-pressed={track.isLiked}
                onClick={() => void toggleLike(track.id)}
              >
                <HeartIcon size={17} filled={track.isLiked} className={track.isLiked ? "text-accent" : ""} />
              </button>
            )}
          </div>

          {/* Center zone: transport */}
          <div className="flex flex-none items-center justify-center gap-0.5 md:flex-1 md:gap-2">
            <TransportToggle
              className="hidden sm:inline-flex"
              active={shuffleEnabled}
              label={shuffleEnabled ? "Disable shuffle" : "Enable shuffle"}
              title="Shuffle (S)"
              onClick={() => usePlaybackStore.getState().toggleShuffle()}
            >
              <ShuffleIcon size={17} />
            </TransportToggle>
            <button
              type="button"
              className="icon-btn"
              title="Previous (Shift+←)"
              aria-label="Previous track"
              onClick={() => usePlaybackStore.getState().previous()}
              disabled={controlsDisabled}
            >
              <PrevIcon size={19} />
            </button>
            <button
              type="button"
              className="grid size-12 place-items-center rounded-full bg-accent text-accent-contrast transition-transform hover:scale-105 active:scale-95 disabled:opacity-40 disabled:hover:scale-100"
              title="Play/Pause (Space)"
              aria-label={isPlaying ? "Pause" : "Play"}
              onClick={() => usePlaybackStore.getState().togglePlay()}
              disabled={controlsDisabled}
            >
              {isPlaying ? <PauseIcon size={20} /> : <PlayIcon size={20} />}
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Next (Shift+→)"
              aria-label="Next track"
              onClick={() => usePlaybackStore.getState().next(true)}
              disabled={controlsDisabled}
            >
              <NextIcon size={19} />
            </button>
            <TransportToggle
              className="hidden sm:inline-flex"
              active={repeatMode !== "off"}
              label={
                repeatMode === "one"
                  ? "Repeat one — click for off"
                  : repeatMode === "all"
                    ? "Repeat all — click for repeat one"
                    : "Enable repeat all"
              }
              title="Repeat (R)"
              onClick={() => usePlaybackStore.getState().cycleRepeat()}
            >
              {repeatMode === "one" ? <RepeatOneIcon size={17} /> : <RepeatIcon size={17} />}
            </TransportToggle>
          </div>

          {/* Right zone: lyrics, queue, time/seek, volume, expand, mode menu */}
          <div className="flex min-w-0 flex-1 items-center justify-end gap-0.5 sm:gap-1 md:w-[34%] md:flex-none md:gap-1.5">
            <button
              type="button"
              className="icon-btn hidden sm:inline-flex"
              title="Lyrics"
              aria-label="Lyrics"
              onClick={() => navigate("/now-playing?lyrics=1")}
              disabled={!track}
            >
              <LyricsIcon size={17} />
            </button>
            <button
              type="button"
              className={`icon-btn ${queueOpen ? "text-accent" : ""}`}
              title="Queue (Q)"
              aria-label={queueOpen ? "Close queue" : "Open queue"}
              aria-pressed={queueOpen}
              onClick={onToggleQueue}
            >
              <QueueIcon size={17} />
            </button>
            <div className="hidden min-w-0 flex-1 md:block">
              <SeekBar compact />
            </div>
            <VolumeControl />
            {isDesktop && (
              <button
                type="button"
                className="icon-btn"
                title={isExpanded ? "Collapse expanded dock" : "Expand mini player dock"}
                aria-label={isExpanded ? "Collapse expanded dock" : "Expand mini player dock"}
                aria-pressed={isExpanded}
                onClick={() => setPlayerMode(isExpanded ? "standard" : "expanded")}
              >
                {isExpanded ? <ChevronDownIcon size={17} /> : <ChevronUpIcon size={17} />}
              </button>
            )}
            <button
              type="button"
              className="icon-btn hidden xl:inline-flex"
              title="Expand to full player"
              aria-label="Expand to full player"
              onClick={() => navigate("/now-playing")}
              disabled={!track}
            >
              <ExpandIcon size={17} />
            </button>
            <Menu
              buttonLabel={`Player mode (${activeModeLabel})`}
              items={() => buildModeMenuItems(!isDesktop)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Icon reflecting the volume level: muted, low (1–50%) or normal (51–100%). */
function VolumeLevelIcon({ level, size }: { level: "mute" | "low" | "normal"; size: number }) {
  if (level === "mute") return <VolumeMuteIcon size={size} />;
  if (level === "low") return <VolumeLowIcon size={size} />;
  return <VolumeIcon size={size} />;
}

/**
 * Speaker button with a frameless vertical volume slider popping up above it
 * (redesign §3): no card, panel or border — just the level icon and the
 * slider. Volume is owned by the playback store/engine; opening, closing and
 * dragging never touches playback position.
 */
function VolumeControl({ wrapperClassName = "relative hidden min-[900px]:block" }: { wrapperClassName?: string }) {
  const volume = usePlaybackStore((state) => state.volume);
  const isMuted = usePlaybackStore((state) => state.isMuted);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const effectiveVolume = isMuted ? 0 : volume;
  const level: "mute" | "low" | "normal" = effectiveVolume === 0 ? "mute" : effectiveVolume <= 0.5 ? "low" : "normal";

  // Close on outside pointerdown or Escape while open; return focus to the
  // trigger on Escape since the popover (and the slider inside it) unmounts.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const percent = Math.round(effectiveVolume * 100);

  // Default wrapper hides the control below 900px where the desktop dock
  // never mounts; the compact dock reuses it for the 768-899px band.
  return (
    <div ref={containerRef} className={wrapperClassName}>
      <button
        ref={triggerRef}
        type="button"
        className="icon-btn"
        title="Volume"
        aria-label={open ? "Close volume slider" : "Open volume slider"}
        aria-haspopup="true"
        aria-expanded={open}
        data-volume-level={level}
        onClick={() => setOpen((value) => !value)}
      >
        <VolumeLevelIcon level={level} size={17} />
      </button>
      {open && (
        <div
          role="group"
          aria-label="Volume"
          className="absolute bottom-full right-0 z-30 mb-2 flex animate-fade-in flex-col items-center gap-1.5 p-2"
        >
          <button
            type="button"
            className="icon-btn"
            title="Mute (M)"
            aria-label={isMuted || volume === 0 ? "Unmute" : "Mute"}
            aria-pressed={isMuted}
            onClick={() => usePlaybackStore.getState().toggleMute()}
          >
            <VolumeLevelIcon level={level} size={17} />
          </button>
          <input
            type="range"
            className="app-range-vertical"
            min={0}
            max={1}
            step={0.02}
            value={effectiveVolume}
            aria-label="Volume"
            aria-valuetext={`${percent}%`}
            style={{
              background: `linear-gradient(to top, var(--text-primary) ${percent}%, var(--surface-hover) ${percent}%)`,
            }}
            onChange={(event) => usePlaybackStore.getState().setVolume(Number(event.target.value))}
          />
        </div>
      )}
    </div>
  );
}
