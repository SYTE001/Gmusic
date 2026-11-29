import { flushSync } from "react-dom";
const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const REVEAL_DURATION_MS = 520;
const REVEAL_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

export interface RevealOrigin {
  x: number;
  y: number;
}

type StartViewTransition = (callback: () => void) => {
  ready: Promise<void>;
};

/**
 * Ganti tema dengan reveal lingkaran dari titik klik (520ms).
 * Tanpa dukungan view transition / reduced motion: ganti langsung.
 */
export function revealThemeChange(
  apply: () => void,
  origin: RevealOrigin,
): void {
  const doc = document as Document & {
    startViewTransition?: StartViewTransition;
  };
  if (
    typeof doc.startViewTransition !== "function" ||
    prefersReducedMotion()
  ) {
    apply();
    return;
  }
  const transition = doc.startViewTransition(() => {
    flushSync(apply);
  });
  const radius = Math.hypot(
    Math.max(origin.x, window.innerWidth - origin.x),
    Math.max(origin.y, window.innerHeight - origin.y),
  );
  void transition.ready
    .then(() => {
      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${origin.x}px ${origin.y}px)`,
            `circle(${radius}px at ${origin.x}px ${origin.y}px)`,
          ],
        },
        {
          duration: REVEAL_DURATION_MS,
          easing: REVEAL_EASING,
          pseudoElement: "::view-transition-new(root)",
        },
      );
    })
    .catch(() => undefined);
}
