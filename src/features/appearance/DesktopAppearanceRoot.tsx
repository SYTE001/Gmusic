import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { useDesktopAppearanceStore, useSoftAmbient } from "../../stores/desktopAppearanceStore";
import { isTauriRuntime } from "../../services/platform/desktop";
import { useMatch } from "react-router-dom";
import { CompactWindowProvider } from "./CompactWindow";
import { usePlaybackStore } from "../../stores/playbackStore";
import { TitleBar } from "../../components/TitleBar";
import { setNotch } from "../notch/controller";

export function DesktopAppearanceRoot({ children }: { children: ReactNode }) {
  const onPlayerRoute = useMatch("/now-playing") !== null;
  const hasTrack = usePlaybackStore((state) => state.currentTrackId !== null);
  const ambient = useSoftAmbient();
  const windowsDesktop = useDesktopAppearanceStore((state) => state.supported) && isTauriRuntime();
  const [Backdrop, setBackdrop] = useState<ComponentType>();
  useEffect(() => { void useDesktopAppearanceStore.getState().init(); }, []);
  useEffect(() => {
    if (!windowsDesktop) return;
    const close = () => { void setNotch(false); };
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, [windowsDesktop]);
  useEffect(() => {
    if (!ambient || Backdrop) return;

    let disposed = false;
    // Give the startup UI a paint before loading the optional stylesheet and module.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void import("./AmbientBackdrop").then(({ default: Component }) => {
          if (!disposed) setBackdrop(() => Component);
        }).catch((error: unknown) => {
          if (!disposed) console.warn("Could not load Soft Ambient.", error);
        });
      });
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
    };
  }, [ambient, Backdrop]);

  return (
    <CompactWindowProvider enabled={windowsDesktop}>
      {(compact) => <>
        {ambient && Backdrop && !compact && <Backdrop />}
        {windowsDesktop && <TitleBar hideBrand={!compact && onPlayerRoute && hasTrack} compact={compact} />}
        <div className={compact ? "hidden" : "contents"}>{children}</div>
      </>}
    </CompactWindowProvider>
  );
}
