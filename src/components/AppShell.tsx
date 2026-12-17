import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { LocalLibraryCard, SidebarContent, focusVisibleSearch } from "./Sidebar";
import { useSidebarMagnification } from "../hooks/useSidebarMagnification";
import { CloudBadge, MobileTopBar, OfflineBadge } from "./TopBar";
import { MiniPlayer } from "./MiniPlayer";
import { QueuePanel } from "./QueuePanel";
import { CommandPalette } from "./CommandPalette";
import { isTauriRuntime } from "../services/platform/desktop";
import { useDesktopAppearanceStore } from "../stores/desktopAppearanceStore";
import { CreatePlaylistModal } from "../features/playlists/CreatePlaylistModal";
import { usePlaybackStore } from "../stores/playbackStore";
import { useLibraryStore } from "../stores/libraryStore";
import { useToastStore } from "../stores/toastStore";
import { CloseIcon, DoubleChevronLeftIcon, DoubleChevronRightIcon, HeartIcon, HomeIcon, LibraryIcon, PlaylistIcon, SettingsIcon } from "./Icons";
import { BrandLogo } from "./BrandLogo";
import { DynamicIslandNotification } from "./DynamicIslandNotification";
import { TrackActionsProvider } from "../features/library/useTrackActions";
import { recordComponentRender } from "../utils/perf";
import { APP_NAME } from "../types";

const mobileNavClass = ({ isActive }: { isActive: boolean }) =>
  `flex flex-1 flex-col items-center justify-center gap-0.5 py-1 text-3xs ${
    isActive ? "text-accent" : "text-text-secondary"
  }`;

const SIDEBAR_COLLAPSED_KEY = "lm-sidebar-collapsed";

/**
 * Two-column shell: fixed sidebar (240px) + independently scrolling main
 * content, with the full-width player bar docked at the bottom. Below 900px
 * the sidebar gives way to a top bar + bottom tab bar, and the player bar
 * becomes a compact mini-player that expands to the full Now Playing view.
 * On desktop the sidebar collapses to an icon rail; the preference persists.
 */
