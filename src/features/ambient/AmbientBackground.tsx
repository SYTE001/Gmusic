import { useEffect, useMemo, useRef, useState } from "react";
import type { AmbientPalette } from "../lyrics/palette";

/*
 * Ambient background presentation (Ambient Glass spec §3, §7).
 *
 * Static, precomputed materials only: each layer is one CSS background built
 * from the cached ambient palette. Track changes crossfade two stacked layers
 * with a compositor-friendly opacity transition — no rAF loops, no animated
 * blur, no per-frame canvas work. A 700ms convergence timer removes the old
 * layer even when the transition is suppressed (reduced motion).
 */

/** Maps the 0–100 intensity setting to pool alpha. 0 renders pools-free. */
function poolAlpha(intensity: number): number {
  const clamped = Math.max(0, Math.min(100, intensity));
  if (clamped <= 0) return 0;
  return 0.28 + 0.6 * (clamped / 100);
}

/** Builds the single static CSS background for one palette + intensity. */
export function composeBackground(palette: AmbientPalette, intensity: number, adaptive: boolean): string {
  const base = `linear-gradient(180deg, ${palette.base}, ${palette.base})`;
  const alpha = poolAlpha(intensity);
  if (!adaptive || alpha <= 0 || palette.pools.length === 0) {
    return base;
  }
  const pools = palette.pools.map(
    (pool) =>
      `radial-gradient(${pool.rx}% ${pool.ry}% at ${pool.x}% ${pool.y}%, ` +
      // Space-separated hsl is required for slash alpha; the comma syntax
      // rejects `hsl(h, s%, l% / a)` and would invalidate the whole background.
      `hsl(${Math.round(pool.h) % 360} ${Math.round(pool.s * 100)}% ${Math.round(pool.l * 100)}% / ${alpha.toFixed(2)}), ` +
      `transparent 74%)`,
  );
  return [...pools, base].join(", ");
}

type AmbientBackgroundProps = {
  palette: AmbientPalette;
  /** Ambient intensity 0–100 from settings. */
  intensity: number;
  /** When false, render only the neutral foundation (Adaptive Colors off). */
  adaptive: boolean;
  className?: string;
};

const CROSSFADE_MS = 600;

export function AmbientBackground({ palette, intensity, adaptive, className }: AmbientBackgroundProps) {
  const bg = useMemo(() => composeBackground(palette, intensity, adaptive), [palette, intensity, adaptive]);
  const [current, setCurrent] = useState(bg);
  const [previous, setPrevious] = useState<string | null>(null);
  const topLayerRef = useRef<HTMLDivElement | null>(null);

  // Expose the adaptive foundation for glass surface tints. Both mounted
  // instances (shell + now playing) follow the same current track, so they
  // agree on the value; the custom property is consumed only while the
  // appearance is active, so a stale value after unmount is inert.
  useEffect(() => {
    document.documentElement.style.setProperty("--ambient-base", palette.base);
  }, [palette.base]);

  // Queue the old background below the new one whenever the composed
  // background changes (artwork, intensity, adaptive switch).
  useEffect(() => {
    if (bg === current) return;
    setPrevious(current);
    setCurrent(bg);
  }, [bg, current]);

  // Fade the new top layer in after it has painted over the old one.
  useEffect(() => {
    if (!previous) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (topLayerRef.current) {
          topLayerRef.current.style.opacity = "1";
        }
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [previous]);

  // Converge to a single layer even when the opacity transition never fires
  // (reduced motion collapses it to ~0ms and transitionend may be skipped).
  useEffect(() => {
    if (!previous) return;
    const timer = setTimeout(() => setPrevious(null), CROSSFADE_MS + 100);
    return () => clearTimeout(timer);
  }, [previous]);

  return (
    <div className={`ambient-bg ${className ?? ""}`} aria-hidden="true">
      {previous && <div className="ambient-bg__layer" style={{ background: previous }} />}
      <div
        ref={topLayerRef}
        className="ambient-bg__layer"
        style={{ background: current, opacity: previous ? 0 : 1 }}
      />
    </div>
  );
}
