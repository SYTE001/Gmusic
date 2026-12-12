import { layout } from "./design";

export const mix = (a: number, b: number, p: number) => a + (b - a) * p;

// Newton iteration is safe here because all three source curves have positive x slopes.
function bezier(x1: number, y1: number, x2: number) {
  const a = 1 - 3 * x2 + 3 * x1;
  const b = 3 * x2 - 6 * x1;
  const c = 3 * x1;
  return (x: number) => {
    let t = x;
    for (let i = 0; i < 6; i++) {
      const error = ((a * t + b) * t + c) * t - x;
      t -= error / ((3 * a * t + 2 * b) * t + c);
    }
    return 3 * (1 - t) * t * ((1 - t) * y1 + t) + t ** 3;
  };
}

const smooth = bezier(.62, 0, .25);
export const rush = bezier(.44, 0, .28);
export const out = bezier(.2, .72, .25);

export function progress(f: number, start: number, end: number, ease = smooth) {
  return f <= start ? 0 : f >= end ? 1 : ease((f - start) / (end - start));
}

// Natural durations in frames measured from the source springs at 60 fps.
const duration = { 12: 55, 14: 44, 15: 44, 18: 34 };
export function settle(f: number, start: number, length: number, damping: keyof typeof duration = 14) {
  if (f <= start) return 0;
  if (f >= start + length) return 1;
  const t = (f - start) / length * duration[damping] / layout.fps;
  const decay = damping / 2;
  const w = Math.sqrt(160 - decay ** 2);
  return 1 - Math.exp(-decay * t) * (Math.cos(w * t) + decay / w * Math.sin(w * t));
}
