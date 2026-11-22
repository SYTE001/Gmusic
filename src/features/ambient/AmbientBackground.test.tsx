import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AmbientBackground, composeBackground } from "./AmbientBackground";
import type { AmbientPalette } from "../lyrics/palette";

/**
 * jsdom has no requestAnimationFrame; queue callbacks on the fake timer wheel
 * so the crossfade's double-rAF lands after rerender assertions and can be
 * flushed deterministically.
 */
function stubRequestAnimationFrame(): void {
  window.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    setTimeout(() => cb(0), 0) as unknown as number) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((handle: number) =>
    clearTimeout(handle as unknown as ReturnType<typeof setTimeout>)) as typeof window.cancelAnimationFrame;
}

async function flushAnimationFrames(): Promise<void> {
  // Nested double-rAF: two timer ticks guarantee both frames ran.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2);
  });
}

function makePalette(coverKey: string, hue: number, withPools: boolean): AmbientPalette {
  return {
    coverKey,
    category: "saturated",
    base: `hsl(${hue}, 40%, 9%)`,
    baseHsl: { h: hue, s: 0.4, l: 0.09 },
    pools: withPools
      ? [{ h: hue, s: 0.5, l: 0.2, x: 30, y: 30, rx: 46, ry: 34 }]
      : [],
  };
}

describe("AmbientBackground", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubRequestAnimationFrame();
    document.documentElement.style.removeProperty("--ambient-base");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.documentElement.style.removeProperty("--ambient-base");
  });

  it("renders one pool-free layer when Adaptive Colors is off", () => {
    const { container } = render(
      <AmbientBackground palette={makePalette("a", 220, true)} intensity={65} adaptive={false} />,
    );
    const layers = container.querySelectorAll(".ambient-bg__layer");
    expect(layers).toHaveLength(1);
    const background = (layers[0] as HTMLElement).style.background;
    expect(background).toContain("linear-gradient");
    expect(background).not.toContain("radial-gradient");
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute("aria-hidden")).toBe("true");
  });

  it("composes pools scaled by intensity and exposes the base to glass surfaces", () => {
    const palette = makePalette("a", 220, true);
    const { container } = render(
      <AmbientBackground palette={palette} intensity={65} adaptive={true} />,
    );
    const layers = container.querySelectorAll(".ambient-bg__layer");
    expect(layers).toHaveLength(1);
    expect(document.documentElement.style.getPropertyValue("--ambient-base")).toBe(palette.base);

    // jsdom's CSS parser drops radial-gradient values from inline styles, so
    // the composed string is asserted through the exported pure function.
    const composed = composeBackground(palette, 65, true);
    expect(composed).toContain("radial-gradient");
    // 65% intensity maps to alpha 0.28 + 0.6*0.65 = 0.67
    expect(composed).toContain("/ 0.67");
    expect(composed.endsWith("linear-gradient(180deg, hsl(220, 40%, 9%), hsl(220, 40%, 9%))")).toBe(true);

    // Intensity 0 renders pools-free (static foundation only).
    expect(composeBackground(palette, 0, true)).not.toContain("radial-gradient");
    // Adaptive off renders pools-free even with pools present.
    expect(composeBackground(palette, 65, false)).not.toContain("radial-gradient");
    // Pool-less fallback palettes render only the base.
    expect(composeBackground(makePalette("b", 220, false), 65, true)).not.toContain("radial-gradient");
  });

  it("crossfades on artwork change and converges to a single layer", async () => {
    const { container, rerender } = render(
      <AmbientBackground palette={makePalette("a", 220, true)} intensity={65} adaptive={true} />,
    );
    expect(container.querySelectorAll(".ambient-bg__layer")).toHaveLength(1);

    rerender(<AmbientBackground palette={makePalette("b", 30, true)} intensity={65} adaptive={true} />);

    // During the crossfade both layers exist; the new top layer starts transparent.
    const layers = container.querySelectorAll(".ambient-bg__layer");
    expect(layers).toHaveLength(2);
    expect((layers[1] as HTMLElement).style.opacity).toBe("0");

    // The double-rAF fades the top layer in; the convergence timer then
    // removes the old layer even without transitionend.
    await flushAnimationFrames();
    expect((layers[1] as HTMLElement).style.opacity).toBe("1");
    act(() => {
      vi.advanceTimersByTime(700);
    });
    const settled = container.querySelectorAll(".ambient-bg__layer");
    expect(settled).toHaveLength(1);
    expect((settled[0] as HTMLElement).style.opacity).toBe("1");
  });

  it("does not re-fade when the palette identity changes but the composed background is identical", () => {
    const { container, rerender } = render(
      <AmbientBackground palette={makePalette("a", 220, false)} intensity={65} adaptive={false} />,
    );
    const before = container.querySelectorAll(".ambient-bg__layer").length;
    // Different coverKey, same neutral composition (no pools) — nothing to fade.
    rerender(<AmbientBackground palette={makePalette("b", 220, false)} intensity={65} adaptive={false} />);
    expect(container.querySelectorAll(".ambient-bg__layer")).toHaveLength(before);
  });
});
