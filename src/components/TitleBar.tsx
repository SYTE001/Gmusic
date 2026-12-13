import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { BrandLogo } from "./BrandLogo";
import { CloseIcon, WindowMaximizeIcon, WindowMinimizeIcon, WindowRestoreIcon } from "./Icons";
import "./TitleBar.css";

function reportWindowError(error: unknown) {
  console.warn("Could not update the GMusic window.", error);
}

export function TitleBar({ hideBrand = false, compact = false }: { hideBrand?: boolean; compact?: boolean }) {
  const [appWindow] = useState(getCurrentWindow);
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    let disposed = false;
    let resizeTimer: number | undefined;
    let revision = 0;

    const refresh = async () => {
      const current = ++revision;
      const [isMaximized, isFullscreen] = await Promise.all([
        appWindow.isMaximized(),
        appWindow.isFullscreen(),
      ]);
      if (!disposed && current === revision) {
        setMaximized(isMaximized);
        setFullscreen(isFullscreen);
      }
    };

    const subscription = appWindow.onResized(() => {
      ++revision;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => void refresh().catch(reportWindowError), 60);
    });
    void subscription.then(() => {
      if (!disposed) return refresh();
    }).catch(reportWindowError);

    return () => {
      disposed = true;
      window.clearTimeout(resizeTimer);
      void subscription.then((unlisten) => unlisten()).catch(reportWindowError);
    };
  }, [appWindow]);

  if (fullscreen) return null;

  const MaximizeIcon = maximized ? WindowRestoreIcon : WindowMaximizeIcon;
  const maximizeLabel = maximized ? "Restore window" : "Maximize window";

  return (
    <div className="gm-title-bar relative z-40 flex select-none items-center pr-1">
      <div data-tauri-drag-region="" className="flex h-full min-w-0 flex-1 items-center pl-6">
        <span
          className="pointer-events-none flex items-center gap-2 text-sm font-semibold"
          style={{ visibility: hideBrand ? "hidden" : undefined }}
          aria-hidden={hideBrand || undefined}
        >
          <BrandLogo variant="mark" className="h-5" />
          GMusic
        </span>
      </div>
      <div role="group" aria-label="Window controls" className="flex shrink-0">
        <button type="button" aria-label="Minimize window" title="Minimize window"
          onClick={() => void appWindow.minimize().catch(reportWindowError)}>
          <WindowMinimizeIcon size={14} />
        </button>
        {!compact && <button type="button" aria-label={maximizeLabel} title={maximizeLabel}
          onClick={() => void appWindow.toggleMaximize().catch(reportWindowError)}>
          <MaximizeIcon size={14} />
        </button>}
        <button type="button" aria-label="Close window" title="Close window" className="gm-title-bar-close"
          onClick={() => void appWindow.close().catch(reportWindowError)}>
          <CloseIcon size={14} strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
