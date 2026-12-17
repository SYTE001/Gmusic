import { useEffect, useRef } from "react";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";

const RADIUS = 90;
const MAX_SCALE = 1.25;
const MASS = 0.1;
const STIFFNESS = 150;
const DAMPING = 12;

type Visual = SVGSVGElement | HTMLElement;
type Spring = { scale: number; velocity: number; target: number };

export function useSidebarMagnification() {
  const ref = useRef<HTMLElement>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const sidebar = ref.current;
    const fine = window.matchMedia?.("(any-hover: hover) and (any-pointer: fine)");
    if (!sidebar || reduced || !fine) return;

    const springs = new Map<Visual, Spring>();
    let slots: { visual: Visual; center: number }[] = [];
    let y: number | null = null;
    let dirty = false;
    let frame = 0;
    let last = 0;

    const updateTargets = () => {
      for (const spring of springs.values()) spring.target = 1;
      if (y === null) return;
      if (!slots.length) {
        // Measure the stationary links/buttons, never their magnified children.
        const visuals = sidebar.querySelectorAll<Visual>(
          "button > svg:first-child, a > :is(svg, img, span[aria-hidden]):first-child:not(.brand-logo)",
        );
        slots = Array.from(visuals, visual => {
          const box = visual.parentElement!.getBoundingClientRect();
          return { visual, center: box.top + box.height / 2 };
        });
      }
      for (const { visual, center } of slots) {
        const distance = Math.abs(y - center);
        if (distance >= RADIUS) continue;
        const spring = springs.get(visual) ?? { scale: 1, velocity: 0, target: 1 };
        spring.target = 1 + (MAX_SCALE - 1) * (1 - distance / RADIUS);
        springs.set(visual, spring);
      }
    };

    function reset(visual: Visual) {
      visual.style.scale = "";
      visual.style.pointerEvents = "";
      springs.delete(visual);
    }

    function tick(now: number) {
      if (dirty) updateTargets();
      dirty = false;
      const elapsed = last ? Math.min(now - last, 50) / 1000 : 1 / 60;
      last = now;
      let moving = false;
      for (const [visual, spring] of springs) {
        // Small substeps keep the light, heavily damped spring stable on slow frames.
        for (let t = elapsed; t > 0; t -= 1 / 240) {
          const dt = Math.min(t, 1 / 240);
          const force = STIFFNESS * (spring.target - spring.scale) - DAMPING * spring.velocity;
          spring.velocity += force * dt / MASS;
          spring.scale += spring.velocity * dt;
        }
        if (Math.abs(spring.target - spring.scale) < 0.0005 && Math.abs(spring.velocity) < 0.01) {
          if (spring.target === 1) {
            reset(visual);
            continue;
          }
          spring.scale = spring.target;
          spring.velocity = 0;
        } else moving = true;
        // An enlarged icon must not extend the clickable area of a narrow rail link.
        visual.style.pointerEvents = "none";
        visual.style.scale = String(spring.scale);
      }
      frame = moving ? requestAnimationFrame(tick) : 0;
      if (!moving) last = 0;
    }

    function schedule() {
      dirty = true;
      if (!frame) frame = requestAnimationFrame(tick);
    }
    const move = (event: PointerEvent) => {
      if (!fine.matches || event.pointerType === "touch" || event.clientY === y) return;
      y = event.clientY;
      schedule();
    };
    function invalidate() {
      slots = [];
      if (y !== null) schedule();
    }
    function leave() {
      if (y === null) return;
      y = null;
      slots = [];
      schedule();
    }
    const observer = new MutationObserver(invalidate);
    observer.observe(sidebar, { childList: true, subtree: true });
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    sidebar.addEventListener("pointerenter", move, options);
    sidebar.addEventListener("pointermove", move, options);
    sidebar.addEventListener("pointerleave", leave, options);
    sidebar.addEventListener("pointercancel", leave, options);
    sidebar.addEventListener("scroll", invalidate, options);
    window.addEventListener("resize", invalidate, options);
    window.addEventListener("blur", leave, options);
    fine.addEventListener?.("change", leave, options);
    return () => {
      observer.disconnect();
      listeners.abort();
      cancelAnimationFrame(frame);
      springs.forEach((_, visual) => reset(visual));
    };
  }, [reduced]);

  return ref;
}
