import { useEffect, useState, type CSSProperties } from "react";
import { useArtworkUrl } from "./Artwork";
import { useTrackById } from "../stores/libraryStore";
import { usePlaybackStore } from "../stores/playbackStore";
import { useSettingsStore } from "../stores/settingsStore";
import {
  createFallbackPalette,
  extractPaletteFromImageUrl,
  getCachedPalette,
  getTrackPaletteKey,
  type LyricsPalette,
} from "../features/lyrics/palette";

/**
 * Static artwork-based environment. Extracts once per cover (shared palette
 * cache), never subscribes to the audio clock, and has no animation loop.
 */
export function AmbientBackdrop() {
  const enabled = useSettingsStore((s) => s.prefs.appearanceStyle === "ambient-glass");
  const trackId = usePlaybackStore((s) => s.currentTrackId);
  const track = useTrackById(enabled ? trackId : null);
  const artworkUrl = useArtworkUrl(enabled ? track : undefined);
  const key = getTrackPaletteKey(track);
  const [selected, setSelected] = useState<{ key: string; palette: LyricsPalette }>(() => ({
    key,
    palette: getCachedPalette(key) ?? createFallbackPalette(key),
  }));

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const cached = getCachedPalette(key);
    if (cached) {
      // Cached palettes are synchronous and avoid repeated image decoding.
      queueMicrotask(() => { if (!cancelled) setSelected({ key, palette: cached }); });
      return () => { cancelled = true; };
    }
    const timer = window.setTimeout(() => {
      void extractPaletteFromImageUrl(artworkUrl, key, track?.id ?? "").then(
        (palette) => { if (!cancelled) setSelected({ key, palette }); },
        () => { if (!cancelled) setSelected({ key, palette: createFallbackPalette(key) }); },
      );
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [enabled, key, artworkUrl, track?.id]);

  if (!enabled) return null;
  const palette = selected.key === key ? selected.palette : getCachedPalette(key) ?? createFallbackPalette(key);
  const style = {
    "--ambient-color": palette.accent,
    "--ambient-base": palette.bg,
  } as CSSProperties;

  return (
    <div className="ambient-backdrop" style={style} aria-hidden="true">
      <div className="ambient-backdrop__color" />
      {artworkUrl && <img className="ambient-backdrop__image" src={artworkUrl} alt="" decoding="async" />}
      <div className="ambient-backdrop__shade" />
    </div>
  );
}
