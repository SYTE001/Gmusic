import { hueDistance } from "./colorUtils";
import type { AmbientPalette, AmbientPool, ColorCluster, CoverCategory, HslColor, LyricsPalette } from "./types";

/*
 * Ambient Glass palette selection (Ambient Glass spec §3).
 *
 * Derived from the same cluster extraction as the solid lyrics palette, so a
 * single 32x32 decode feeds both. Visual contract:
 * - Dark foundation: `base` lightness stays <= 10% so the shell keeps a calm,
 *   readable dark surface and the derived UI text tokens keep their contrast.
 * - Soft diffusion: 1-3 pools with capped lightness/saturation, moderate
 *   spread, no neon. Pool tints never reach the top/bottom edges, so the
 *   edges stay a uniform `base` that the lyric fade overlays blend into
 *   (prevents band artifacts — Ambient Glass spec §6).
 * - Missing/invalid artwork: neutral dark fallback without pools.
 */

const FALLBACK_BASE: HslColor = { h: 240, s: 0.05, l: 0.09 };

/** Pool lightness ceiling: pools stay dark enough for light UI text. */
const MAX_POOL_LIGHTNESS = 0.24;
const MIN_POOL_SATURATION = 0.16;
const MAX_POOL_SATURATION = 0.62;
/** Clusters closer than this in hue merge into one wash instead of stacking. */
const MIN_HUE_SEPARATION = 30;
const MAX_POOLS = 3;

/**
 * Deterministic pool geometry (percent of the rendered box). Vertical reach is
 * center ± 74% of `ry` (the gradient's transparent stop), so each entry keeps
 * the tint clear of the nearest horizontal edge:
 * rank 0: 30 ± 25 → [5, 55] · rank 1: 58 ± 27 → [31, 85] · rank 2: 66 ± 22 → [44, 88].
 */
const POOL_GEOMETRY: ReadonlyArray<Pick<AmbientPool, "x" | "y" | "rx" | "ry">> = [
  { x: 30, y: 30, rx: 46, ry: 34 },
  { x: 74, y: 58, rx: 50, ry: 36 },
  { x: 44, y: 66, rx: 40, ry: 30 },
];

/** Neutral dark ambient palette for missing/invalid artwork or adaptive-off. */
export function createFallbackAmbientPalette(coverKey = "fallback"): AmbientPalette {
  return {
    coverKey,
    category: "fallback",
    base: hslToStringSafe(FALLBACK_BASE),
    baseHsl: { ...FALLBACK_BASE },
    pools: [],
  };
}

/**
 * Selects the ambient background palette from extracted clusters.
 *
 * `solid` (the lyrics palette computed from the same clusters) supplies the
 * cover category so both surfaces agree on how colorful the artwork is.
 */
export function selectAmbientPalette(
  clusters: ColorCluster[],
  coverKey: string,
  solid: LyricsPalette,
): AmbientPalette {
  if (clusters.length === 0) {
    return createFallbackAmbientPalette(coverKey);
  }

  const meaningful = clusters[0];
  const category: CoverCategory = solid.category;

  // Dark foundation from the dominant hue; grayscale/light covers stay nearly neutral.
  const baseSaturation =
    category === "saturated"
      ? clamp(meaningful.hsl.s * 0.75, 0.06, 0.4)
      : category === "dark"
        ? clamp(meaningful.hsl.s * 0.6, 0.04, 0.3)
        : clamp(meaningful.hsl.s * 0.5, 0.02, 0.1);
  const baseHsl: HslColor = { h: meaningful.hsl.h, s: baseSaturation, l: 0.09 };

  // Soft pools from distinct hues, brightest (most meaningful) first.
  const pools: AmbientPool[] = [];
  const keptHues: number[] = [];
  let rank = 0;
  for (const cluster of clusters) {
    if (pools.length >= MAX_POOLS || rank >= POOL_GEOMETRY.length) break;
    if (cluster.hsl.s < 0.08) continue; // near-neutral clusters never carry a pool
    const distinct = keptHues.every((h) => hueDistance(h, cluster.hsl.h) >= MIN_HUE_SEPARATION);
    if (!distinct) continue;

    // Light covers wash out to pastel pools; grayscale covers stay neutral.
    const saturationScale = category === "light" ? 0.5 : 1;
    const poolSaturation = clamp(cluster.hsl.s * saturationScale, MIN_POOL_SATURATION, MAX_POOL_SATURATION);
    // Dominant pool is the brightest, later pools step down toward the base.
    const poolLightness = MAX_POOL_LIGHTNESS - rank * 0.03;

    pools.push({ ...POOL_GEOMETRY[rank], h: cluster.hsl.h, s: poolSaturation, l: poolLightness });
    keptHues.push(cluster.hsl.h);
    rank++;
  }

  return {
    coverKey,
    category,
    base: hslToStringSafe(baseHsl),
    baseHsl,
    pools,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function hslToStringSafe({ h, s, l }: HslColor): string {
  return `hsl(${Math.round(h) % 360}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}
