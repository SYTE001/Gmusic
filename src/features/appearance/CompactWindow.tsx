import { createContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getCurrentWindow, LogicalSize, type PhysicalPosition, type PhysicalSize } from "@tauri-apps/api/window";
import { Artwork } from "../../components/Artwork";
import { ExpandIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon } from "../../components/Icons";
import { useTrackById } from "../../stores/libraryStore";
import { usePlaybackStore } from "../../stores/playbackStore";
import { toast } from "../../stores/toastStore";

export const CompactWindowContext = createContext<(() => void) | null>(null);

type WindowSnapshot = {
  size: PhysicalSize;
  position: PhysicalPosition;
  maximized: boolean;
  maximizable: boolean;
  pinned: boolean;
};

async function restoreWindow(window: ReturnType<typeof getCurrentWindow>, snapshot: WindowSnapshot) {
  await window.setAlwaysOnTop(snapshot.pinned);
  await window.setMaximizable(snapshot.maximizable);
  // Restore the minimum dimensions declared by the main Windows window.
  await window.setMinSize(new LogicalSize(360, 560));
  await window.setSize(snapshot.size);
  await window.setPosition(snapshot.position);
  if (snapshot.maximized) await window.maximize();
}

export function CompactWindowProvider({ enabled, children }: {
  enabled: boolean;
  children: (compact: boolean) => ReactNode;
}) {
  const [compact, setCompact] = useState(false);
  const [busy, setBusy] = useState(false);
  const wasCompact = useRef(false);
  useLayoutEffect(() => {
    if (wasCompact.current && !compact) document.getElementById("main-content")?.focus();
    wasCompact.current = compact;
  }, [compact]);
  const transitioning = useRef(false);
  const snapshot = useRef<WindowSnapshot | null>(null);

  const toggle = async () => {
    if (!enabled || transitioning.current) return;
    transitioning.current = true;
    setBusy(true);
    const window = getCurrentWindow();
    let wasMaximized = false;
    try {
      if (snapshot.current) {
        await restoreWindow(window, snapshot.current);
        snapshot.current = null;
        setCompact(false);
        return;
      }

      if (await window.isFullscreen()) throw new Error("Leave fullscreen first.");
      const [maximized, maximizable, pinned] = await Promise.all([
        window.isMaximized(), window.isMaximizable(), window.isAlwaysOnTop(),
      ]);
      wasMaximized = maximized;
      if (maximized) await window.unmaximize();
      const [size, position] = await Promise.all([window.innerSize(), window.outerPosition()]);
      snapshot.current = { size, position, maximized, maximizable, pinned };
      await window.setMaximizable(false);
      await window.setMinSize(new LogicalSize(360, 126));
      setCompact(true);
      await window.setSize(new LogicalSize(420, 136));
      await window.setAlwaysOnTop(true);
    } catch (error) {
      if (!compact) {
        try {
          if (snapshot.current) await restoreWindow(window, snapshot.current);
          else if (wasMaximized) await window.maximize();
          snapshot.current = null;
          setCompact(false);
        } catch (rollbackError) {
          console.warn("Could not restore the GMusic window.", rollbackError);
          setCompact(snapshot.current !== null);
        }
      }
      console.warn("Could not switch GMusic window mode.", error);
      toast("error", "Could not switch player window mode.");
    } finally {
      transitioning.current = false;
      setBusy(false);
    }
  };

  return (
    <CompactWindowContext.Provider value={!enabled || compact ? null : () => void toggle()}>
      {children(compact)}
      {compact && <CompactPlayer busy={busy} onReturn={() => void toggle()} />}
    </CompactWindowContext.Provider>
  );
}

function CompactPlayer({ onReturn, busy }: { onReturn: () => void; busy: boolean }) {
  const id = usePlaybackStore((state) => state.currentTrackId);
  const playing = usePlaybackStore((state) => state.isPlaying);
  const track = useTrackById(id);
  const returnButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!busy) returnButton.current?.focus(); }, [busy]);

  return (
    <main aria-label="Floating player" className="flex h-[calc(100dvh-var(--gm-title-bar-height))] items-center gap-3 bg-app-bg px-3 text-text-primary">
      <Artwork trackId={id} alt="" className="size-12 shrink-0" rounded="rounded-lg" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold" title={track?.title}>{track?.title ?? "Nothing playing"}</p>
        {track && <p className="truncate text-xs text-text-secondary">{track.artist}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button className="icon-btn" type="button" aria-label="Previous track" disabled={!id}
          onClick={() => usePlaybackStore.getState().previous()}><PrevIcon size={16} /></button>
        <button className="icon-btn" type="button" aria-label={playing ? "Pause" : "Play"} disabled={!id}
          onClick={() => usePlaybackStore.getState().togglePlay()}>{playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}</button>
        <button className="icon-btn" type="button" aria-label="Next track" disabled={!id}
          onClick={() => usePlaybackStore.getState().next(true)}><NextIcon size={16} /></button>
        <button ref={returnButton} className="icon-btn" type="button" aria-label="Return to main window" title="Return to main window"
          disabled={busy} onClick={onReturn}><ExpandIcon size={16} /></button>
      </div>
    </main>
  );
}
