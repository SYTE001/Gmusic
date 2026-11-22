export type RgbColor = {
  r: number;
  g: number;
  b: number;
};

export type HslColor = {
  h: number;
  s: number;
  l: number;
};

export type ColorCluster = {
  rgb: RgbColor;
  hsl: HslColor;
  population: number;
  luminance: number;
  score: number;
};

export type CoverCategory = "light" | "saturated" | "dark" | "grayscale" | "fallback";

export type LyricsPalette = {
  coverKey: string;
  category: CoverCategory;
  /** Solid background color (`--bg`, hsl string) */
  bg: string;
  bgHsl: HslColor;
  bgRgb: RgbColor;
  /** Active lyric line color (`--lyric-active`, `#ffffff`) */
  lyricActive: string;
  /** Inactive lyric line color (`--lyric-inactive`, hsl string with >= 3:1 contrast against `--bg`) */
  lyricInactive: string;
  /** UI secondary text / control icons (`--text-secondary`, >= 4.5:1 contrast against `--bg`) */
  textSecondary: string;
  /** UI muted text / time labels (`--text-muted`, >= 4.5:1 contrast against `--bg`) */
  textMuted: string;
  /** Accent color (`--accent`, only used for non-text elements like progress bar) */
  accent: string;
  /** Computed WCAG contrast ratios against `--bg` */
  contrasts: {
    active: number;
    inactive: number;
    uiText: number;
  };
};

/**
 * One soft color pool of the Ambient Glass background (Ambient Glass spec §3).
 * Colors are stored as plain HSL components; the presentation layer applies
 * alpha from the ambient-intensity setting so cached palettes stay intensity-
 * independent. Geometry is in percent of the rendered box; pool centers and
 * radii are chosen so the tint never reaches the top/bottom edges, keeping
 * those edges a uniform `base` color that the lyric fades can blend into.
 */
export type AmbientPool = {
  h: number;
  s: number;
  l: number;
  x: number;
  y: number;
  rx: number;
  ry: number;
};

/**
 * Artwork-derived ambient background palette. Derived from the same 32x32
 * cluster extraction as `LyricsPalette` — never a second image decode path.
 * Pools are empty for fallback/neutral backgrounds.
 */
export type AmbientPalette = {
  coverKey: string;
  category: CoverCategory;
  /** Uniform dark foundation color (hsl string) and ambient edge/fade target. */
  base: string;
  baseHsl: HslColor;
  pools: AmbientPool[];
};