export function AppShell() {
  recordComponentRender("AppShell");
  const windowsDesktop = useDesktopAppearanceStore((state) => state.supported) && isTauriRuntime();
  const [queueOpen, setQueueOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1");
  const sidebarRef = useSidebarMagnification();
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const toggleQueue = useCallback(() => setQueueOpen((open) => !open), []);
  const openCreatePlaylist = useCallback(() => setCreatingPlaylist(true), []);
  const commandControls = useMemo(
    () => windowsDesktop ? { queueOpen, onToggleQueue: toggleQueue, onOpenCreatePlaylist: openCreatePlaylist } : null,
    [windowsDesktop, queueOpen, toggleQueue, openCreatePlaylist],
  );

  // Escape closes the mobile navigation drawer. Menus inside the drawer stop
  // propagation on their own Escape handling, so only the drawer closes here.
  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        closeDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen, closeDrawer]);

  const applySidebarCollapsed = (collapsed: boolean) => {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
    setSidebarCollapsed(collapsed);
  };

  // Route observation is isolated below so navigating replaces only the page
  // outlet; persistent chrome and playback controls keep their render work.

  useGlobalKeyboardShortcuts(
    toggleQueue,
    () => setPaletteOpen((open) => !open),
    paletteOpen,
  );

  return (
    <div className="gm-app-shell flex h-[calc(100dvh-var(--gm-title-bar-height,0px))] flex-col overflow-hidden bg-app-bg text-text-primary">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface-raised focus:px-4 focus:py-2 focus:text-sm">
        Skip to content
      </a>

      <CloseDrawerOnNavigation onNavigate={closeDrawer} />

      <div className="flex min-h-0 flex-1">
        {/* Desktop sidebar (collapsible to an icon rail) */}
        <aside
          ref={sidebarRef}
          data-windows-sidebar={windowsDesktop ? "" : undefined}
          className={`hidden min-h-0 shrink-0 flex-col overflow-y-auto overscroll-contain border-r border-line bg-surface transition-[width] duration-200 ease-out min-[900px]:block ${
            sidebarCollapsed ? "w-[76px]" : "w-54"
          }`}
        >
          {!windowsDesktop && (sidebarCollapsed ? (
            <div className="flex flex-col items-center gap-1.5 pb-3 pt-5">
              <Link to="/" className="flex py-0.5" aria-label={`${APP_NAME} home`}>
                <BrandLogo variant="mark" className="h-8" />
              </Link>
              <button
                type="button"
                className="icon-btn size-8 border border-line"
                aria-label="Expand sidebar"
                title="Expand sidebar"
                onClick={() => applySidebarCollapsed(false)}
              >
                <DoubleChevronRightIcon size={16} />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between pb-3 pl-5 pr-3 pt-5">
              <Link to="/" className="flex items-center py-0.5" aria-label={`${APP_NAME} home`}>
                <BrandLogo variant="full" className="h-6" />
              </Link>
              <button
                type="button"
                className="icon-btn size-8 border border-line"
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                onClick={() => applySidebarCollapsed(true)}
              >
                <DoubleChevronLeftIcon size={16} />
              </button>
            </div>
          ))}
          <SidebarContent
            collapsed={sidebarCollapsed}
            onExpand={() => applySidebarCollapsed(false)}
            onOpenSearch={() => setPaletteOpen(true)}
            searchAccessory={windowsDesktop && (
              <button
                type="button"
                className="icon-btn size-9 shrink-0"
                aria-expanded={!sidebarCollapsed}
                aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                onClick={() => applySidebarCollapsed(!sidebarCollapsed)}
              >
                {sidebarCollapsed ? <DoubleChevronRightIcon size={18} /> : <DoubleChevronLeftIcon size={18} />}
              </button>
            )}
          />
          {!sidebarCollapsed && (
            <div className="mt-auto border-t border-line pt-2">
              <CloudBadge compact />
              <OfflineBadge compact />
              <InstallHint />
              <LocalLibraryCard />
            </div>
          )}
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <MobileTopBar
            onOpenSidebar={() => setDrawerOpen(true)}
            onOpenCommandPalette={() => setPaletteOpen(true)}
          />
          <main id="main-content" className="min-h-0 flex-1 overflow-y-auto" tabIndex={-1}>
            <PageEntrance>
              <TrackActionsProvider>
                <Outlet context={commandControls} />
              </TrackActionsProvider>
            </PageEntrance>
          </main>
        </div>

        <QueuePanel open={queueOpen} onClose={() => setQueueOpen(false)} />
      </div>

      <MiniPlayer onToggleQueue={() => setQueueOpen((open) => !open)} queueOpen={queueOpen} />

      {/* Mobile bottom navigation */}
      <nav
        aria-label="Primary"
        className="flex min-h-14 shrink-0 min-[900px]:hidden items-stretch border-t border-line bg-app-bg"
        style={{
          paddingBottom: "env(safe-area-inset-bottom, 0px)",
        }}
      >
        <NavLink to="/" className={mobileNavClass} end>
          <HomeIcon size={20} />
          Home
        </NavLink>
        <NavLink to="/library" className={mobileNavClass}>
          <LibraryIcon size={20} />
          Library
        </NavLink>
        <NavLink to="/liked" className={mobileNavClass}>
          <HeartIcon size={20} />
          Liked
        </NavLink>
        <NavLink to="/playlists" className={mobileNavClass}>
          <PlaylistIcon size={20} />
          Playlists
        </NavLink>
        <NavLink to="/settings" className={mobileNavClass}>
          <SettingsIcon size={20} />
          Settings
        </NavLink>
      </nav>

      {/* Mobile navigation drawer */}
      {drawerOpen && (
        <div className="fixed inset-x-0 bottom-0 top-[var(--gm-title-bar-height,0px)] z-50" role="dialog" aria-modal="true" aria-label="Navigation">
          <div className="absolute inset-0 animate-overlay-in bg-scrim" onClick={() => setDrawerOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-[280px] overflow-y-auto overscroll-contain animate-fade-in border-r bg-surface border-line">
            <div className="flex items-center justify-between px-4 py-3.5">
              <BrandLogo variant="full" className="h-6" />
              <button type="button" className="icon-btn size-8" aria-label="Close navigation" onClick={() => setDrawerOpen(false)}>
                <CloseIcon size={16} />
              </button>
            </div>
            <SidebarContent
              showSearch={false}
              onSearchActivate={() => {
                setDrawerOpen(false);
                // Let the drawer unmount first so the top-bar field is visible.
                window.setTimeout(focusVisibleSearch, 80);
              }}
            />
          </div>
        </div>
      )}

      <CommandPalette
        open={paletteOpen}
        musicOnly={windowsDesktop}
        onClose={() => setPaletteOpen(false)}
        queueOpen={queueOpen}
        onToggleQueue={toggleQueue}
        onOpenCreatePlaylist={openCreatePlaylist}
      />

      <CreatePlaylistModal open={creatingPlaylist} onClose={() => setCreatingPlaylist(false)} />

      <DynamicIslandNotification onOpenQueue={() => setQueueOpen(true)} />
      <Toasts />
      <AriaLiveAnnouncer />
    </div>
  );
}

