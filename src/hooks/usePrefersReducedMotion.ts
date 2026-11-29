import { useEffect, useState } from "react";

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === "undefined") return false;
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const attr = typeof document !== "undefined" ? document.documentElement.dataset.motion : undefined;
    return attr === "on" || (attr !== "off" && Boolean(media?.matches));
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const update = () => {
      const attr = document.documentElement.dataset.motion;
      setReduced(attr === "on" || (attr !== "off" && Boolean(media?.matches)));
    };

    media?.addEventListener?.("change", update);
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });

    return () => {
      media?.removeEventListener?.("change", update);
      observer.disconnect();
    };
  }, []);

  return reduced;
}
