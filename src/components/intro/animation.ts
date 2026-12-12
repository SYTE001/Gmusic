import { dot, letters } from "./type";
import { color, layout, shapes, time } from './design';
import { play, ring, spine, tab } from './mark';
import { mix, out, progress, rush, settle } from './motion';

const rad = Math.PI / 180;

// Build the SVG once. Each painter retains its nodes and writes only SVG attributes.
function svg(parent: SVGElement, tag: string, attrs: Record<string, string | number> = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  parent.append(node);
  return node;
}

function shutter(root: SVGElement) {
  const sectors = [color.wipe, color.white, color.ink].map((fill, i) => {
    const overlap = i * 1.2;
    const group = svg(root, "g", { fill, transform: `rotate(${-overlap})` });
    const a = svg(group, "path");
    const b = svg(group, "path", { transform: "rotate(180)" });
    const circle = svg(group, "circle", { r: 1200 });
    return (f: number) => {
      const sweep = Math.min(180, (180 + overlap) * progress(f, i * 10, time.shutter - 20 + i * 10));
      const end = sweep * rad;
      const d = sweep === 180 ? "" : `M0 0 H1200 A1200 1200 0 0 1 ${1200 * Math.cos(end)} ${1200 * Math.sin(end)} Z`;

      circle.setAttribute("display", sweep === 180 ? "inline" : "none");
      a.setAttribute("d", d);
      b.setAttribute("d", d);
    };
  });
  return (f: number) => {
    root.setAttribute("display", f < time.shutter ? "inline" : "none");
    if (f >= time.shutter) return;
    const turn = 118 * progress(f, 0, time.shutter);
    root.setAttribute("transform", `rotate(${turn - 64})`);
    sectors.forEach(paint => paint(f));
  };
}

function feature(parent: SVGElement, item: typeof shapes[number]) {
  const { id, angle, x, y, size, fill, delay } = item;
  const { orbit, pull, land } = time;
  const trail = svg(parent, "polyline", { fill: "none", stroke: fill, "stroke-linecap": "round" });
  const group = svg(parent, "g", { fill });
  const flap = id === "folder" ? svg(group, "path", { d: tab }) : null;
  const face = svg(group, id === "play" ? "path" : "rect");
  const pose = (n: number) => {
    const travel = progress(n, pull, land, rush);
    const theta = (angle - 104 + 104 * progress(n, orbit - 6, land, out)) * rad;
    const radius = (343 + 45 * progress(n, pull - 8, pull + 5)) * (1 - travel) / layout.heroScale;
    return [radius * Math.cos(theta) + (x - layout.markX) * travel + layout.markX,
      radius * Math.sin(theta) + (y - layout.markY) * travel + layout.markY];
  };

  return (f: number) => {
    const t = f - delay;
    const morph = progress(t, land - 16, land + 12);
    const [cx, cy] = pose(t);
    const tail = progress(t, orbit, orbit + 17) * (1 - progress(t, land - 17, land - 2));
    const points = tail === 0 ? '' : Array.from({ length: 37 }, (_, j) => pose(t - j * tail / 3).join(',')).join(' ');
    const stretch = 1 - .23 * progress(t, pull, pull + 7) + 1.05 * progress(t, pull + 7, land - 15)
      - 1.02 * progress(t, land - 15, land) + .2 * settle(t, land, 21);
    const twist = (angle - 95 + 90 * progress(t, pull - 6, pull + 13)) * (1 - progress(t, land - 13, land));
    const side = size / layout.heroScale;
    const w = mix(side, id === 'folder' ? 56 : 31, morph);
    const h = mix(side, id === 'folder' ? 33.5 : 30, morph);
    const enter = progress(t, orbit, orbit + 14, out);
    const round = mix(side / 2, 6, progress(t, pull - 4, pull + 11));
    const dock = id === 'ring' ? 1 - progress(t, land, land + 9) : 1;

    trail.setAttribute("points", points);
    trail.setAttribute("stroke-width", String(side * .17 * tail));
    group.setAttribute("transform", `translate(${cx} ${cy}) rotate(${twist}) scale(${stretch * dock} ${enter * dock / stretch})`);
    if (flap) {
      flap.setAttribute("display", t >= land + 7 ? "inline" : "none");
      flap.setAttribute("transform", `translate(-154 ${-41 + 14 * (1 - settle(t, land + 8, 22))})`);
    }
    if (id === "play") {
      face.setAttribute("d", play(morph));
      face.setAttribute("transform", `scale(${mix(side / 39, 1, morph)})`);
    } else {
      face.setAttribute("x", String(-w / 2));
      face.setAttribute("y", String(-h / 2));
      face.setAttribute("width", String(w));
      face.setAttribute("height", String(h));
      face.setAttribute("rx", String(round));
    }
  };
}

