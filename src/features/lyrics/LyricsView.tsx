import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePlaybackStore } from "../../stores/playbackStore";
import { useTrackById } from "../../stores/libraryStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useLyricsStore } from "../../stores/lyricsStore";
import { repository } from "../../services/indexeddb/LibraryRepository";
import { DB_SCHEMA_VERSION } from "../../types";
import {
  clampLyricOffset,
  hasWordTimestamps,
  parseLyricFileForPlatform,
  readLyricFileText,
} from "../../services/lyrics/lyricsService";
import type { TrackLyrics } from "../../types";
import { detectLyricsCapability } from "../../services/lyrics/capability";
import { toAmllLines } from "../../services/lyrics/amllAdapter";
import { CloseIcon, ImportIcon, LyricsIcon, OfflineIcon, SettingsIcon, WarningIcon } from "../../components/Icons";
import { MatchPickerDialog } from "./MatchPickerDialog";
import { LyricLineItem } from "./LyricLineItem";
import { LyricQuickEditor } from "./LyricQuickEditor";
import { LyricsOffsetControls } from "./LyricsOffsetControls";

// The AMLL renderer (and its stylesheet) is its own chunk, fetched only when
// a timed lyrics document is actually shown.
const AmllLyricPlayer = lazy(() => import("./AmllLyricPlayer"));

const FONT_SIZES = {
  sm: "clamp(1.1rem, 2.6vw, 1.6rem)",
  md: "clamp(1.35rem, 3.2vw, 2.1rem)",
  lg: "clamp(1.6rem, 3.8vw, 2.7rem)",
} as const;

const MOBILE_FONT_SIZES = {
  sm: "clamp(1.5rem, 6.8vw, 2.15rem)",
  md: "clamp(1.75rem, 8.5vw, 2.5rem)",
  lg: "clamp(2rem, 9.6vw, 2.75rem)",
} as const;

/**
 * Lyrics view (feature spec §3, §7). Timed lyrics are rendered and animated by
 * the AMLL player (AmllLyricPlayer), fed imperatively from the audio element's
 * clock — the timing authority — so pausing, seeking, background throttling,
 * and stalls can never make lyrics drift on an independent clock. Plain and
 * instrumental results keep this view's own static UI.
 */
