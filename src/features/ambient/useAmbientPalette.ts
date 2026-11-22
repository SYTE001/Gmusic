import { useEffect, useRef, useState } from "react";
import type { Track } from "../../types";
import { useArtworkUrl } from "../../components/Artwork";
import {
  createFallbackAmbientPalette,
  extractAmbientPaletteFromImageUrl,
  getAmbientCachedPalette,
  getTrackPaletteKey,
  type AmbientPalette,
} from "../lyrics/palette";

/** Debounce delay (ms) when rapidly skipping tracks so only the settled track extracts. */
const SKIP_DEBOUNCE_MS = 150;

/**
 * Resolves the artwork-derived ambient palette for Ambient Glass (spec §3).
 *
 * Shares the palette module's extraction and caches with the lyrics surface —
 * one image decode feeds both. Cached palettes apply synchronously; uncached
 * ones debounce extraction so rapid track skipping never queues overlapping
 * jobs, and stale async results are cancelled on cleanup. While `enabled` is
 * false the hook does no work and consumes no subscriptions beyond the
 * artwork lookup.
 */
export function useAmbientPalette(
  track: Track | null | undefined,
  enabled: boolean,
): AmbientPalette {
  const artworkUrl = useArtworkUrl(track ?? undefined);
  const coverKey = getTrackPaletteKey(track);

  const [palette, setPalette] = useState<AmbientPalette>(() => {
    if (!enabled || !track) return createFallbackAmbientPalette(coverKey);
    return getAmbientCachedPalette(coverKey) ?? createFallbackAmbientPalette(coverKey);
  });

  // Track which coverKey + non-fallback status is currently applied
  const appliedRef = useRef<{ key: string; isFallback: boolean }>({
    key: palette.coverKey,
    isFallback: palette.category === "fallback",
  });

  useEffect(() => {
    if (!enabled || !track) return;

    const cached = getAmbientCachedPalette(coverKey);
    if (cached) {
      if (appliedRef.current.key !== coverKey || appliedRef.current.isFallback) {
        appliedRef.current = { key: coverKey, isFallback: false };
        setPalette(cached);
      }
      return;
    }

    // No cached palette yet: show the neutral fallback while extracting so a
    // new cover never inherits the previous artwork's colors.
    if (appliedRef.current.key !== coverKey) {
      const fb = createFallbackAmbientPalette(coverKey);
      appliedRef.current = { key: coverKey, isFallback: true };
      setPalette(fb);
    }

    let cancelled = false;
    const trackId = track.id;

    const timer = setTimeout(() => {
      void extractAmbientPaletteFromImageUrl(artworkUrl, coverKey, trackId).then((resolved) => {
        if (cancelled) return;
        appliedRef.current = {
          key: coverKey,
          isFallback: resolved.category === "fallback",
        };
        setPalette(resolved);
      });
    }, SKIP_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, track, coverKey, artworkUrl]);

  return palette;
}
