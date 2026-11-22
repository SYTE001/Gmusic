import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractClustersFromPixels } from "./extraction";
import { selectSolidPalette, createFallbackPalette } from "./legibility";
import { createFallbackAmbientPalette, selectAmbientPalette } from "./ambient";
import {
  clearAmbientPaletteCache,
  extractAmbientPaletteFromImageUrl,
  getAmbientCachedPalette,
  setAmbientCachedPalette,
} from "./cache";
import type { PixelData } from "./extraction";

/** Helper to generate a 32x32 pixel buffer with specific RGBA colors. */
function makePixelBuffer(
  colorWeights: Array<{ r: number; g: number; b: number; a?: number; weight: number }>,
): PixelData {
  const buffer = new Uint8ClampedArray(32 * 32 * 4);
  const totalWeight = colorWeights.reduce((acc, c) => acc + c.weight, 0);
  let offset = 0;

  for (const c of colorWeights) {
    const count = Math.round((c.weight / totalWeight) * 1024);
    for (let i = 0; i < count && offset < buffer.length; i++) {
      buffer[offset] = c.r;
      buffer[offset + 1] = c.g;
      buffer[offset + 2] = c.b;
      buffer[offset + 3] = c.a ?? 255;
      offset += 4;
    }
  }

  while (offset < buffer.length) {
    const last = colorWeights[colorWeights.length - 1];
    buffer[offset] = last.r;
    buffer[offset + 1] = last.g;
    buffer[offset + 2] = last.b;
    buffer[offset + 3] = last.a ?? 255;
    offset += 4;
  }

  return buffer;
}

describe("Ambient palette selection", () => {
  it("derives a dark foundation in the dominant hue from a saturated cover", () => {
    const pixels = makePixelBuffer([
      { r: 30, g: 90, b: 215, weight: 8 },
      { r: 20, g: 60, b: 150, weight: 2 },
    ]);
    const clusters = extractClustersFromPixels(pixels);
    const solid = selectSolidPalette(clusters, "blue-cover");
    const ambient = selectAmbientPalette(clusters, "blue-cover", solid);

    expect(ambient.category).toBe("saturated");
    expect(ambient.baseHsl.l).toBeLessThanOrEqual(0.1);
    expect(Math.abs(ambient.baseHsl.h - solid.bgHsl.h)).toBeLessThanOrEqual(10);
    expect(ambient.pools.length).toBeGreaterThanOrEqual(1);
  });

  it("caps pool lightness at 0.24 so light UI text keeps contrast over pools", () => {
    const pixels = makePixelBuffer([
      { r: 120, g: 190, b: 60, weight: 6 },
      { r: 230, g: 40, b: 40, weight: 4 },
    ]);
    const clusters = extractClustersFromPixels(pixels);
    const solid = selectSolidPalette(clusters, "two-hue-cover");
    const ambient = selectAmbientPalette(clusters, "two-hue-cover", solid);

    expect(ambient.pools.length).toBeGreaterThanOrEqual(2);
    for (const pool of ambient.pools) {
      expect(pool.l).toBeLessThanOrEqual(0.24);
      expect(pool.s).toBeLessThanOrEqual(0.62);
    }
  });

  it("keeps pool tints clear of the top/bottom edges so fades blend into a uniform base", () => {
    const pixels = makePixelBuffer([{ r: 190, g: 30, b: 120, weight: 10 }]);
    const clusters = extractClustersFromPixels(pixels);
    const solid = selectSolidPalette(clusters, "pink-cover");
    const ambient = selectAmbientPalette(clusters, "pink-cover", solid);

    expect(ambient.pools.length).toBeGreaterThanOrEqual(1);
    for (const pool of ambient.pools) {
      // The radial tint reaches center ± 74% of ry; it must stay inside the box.
      expect(pool.y - 0.74 * pool.ry).toBeGreaterThanOrEqual(0);
      expect(pool.y + 0.74 * pool.ry).toBeLessThanOrEqual(100);
    }
  });

  it("keeps only hue-distinct pools", () => {
    const pixels = makePixelBuffer([
      { r: 40, g: 80, b: 220, weight: 5 },
      { r: 55, g: 100, b: 235, weight: 4 },
      { r: 220, g: 60, b: 30, weight: 1 },
    ]);
    const clusters = extractClustersFromPixels(pixels);
    const solid = selectSolidPalette(clusters, "similar-blue-cover");
    const ambient = selectAmbientPalette(clusters, "similar-blue-cover", solid);

    const hues = ambient.pools.map((pool) => pool.h);
    for (let i = 1; i < hues.length; i++) {
      expect(Math.abs(hues[i] - hues[0])).toBeGreaterThanOrEqual(30);
    }
  });

  it("grayscale artwork yields a near-neutral base without color pools", () => {
    const pixels = makePixelBuffer([
      { r: 120, g: 120, b: 125, weight: 6 },
      { r: 60, g: 60, b: 65, weight: 4 },
    ]);
    const clusters = extractClustersFromPixels(pixels);
    const solid = selectSolidPalette(clusters, "grayscale-cover");
    const ambient = selectAmbientPalette(clusters, "grayscale-cover", solid);

    expect(ambient.baseHsl.s).toBeLessThanOrEqual(0.1);
    expect(ambient.pools.every((pool) => pool.s <= 0.16)).toBe(true);
  });

  it("returns the neutral fallback for empty clusters", () => {
    const solid = createFallbackPalette("none");
    const ambient = selectAmbientPalette([], "none", solid);
    expect(ambient.category).toBe("fallback");
    expect(ambient.pools).toEqual([]);
    expect(ambient.baseHsl.l).toBeLessThanOrEqual(0.1);
  });

  it("createFallbackAmbientPalette is neutral, pool-less, and dark", () => {
    const ambient = createFallbackAmbientPalette("missing");
    expect(ambient.pools).toEqual([]);
    expect(ambient.baseHsl.l).toBeLessThanOrEqual(0.1);
    expect(ambient.category).toBe("fallback");
  });
});

describe("Ambient palette cache", () => {
  beforeEach(() => {
    clearAmbientPaletteCache();
  });

  afterEach(() => {
    clearAmbientPaletteCache();
  });

  it("round-trips a palette and clears it", () => {
    const pixels = makePixelBuffer([{ r: 30, g: 90, b: 215, weight: 10 }]);
    const clusters = extractClustersFromPixels(pixels);
    const real = selectAmbientPalette(clusters, "key", selectSolidPalette(clusters, "key"));

    setAmbientCachedPalette("key", real);
    expect(getAmbientCachedPalette("key")).toEqual(real);

    clearAmbientPaletteCache();
    expect(getAmbientCachedPalette("key")).toBeUndefined();
  });

  it("never persists fallback palettes", () => {
    setAmbientCachedPalette("fallback-key", createFallbackAmbientPalette("fallback-key"));
    expect(getAmbientCachedPalette("fallback-key")).toBeUndefined();
  });

  it("returns the neutral fallback when no artwork can be loaded", async () => {
    const ambient = await extractAmbientPaletteFromImageUrl(undefined, "no-artwork", undefined);
    expect(ambient.category).toBe("fallback");
    expect(ambient.pools).toEqual([]);
    // Fallback results are not cached — a later retry with real artwork must win.
    expect(getAmbientCachedPalette("no-artwork")).toBeUndefined();
  });
});
