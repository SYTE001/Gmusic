import { FluidSquare } from "../appearance/FluidSquare";
import { revealThemeChange } from "../appearance/themeReveal";
import { useVisualModeStore, VISUAL_MODES } from "../appearance/visualMode";
import { useEffect, useRef, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { useSettingsStore } from "../../stores/settingsStore";
import { useLibraryStore } from "../../stores/libraryStore";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { toast } from "../../stores/toastStore";
import {
  buildBackup,
  downloadBackup,
  restoreBackup,
  validateBackupText,
  type BackupSummary,
} from "../../services/backup/backupService";
import { repository } from "../../services/indexeddb/LibraryRepository";
import { resetPlaybackState } from "../../stores/libraryStore";
import { fileSystemAccessSupported, isMobileWeb } from "../../services/file-access/FileAccessService";
import { isTauriRuntime, isWindowsDesktop } from "../../services/platform/desktop";
import { setNotch, useNotchOpen } from "../notch/controller";
import { humanBytes } from "../../utils/misc";
import { APP_VERSION, type Track } from "../../types";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ImportIcon,
  InfoIcon,
  OfflineIcon,
  RefreshIcon,
} from "../../components/Icons";
import {
  reloadMissingArtwork,
  type ArtworkHealthSummary,
  type ReloadMissingArtworkProgress,
} from "../../services/artwork/artworkCache";
import {
  reloadMismatchedArtwork,
  type ArtworkRevalidationProgress,
  type ArtworkRevalidationResult,
} from "../../services/artwork/artworkRevalidation";
import {
  formatCaaStatusLine,
  formatItunesStatusLine,
  formatMusicBrainzStatusLine,
} from "../../services/artwork/artworkDiagnostics";
import { SegmentedControl } from "../../components/SegmentedControl";
import { Select, type SelectOption } from "../../components/Select";
import { ImportMusicButtons } from "../library/ImportMusic";
import { CloudAccountSection } from "./CloudAccountSection";
import { CloudMigrationSection } from "./CloudMigrationSection";
import { LibraryMetadataSection } from "./LibraryMetadataSection";
import { useDesktopAppearanceStore } from "../../stores/desktopAppearanceStore";
import { useCommandCatalog, type CommandControls } from "../command-palette/useCommandCatalog";

const MINI_PLAYER_MODE_OPTIONS: SelectOption[] = [
  { value: "auto", label: "Auto" },
  { value: "compact", label: "Compact" },
  { value: "standard", label: "Standard" },
  { value: "expanded", label: "Expanded" },
];

const REDUCED_MOTION_OPTIONS: SelectOption[] = [
  { value: "system", label: "Follow system" },
  { value: "on", label: "Always reduce" },
  { value: "off", label: "Never reduce" },
];

const REPEAT_MODE_OPTIONS: SelectOption[] = [
  { value: "off", label: "Off" },
  { value: "all", label: "Repeat all" },
  { value: "one", label: "Repeat one" },
];

const LYRIC_STYLE_OPTIONS: SelectOption[] = [
  { value: "line", label: "Line" },
  { value: "word", label: "Word by word" },
];

const LYRIC_FONT_SIZE_OPTIONS: SelectOption[] = [
  { value: "sm", label: "Small" },
  { value: "md", label: "Medium" },
  { value: "lg", label: "Large" },
];

const LYRIC_ALIGNMENT_OPTIONS: SelectOption[] = [
  { value: "center", label: "Centered" },
  { value: "left", label: "Left" },
];

/** Category rail. Only categories backed by real settings are listed. */
const SETTINGS_SECTIONS = [
  { id: "appearance", label: "Appearance" },
  { id: "playback", label: "Playback" },
  { id: "lyrics", label: "Lyrics" },
  { id: "library", label: "Library & Import" },
  { id: "data", label: "Cloud & Data" },
  { id: "advanced", label: "Advanced" },
  { id: "about", label: "About" },
] as const;
const SHORTCUTS_SECTION = { id: "shortcuts", label: "Keyboard Shortcuts & Commands" };

const ADDITIONAL_SHORTCUTS = [
  ["Open search", "Ctrl+K or /"],
  ["Navigate search results", "↑ / ↓"],
  ["Open selected result", "Enter"],
  ["Close search", "Esc"],
  ["Seek backward or forward 5 seconds", "← / →"],
  ["Adjust volume", "↑ / ↓"],
] as const;

type RestoreState =
  | { phase: "idle" }
  | { phase: "invalid"; errors: string[] }
  | { phase: "confirm"; summary: BackupSummary; text: string };