function PageEntrance({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const softAmbient = useDesktopAppearanceStore(s => s.supported && s.preset === "soft-ambient");
  return (
    <div key={softAmbient ? pathname : undefined} className="page-transition mx-auto w-full max-w-[1400px] px-4 pb-8 pt-5 md:px-8 md:pt-7 lg:pb-10">
      {children}
    </div>
  );
}

function CloseDrawerOnNavigation({ onNavigate }: { onNavigate: () => void }) {
  const location = useLocation();

  useEffect(() => {
    onNavigate();
  }, [location.pathname, onNavigate]);

  return null;
}

/**
 * Global playback & Command Palette keyboard shortcuts (PRD §6.2, §6.6, §7.6).
 * Ctrl/Meta+K is handled before the modifier-key guard. Playback shortcuts
 * never fire while the Command Palette is open or while typing in inputs,
 * textareas, selects, sliders, or editable content (rules §10).
 */
function useGlobalKeyboardShortcuts(
  toggleQueue: () => void,
  togglePalette: () => void,
  paletteOpen: boolean,
) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;

      // Command Palette trigger (Ctrl+K or Meta+K) handled before modifier guards
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        togglePalette();
        return;
      }

      // Global playback shortcuts are inactive while the Command Palette is open
      if (paletteOpen) return;

      // Controls that already handled the key (e.g. a focused track row
      // playing on Space) mark it prevented — never double-fire globals.
      if (event.defaultPrevented) return;

      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (typing) return;

      // "/" opens the same search surface the sidebar trigger opens (the
      // mobile search field keeps priority by preventing the event itself).
      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        togglePalette();
        return;
      }

      if (
        target &&
        // Interactive elements keep their native Space/Enter activation:
        // global shortcuts only apply when no control has focus (Phase 8C).
        target.closest?.(
          'button, a, [role="button"], [role="switch"], [role="slider"], [role="option"], [role="menuitem"], [role="radio"], [role="tab"]',
        )
      ) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const playback = usePlaybackStore.getState();
      const library = useLibraryStore.getState();

      switch (event.key) {
        case " ":
          event.preventDefault();
          playback.togglePlay();
          break;
        case "ArrowRight":
          event.preventDefault();
          if (event.shiftKey) playback.next(true);
          else playback.seekBy(5000);
          break;
        case "ArrowLeft":
          event.preventDefault();
          if (event.shiftKey) playback.previous();
          else playback.seekBy(-5000);
          break;
        case "ArrowUp":
          event.preventDefault();
          playback.setVolume(Math.min(1, playback.volume + 0.05));
          break;
        case "ArrowDown":
          event.preventDefault();
          playback.setVolume(Math.max(0, playback.volume - 0.05));
          break;
        case "m":
        case "M":
          playback.toggleMute();
          break;
        case "s":
        case "S":
          playback.toggleShuffle();
          break;
        case "r":
        case "R":
          playback.cycleRepeat();
          break;
        case "q":
        case "Q":
          toggleQueue();
          break;
        case "l":
        case "L":
          if (playback.currentTrackId) void library.toggleLike(playback.currentTrackId);
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleQueue, togglePalette, paletteOpen]);
}

/** Visible toast stack. Errors also reach screen readers via role=alert. */
function Toasts() {
  const toasts = useToastStore((state) => state.toasts);
  const dismiss = useToastStore((state) => state.dismiss);
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-[156px] left-1/2 z-50 flex w-full max-w-sm -translate-x-1/2 flex-col gap-2 px-4 min-[900px]:bottom-28">
      {toasts.map((toastEntry) => (
        <div
          key={toastEntry.id}
          role={toastEntry.kind === "error" ? "alert" : "status"}
          className="pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-surface-raised px-4 py-3 text-sm shadow-overlay animate-fade-in"
          style={{
            borderColor: toastEntry.kind === "error" ? "color-mix(in srgb, var(--danger) 40%, transparent)" : "var(--border-subtle)",
          }}
        >
          <span className={toastEntry.kind === "error" ? "text-danger" : toastEntry.kind === "success" ? "text-success" : "text-accent"} aria-hidden>
            ●
          </span>
          <span className="flex-1 text-text-primary">{toastEntry.message}</span>
          <button type="button" className="text-text-muted hover:text-text-primary" aria-label="Dismiss" onClick={() => dismiss(toastEntry.id)}>
            <CloseIcon size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Restrained polite announcer for track changes and playback errors (rules §11). */
function AriaLiveAnnouncer() {
  const announcement = usePlaybackStore((state) => state.announcement);
  return (
    <div aria-live="polite" aria-atomic="true" className="sr-only">
      {announcement}
    </div>
  );
}

type BeforeInstallPromptEvent = Event & { prompt: () => Promise<void> };

/** Install hint shown only when the browser supports installation (PRD §7.12). */
function InstallHint() {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(() => localStorage.getItem("lm-install-hint-dismissed") === "1");

  useEffect(() => {
    if (isTauriRuntime()) return;
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setPromptEvent(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (isTauriRuntime() || !promptEvent || dismissed) return null;
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches;
  if (isStandalone) return null;

  return (
    <div className="m-3 rounded-xl border p-3 text-xs border-line">
      <p className="mb-2 text-text-secondary">Install this app for a window of its own and offline access.</p>
      <div className="flex gap-2">
        <button
          type="button"
          className="flex-1 rounded-lg bg-accent-strong px-2 py-1.5 font-medium text-accent-contrast"
          onClick={() => void promptEvent.prompt()}
        >
          Install
        </button>
        <button
          type="button"
          className="rounded-lg px-2 py-1.5 text-text-muted hover:text-text-primary"
          onClick={() => {
            localStorage.setItem("lm-install-hint-dismissed", "1");
            setDismissed(true);
          }}
        >
          Later
        </button>
      </div>
    </div>
  );
}
