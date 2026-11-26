import { extractClustersFromPixels, type PixelData } from "../lyrics/palette/extraction";
import { hslToString } from "../lyrics/palette/colorUtils";

export const AMBIENT_NEUTRAL = "#131417";
const paletteCache = new Map<string, string>();
const CACHE_LIMIT = 64;

/** Reuse GMusic's bounded 32px clustering, with much quieter chrome saturation. */
export function ambientColorFromPixels(pixels: PixelData): string {
  const dominant = extractClustersFromPixels(pixels)[0];
  if (!dominant) return AMBIENT_NEUTRAL;
  return hslToString({ h: dominant.hsl.h, s: Math.min(0.28, dominant.hsl.s * 0.4), l: 0.16 });
}

/** Only local URLs are accepted. This path cannot issue an artwork provider request. */
export async function sampleAmbientColor(url: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted || !url.startsWith("blob:")) return AMBIENT_NEUTRAL;
  // Blob URLs identify immutable bytes. Both themes mix this same sampled tone in CSS.
  const cacheKey = url;
  const cached = paletteCache.get(cacheKey);
  if (cached) {
    paletteCache.delete(cacheKey);
    paletteCache.set(cacheKey, cached);
    return cached;
  }

  return new Promise((resolve) => {
    const image = new Image();
    let finished = false;
    const finish = (color: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      image.onload = image.onerror = null;
      image.removeAttribute("src");
      resolve(color);
    };
    const onAbort = () => finish(AMBIENT_NEUTRAL);
    const timeout = setTimeout(onAbort, 5000);
    signal.addEventListener("abort", onAbort, { once: true });
    image.onerror = onAbort;
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return finish(AMBIENT_NEUTRAL);
        context.drawImage(image, 0, 0, 32, 32);
        const color = ambientColorFromPixels(context.getImageData(0, 0, 32, 32).data);
        paletteCache.set(cacheKey, color);
        if (paletteCache.size > CACHE_LIMIT) paletteCache.delete(paletteCache.keys().next().value!);
        finish(color);
      } catch {
        finish(AMBIENT_NEUTRAL);
      }
    };
    image.src = url;
  });
}