/** Settings (PRD §7.13): theme, lyrics, playback, storage, backup, reset. */
export function SettingsPage() {
  const prefs = useSettingsStore((state) => state.prefs);
  const update = useSettingsStore((state) => state.update);
  const mode = useVisualModeStore(s => s.mode);
  const appearance = useDesktopAppearanceStore();
  const notchOpen = useNotchOpen();
  const commandControls = useOutletContext<CommandControls | null>();
  const sections = commandControls
    ? [...SETTINGS_SECTIONS.slice(0, 2), SHORTCUTS_SECTION, ...SETTINGS_SECTIONS.slice(2)]
    : SETTINGS_SECTIONS;
  const tracks = useLibraryStore((state) => state.tracks);
  const clearLibrary = useLibraryStore((state) => state.clearLibrary);
  const [confirmClearLibrary, setConfirmClearLibrary] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [reloadingArtwork, setReloadingArtwork] = useState(false);
  const [artworkProgress, setArtworkProgress] = useState<ReloadMissingArtworkProgress | null>(null);
  const [artworkReloadSummary, setArtworkReloadSummary] = useState<string | null>(null);
  const [artworkHealthResult, setArtworkHealthResult] = useState<ArtworkHealthSummary | null>(null);
  const [showArtworkDiagnostics, setShowArtworkDiagnostics] = useState(false);
  const [revalidatingArtwork, setRevalidatingArtwork] = useState(false);
  const [artworkRevalidationProgress, setArtworkRevalidationProgress] = useState<ArtworkRevalidationProgress | null>(null);
  const [artworkRevalidationResult, setArtworkRevalidationResult] = useState<ArtworkRevalidationResult | null>(null);
  const [showRevalidationDiagnostics, setShowRevalidationDiagnostics] = useState(false);
  const revalidationController = useRef<AbortController | null>(null);
  const [restore, setRestore] = useState<RestoreState>({ phase: "idle" });
  const [storage, setStorage] = useState<{ usage: number | null; quota: number | null; persisted: boolean | null }>({
    usage: null,
    quota: null,
    persisted: null,
  });
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => revalidationController.current?.abort(), []);

  useEffect(() => {
    void (async () => {
      try {
        const estimate = await navigator.storage?.estimate?.();
        const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : null;
        setStorage({ usage: estimate?.usage ?? null, quota: estimate?.quota ?? null, persisted: persisted ?? null });
      } catch {
        setStorage({ usage: null, quota: null, persisted: null });
      }
    })();
  }, [tracks.length]);

  const handleReloadMissingArtwork = async () => {
    if (reloadingArtwork || revalidationController.current || tracks.length === 0) return;
    setReloadingArtwork(true);
    setArtworkProgress(null);
    try {
      const result = await reloadMissingArtwork(tracks, {
        onProgress: (progress) => setArtworkProgress(progress),
      });
      setArtworkHealthResult(result);
      const providerAffected = result.providerFailedTracks ?? result.providerFailures ?? 0;
      const failedHttpReqs = result.failedHttpRequests ?? 0;
      const failedTrackCount = result.failedTracks?.length ?? result.stillMissing;

      if (result.offline) {
        const msg = `Connect to the internet to recover missing or broken artwork (${result.validPreserved} valid kept).`;
        setArtworkReloadSummary(msg);
        toast("error", msg);
      } else if (result.missingFound === 0) {
        setShowArtworkDiagnostics(false);
        const msg = `Scanned ${result.totalTracks} track${result.totalTracks === 1 ? "" : "s"}: all ${result.validPreserved} validated and preserved.`;
        setArtworkReloadSummary(msg);
        toast("info", msg);
      } else {
        const invalidCount = result.corruptedDetected + result.brokenUrlDetected + result.staleDetected;
        const detectedParts: string[] = [];
        if (result.missingDetected > 0) detectedParts.push(`${result.missingDetected} missing`);
        if (invalidCount > 0) detectedParts.push(`${invalidCount} broken/corrupted`);
        const failureSuffix =
          providerAffected > 0
            ? failedHttpReqs > 0
              ? ` · ${providerAffected} track${providerAffected === 1 ? "" : "s"} affected by provider failure (${failedHttpReqs} failed HTTP request${failedHttpReqs === 1 ? "" : "s"})`
              : ` · ${providerAffected} provider failure${providerAffected === 1 ? "" : "s"}`
            : "";
        const msg = `Scanned ${result.totalTracks}: ${result.validPreserved} valid preserved · Detected ${detectedParts.join(", ")} · Restored ${result.restored}, ${result.stillMissing} still missing${failureSuffix}.`;
        setArtworkReloadSummary(msg);
        if (failedTrackCount === 0) {
          setShowArtworkDiagnostics(false);
        }
        const toastKind =
          result.restored > 0 && providerAffected === 0
            ? "success"
            : result.restored > 0
              ? "info"
              : providerAffected > 0
                ? "error"
                : "info";
        toast(toastKind, msg);
      }
    } catch {
      toast("error", "Could not reload missing artwork.");
    } finally {
      setReloadingArtwork(false);
      setArtworkProgress(null);
    }
  };

  const handleReloadMismatchedArtwork = async () => {
    if (reloadingArtwork || revalidationController.current || tracks.length === 0) return;
    const controller = new AbortController();
    revalidationController.current = controller;
    setRevalidatingArtwork(true);
    setArtworkRevalidationProgress(null);
    setArtworkRevalidationResult(null);
    setShowRevalidationDiagnostics(false);
    try {
      const result = await reloadMismatchedArtwork(tracks, {
        signal: controller.signal,
        onProgress: setArtworkRevalidationProgress,
      });
      setArtworkRevalidationResult(result);
    } catch {
      toast("error", "Could not reload mismatched artwork.");
    } finally {
      revalidationController.current = null;
      setRevalidatingArtwork(false);
    }
  };

  const handleExport = async () => {
    try {
      const backup = await buildBackup();
      if (backup.tracks.length === 0) {
        toast("info", "Nothing to back up yet — your library is empty.");
        return;
      }
      downloadBackup(backup);
      toast("success", `Backup downloaded (${backup.tracks.length} tracks, ${backup.playlists.length} playlists).`);
    } catch {
      toast("error", "The backup could not be created.");
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const result = validateBackupText(text);
      if (!result.ok) {
        setRestore({ phase: "invalid", errors: result.errors });
        return;
      }
      setRestore({ phase: "confirm", summary: result.summary, text });
    } catch {
      setRestore({ phase: "invalid", errors: ["The file could not be read."] });
    }
  };

  const confirmRestore = async () => {
    if (restore.phase !== "confirm") return;
    const result = validateBackupText(restore.text);
    if (!result.ok) {
      setRestore({ phase: "invalid", errors: result.errors });
      return;
    }
    try {
      await restoreBackup(result.backup);
      // Stop playback and drop the saved session: its track references are stale.
      await resetPlaybackState();
      await useLibraryStore.getState().init();
      setRestore({ phase: "idle" });
      toast("success", "Backup restored. Re-import or re-link your audio files to play them again.");
    } catch {
      toast("error", "The backup could not be restored. Your previous data was kept.");
    }
  };

  const accessSummary = tracks.reduce(
    (acc, track) => {
      acc[track.accessMode] = (acc[track.accessMode] ?? 0) + 1;
      return acc;
    },
    {} as Record<string, number>,
  );

  return (
    <div className="mx-auto w-full max-w-5xl pb-12">
      <header className="max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-text-secondary">
          Everything is stored on this device first. An optional cloud account adds private audio storage and
          cross-device sync — nothing is uploaded without it.
        </p>
      </header>

      <div className="mt-6 lg:grid lg:grid-cols-[190px_minmax(0,1fr)] lg:gap-10">
        <nav aria-label="Settings sections" className="lg:sticky lg:top-2 lg:self-start">
          <ul className="flex gap-1 overflow-x-auto pb-2 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:pb-0">
            {sections.map((section) => (
              <li key={section.id} className="shrink-0">
                <a
                  href={`#settings-${section.id}`}
                  className={`flex h-9 items-center whitespace-nowrap rounded-lg px-3 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary ${section.id === SHORTCUTS_SECTION.id ? "lg:h-auto lg:min-h-9 lg:whitespace-normal lg:py-1" : ""}`}
                >
                  {section.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 space-y-9">
          <Section
            id="appearance"
            title="Appearance"
            description="Theme, motion and how playback surfaces are presented."
          >
            <Card className="divide-y divide-line">
              <Row label="Theme" hint="Light, Dark, or follow your device's appearance.">
                <SegmentedControl
                  value={prefs.theme}
                  onChange={value => update({ theme: value })}
                  onClickOption={(value, origin) => {
                    const apply = () => update({ theme: value });
                    if (origin && appearance.preset === "soft-ambient" && prefs.reducedMotion !== "on") revealThemeChange(apply, origin);
                    else apply();
                  }}
                  options={[
                    { value: "light", label: "Light" },
                    { value: "dark", label: "Dark" },
                    { value: "system", label: "System" },
                  ]}
                  label="Theme"
                />
              </Row>
              {appearance.supported && isTauriRuntime() && (
                <Row label="Desktop appearance" hint={appearance.storageError
                  ? "This choice could not be saved. It applies until the app closes."
                  : "Soft Ambient tints the background with colors from your artwork."}>
                  <SegmentedControl
                    value={appearance.preset}
                    onChange={appearance.select}
                    options={[{ value: "classic", label: "Classic" }, { value: "soft-ambient", label: "Soft Ambient" }]}
                    label="Desktop appearance"
                  />
                </Row>
              )}
              {appearance.supported && appearance.preset === "soft-ambient" && (
                <Row label="Visual quality">
                  <div className="group flex items-center gap-2">
                    <FluidSquare
                      color1="var(--gm-ambient-color)"
                      color2="var(--gm-cover-strip, var(--gm-ambient-color))"
                    />
                    <SegmentedControl
                      value={mode}
                      onChange={useVisualModeStore.getState().setMode}
                      options={VISUAL_MODES.map(value => ({
                        value,
                        label: value[0].toUpperCase() + value.slice(1),
                      }))}
                      label="Visual quality"
                    />
                  </div>
                </Row>
              )}
              <Row label="Artwork background tint" hint="Tint Now Playing with a soft color from the current cover.">
                <Toggle checked={prefs.artworkTint} onChange={(value) => update({ artworkTint: value })} label="Artwork tint" />
              </Row>
              {appearance.supported && isWindowsDesktop() && (
                <Row label="Mini Player" hint="Keep playback controls at the top of your screen.">
                  <Toggle checked={notchOpen} onChange={value => void setNotch(value)} label="Mini Player" />
                </Row>
              )}
              <Row label="Mini player mode" hint="Auto uses Standard on desktop and Compact on narrower screens.">
                <Select
                  size="sm"
                  align="right"
                  value={prefs.miniPlayerMode}
                  onChange={(val) => update({ miniPlayerMode: val as typeof prefs.miniPlayerMode })}
                  options={MINI_PLAYER_MODE_OPTIONS}
                  ariaLabel="Mini player mode"
                />
              </Row>
              <Row label="Show startup animation">
                <Toggle checked={prefs.showStartupAnimation !== false} onChange={(value) => update({ showStartupAnimation: value })} label="Show startup animation" />
              </Row>
              <Row label="Reduced motion" hint="Follows your system setting by default.">
                <Select
                  size="sm"
                  align="right"
                  value={prefs.reducedMotion}
                  onChange={(val) => update({ reducedMotion: val as typeof prefs.reducedMotion })}
                  options={REDUCED_MOTION_OPTIONS}
                  ariaLabel="Reduced motion"
                />
              </Row>
            </Card>
          </Section>

          <Section id="playback" title="Playback" description="Defaults applied whenever you start listening.">
            <Card className="divide-y divide-line">
              <Row label="Shuffle" hint="Applies when you start playback from a list.">
                <Toggle checked={prefs.shuffle} onChange={(value) => update({ shuffle: value })} label="Shuffle" />
              </Row>
              <Row label="Repeat">
                <Select
                  size="sm"
                  align="right"
                  value={prefs.repeatMode}
                  onChange={(val) => update({ repeatMode: val as typeof prefs.repeatMode })}
                  options={REPEAT_MODE_OPTIONS}
                  ariaLabel="Repeat mode"
                />
              </Row>
              <Row label="Volume" hint={`${Math.round(prefs.volume * 100)}% — also adjustable in the player.`}>
                <input
                  type="range"
                  className="app-range w-32"
                  min={0}
                  max={1}
                  step={0.02}
                  value={prefs.volume}
                  aria-label="Default volume"
                  onChange={(event) => update({ volume: Number(event.target.value) })}
                />
              </Row>
            </Card>
          </Section>

          {commandControls && <KeyboardShortcuts tracks={tracks} controls={commandControls} />}

          <Section id="lyrics" title="Lyrics" description="How timed and plain lyrics are displayed.">
            <Card className="divide-y divide-line">
              <Row
                label="Lyric style"
                hint="Word by word highlights each word when the song has word timing, otherwise falls back to line by line."
              >
                <Select
                  size="sm"
                  align="right"
                  value={prefs.lyricsStyle}
                  onChange={(val) => update({ lyricsStyle: val as typeof prefs.lyricsStyle })}
                  options={LYRIC_STYLE_OPTIONS}
                  ariaLabel="Lyric style"
                />
              </Row>
              <Row label="Font size">
                <Select
                  size="sm"
                  align="right"
                  value={prefs.lyricFontSize}
                  onChange={(val) => update({ lyricFontSize: val as typeof prefs.lyricFontSize })}
                  options={LYRIC_FONT_SIZE_OPTIONS}
                  ariaLabel="Font size"
                />
              </Row>
              <Row label="Alignment">
                <Select
                  size="sm"
                  align="right"
                  value={prefs.lyricAlignment}
                  onChange={(val) => update({ lyricAlignment: val as typeof prefs.lyricAlignment })}
                  options={LYRIC_ALIGNMENT_OPTIONS}
                  ariaLabel="Lyric alignment"
                />
              </Row>
              <Row label="Line spacing">
                <input
                  type="range"
                  className="app-range w-32"
                  min={1.1}
                  max={2.2}
                  step={0.1}
                  value={prefs.lyricLineSpacing}
                  aria-label="Lyric line spacing"
                  onChange={(event) => update({ lyricLineSpacing: Number(event.target.value) })}
                />
              </Row>
              <Row
                label="Find lyrics online automatically"
                hint="When a song starts and no lyrics are saved, look it up on lrcmux. Only the song's title, artist, album, and duration are sent — never the audio file. Found lyrics are cached for offline use."
              >
                <Toggle checked={prefs.autoFetchLyrics} onChange={(value) => update({ autoFetchLyrics: value })} label="Find lyrics online" />
              </Row>
            </Card>
            <p className="px-1 text-xs text-text-muted">
              Per-song timing offsets are set in the lyrics view (−0.5s / +0.5s) and saved per track.
            </p>
          </Section>

          <Section
            id="library"
            title="Library &amp; Import"
            description="Add music and control how files are stored on this device."
          >
            <Card>
              <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="text-sm font-medium text-text-primary">Import music</div>
                  <p className="mt-0.5 text-xs leading-relaxed text-text-muted">
                    Add audio files or a whole folder. Your files stay on this device and are never uploaded.
                  </p>
                </div>
                <ImportMusicButtons />
              </div>
            </Card>

            <Card>
              <div className="px-4 py-3">
                <h3 className="text-sm font-medium text-text-primary">On this device</h3>
                <p className="mt-0.5 text-xs text-text-muted">Where your tracks live and how much space they use.</p>
              </div>
              <dl className="divide-y divide-line border-t border-line text-sm">
                <Stat
                  label="Tracks with retained file access"
                  value={(accessSummary.handle ?? 0) + (accessSummary["desktop-path"] ?? 0)}
                />
                <Stat label="Tracks stored in this app" value={accessSummary["stored-copy"] ?? 0} />
                <Stat label="Tracks in cloud storage" value={tracks.filter((track) => track.cloudStatus === "ready").length} />
                <Stat label="Tracks needing re-import" value={accessSummary["session-only"] ?? 0} />
                <Stat
                  label="Storage used by this app"
                  value={
                    storage.usage !== null && storage.quota !== null
                      ? `${humanBytes(storage.usage)} of ${humanBytes(storage.quota)}`
                      : "Not reported by this browser"
                  }
                />
              </dl>
            </Card>

            <Card className="divide-y divide-line">
              <Row
                label="Keep copies of audio in this app"
                hint={
                  isMobileWeb()
                    ? "Mobile web stores a local audio copy so playback does not depend on repeated file permissions. Uses device storage."
                    : isTauriRuntime()
                      ? "Desktop keeps direct access to your local music files without copying them into app storage."
                      : fileSystemAccessSupported()
                        ? "Files imported through the folder/file fallback can't be re-opened after a reload; a stored copy keeps them playable. Uses device storage."
                        : "This browser can't retain file access between visits, so copies keep your library playable after a reload. Uses device storage."
                }
              >
                <Toggle
                  checked={prefs.storeAudioCopies || isMobileWeb()}
                  disabled={isMobileWeb()}
                  onChange={(value) => update({ storeAudioCopies: value })}
                  label="Store audio copies"
                />
              </Row>
              {storage.persisted === false && navigator.storage?.persist && (
                <div className="px-4 py-3">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      void navigator.storage?.persist?.().then((granted) => {
                        setStorage((current) => ({ ...current, persisted: granted }));
                        toast(granted ? "success" : "info", granted ? "Storage marked as persistent." : "The browser declined persistent storage.");
                      });
                    }}
                  >
                    Request persistent storage
                  </button>
                </div>
              )}
            </Card>
          </Section>

          <Section
            id="data"
            title="Cloud &amp; Data"
            description="Optional cloud sync, backup, and resetting what this app stores."
          >
            <CloudAccountSection />
            <CloudMigrationSection />

            <Card>
              <div className="px-4 py-3">
                <h3 className="text-sm font-medium text-text-primary">Backup</h3>
                <p className="mt-0.5 text-xs leading-relaxed text-text-muted">
                  Export your library metadata, playlists, likes, and lyrics as a JSON file. Audio files are never
                  included — after restoring on any device, re-import your music to re-link it.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
                <button type="button" className="btn btn-primary" onClick={() => void handleExport()}>
                  <ImportIcon size={16} className="rotate-180" />
                  Export backup
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  aria-hidden
                  tabIndex={-1}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void handleImportFile(file);
                  }}
                />
                <button type="button" className="btn btn-secondary" onClick={() => fileInputRef.current?.click()}>
                  Restore from backup…
                </button>
              </div>
            </Card>

            <Card tone="danger">
              <div className="px-4 py-3">
                <h3 className="text-sm font-medium text-danger">Danger zone</h3>
                <p className="mt-0.5 text-xs leading-relaxed text-text-muted">
                  These actions change or remove data stored by this app. Your original audio files are never deleted.
                </p>
              </div>
              <div className="divide-y divide-line border-t border-line">
                <Row
                  label="Clear library metadata"
                  hint="Removes tracks, playlists, and lyrics from this app. Your audio files are never touched."
                >
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => setConfirmClearLibrary(true)}>
                    Clear library
                  </button>
                </Row>
                <Row
                  label="Reset everything"
                  hint="Clears the library and all settings, restoring this app to a fresh state."
                >
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => setConfirmClearAll(true)}>
                    Reset app data
                  </button>
                </Row>
              </div>
            </Card>
          </Section>

          <Section
            id="advanced"
            title="Advanced"
            description="Maintenance and diagnostics for your local library."
          >
            <Card className="divide-y divide-line">
              <Row
                label="Reload missing artwork"
                hint={
                  artworkReloadSummary ??
                  "Validates artwork and recovers only tracks with missing, broken, or corrupted cover art. Valid artwork is preserved."
                }
              >
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={reloadingArtwork || revalidatingArtwork || tracks.length === 0}
                  onClick={() => void handleReloadMissingArtwork()}
                >
                  <RefreshIcon size={15} className={reloadingArtwork ? "animate-spin" : undefined} />
                  {reloadingArtwork
                    ? artworkProgress && artworkProgress.total > 0
                      ? artworkProgress.phase === "scanning"
                        ? `Scanning (${artworkProgress.done}/${artworkProgress.total})…`
                        : `Recovering (${artworkProgress.done}/${artworkProgress.total})…`
                      : "Scanning…"
                    : "Reload missing artwork"}
                </button>
              </Row>
              {artworkHealthResult && artworkHealthResult.missingFound > 0 && (
                <div className="px-4 py-3" data-testid="artwork-recovery-diagnostics">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted">
                      <span>No match: {artworkHealthResult.noMatchCount ?? 0}</span>
                      <span>
                        Provider/network: {artworkHealthResult.providerFailedTracks ?? artworkHealthResult.providerFailures ?? 0}{" "}
                        track{(artworkHealthResult.providerFailedTracks ?? artworkHealthResult.providerFailures ?? 0) === 1 ? "" : "s"} (
                        {artworkHealthResult.failedHttpRequests ?? 0} failed HTTP)
                      </span>
                      <span>Image validation: {artworkHealthResult.imageValidationErrorCount ?? 0}</span>
                      <span>Storage: {artworkHealthResult.storageErrorCount ?? 0}</span>
                    </div>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-text-secondary hover:bg-surface-hover"
                      aria-expanded={showArtworkDiagnostics}
                      onClick={() => setShowArtworkDiagnostics((prev) => !prev)}
                    >
                      {showArtworkDiagnostics ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                      <span>
                        {showArtworkDiagnostics ? "Hide diagnostics" : "View diagnostics"} (
                        {artworkHealthResult.failedTracks?.length ?? artworkHealthResult.stillMissing})
                      </span>
                    </button>
                  </div>
                  {showArtworkDiagnostics && (
                    <div className="mt-2.5 space-y-2 border-t border-line pt-2.5">
                      {(artworkHealthResult.failedTracks && artworkHealthResult.failedTracks.length > 0
                        ? artworkHealthResult.failedTracks
                        : artworkHealthResult.diagnostics ?? []
                      ).length === 0 ? (
                        <p className="text-xs text-text-muted">No remaining track failures.</p>
                      ) : (
                        (artworkHealthResult.failedTracks && artworkHealthResult.failedTracks.length > 0
                          ? artworkHealthResult.failedTracks
                          : artworkHealthResult.diagnostics ?? []
                        ).map((item) => {
                          const showNormalized =
                            item.normalizedTitle !== item.originalTitle ||
                            item.normalizedArtist !== item.originalArtist;
                          const dlLabel = item.imageDownload.attempted
                            ? item.imageDownload.httpStatus
                              ? `${item.imageDownload.classification} (HTTP ${item.imageDownload.httpStatus})`
                              : item.imageDownload.classification
                            : "not attempted";
                          const decodeLabel = item.imageDecode.attempted
                            ? item.imageDecode.valid
                              ? "ok"
                              : item.imageDecode.reason ?? "failed"
                            : item.imageDecode.reason === "cors-displayable"
                              ? "cors-displayable"
                              : "not attempted";
                          const idbLabel = item.indexedDb.attempted
                            ? item.indexedDb.ok
                              ? "saved"
                              : "write-failed"
                            : item.indexedDb.reason ?? "not attempted";
                          return (
                            <div
                              key={item.trackId}
                              className="rounded-lg bg-surface-raised p-2.5 text-xs"
                              data-testid={`artwork-diagnostic-track-${item.trackId}`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="font-medium text-text-primary break-words">
                                    {item.originalTitle || "Untitled"} — {item.originalArtist || "Unknown Artist"}
                                  </div>
                                  {item.originalAlbum && (
                                    <div className="text-text-muted break-words">Album: {item.originalAlbum}</div>
                                  )}
                                  {showNormalized && (
                                    <div className="text-text-muted break-words">
                                      Normalized: {item.normalizedTitle || "(empty)"} — {item.normalizedArtist || "(empty)"}
                                    </div>
                                  )}
                                </div>
                                <span className="shrink-0 rounded border border-line px-1.5 py-0.5 font-mono text-2xs text-text-secondary">
                                  Result: {item.primaryReason ?? "RESTORED"}
                                </span>
                              </div>
                              <div className="mt-1.5 grid gap-0.5 text-text-secondary">
                                <div>MusicBrainz: {formatMusicBrainzStatusLine(item.musicbrainz)}</div>
                                <div>CAA: {formatCaaStatusLine(item.caa)}</div>
                                <div>iTunes: {formatItunesStatusLine(item.itunes)}</div>
                                {(item.imageDownload.attempted || item.imageDecode.attempted || item.indexedDb.attempted) && (
                                  <div>
                                    Download: {dlLabel} · Decode: {decodeLabel} · IndexedDB: {idbLabel}
                                    {item.selectedArtworkHost ? ` · Host: ${item.selectedArtworkHost}` : ""}
                                  </div>
                                )}
                                {item.secondaryReasons.length > 0 && (
                                  <div className="text-text-muted">Secondary: {item.secondaryReasons.join(", ")}</div>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}
              <Row
                label="Reload mismatched artwork"
                hint="Revalidates existing cover art against current track metadata and replaces incorrect artwork."
              >
                {revalidatingArtwork ? (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => revalidationController.current?.abort()}>
                    Cancel
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={reloadingArtwork || tracks.length === 0}
                    onClick={() => void handleReloadMismatchedArtwork()}
                  >
                    <RefreshIcon size={15} />
                    Reload mismatched artwork
                  </button>
                )}
              </Row>
              <div role="status" className={artworkRevalidationProgress || revalidatingArtwork ? "px-4 py-3" : "hidden"}>
                {artworkRevalidationProgress ? (
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted">
                    {artworkRevalidationResult?.cancelled && <span>Cancelled</span>}
                    <span>Scanned {artworkRevalidationProgress.scanned}/{artworkRevalidationProgress.total}</span>
                    <span>Preserved {artworkRevalidationProgress.preserved}</span>
                    <span>Corrected {artworkRevalidationProgress.corrected}</span>
                    <span>Inconclusive {artworkRevalidationProgress.inconclusive}</span>
                    <span>Provider/network failures {artworkRevalidationProgress.providerFailures}</span>
                  </div>
                ) : revalidatingArtwork ? <p className="text-xs text-text-muted">Checking artwork…</p> : null}
              </div>
              {artworkRevalidationResult && artworkRevalidationResult.diagnostics.length > 0 && (
                <div className="px-4 py-3">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-text-secondary hover:bg-surface-hover"
                    aria-expanded={showRevalidationDiagnostics}
                    onClick={() => setShowRevalidationDiagnostics((previous) => !previous)}
                  >
                    {showRevalidationDiagnostics ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                    {showRevalidationDiagnostics ? "Hide diagnostics" : "View diagnostics"} ({artworkRevalidationResult.diagnostics.length})
                  </button>
                  {showRevalidationDiagnostics && (
                    <ul className="mt-2.5 space-y-2 border-t border-line pt-2.5">
                      {artworkRevalidationResult.diagnostics.slice(0, 50).map((item) => (
                        <li key={item.trackId} className="rounded-lg bg-surface-raised p-2.5 text-xs break-words">
                          <div className="font-medium text-text-primary">{item.title} · {item.artist}</div>
                          <p className="text-text-muted">{item.reason}</p>
                        </li>
                      ))}
                      {artworkRevalidationResult.diagnostics.length > 50 && (
                        <li className="text-xs text-text-muted">Showing the first 50 tracks with details.</li>
                      )}
                    </ul>
                  )}
                </div>
              )}
            </Card>

            <details className="rounded-xl border border-line bg-surface">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm font-medium text-text-primary [&::-webkit-details-marker]:hidden">
                <span>
                  Track metadata editor
                  <span className="mt-0.5 block text-xs font-normal text-text-muted">
                    Review and correct saved titles and descriptions, track by track.
                  </span>
                </span>
                <ChevronDownIcon size={16} className="shrink-0 text-text-muted" />
              </summary>
              <div className="border-t border-line p-4">
                <LibraryMetadataSection />
              </div>
            </details>
          </Section>

          <Section id="about" title="About" description={`Gmusic ${APP_VERSION} — a local-first personal music player.`}>
            <Card>
              <ul className="space-y-3 px-4 py-4 text-sm text-text-secondary">
                <li>Original implementation; not affiliated with any other music app.</li>
                <li>Your audio, artwork, lyrics, and metadata never leave this device. There is no server, account, or analytics.</li>
                <li>
                  Playback support depends on your browser's codecs: MP3, AAC/M4A, FLAC, OGG/Vorbis/Opus, and WAV generally work in
                  current Chrome, Edge, and Firefox. Files your browser can't decode are reported during import.
                </li>
                <li className="flex items-start gap-1.5">
                  <OfflineIcon size={15} className="mt-0.5 shrink-0" />
                  <span>
                    After the app shell is cached (first visit online, or install), the interface and saved data load offline. Browsers
                    decide when to evict cached sites under storage pressure.
                  </span>
                </li>
              </ul>
            </Card>
          </Section>
        </div>
      </div>

      {/* Dialogs */}
      <ConfirmDialog
        open={confirmClearLibrary}
        title="Clear library?"
        description={
          <>
            All tracks, playlists, liked songs, and lyrics will be removed from this app's storage on this device.{" "}
            <strong>Your original audio files are never deleted.</strong> Consider exporting a backup first.
          </>
        }
        confirmLabel="Clear library"
        onConfirm={() => {
          void clearLibrary().then(() => {
            toast("success", "Library cleared.");
            void useLibraryStore.getState().init();
          });
          setConfirmClearLibrary(false);
        }}
        onCancel={() => setConfirmClearLibrary(false)}
      />
      <ConfirmDialog
        open={confirmClearAll}
        title="Reset all app data?"
        description={
          <>
            This clears the library, lyrics, playlists, <strong>and all settings</strong>, restoring the app to a fresh state.
            Your audio files are never deleted.
          </>
        }
        confirmLabel="Reset everything"
        onConfirm={() => {
          void (async () => {
            await repository.clearAllData();
            useDesktopAppearanceStore.getState().select("classic");
            await useLibraryStore.getState().init();
            useSettingsStore.getState().update({ theme: "dark" });
          })().then(() => toast("success", "App data reset."));
          setConfirmClearAll(false);
        }}
        onCancel={() => setConfirmClearAll(false)}
      />

      {/* Restore dialogs */}
      <Modal open={restore.phase === "confirm"} title="Restore backup?" onClose={() => setRestore({ phase: "idle" })} width="max-w-sm">
        {restore.phase === "confirm" && (
          <>
            <p className="text-sm text-text-secondary">
              This backup from {restore.summary.exportedAt ? new Date(restore.summary.exportedAt).toLocaleString() : "unknown date"}{" "}
              contains:
            </p>
            <ul className="mt-2 list-inside list-disc text-sm text-text-secondary">
              <li>{restore.summary.trackCount} tracks ({restore.summary.likedCount} liked)</li>
              <li>{restore.summary.playlistCount} playlists</li>
              <li>{restore.summary.lyricCount} songs with lyrics</li>
            </ul>
            <p className="mt-3 rounded-lg bg-surface-raised p-3 text-xs text-text-secondary">
              <InfoIcon size={13} className="mr-1 inline" />
              Restoring <strong>replaces</strong> your current library metadata, playlists, and lyrics. Audio files are never
              included — you'll re-link them after restoring.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setRestore({ phase: "idle" })}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void confirmRestore()}>
                Replace and restore
              </button>
            </div>
          </>
        )}
      </Modal>
      <Modal open={restore.phase === "invalid"} title="Backup not valid" onClose={() => setRestore({ phase: "idle" })} width="max-w-sm">
        <p className="text-sm text-text-secondary">The file was not restored. Nothing has been changed.</p>
        <ul className="mt-2 list-inside list-disc text-sm text-danger">
          {restore.phase === "invalid" && restore.errors.map((error) => <li key={error}>{error}</li>)}
        </ul>
      </Modal>
    </div>
  );
}

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={`settings-${id}`} aria-label={title} className="scroll-mt-4">
      <h2 className="text-base font-semibold tracking-tight text-text-primary">{title}</h2>
      {description && <p className="mt-1 text-sm text-text-secondary">{description}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

function Card({
  children,
  className = "",
  tone = "default",
}: {
  children: React.ReactNode;
  className?: string;
  tone?: "default" | "danger";
}) {
  return (
    <div
      className={`overflow-hidden rounded-xl border bg-surface ${tone === "danger" ? "border-danger/30" : "border-line"} ${className}`}
    >
      {children}
    </div>
  );
}

function KeyboardShortcuts({ tracks, controls }: { tracks: Track[]; controls: CommandControls }) {
  const { catalog } = useCommandCatalog(true, tracks, controls);
  return (
    <Section
      id={SHORTCUTS_SECTION.id}
      title={SHORTCUTS_SECTION.label}
      description="Look up keyboard shortcuts or run a command."
    >
      <Card className="mb-3">
        <dl className="divide-y divide-line">
          {ADDITIONAL_SHORTCUTS.map(([label, shortcut]) => (
            <Stat key={label} label={label} value={<kbd className="kbd-hint">{shortcut}</kbd>} />
          ))}
        </dl>
      </Card>
      <Card className="divide-y divide-line">
        {catalog.map((command) => (
          <Row key={command.id} label={command.label} hint={command.disabled ? command.disabledReason : undefined}>
            <div className="flex items-center gap-3">
              {command.shortcut && <kbd className="kbd-hint">{command.shortcut}</kbd>}
              <button
                type="button"
                className="btn btn-ghost"
                disabled={command.disabled}
                aria-label={`Run ${command.label}`}
                onClick={async () => {
                  try {
                    await command.execute();
                  } catch {
                    toast("error", "Could not run that action.");
                  }
                }}
              >
                Run
              </button>
            </div>
          </Row>
        ))}
      </Card>
    </Section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <div className="text-sm font-medium text-text-primary">{label}</div>
        {hint && <div className="mt-0.5 text-xs leading-relaxed text-text-muted">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 px-4 py-2.5">
      <dt className="text-text-secondary">{label}</dt>
      <dd className="tabular-nums text-text-primary">{value}</dd>
    </div>
  );
}

function Toggle({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 border transition-colors ${
        checked
          ? "border-accent-strong bg-accent-strong"
          : "border-line-strong bg-surface-hover"
      } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
      onClick={() => onChange(!checked)}
    >
      {/* In-flow flex knob: pinned 2px from the edges in both states, so the
          position can never drift with the host's static-position layout. */}
      <span
        className={`size-5 rounded-full shadow-sm transition-transform ${
          checked
            ? "translate-x-5 bg-accent-contrast"
            : "translate-x-0 bg-text-secondary"
        }`}
      />
    </button>
  );
}
