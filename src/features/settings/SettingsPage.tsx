import { useEffect, useRef, useState } from "react";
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
import { fileSystemAccessSupported } from "../../services/file-access/FileAccessService";
import { isTauriRuntime } from "../../services/platform/desktop";
import { humanBytes } from "../../utils/misc";
import { APP_VERSION } from "../../types";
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
  formatCaaStatusLine,
  formatItunesStatusLine,
  formatMusicBrainzStatusLine,
} from "../../services/artwork/artworkDiagnostics";
import { SegmentedControl } from "../../components/SegmentedControl";
import { Select, type SelectOption } from "../../components/Select";
import { CloudAccountSection } from "./CloudAccountSection";
import { CloudMigrationSection } from "./CloudMigrationSection";
import { LibraryMetadataSection } from "./LibraryMetadataSection";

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

const AMBIENT_BLUR_OPTIONS: SelectOption[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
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

type RestoreState =
  | { phase: "idle" }
  | { phase: "invalid"; errors: string[] }
  | { phase: "confirm"; summary: BackupSummary; text: string };

/** Settings (PRD §7.13): theme, lyrics, playback, storage, backup, reset. */
export function SettingsPage() {
  const prefs = useSettingsStore((state) => state.prefs);
  const update = useSettingsStore((state) => state.update);
  const tracks = useLibraryStore((state) => state.tracks);
  const clearLibrary = useLibraryStore((state) => state.clearLibrary);
  const [confirmClearLibrary, setConfirmClearLibrary] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [reloadingArtwork, setReloadingArtwork] = useState(false);
  const [artworkProgress, setArtworkProgress] = useState<ReloadMissingArtworkProgress | null>(null);
  const [artworkReloadSummary, setArtworkReloadSummary] = useState<string | null>(null);
  const [artworkHealthResult, setArtworkHealthResult] = useState<ArtworkHealthSummary | null>(null);
  const [showArtworkDiagnostics, setShowArtworkDiagnostics] = useState(false);
  const [restore, setRestore] = useState<RestoreState>({ phase: "idle" });
  const [storage, setStorage] = useState<{ usage: number | null; quota: number | null; persisted: boolean | null }>({
    usage: null,
    quota: null,
    persisted: null,
  });
  const fileInputRef = useRef<HTMLInputElement>(null);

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
    if (reloadingArtwork || tracks.length === 0) return;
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
    <div className="mx-auto max-w-2xl space-y-8 pb-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-text-secondary">Everything is stored on this device first. An optional cloud account adds private audio storage and cross-device sync — nothing is uploaded without it.</p>
      </div>

      <Section title="Appearance">
        <Row label="Theme" hint="Light, Dark, or follow your device's appearance.">
          <SegmentedControl
            value={prefs.theme}
            onChange={(value) => update({ theme: value })}
            options={[
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
              { value: "system", label: "System" },
            ]}
            label="Theme"
          />
        </Row>
        <Row label="Appearance style" hint="Ambient Glass adds an optional artwork-adaptive background and glass surfaces on a dark foundation.">
          <SegmentedControl
            value={prefs.appearance}
            onChange={(value) => update({ appearance: value })}
            options={[
              { value: "default", label: "Default" },
              { value: "ambient-glass", label: "Ambient Glass" },
            ]}
            label="Appearance style"
          />
        </Row>
        {prefs.appearance === "ambient-glass" && (
          <>
            <Row label="Ambient intensity" hint="How strongly the background takes on the artwork's colors.">
              <input
                type="range"
                className="app-range w-36"
                min={0}
                max={100}
                step={5}
                value={prefs.ambientIntensity}
                onChange={(event) => update({ ambientIntensity: Number(event.target.value) })}
                aria-label="Ambient intensity"
              />
            </Row>
            <Row label="Glass blur" hint="Blur strength behind translucent surfaces.">
              <Select
                size="sm"
                align="right"
                value={prefs.ambientBlur}
                onChange={(val) => update({ ambientBlur: val as typeof prefs.ambientBlur })}
                options={AMBIENT_BLUR_OPTIONS}
                ariaLabel="Glass blur"
              />
            </Row>
            <Row label="Background motion" hint="Very subtle background drift. Reduced motion always wins.">
              <Toggle checked={prefs.ambientMotion} onChange={(value) => update({ ambientMotion: value })} label="Background motion" />
            </Row>
            <Row label="Adaptive colors" hint="When off, the background stays a consistent neutral dark.">
              <Toggle checked={prefs.ambientAdaptiveColors} onChange={(value) => update({ ambientAdaptiveColors: value })} label="Adaptive colors" />
            </Row>
          </>
        )}
        <Row label="Artwork background tint" hint="Tint Now Playing with a soft color from the current cover.">
          <Toggle checked={prefs.artworkTint} onChange={(value) => update({ artworkTint: value })} label="Artwork tint" />
        </Row>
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
      </Section>

      <Section title="Playback defaults">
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
      </Section>

      <Section title="Lyrics">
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
        <p className="px-1 text-xs text-text-muted">
          Per-song timing offsets are set in the lyrics view (−0.5s / +0.5s) and saved per track.
        </p>
        <Row
          label="Find lyrics online automatically"
          hint="When a song starts and no lyrics are saved, look it up on lrcmux. Only the song's title, artist, album, and duration are sent — never the audio file. Found lyrics are cached for offline use."
        >
          <Toggle checked={prefs.autoFetchLyrics} onChange={(value) => update({ autoFetchLyrics: value })} label="Find lyrics online" />
        </Row>
      </Section>

      <Section title="Storage & file access">
        <CloudMigrationSection />
        <div className="space-y-2 rounded-xl border p-4 text-sm border-line">
          <div className="flex justify-between gap-4">
            <span className="text-text-secondary">Tracks with retained file access</span>
            <span className="tabular-nums">{(accessSummary.handle ?? 0) + (accessSummary["desktop-path"] ?? 0)}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-text-secondary">Tracks stored in this app</span>
            <span className="tabular-nums">{accessSummary["stored-copy"] ?? 0}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-text-secondary">Tracks in cloud storage</span>
            <span className="tabular-nums">{tracks.filter((track) => track.cloudStatus === "ready").length}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-text-secondary">Tracks needing re-import</span>
            <span className="tabular-nums">{accessSummary["session-only"] ?? 0}</span>
          </div>
          <div className="flex justify-between gap-4 border-t pt-2 border-line">
            <span className="text-text-secondary">Storage used by this app</span>
            <span className="tabular-nums">
              {storage.usage !== null && storage.quota !== null
                ? `${humanBytes(storage.usage)} of ${humanBytes(storage.quota)}`
                : "Not reported by this browser"}
            </span>
          </div>
        </div>
        <Row
          label="Keep copies of audio in this app"
          hint={
            isTauriRuntime()
              ? "Desktop keeps direct access to your local music files without copying them into app storage."
              : fileSystemAccessSupported()
                ? "Files imported through the folder/file fallback can't be re-opened after a reload; a stored copy keeps them playable. Uses device storage."
                : "This browser can't retain file access between visits, so copies keep your library playable after a reload. Uses device storage."
          }
        >
          <Toggle checked={prefs.storeAudioCopies} onChange={(value) => update({ storeAudioCopies: value })} label="Store audio copies" />
        </Row>
        <Row
          label="Reload missing artwork"
          hint={
            artworkReloadSummary ??
            "Validates artwork and recovers only tracks with missing, broken, or corrupted cover art. Valid artwork is preserved."
          }
        >
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-lg border px-3.5 py-1.5 text-sm font-medium text-text-primary transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50 border-line-strong"
            
            disabled={reloadingArtwork || tracks.length === 0}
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
          <div
            className="rounded-xl border px-3 py-2.5 border-line"
            
            data-testid="artwork-recovery-diagnostics"
          >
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
              <div className="mt-2.5 space-y-2 border-t pt-2.5 border-line">
                {(artworkHealthResult.failedTracks && artworkHealthResult.failedTracks.length > 0
                  ? artworkHealthResult.failedTracks
                  : artworkHealthResult.diagnostics ?? []
                ).length === 0 ? (
                  <p className="text-xs text-text-muted">
                    No remaining track failures.
                  </p>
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
                          <span
                            className="shrink-0 rounded border px-1.5 py-0.5 font-mono text-2xs text-text-secondary border-line"
                            
                          >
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
        {storage.persisted === false && navigator.storage?.persist && (
          <button
            type="button"
            className="text-xs text-accent underline underline-offset-2"
            onClick={() => {
              void navigator.storage?.persist?.().then((granted) => {
                setStorage((current) => ({ ...current, persisted: granted }));
                toast(granted ? "success" : "info", granted ? "Storage marked as persistent." : "The browser declined persistent storage.");
              });
            }}
          >
            Request persistent storage
          </button>
        )}
      </Section>

      <CloudAccountSection />

      <LibraryMetadataSection />

      <Section title="Backup">
        <p className="px-1 text-sm text-text-secondary">
          Export your library metadata, playlists, likes, and lyrics as a JSON file. Audio files are never included — after
          restoring on any device, re-import your music to re-link it.
        </p>
        <div className="flex flex-wrap gap-2 px-1">
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-lg bg-accent-strong px-4 py-2 text-sm font-medium text-accent-contrast"
            onClick={() => void handleExport()}
          >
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
          <button
            type="button"
            className="rounded-lg border px-4 py-2 text-sm text-text-primary transition-colors hover:bg-surface-hover border-line-strong"
            
            onClick={() => fileInputRef.current?.click()}
          >
            Restore from backup…
          </button>
        </div>
      </Section>

      <Section title="Data">
        <Row
          label="Clear library metadata"
          hint="Removes tracks, playlists, and lyrics from this app. Your audio files are never touched."
        >
          <button
            type="button"
            className="rounded-lg bg-danger/15 px-3.5 py-1.5 text-sm text-danger transition-colors hover:bg-danger/25"
            onClick={() => setConfirmClearLibrary(true)}
          >
            Clear library
          </button>
        </Row>
        <Row label="Reset everything" hint="Clears the library and all settings, restoring this app to a fresh state.">
          <button
            type="button"
            className="rounded-lg bg-danger/15 px-3.5 py-1.5 text-sm text-danger transition-colors hover:bg-danger/25"
            onClick={() => setConfirmClearAll(true)}
          >
            Reset app data
          </button>
        </Row>
      </Section>

      <Section title="About & limits">
        <ul className="list-inside list-disc space-y-1.5 px-1 text-sm text-text-secondary">
          <li>Gmusic {APP_VERSION} — an offline personal music player. Original implementation; not affiliated with any other music app.</li>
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
      </Section>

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
              <button type="button" className="rounded-lg px-4 py-2 text-sm text-text-secondary hover:bg-surface-hover" onClick={() => setRestore({ phase: "idle" })}>
                Cancel
              </button>
              <button
                type="button"
                className="rounded-lg bg-accent-strong px-4 py-2 text-sm font-medium text-accent-contrast"
                onClick={() => void confirmRestore()}
              >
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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-text-muted">{title}</h2>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl px-1 py-2">
      <div className="min-w-0">
        <div className="text-sm text-text-primary">{label}</div>
        {hint && <div className="mt-0.5 text-xs text-text-muted">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 border transition-colors ${
        checked
          ? "border-accent-strong bg-accent-strong"
          : "border-line-strong bg-surface-hover"
      }`}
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
