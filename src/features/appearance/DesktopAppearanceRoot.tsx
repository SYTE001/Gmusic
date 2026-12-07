import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { useDesktopAppearanceStore, useSoftAmbient } from "../../stores/desktopAppearanceStore";
import { isTauriRuntime } from "../../services/platform/desktop";
import { TitleBar } from "../../components/TitleBar";

export function DesktopAppearanceRoot({ children }: { children: ReactNode }) {
  const ambient = useSoftAmbient();
  const windowsDesktop = useDesktopAppearanceStore((state) => state.supported) && isTauriRuntime();
  const [Backdrop, setBackdrop] = useState<ComponentType>();
  useEffect(() => { void useDesktopAppearanceStore.getState().init(); }, []);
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
    <>
      {ambient && Backdrop && <Backdrop />}
      {windowsDesktop && <TitleBar />}
      {children}
    </>
  );
}