export function LyricsView({
  mobile = false,
  settingsOpen: controlledSettingsOpen,
  onSettingsOpenChange,
}: {
  mobile?: boolean;
  settingsOpen?: boolean;
  onSettingsOpenChange?: (open: boolean) => void;
} = {}) {
  const currentTrackId = usePlaybackStore((state) => state.currentTrackId);
  const playbackStatus = usePlaybackStore((state) => state.status);
  const track = useTrackById(currentTrackId);
  const [loadedLyrics, setLyrics] = useState<TrackLyrics | null>(null);
  // Clear previous track's lyrics on the very first frame of a track change so
  // old lines never flash on the new song while the next lookup is deferred.
  const lyrics = loadedLyrics && loadedLyrics.trackId === currentTrackId ? loadedLyrics : null;
  const [loading, setLoading] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Mobile/tablet expose settings behind a trigger; closed by default so lyrics
  // are never covered while listening. Unmounting the view resets it.
  const [settingsOpenState, setSettingsOpenState] = useState(false);
  const settingsOpen = controlledSettingsOpen ?? settingsOpenState;
  const setSettingsOpen = useCallback(
    (next: boolean) => {
      setSettingsOpenState(next);
      onSettingsOpenChange?.(next);
    },
    [onSettingsOpenChange],
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isPlaying = usePlaybackStore((state) => state.isPlaying);
  const playbackDurationMs = usePlaybackStore((state) => state.durationMs);
  const lyricsStyle = useSettingsStore((state) => state.prefs.lyricsStyle);
  const lyricFontSize = useSettingsStore((state) => state.prefs.lyricFontSize);
  const lyricAlignment = useSettingsStore((state) => state.prefs.lyricAlignment);
  const lyricLineSpacing = useSettingsStore((state) => state.prefs.lyricLineSpacing);
  const discoveryStatus = useLyricsStore((state) => state.status);
  const discoveryPhase = useLyricsStore((state) => state.phase);
  const discoveryTrackId = useLyricsStore((state) => state.trackId);
  const discoveryVersion = useLyricsStore((state) => state.lyricsVersion);
  const candidates = useLyricsStore((state) => state.candidates);
  const errorMessage = useLyricsStore((state) => state.errorMessage);
  const resolveForTrack = useLyricsStore((state) => state.resolveForTrack);

  const currentYRef = useRef<number>(0);
  const lastTransitionRef = useRef<string>("none");
  const touchStartYRef = useRef<number | null>(null);
  const pointerDragRef = useRef<{ active: boolean; pointerId: number; lastY: number; moved: boolean }>({
    active: false,
    pointerId: -1,
    lastY: 0,
    moved: false,
  });
  const geometryRef = useRef<{
    containerHeight: number;
    maxScroll: number;
    tops: Float64Array;
    heights: Float64Array;
  } | null>(null);

  const applyTransform = useCallback((y: number, animate: boolean) => {
    const list = listRef.current;
    const geom = geometryRef.current;
    const maxScroll = geom ? geom.maxScroll : 0;
    const clamped = Math.round(Math.max(0, maxScroll > 0 ? Math.min(maxScroll, y) : y));
    const prevY = currentYRef.current;
    currentYRef.current = clamped;
    if (list) {
      const nextTransition = "none";
      if (lastTransitionRef.current !== nextTransition) {
        lastTransitionRef.current = nextTransition;
        list.style.transition = nextTransition;
      }
      if (clamped !== prevY || !animate) {
        list.style.transform = `translate3d(0, -${clamped}px, 0)`;
      }
    }
  }, []);

  // Load the lyrics document whenever the track changes or discovery writes
  // a new one (lyricsVersion), deferred until audio has started so cache reads
  // and lookups never compete with track-change audio start or first render.
  useEffect(() => {
    let cancelled = false;
    currentYRef.current = 0;
    lastTransitionRef.current = "none";
    if (listRef.current) {
      listRef.current.style.transition = "none";
      listRef.current.style.transform = "translate3d(0, 0px, 0)";
    }
    if (!currentTrackId) {
      setLyrics(null);
      setLoading(false);
      return;
    }
    setLyrics((prev) => (prev?.trackId === currentTrackId ? prev : null));
    setLoading(true);
    if (playbackStatus === "loading") {
      return () => {
        cancelled = true;
      };
    }
    const timer = setTimeout(() => {
      void repository
        .getLyrics(currentTrackId)
        .then((loaded) => {
          if (!cancelled) {
            setLyrics(loaded ?? null);
            setLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setLyrics(null);
            setLoading(false);
          }
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [currentTrackId, discoveryVersion, playbackStatus]);

  // Trigger discovery when the view opens for a track nothing has resolved
  // yet (covers first open and the auto-fetch setting being off at start).
  // Errors stay terminal — auto re-triggering from here would loop
  // checking→error forever; the "Try again" button retries on purpose.
  useEffect(() => {
    if (!track || loading || playbackStatus === "loading") return;
    if (lyrics) return;
    if (discoveryTrackId === track.id && discoveryStatus !== "idle") return;
    const timer = setTimeout(() => {
      void resolveForTrack(track);
    }, 0);
    return () => clearTimeout(timer);
  }, [track, loading, playbackStatus, lyrics, discoveryTrackId, discoveryStatus, resolveForTrack]);

  // Escape dismisses the settings sheet and must not reach the page-level
  // Escape handler (which would leave the lyrics view instead). Capture phase
  // keeps this scoped to the sheet without a global persistent listener.
  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setSettingsOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [settingsOpen, setSettingsOpen]);

  const timedLines = lyrics?.format === "lrc";

  // Maintain line-geometry cache with zero layout reads in the hot path.
  const updateGeometryCache = useCallback(() => {
    const container = containerRef.current;
    const list = listRef.current;
    if (!container || !list || !lyrics) {
      geometryRef.current = null;
      return;
    }
    const count = lyrics.lines.length;
    const tops = new Float64Array(count);
    const heights = new Float64Array(count);
    const children = list.children;
    let accTop = 0;

    for (let i = 0; i < count; i++) {
      const el = children[i] as HTMLElement | undefined;
      const h = el ? el.offsetHeight || 40 : 40;
      tops[i] = accTop;
      heights[i] = h;
      accTop += h;
    }

    const containerHeight = container.clientHeight || 400;
    const listHeight = list.offsetHeight || accTop;
    const maxScroll = Math.max(0, listHeight - containerHeight);

    geometryRef.current = {
      containerHeight,
      maxScroll,
      tops,
      heights,
    };
  }, [lyrics]);

  // Measure geometry after DOM changes or typography setting changes (plain lyrics only)
  useLayoutEffect(() => {
    if (timedLines) {
      geometryRef.current = null;
      return;
    }
    updateGeometryCache();
  }, [timedLines, lyrics, loading, lyricFontSize, lyricLineSpacing, lyricAlignment, updateGeometryCache]);

  // Update geometry cache on container resize (debounced via rAF, plain lyrics only)
  useEffect(() => {
    if (timedLines) return;
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    let rafId = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        updateGeometryCache();
      });
    });
    observer.observe(container);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [timedLines, updateGeometryCache]);

  const nudgeManualScroll = useCallback(
    (deltaY: number) => {
      applyTransform(currentYRef.current + deltaY, false);
    },
    [applyTransform],
  );

  const onWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (!lyrics) return;
      nudgeManualScroll(e.deltaY);
    },
    [lyrics, nudgeManualScroll],
  );

  const onTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 1) {
      touchStartYRef.current = e.touches[0].clientY;
    }
  }, []);

  const onTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length === 1 && touchStartYRef.current !== null) {
        const y = e.touches[0].clientY;
        const dy = touchStartYRef.current - y;
        touchStartYRef.current = y;
        nudgeManualScroll(dy);
      }
    },
    [nudgeManualScroll],
  );

  const onTouchEnd = useCallback(() => {
    touchStartYRef.current = null;
  }, []);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch" || e.button !== 0) return;
    pointerDragRef.current = {
      active: true,
      pointerId: e.pointerId,
      lastY: e.clientY,
      moved: false,
    };
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = pointerDragRef.current;
      if (!drag.active || drag.pointerId !== e.pointerId) return;
      const dy = drag.lastY - e.clientY;
      if (!drag.moved && Math.abs(dy) < 4) return;
      drag.moved = true;
      drag.lastY = e.clientY;
      nudgeManualScroll(dy);
    },
    [nudgeManualScroll],
  );

  const onPointerUpOrCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerDragRef.current.pointerId === e.pointerId) {
      pointerDragRef.current.active = false;
    }
  }, []);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const geom = geometryRef.current;
      const pageStep = geom && geom.containerHeight > 0 ? geom.containerHeight * 0.8 : 300;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        nudgeManualScroll(60);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        nudgeManualScroll(-60);
      } else if (e.key === "PageDown") {
        e.preventDefault();
        nudgeManualScroll(pageStep);
      } else if (e.key === "PageUp") {
        e.preventDefault();
        nudgeManualScroll(-pageStep);
      } else if (e.key === "Home") {
        e.preventDefault();
        applyTransform(0, false);
      } else if (e.key === "End" && geom) {
        e.preventDefault();
        applyTransform(geom.maxScroll, false);
      }
    },
    [nudgeManualScroll, applyTransform],
  );

  // Keep the overflow-hidden container from scrolling natively when focus moves inside it.
  const onFocusCapture = useCallback(() => {
    if (containerRef.current && containerRef.current.scrollTop !== 0) {
      containerRef.current.scrollTop = 0;
    }
  }, []);

  // Click on a timed line (reported by the AMLL player as an audio-clock
  // position with the offset applied) seeks the actual playback engine.
  const seekToAudioMs = useCallback((audioMs: number) => {
    usePlaybackStore.getState().seek(audioMs);
  }, []);

  const adjustOffset = async (deltaMs: number) => {
    if (!lyrics || !currentTrackId) return;
    const next = clampLyricOffset(lyrics.offsetMs + deltaMs);
    const updated = { ...lyrics, offsetMs: next, updatedAt: Date.now() };
    // The player re-syncs from the new offset immediately; the stored lines
    // are shared by reference and never rewritten.
    setLyrics(updated);
    try {
      await repository.putLyrics(updated);
    } catch {
      return;
    }
  };

  const importLyricFile = async (file: File) => {
    if (!currentTrackId) {
      return;
    }
    const isLrc = /\.lrc$/i.test(file.name);
    const isTxt = /\.txt$/i.test(file.name);
    if (!isLrc && !isTxt) {
      return;
    }
    try {
      const text = await readLyricFileText(file);
      const existing = await repository.getLyrics(currentTrackId);
      const parsed = await parseLyricFileForPlatform(currentTrackId, file.name, text);
      const withOrigin: TrackLyrics = {
        ...parsed.lyrics,
        offsetMs: existing?.offsetMs ?? 0,
        origin: {
          kind: "manual",
          recordId: null,
          fetchedAt: Date.now(),
          capability:
            parsed.lyrics.format === "lrc" && hasWordTimestamps(parsed.lyrics.lines)
              ? "word"
              : parsed.lyrics.format === "lrc"
                ? "line"
                : "plain",
        },
        schemaVersion: DB_SCHEMA_VERSION,
      };
      await repository.putLyrics(withOrigin);
      await repository.putLyricsCacheMeta({
        trackId: currentTrackId,
        status: "accepted",
        checkedAt: Date.now(),
        recordId: null,
        schemaVersion: DB_SCHEMA_VERSION,
      });
      setLyrics(withOrigin);
      useLyricsStore.setState({ trackId: currentTrackId, status: "ready", fromCache: true, candidates: [] });
    } catch {
      // Reading or parsing failed; keep prior state.
    }
  };

  // Capability is read from the actual payload — never from provider flags —
  // so the UI never implies synchronization the data cannot deliver.
  const payloadCapability = useMemo(() => (lyrics ? detectLyricsCapability(lyrics) : null), [lyrics]);

  // Converted once per lyric lines + style + track duration. The offset is not
  // an input: it is applied to the player clock, so nudging it never rebuilds lines.
  const lyricLines = lyrics?.lines ?? null;
  const trackDurationMs = playbackDurationMs ?? track?.durationMs ?? null;
  const amllLines = useMemo(
    () => (lyricLines && timedLines ? toAmllLines({ lines: lyricLines }, { style: lyricsStyle, durationMs: trackDurationMs }) : []),
    [lyricLines, timedLines, lyricsStyle, trackDurationMs],
  );

  if (!track) {
    return (
      <div className="grid h-full place-items-center text-sm text-text-muted">Play a song to see its lyrics here.</div>
    );
  }

  const alignClass = lyricAlignment === "center" ? "text-center mx-auto" : "text-left";
  const checking = discoveryTrackId === track.id && discoveryStatus === "checking";
  const showPickerTrigger = discoveryTrackId === track.id && discoveryStatus === "needs-selection" && candidates.length > 0;
  const isInstrumental = lyrics?.origin?.capability === "instrumental";
  const sourceBadge = lyrics?.origin
    ? lyrics.origin.kind === "manual"
      ? "Manual import"
      : lyrics.origin.kind
    : null;
  const capabilityBadge =
    payloadCapability === "word"
      ? "word sync"
      : payloadCapability === "line"
        ? "line sync"
        : payloadCapability === "instrumental"
          ? "instrumental"
          : payloadCapability === "plain"
            ? "plain text"
            : "no content";
  // Honesty hint: the word-by-word preference is saved, but this song's data
  // cannot deliver it — say so instead of silently doing nothing.
  const wordStyleInactive = lyricsStyle === "word" && payloadCapability === "line";

  // Single source for status + actions, shared by the desktop hover strip and
  // the touch settings sheet so both stay in sync.
  const settingsContent = (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-text-muted">
        {checking ? (
          <span className="animate-pulse">
            {discoveryPhase === "identifying"
              ? "Identifying track…"
              : discoveryPhase === "validating"
                ? "Validating lyrics…"
                : "Searching lyrics…"}
          </span>
        ) : lyrics ? (
          <>
            <span>
              {isInstrumental
                ? "Instrumental"
                : timedLines
                  ? `Synced lyrics · ${capabilityBadge}`
                  : "Plain text — not synchronized"}
            </span>
            {wordStyleInactive && (
              <span className="rounded-full border px-2 py-0.5 border-line" role="note">
                word style inactive — line sync only
              </span>
            )}
            {sourceBadge && (
              <span className="rounded-full border px-2 py-0.5 border-line">
                {sourceBadge}
              </span>
            )}
            {lyrics && lyrics.skippedLines > 0 && timedLines && (
              <span className="flex items-center gap-1" role="note">
                <WarningIcon size={12} />
                {lyrics.skippedLines} line{lyrics.skippedLines === 1 ? "" : "s"} skipped
              </span>
            )}
          </>
        ) : discoveryTrackId === track.id && discoveryStatus === "offline" ? (
          <span className="flex items-center gap-1">
            <OfflineIcon size={12} />
            Offline — not saved on this device
          </span>
        ) : discoveryTrackId === track.id && discoveryStatus === "error" ? (
          <span className="text-danger">{errorMessage ?? "Lyrics lookup failed"}</span>
        ) : discoveryTrackId === track.id && discoveryStatus === "needs-selection" ? (
          <span>Select a matching lyrics candidate</span>
        ) : discoveryTrackId === track.id && discoveryStatus === "not-found" ? (
          <span>No reliable match found</span>
        ) : (
          <span>No lyrics for this song yet</span>
        )}
      </span>

      {lyrics && timedLines && (
        <LyricsOffsetControls lyrics={lyrics} onAdjustOffset={adjustOffset} />
      )}

      <button
        type="button"
        className="inline-flex items-center gap-1.5 rounded-lg px-2 py-0.5 text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
        onClick={() => fileInputRef.current?.click()}
      >
        <ImportIcon size={12} />
        Import
      </button>
      {lyrics && (
        <>
          <button
            type="button"
            className="rounded-lg px-2 py-0.5 text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
            onClick={() => {
              // The editor renders below the sheet; close it so the panel is visible.
              setSettingsOpen(false);
              setEditorOpen((open) => !open);
            }}
            aria-expanded={editorOpen}
          >
            Edit
          </button>
          <button
            type="button"
            className="rounded-lg px-2 py-0.5 text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
            onClick={() => void useLyricsStore.getState().searchAgain(track)}
            title="Search lrcmux again for this song"
          >
            Search again
          </button>
        </>
      )}
      {(discoveryStatus === "error" || discoveryStatus === "not-found") && discoveryTrackId === track.id && (
        <button
          type="button"
          className="rounded-lg bg-accent-strong px-2.5 py-0.5 font-medium text-accent-contrast"
          onClick={() => void useLyricsStore.getState().retry(track)}
        >
          Try again
        </button>
      )}
      {showPickerTrigger && (
        <button
          type="button"
          className="rounded-lg bg-accent-strong px-2.5 py-0.5 font-medium text-accent-contrast"
          onClick={() => {
            setSettingsOpen(false);
            setPickerOpen(true);
          }}
        >
          Choose match ({candidates.length})
        </button>
      )}
    </>
  );

  return (
    <div className="group/lyrics relative flex h-full min-h-0 flex-col">
      {/* Body — the top area stays completely clean */}
      {loading ? (
        <div className="relative z-10 grid flex-1 place-items-center text-sm text-text-muted">Loading…</div>
      ) : isInstrumental ? (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-2 text-center">
          <div className="grid size-14 place-items-center rounded-2xl bg-surface-raised text-text-muted" aria-hidden>
            <LyricsIcon size={24} />
          </div>
          <p className="text-sm font-medium text-text-primary">Instrumental</p>
          <p className="max-w-sm text-xs text-text-secondary">
            This track is registered as instrumental on lrcmux — there are no lyrics to show.
          </p>
        </div>
      ) : !lyrics ? (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <div className="grid size-14 place-items-center rounded-2xl bg-surface-raised text-text-muted" aria-hidden>
            <LyricsIcon size={24} />
          </div>
          <div>
            <p className="text-sm font-medium text-text-primary">
              {checking
                ? discoveryPhase === "identifying"
                  ? "Identifying track…"
                  : discoveryPhase === "searching-lrcmux"
                    ? "Searching LRCmux…"
                    : discoveryPhase === "searching-lrclib"
                      ? "Searching LRCLIB…"
                      : discoveryPhase === "searching-lyricsdb"
                        ? "Searching LyricsDB…"
                        : discoveryPhase === "validating"
                          ? "Validating lyrics…"
                          : discoveryPhase === "saving"
                            ? "Saving lyrics…"
                            : "Searching lyrics…"
                : discoveryTrackId === track.id && discoveryStatus === "error"
                  ? errorMessage?.toLowerCase().includes("unexpected")
                    ? "Invalid lyrics response"
                    : "Couldn’t load lyrics"
                  : discoveryTrackId === track.id && discoveryStatus === "offline"
                    ? "Offline — nothing cached for this song"
                    : discoveryTrackId === track.id && discoveryStatus === "needs-selection"
                      ? "Multiple possible matches found"
                      : discoveryTrackId === track.id && discoveryStatus === "not-found"
                        ? "No reliable match found"
                        : "No lyrics yet"}
            </p>
            <p className="mt-1 max-w-sm text-xs text-text-secondary">
              {discoveryTrackId === track.id && discoveryStatus === "error" && errorMessage ? (
                errorMessage
              ) : discoveryTrackId === track.id && discoveryStatus === "needs-selection" ? (
                "Select the matching lyrics from the candidates found online, or import a local file."
              ) : (
                <>
                  Import an <code>.lrc</code> file with timestamps for synced lyrics, or a <code>.txt</code> for plain text.
                  Online, matching lyrics from LRCmux, LRCLIB and LyricsDB are found automatically.
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              className="inline-flex items-center gap-2 rounded-lg bg-accent-strong px-4 py-2 text-sm font-medium text-accent-contrast"
              onClick={() => fileInputRef.current?.click()}
            >
              <ImportIcon size={15} />
              Import lyrics
            </button>
            {showPickerTrigger && (
              <button
                type="button"
                className="inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-hover border-line-strong"
                
                onClick={() => setPickerOpen(true)}
              >
                Choose match ({candidates.length})
              </button>
            )}
            {(discoveryStatus === "error" || discoveryStatus === "not-found") && discoveryTrackId === track.id && (
              <button
                type="button"
                className="rounded-lg border px-4 py-2 text-sm text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary border-line"
                
                onClick={() => void useLyricsStore.getState().retry(track)}
              >
                Try again
              </button>
            )}
          </div>
        </div>
      ) : timedLines ? (
        <div
          className="relative z-10 min-h-0 flex-1 overflow-hidden"
          style={{ contain: "layout paint" }}
          aria-label="Synced lyrics"
        >
          <div
            aria-hidden="true"
            className="gm-lyrics-old-fade pointer-events-none absolute inset-x-0 top-0 z-20 h-12"
            style={{ background: "linear-gradient(to bottom, var(--bg), transparent)" }}
          />
          <Suspense fallback={<div className="grid h-full place-items-center text-sm text-text-muted">Loading…</div>}>
            <AmllLyricPlayer
              lines={amllLines}
              offsetMs={lyrics.offsetMs}
              isPlaying={isPlaying}
              fontSize={(mobile ? MOBILE_FONT_SIZES : FONT_SIZES)[lyricFontSize]}
              onSeek={seekToAudioMs}
            />
          </Suspense>
          <div
            aria-hidden="true"
            className="gm-lyrics-old-fade pointer-events-none absolute inset-x-0 bottom-0 z-20 h-14"
            style={{ background: "linear-gradient(to top, var(--bg), transparent)" }}
          />
        </div>
      ) : (
        <div
          ref={containerRef}
          tabIndex={0}
          onWheel={onWheel}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchEnd}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUpOrCancel}
          onPointerCancel={onPointerUpOrCancel}
          onKeyDown={onKeyDown}
          onFocusCapture={onFocusCapture}
          className="relative z-10 min-h-0 flex-1 overflow-hidden pr-1"
          style={{
            lineHeight: lyricLineSpacing,
            contain: "layout paint",
          }}
          aria-label="Lyrics"
        >
          <div
            aria-hidden="true"
            className="gm-lyrics-old-fade pointer-events-none absolute inset-x-0 top-0 z-20 h-12"
            style={{ background: "linear-gradient(to bottom, var(--bg), transparent)" }}
          />
          <div
            ref={listRef}
            className={`flex flex-col gap-[0.65em] py-[30vh] ${alignClass}`}
            style={{
              maxWidth: "46rem",
              willChange: "transform",
              backfaceVisibility: "hidden",
            }}
          >
            {lyrics.lines.map((line, index) => (
              <LyricLineItem key={index} line={line} fontSize={(mobile ? MOBILE_FONT_SIZES : FONT_SIZES)[lyricFontSize]} />
            ))}
          </div>
          <div
            aria-hidden="true"
            className="gm-lyrics-old-fade pointer-events-none absolute inset-x-0 bottom-0 z-20 h-14"
            style={{ background: "linear-gradient(to top, var(--bg), transparent)" }}
          />
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept=".lrc,.txt"
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importLyricFile(file);
        }}
      />

      {/* Desktop hover/focus-revealed control strip — invisible during normal
          listening, all actions stay reachable (spec §5: accessible without
          cluttering). Coarse pointers get a single trigger + sheet instead. */}
      {!mobile && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center px-4 pb-2 opacity-0 transition-opacity duration-150 pointer-coarse:hidden group-focus-within/lyrics:pointer-events-auto group-focus-within/lyrics:opacity-100 group-hover/lyrics:pointer-events-auto group-hover/lyrics:opacity-100">
          <div className="flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-full border bg-surface-raised px-4 py-1.5 text-xs shadow-overlay border-line">
            {settingsContent}
          </div>
        </div>
      )}

      {/* Touch tablet in the desktop layout: compact trigger instead of a
          persistent bar covering the lyrics. */}
      {!mobile && (
        <button
          type="button"
          className="icon-btn absolute bottom-2 right-2 z-20 hidden rounded-full border border-line bg-surface-raised text-text-secondary shadow-overlay pointer-coarse:inline-flex"
          aria-label="Lyrics settings"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen(true)}
        >
          <SettingsIcon size={18} />
        </button>
      )}

      {settingsOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-scrim"
            onClick={(event) => {
              if (event.target === event.currentTarget) setSettingsOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-label="Lyrics settings"
              className="max-h-[75dvh] w-full max-w-lg overflow-y-auto rounded-t-floating border border-b-0 border-line bg-surface-raised pb-[max(1rem,env(safe-area-inset-bottom))] shadow-overlay animate-fade-in"
              style={{
                paddingLeft: "max(1.25rem, env(safe-area-inset-left))",
                paddingRight: "max(1.25rem, env(safe-area-inset-right))",
              }}
            >
              <div className="flex items-center justify-between gap-3 pt-3 pb-1">
                <h2 className="text-sm font-semibold text-text-primary">Lyrics settings</h2>
                <button
                  type="button"
                  className="icon-btn -mr-2"
                  aria-label="Close lyrics settings"
                  onClick={() => setSettingsOpen(false)}
                  autoFocus
                >
                  <CloseIcon size={18} />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 pb-2 text-sm [&_button]:min-h-10">
                {settingsContent}
              </div>
            </div>
          </div>,
          document.body,
        )}

      {editorOpen && lyrics && <LyricQuickEditor lyrics={lyrics} onSaved={(updated) => setLyrics(updated)} />}

      <MatchPickerDialog
        open={pickerOpen && showPickerTrigger}
        trackTitle={track.title}
        candidates={candidates}
        onPick={(candidate) => {
          setPickerOpen(false);
          void useLyricsStore.getState().pickCandidate(candidate);
        }}
        onDismiss={() => setPickerOpen(false)}
      />
    </div>
  );
}
