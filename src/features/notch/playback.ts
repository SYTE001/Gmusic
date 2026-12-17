import { useLibraryStore } from "../../stores/libraryStore";
import { usePlaybackStore } from "../../stores/playbackStore";
import { toast } from "../../stores/toastStore";
import { getArtworkUrl, loadArtworkUrl, subscribeArtwork } from "../../services/artwork/artworkCache";
import { clamp } from "../../utils/misc";
import { emptySnapshot, type Action, type Snapshot } from "./protocol";

// Only the owner can dereference its cached blob URL. Send a small, self-contained image.
function thumbnail(url: string | undefined, publish: (data?: string) => void) {
  if (!url || !/^(blob:|data:image\/|asset:|https?:\/\/asset\.localhost\/)/i.test(url)) return;
  const image = new Image();
  image.onerror = () => publish();
  image.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 80;
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    const context = canvas.getContext("2d");
    if (!context || !side) return publish();
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 80, 80);
    try { publish(canvas.toDataURL("image/jpeg", .84)); }
    catch { publish(); }
  };
  image.src = url;
  return () => { image.onerror = image.onload = null; image.removeAttribute("src"); };
}

function capabilities(state: ReturnType<typeof usePlaybackStore.getState>) {
  const audio = state.engine?.element;
  const duration = state.durationMs && Number.isFinite(state.durationMs) && state.durationMs > 0 ? state.durationMs : 0;
  return {
    generation: state.engine?.sourceGeneration ?? 0,
    playing: state.isPlaying,
    playable: !!state.currentTrackId && state.status !== "loading" && state.status !== "error",
    queued: !!state.currentTrackId && state.queueTrackIds.length > 0,
    seekable: duration > 0 && (state.status === "ready" || state.status === "ended") && !!audio?.seekable.length,
    duration,
  };
}

export function playbackBridge(post: (change: Partial<Snapshot>) => void) {
  let last = emptySnapshot;
  let progress = false;
  let lastTick = -Infinity;
  let ready = false;
  let disposeArt: (() => void) | undefined;
  let cancelImage: (() => void) | undefined;
  let audio: HTMLAudioElement | null = null;

  function publish(force = false, initial = false) {
    if (!ready) return;
    const state = usePlaybackStore.getState();
    const id = state.currentTrackId;
    const nextAudio = state.engine?.element ?? null;
    if (nextAudio !== audio) {
      audio?.removeEventListener("progress", refresh);
      audio = nextAudio;
      audio?.addEventListener("progress", refresh);
    }
    const flags = capabilities(state);
    const changed = id !== last.id;
    const metadata = force || changed || (Object.keys(flags) as (keyof typeof flags)[]).some(k => flags[k] !== last[k]);
    const position = clamp(state.currentTimeMs, 0, flags.duration);
    const now = performance.now();
    if (!metadata) {
      if (!progress || position === last.position || (flags.playing && now - lastTick < 200 && Math.abs(position - last.position) < 1000)) return;
      lastTick = now;
      last = { ...last, position };
      post({ position });
      return;
    }
    const track = id ? useLibraryStore.getState().tracks.find(t => t.id === id) : undefined;
    const previous = last;
    last = {
      ...flags, id, position,
      title: id ? track?.title?.trim() || "Untitled track" : emptySnapshot.title,
      artist: id ? track?.artist?.trim() || "Unknown artist" : emptySnapshot.artist,
      art: changed ? undefined : last.art,
    };
    if (initial || changed) post(last);
    else {
      const delta = Object.fromEntries(
        (Object.keys(last) as (keyof Snapshot)[])
          .filter(key => previous[key] !== last[key])
          .map(key => [key, last[key]]),
      );
      if (Object.keys(delta).length) post(delta);
    }
    if (changed) {
      disposeArt?.();
      cancelImage?.();
      if (!id) return;
      const update = (url?: string) => {
        cancelImage?.();
        const apply = (art?: string) => {
          if (!ready || last.id !== id || last.art === art) return;
          last = { ...last, art };
          post({ art });
        };
        cancelImage = thumbnail(url, apply);
        if (!cancelImage) apply();
      };
      disposeArt = subscribeArtwork(id, update);
      const cached = getArtworkUrl(id);
      if (cached) update(cached);
      else void loadArtworkUrl(track ?? id).catch(() => {
        if (ready && last.id === id) update();
      });
    }
  }
  function refresh() { publish(); }
  const stop = usePlaybackStore.subscribe(refresh);
  const stopLibrary = useLibraryStore.subscribe((state, prev) => {
    if (state.tracks !== prev.tracks) publish(true);
  });
  return {
    handle(action: Action) {
      const state = usePlaybackStore.getState();
      const flags = capabilities(state);
      try {
        switch (action.type) {
          case "ready": ready = true; publish(true, true); return;
          case "progress": progress = action.enabled; if (!progress) return; break;
          case "toggle": if (flags.playable) state.togglePlay(); break;
          case "previous": if (flags.queued) state.previous(); break;
          case "next": if (flags.queued) state.next(true); break;
          case "seek": {
            if (!flags.seekable || action.id !== state.currentTrackId || action.generation !== flags.generation || !Number.isFinite(action.position)) break;
            const ms = clamp(action.position, 0, flags.duration);
            const ranges = state.engine!.element!.seekable;
            for (let i = 0; i < ranges.length; i++) {
              if (ms >= ranges.start(i) * 1000 && ms <= Math.round(ranges.end(i) * 1000)) {
                state.seek(ms);
                break;
              }
            }
            break;
          }
        }
      } catch { toast("error", "Could not update playback."); }
      publish(true);
    },
    dispose() {
      ready = false;
      stop();
      stopLibrary();
      disposeArt?.();
      cancelImage?.();
      audio?.removeEventListener("progress", refresh);
    },
  };
}
