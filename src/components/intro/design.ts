export const color = { ink: '#09090b', wipe: '#1e7bf2', blue: '#0078ff', white: '#fff' };
export const layout = {
  width: 3840, height: 2160, fps: 60, frames: 300,
  markX: 96, markY: 83, heroScale: 2, finalScale: 1.5, centerX: 360,
};
export const time = {
  shutter: 48, orbit: 34, pull: 53, land: 90, drawEnd: 157,
  prep: 160, slide: 171, slideLength: 55, firstLetter: 179, stagger: 6,
  rise: 30, dot: 212, hold: 240,
};
export const shapes = [
  { id: 'ring', angle: -120, x: 92, y: 30, size: 76, fill: color.blue, delay: 0 },
  { id: 'folder', angle: 0, x: 154, y: 41, size: 53, fill: color.white, delay: 2 },
  { id: 'play', angle: 120, x: 84, y: 82.5, size: 45, fill: color.white, delay: 4 },
] as const;
