import { afterEach, expect, it, vi } from "vitest";
import { AMBIENT_NEUTRAL, ambientColorFromPixels, sampleAmbientColor } from "./ambientPalette";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("derives distinct restrained hues and handles monochrome or transparent covers", () => {
  expect(ambientColorFromPixels([0, 0, 0, 0])).toBe(AMBIENT_NEUTRAL);
  for (const value of [0, 128, 255]) {
    expect(ambientColorFromPixels([value, value, value, 255])).toBe("hsl(0, 0%, 16%)");
  }
  expect(ambientColorFromPixels([255, 0, 0, 255])).toBe("hsl(0, 28%, 16%)");
  expect(ambientColorFromPixels([0, 255, 255, 255])).toBe("hsl(180, 28%, 16%)");
});

it("samples a local revision once, bounds readback and releases failed or aborted decodes", async () => {
  const images: HTMLImageElement[] = [];
  vi.stubGlobal("Image", class {
    constructor() {
      const image = document.createElement("img");
      images.push(image);
      return image;
    }
  });
  const getImageData = vi.fn(() => ({ data: [0, 255, 0, 255] }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    getImageData, drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const controller = new AbortController();
  const sample = (url: string) => sampleAmbientColor(url, controller.signal);
  expect(await sample("https://example.invalid/")).toBe(AMBIENT_NEUTRAL);
  expect(images).toHaveLength(0);
  const ready = sample("blob:first");
  images[0].dispatchEvent(new Event("load"));
  expect(await ready).toBe("hsl(120, 28%, 16%)");
  expect(await sample("blob:first")).toBe(await ready);
  expect(getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 32, 32);
  const corrupt = sample("blob:corrupt");
  images[1].dispatchEvent(new Event("error"));
  expect(await corrupt).toBe(AMBIENT_NEUTRAL);
  const slow = sample("blob:slow");
  controller.abort();
  expect(await slow).toBe(AMBIENT_NEUTRAL);
  expect(images.every((img) => !img.hasAttribute("src") && img.onload === null)).toBe(true);
});