function mark(parent: SVGElement) {
  const mask = svg(parent, "mask", { id: "intro-trace", maskUnits: "userSpaceOnUse", x: 0, y: 0, width: 200, height: 170 });
  const trace = svg(mask, "path", { d: spine, fill: "none", stroke: "white", "stroke-width": 45, pathLength: 1, "stroke-dasharray": "1 1" });
  const capRect = svg(mask, "rect", { rx: 5, fill: "white" });
  const outline = svg(parent, "path", { d: ring, fill: color.blue });
  const features = shapes.map(item => feature(parent, item));
  let landed = false;
  return (f: number) => {
    if (f < time.orbit || landed) return;
    const draw = progress(f, time.land + 6, time.drawEnd, rush);
    const cap = progress(f, time.land, time.land + 7);
    trace.setAttribute("stroke-dashoffset", String(1 - draw));
    capRect.setAttribute("x", String(92 - 19 * cap));
    capRect.setAttribute("y", String(30 - 18 * cap));
    capRect.setAttribute("width", String(38 * cap));
    capRect.setAttribute("height", String(36 * cap));
    outline.setAttribute("mask", draw < 1 ? "url(#intro-trace)" : "none");
    features.forEach(paint => paint(f));
    landed = draw === 1;
  };
}

function wordmark(parent: SVGElement) {
  const baseline = svg(parent, "clipPath", { id: "intro-baseline" });
  svg(baseline, "rect", { x: 205, y: -60, width: 530, height: 195 });
  const text = svg(parent, "g", { "clip-path": "url(#intro-baseline)", fill: color.white });
  const paths = letters.map(({ d }) => svg(text, "path", { d }));
  const dotClip = svg(parent, "clipPath", { id: "intro-dot" });
  svg(dotClip, "rect", { x: 600, y: -8, width: 42, height: 76 });
  const point = svg(parent, "ellipse", { cx: dot.x, fill: color.blue, "clip-path": "url(#intro-dot)" });
  return (f: number) => {
    parent.setAttribute("display", f >= time.firstLetter ? "inline" : "none");
    if (f < time.firstLetter) return;
    paths.forEach((path, i) => {
      const lift = 1 - settle(f, time.firstLetter + i * time.stagger, time.rise, 15);
      path.setAttribute("transform", `translate(${10 * lift} ${106 * lift})`);
    });
    const drop = settle(f, time.dot, time.hold - time.dot, 12);
    const squash = 1 + .26 * Math.sin(Math.PI * progress(f, time.dot + 4, time.dot + 14));

    point.setAttribute("cy", String(dot.y - 65 * (1 - drop)));
    point.setAttribute("rx", String(dot.rx * squash));
    point.setAttribute("ry", String(dot.ry / squash));
  };
}

export function createIntro(stage: SVGElement, art: SVGElement) {
  const wipe = shutter(stage);
  const logo = mark(art);
  const text = wordmark(svg(art, "g"));
  return (f: number) => {
    wipe(f);
    art.setAttribute("display", f >= time.orbit ? "inline" : "none");
    if (f < time.orbit) return;
    const slide = settle(f, time.slide, time.slideLength, 18);
    const prep = progress(f, time.prep, time.slide) * (1 - slide);
    const scale = mix(layout.heroScale, layout.finalScale, slide) + .08 * prep;
    const x = 24 * prep + (layout.markX - layout.centerX) * layout.finalScale * slide;

    art.setAttribute("transform", `translate(${x} 0) scale(${scale}) translate(${-layout.markX} ${-layout.markY})`);
    logo(f);
    text(f);
  };
}
